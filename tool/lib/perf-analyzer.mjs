/**
 * tool/lib/perf-analyzer.mjs
 * Zero-dependency statistical analyzer, plan/size parser, provenance validator,
 * and structural-vs-timing regression comparator for CodeWithNabi v1.3.0.
 *
 * Enforces:
 * - Never fabricates percentiles from tiny samples: p95 requires n >= 20, p99 requires n >= 100
 * - Never claims regression/improvement from a single execution (n < 3 -> INCONCLUSIVE)
 * - Strict provenance lock (hardware, OS, platform, deviceModel, buildMode, workloadId, datasetSize)
 * - Separates deterministic structural regressions (leaks, rebuilds, full table scans, binary size)
 *   from noisy timing regressions (CV% uncertainty gate -> PASS / FAIL / INCONCLUSIVE / UNVERIFIED)
 */

export const DEFAULT_PERF_POLICY = {
  maxCvPct: 15,
  minTimingSamples: 3,
  minFrameSamples: 60,
  timingRules: {
    coldStartupFrameworkInitMs: { maxRegressionPct: 20, minAbsDeltaMs: 30, compareMode: 'repeated' },
    coldStartupRasterizedMs: { maxRegressionPct: 15, minAbsDeltaMs: 50, compareMode: 'repeated' },
    coldStartupMs: { maxRegressionPct: 15, minAbsDeltaMs: 50, compareMode: 'repeated' },
    warmStartupRasterizedMs: { maxRegressionPct: 15, minAbsDeltaMs: 40, compareMode: 'repeated' },
    warmStartupMs: { maxRegressionPct: 15, minAbsDeltaMs: 30, compareMode: 'repeated' },
    frameBuildMs: { maxRegressionPct: 20, minAbsDeltaMs: 2.0, hardBudgetMs: 16.6, compareMode: 'percentile', isFrameMetric: true },
    frameRasterMs: { maxRegressionPct: 20, minAbsDeltaMs: 2.0, hardBudgetMs: 16.6, compareMode: 'percentile', isFrameMetric: true },
    frameBuildP95Ms: { maxRegressionPct: 20, minAbsDeltaMs: 2.0, hardBudgetMs: 16.6, compareMode: 'percentile', isFrameMetric: true },
    frameRasterP95Ms: { maxRegressionPct: 20, minAbsDeltaMs: 2.0, hardBudgetMs: 16.6, compareMode: 'percentile', isFrameMetric: true },
    jankPct: { maxRegressionPct: 50, minAbsDeltaMs: 2.0, hardBudgetMs: 5.0, compareMode: 'repeated' },
    sqliteQueryMs: { maxRegressionPct: 25, minAbsDeltaMs: 0.25, compareMode: 'repeated' },
    sqliteTransactionMs: { maxRegressionPct: 25, minAbsDeltaMs: 0.25, compareMode: 'repeated' },
    postgresQueryMs: { maxRegressionPct: 25, minAbsDeltaMs: 0.5, compareMode: 'repeated' },
    cpuSpanMs: { maxRegressionPct: 25, minAbsDeltaMs: 0.5, compareMode: 'percentile' },
    memoryHeapDeltaMb: { maxRegressionPct: 25, minAbsDeltaMs: 5.0, hardBudgetMs: 10.0, compareMode: 'peak' },
  },
  structuralRules: {
    maxLeakedObjects: 0,
    maxRebuildRegressionPct: 10,
    allowUnexpectedTableScan: false,
    allowUnexpectedSeqScan: false,
    maxBinarySizeRegressionPct: 5,
    maxBinarySizeAbsBytes: 512 * 1024,
  },
};

function round(value, digits = 3) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Linear interpolation percentile on an already-sorted ascending numeric array.
 */
function percentileSorted(sorted, p) {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const weight = idx - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}

/**
 * Computes honest descriptive statistics from raw numeric samples.
 * Never fabricates p95 (requires n >= 20) or p99 (requires n >= 100).
 */
export function computeStats(rawInput) {
  const rawSamples = (Array.isArray(rawInput) ? rawInput : [])
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v));

  const n = rawSamples.length;
  if (n === 0) {
    return {
      n: 0,
      min: null,
      median: null,
      mean: null,
      stddev: null,
      iqr: null,
      cvPct: null,
      p95: null,
      p99: null,
      max: null,
      insufficientSamplesFor: ['median', 'iqr', 'cvPct', 'p95', 'p99'],
      rawSamples: [],
    };
  }

  const sorted = [...rawSamples].sort((a, b) => a - b);
  const min = sorted[0];
  const max = sorted[n - 1];
  const median = percentileSorted(sorted, 50);
  const mean = rawSamples.reduce((acc, v) => acc + v, 0) / n;

  const variance =
    n > 1 ? rawSamples.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1) : 0;
  const stddev = Math.sqrt(variance);
  const q1 = n >= 4 ? percentileSorted(sorted, 25) : null;
  const q3 = n >= 4 ? percentileSorted(sorted, 75) : null;
  const iqr = q1 !== null && q3 !== null ? q3 - q1 : null;
  const cvPct = n > 1 && Math.abs(mean) > 1e-9 ? (stddev / Math.abs(mean)) * 100 : n === 1 ? null : 0;

  const insufficientSamplesFor = [];
  if (n < 3) insufficientSamplesFor.push('regression_comparison');
  if (n < 4) insufficientSamplesFor.push('iqr');
  let p95 = null;
  if (n >= 20) {
    p95 = percentileSorted(sorted, 95);
  } else {
    insufficientSamplesFor.push('p95 (requires n >= 20)');
  }
  let p99 = null;
  if (n >= 100) {
    p99 = percentileSorted(sorted, 99);
  } else {
    insufficientSamplesFor.push('p99 (requires n >= 100)');
  }

  return {
    n,
    min: round(min),
    median: round(median),
    mean: round(mean),
    stddev: round(stddev),
    iqr: iqr !== null ? round(iqr) : null,
    cvPct: cvPct !== null ? round(cvPct, 2) : null,
    p95: p95 !== null ? round(p95) : null,
    p99: p99 !== null ? round(p99) : null,
    max: round(max),
    insufficientSamplesFor,
    rawSamples: rawSamples.map((v) => round(v, 4)),
  };
}

/**
 * Parses PostgreSQL `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` output recursively.
 */
export function parseExplainAnalyzeJson(jsonInput) {
  const parsed = typeof jsonInput === 'string' ? JSON.parse(jsonInput) : jsonInput;
  const top = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!top || typeof top !== 'object' || !top.Plan) {
    throw new Error('Invalid EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) payload: missing root Plan.');
  }

  const nodeTypes = [];
  const seqScans = [];
  const indexScans = [];
  let sharedHitBlocks = 0;
  let sharedReadBlocks = 0;

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    const type = String(node['Node Type'] ?? '');
    if (type) nodeTypes.push(type);
    const relation = node['Relation Name'] ?? null;
    if (type === 'Seq Scan') {
      seqScans.push({
        relation,
        actualRows: node['Actual Rows'] ?? null,
        filter: node.Filter ?? null,
      });
    } else if (type.includes('Index') && type.includes('Scan')) {
      indexScans.push({
        type,
        relation,
        indexName: node['Index Name'] ?? null,
        actualRows: node['Actual Rows'] ?? null,
      });
    }
    if (typeof node['Shared Hit Blocks'] === 'number') sharedHitBlocks += node['Shared Hit Blocks'];
    if (typeof node['Shared Read Blocks'] === 'number') sharedReadBlocks += node['Shared Read Blocks'];
    for (const child of node.Plans ?? []) walk(child);
  }

  walk(top.Plan);

  return {
    planningTimeMs: round(Number(top['Planning Time'] ?? 0)),
    executionTimeMs: round(Number(top['Execution Time'] ?? 0)),
    totalCost: round(Number(top.Plan['Total Cost'] ?? 0)),
    actualRows: top.Plan['Actual Rows'] ?? null,
    nodeTypes,
    seqScans,
    indexScans,
    hasSeqScan: seqScans.length > 0,
    hasIndexScan: indexScans.length > 0,
    sharedHitBlocks,
    sharedReadBlocks,
  };
}

/**
 * Parses SQLite `EXPLAIN QUERY PLAN` lines and flags unindexed full table scans.
 */
export function parseSqliteExplainPlan(rawLines) {
  const lines = Array.isArray(rawLines)
    ? rawLines.map((l) => String(l).trim()).filter(Boolean)
    : String(rawLines ?? '')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);

  const scannedTables = [];
  const indexScans = [];

  for (const line of lines) {
    const upper = line.toUpperCase();
    const usesIndex =
      upper.includes('USING INDEX') ||
      upper.includes('USING COVERING INDEX') ||
      upper.includes('USING INTEGER PRIMARY KEY');
    if (upper.includes('SCAN ') && !usesIndex) {
      const m = line.match(/SCAN\s+(?:TABLE\s+)?([A-Za-z0-9_]+)/i);
      scannedTables.push(m ? m[1] : line);
    } else if (usesIndex) {
      indexScans.push(line);
    }
  }

  return {
    hasTableScan: scannedTables.length > 0,
    scannedTables,
    indexScans,
    rawLines: lines,
  };
}

/**
 * Parses Flutter `--release --analyze-size` JSON treemap file without double-counting
 * container nodes (which carry aggregate `value` alongside `children`) or nested `package:` nodes.
 */
export function parseFlutterAnalyzeSize(jsonInput) {
  const root = typeof jsonInput === 'string' ? JSON.parse(jsonInput) : jsonInput;
  const packageTotals = new Map();

  function walk(node, insidePackage) {
    if (!node || typeof node !== 'object') return 0;
    const children = Array.isArray(node.children) ? node.children : [];
    const ownPkg =
      !insidePackage && typeof node.n === 'string' && node.n.startsWith('package:')
        ? node.n.split('/')[0]
        : null;
    const nextInsidePkg = insidePackage || ownPkg !== null;

    let size = 0;
    if (children.length > 0) {
      let childSum = 0;
      for (const child of children) {
        childSum += walk(child, nextInsidePkg);
      }
      // Prefer explicit aggregate value if >= childSum (captures unattributed container overhead), else leaf sum
      size = typeof node.value === 'number' && node.value >= childSum ? node.value : childSum;
    } else {
      size = typeof node.value === 'number' ? node.value : 0;
    }

    if (ownPkg) {
      packageTotals.set(ownPkg, (packageTotals.get(ownPkg) ?? 0) + size);
    }
    return size;
  }

  const treemapBytes = walk(root, false);
  const topPackages = [...packageTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([name, bytes]) => ({ name, bytes }));

  return { treemapBytes, topPackages };
}

/**
 * Verifies two benchmark bundles share compatible measurement provenance.
 * Prevents misleading comparisons across different hardware, OS, SDKs, build modes, devices, or workloads.
 */
export function checkProvenanceCompatibility(baseline, candidate) {
  const mismatches = [];
  const bProv = baseline?.provenance ?? {};
  const cProv = candidate?.provenance ?? {};

  const fields = [
    ['platform', bProv.platform, cProv.platform],
    ['buildMode', bProv.buildMode, cProv.buildMode],
    ['deviceModel', bProv.deviceModel, cProv.deviceModel],
    ['deviceOs', bProv.deviceOs, cProv.deviceOs],
    ['os', bProv.os, cProv.os],
    ['cpu', bProv.hardware?.cpu, cProv.hardware?.cpu],
    ['cores', bProv.hardware?.cores, cProv.hardware?.cores],
    ['memoryBytes', bProv.hardware?.memoryBytes, cProv.hardware?.memoryBytes],
    ['flutterVersion', bProv.flutterVersion, cProv.flutterVersion],
    ['dartVersion', bProv.dartVersion, cProv.dartVersion],
    ['workloadId', bProv.workloadId, cProv.workloadId],
    ['datasetSize', bProv.datasetSize, cProv.datasetSize],
  ];

  for (const [field, bVal, cVal] of fields) {
    if ((bVal ?? null) !== (cVal ?? null)) {
      mismatches.push({ field, baseline: bVal ?? null, candidate: cVal ?? null });
    }
  }

  return {
    compatible: mismatches.length === 0,
    reason:
      mismatches.length === 0
        ? 'compatible'
        : `Incompatible benchmark provenance: ${mismatches.map((m) => `${m.field} (${m.baseline} vs ${m.candidate})`).join(', ')}`,
    mismatches,
  };
}

function mergePolicy(customPolicy = {}) {
  return {
    ...DEFAULT_PERF_POLICY,
    ...customPolicy,
    timingRules: {
      ...DEFAULT_PERF_POLICY.timingRules,
      ...(customPolicy?.timingRules ?? {}),
    },
    structuralRules: {
      ...DEFAULT_PERF_POLICY.structuralRules,
      ...(customPolicy?.structuralRules ?? {}),
    },
  };
}

function evaluateTimingMetric({ name, baseStat, candStat, rule, maxCvPct, minSamples, minFrameSamples }) {
  if (!baseStat || !candStat) {
    return {
      metric: name,
      category: 'timing',
      verdict: 'UNVERIFIED',
      reason: 'Missing baseline or candidate timing statistics.',
    };
  }
  const compareMode = rule?.compareMode ?? 'repeated';
  const comparedStat = compareMode === 'percentile' ? 'p95' : compareMode === 'peak' ? 'peak' : 'median';
  const requiredSamples = rule?.isFrameMetric
    ? Math.max(minSamples, minFrameSamples)
    : compareMode === 'percentile'
      ? Math.max(minSamples, 20)
      : minSamples;

  if ((baseStat.n ?? 0) < requiredSamples || (candStat.n ?? 0) < requiredSamples) {
    return {
      metric: name,
      category: 'timing',
      compareMode,
      comparedStat,
      baselineValue: null,
      candidateValue: null,
      baselineMedian: baseStat.median,
      candidateMedian: candStat.median,
      baselineN: baseStat.n,
      candidateN: candStat.n,
      verdict: 'INCONCLUSIVE',
      reason: `Insufficient samples for ${comparedStat} comparison (baseline n=${baseStat.n}, candidate n=${candStat.n}; requires n >= ${requiredSamples}).`,
    };
  }

  const baseCv = baseStat.cvPct ?? 0;
  const candCv = candStat.cvPct ?? 0;
  const baseVal =
    compareMode === 'percentile'
      ? baseStat.p95
      : compareMode === 'peak'
        ? baseStat.max
        : baseStat.median;
  const candVal =
    compareMode === 'percentile'
      ? candStat.p95
      : compareMode === 'peak'
        ? candStat.max
        : candStat.median;

  if (baseVal === null || candVal === null) {
    return {
      metric: name,
      category: 'timing',
      compareMode,
      comparedStat,
      baselineValue: baseVal,
      candidateValue: candVal,
      baselineMedian: baseStat.median,
      candidateMedian: candStat.median,
      baselineN: baseStat.n,
      candidateN: candStat.n,
      verdict: 'INCONCLUSIVE',
      reason: `Missing ${comparedStat} statistic (cannot degrade silently to median).`,
    };
  }

  // Clamp negative baseline GC dips to 0 for peak memory growth delta so healthy GC drops do not trigger false failures
  const effectiveBase = compareMode === 'peak' ? Math.max(0, baseVal) : baseVal;
  const deltaAbs = round(candVal - effectiveBase);
  const deltaPct =
    Math.abs(effectiveBase) > 1e-9 ? round(((candVal - effectiveBase) / Math.abs(effectiveBase)) * 100, 2) : null;

  const baseFields = {
    metric: name,
    category: 'timing',
    compareMode,
    comparedStat,
    baselineValue: baseVal,
    candidateValue: candVal,
    baselineMedian: baseStat.median,
    candidateMedian: candStat.median,
    deltaAbs,
    deltaPct,
    baselineCvPct: baseCv,
    candidateCvPct: candCv,
    baselineN: baseStat.n,
    candidateN: candStat.n,
  };

  const minAbs = rule?.minAbsDeltaMs ?? 1.0;
  // Repeated-run CV% noise gate applies ONLY to repeated identical-trial timings (NOT frame distributions or monotonic leak curves)
  if (compareMode === 'repeated') {
    const baseNoiseFloor = (baseStat.stddev ?? 0) >= minAbs * 0.25 || (baseStat.iqr ?? 0) >= minAbs * 0.25;
    const candNoiseFloor = (candStat.stddev ?? 0) >= minAbs * 0.25 || (candStat.iqr ?? 0) >= minAbs * 0.25;
    const baseNoisy = baseCv > maxCvPct && baseNoiseFloor;
    const candNoisy = candCv > maxCvPct && candNoiseFloor;

    if (baseNoisy || candNoisy) {
      return {
        ...baseFields,
        verdict: 'INCONCLUSIVE',
        reason: `Excessive measurement noise (baseline CV=${baseCv}%, candidate CV=${candCv}%; ceiling=${maxCvPct}%). Re-run on an idle host.`,
      };
    }
  }

  const hardBudget = rule?.hardBudgetMs ?? null;
  if (hardBudget !== null && candVal > hardBudget) {
    return {
      ...baseFields,
      verdict: 'FAIL',
      reason: `Candidate ${comparedStat} ${candVal} exceeded hard budget ${hardBudget}.`,
    };
  }

  const maxPct = rule?.maxRegressionPct ?? 20;
  const exceedsPct = deltaPct !== null ? deltaPct > maxPct : deltaAbs > minAbs;
  const exceedsAbs = deltaAbs > minAbs;
  const iqrFloor =
    compareMode === 'repeated' && baseStat.iqr !== null ? effectiveBase + 2 * baseStat.iqr : effectiveBase;
  const beyondIqrBand = candVal > iqrFloor;

  if (exceedsPct && exceedsAbs && beyondIqrBand) {
    return {
      ...baseFields,
      verdict: 'FAIL',
      reason: `Statistically valid timing regression (${comparedStat}): +${deltaPct ?? 'inf'}% (+${deltaAbs}) exceeds threshold (+${maxPct}% & +${minAbs}).`,
    };
  }

  return {
    ...baseFields,
    verdict: 'PASS',
    reason: deltaAbs <= 0 ? `Improved or steady (${deltaPct ?? 0}%).` : `Within regression budget (+${deltaPct ?? 0}%, +${deltaAbs}).`,
  };
}

/**
 * Compares baseline and candidate benchmark bundles, separating deterministic structural
 * regressions from noisy timing regressions.
 */
export function compareBenchmarks({ baseline, candidate, policy: customPolicy = {} }) {
  const policy = mergePolicy(customPolicy);

  // Refuse debug-mode timing claims unconditionally
  if (candidate?.provenance?.buildMode === 'debug' && candidate?.timingMetrics && Object.keys(candidate.timingMetrics).length > 0) {
    return {
      verdict: 'UNVERIFIED',
      failureCode: 'DEBUG_MODE_REFUSED',
      reason: 'Refusing timing comparison from debug-mode measurements. Run in --profile or --release mode.',
      provenance: { compatible: false, mismatches: [] },
      checks: [],
    };
  }

  const provenance = checkProvenanceCompatibility(baseline, candidate);
  if (!provenance.compatible) {
    return {
      verdict: 'UNVERIFIED',
      failureCode: 'INCOMPARABLE_BASELINE',
      reason: provenance.reason,
      provenance,
      checks: [],
    };
  }

  const checks = [];

  // 1. Deterministic structural checks (0% noise)
  const bStruct = baseline?.structuralMetrics ?? {};
  const cStruct = candidate?.structuralMetrics ?? {};

  if (typeof cStruct.leakedObjects === 'number') {
    const ok = cStruct.leakedObjects <= policy.structuralRules.maxLeakedObjects;
    checks.push({
      metric: 'leakedObjects',
      category: 'structural',
      baselineValue: bStruct.leakedObjects ?? 0,
      candidateValue: cStruct.leakedObjects,
      deltaAbs: cStruct.leakedObjects - (bStruct.leakedObjects ?? 0),
      verdict: ok ? 'PASS' : 'FAIL',
      reason: ok
        ? 'Zero leaked tracked objects.'
        : `Deterministic leak regression: ${cStruct.leakedObjects} leaked object(s) detected (max allowed: ${policy.structuralRules.maxLeakedObjects}).`,
    });
  }

  if (typeof cStruct.rebuildCount === 'number' && typeof bStruct.rebuildCount === 'number') {
    const deltaAbs = cStruct.rebuildCount - bStruct.rebuildCount;
    const deltaPct =
      bStruct.rebuildCount > 0 ? round((deltaAbs / bStruct.rebuildCount) * 100, 2) : deltaAbs > 0 ? 100 : 0;
    const ok = deltaPct <= policy.structuralRules.maxRebuildRegressionPct;
    checks.push({
      metric: 'rebuildCount',
      category: 'structural',
      baselineValue: bStruct.rebuildCount,
      candidateValue: cStruct.rebuildCount,
      deltaAbs,
      deltaPct,
      verdict: ok ? 'PASS' : 'FAIL',
      reason: ok
        ? `Riverpod/widget rebuild count within budget (${bStruct.rebuildCount} -> ${cStruct.rebuildCount}).`
        : `Deterministic rebuild regression: ${bStruct.rebuildCount} -> ${cStruct.rebuildCount} (+${deltaPct}%, max +${policy.structuralRules.maxRebuildRegressionPct}%).`,
    });
  }

  if (typeof cStruct.unexpectedTableScans === 'number') {
    const ok = policy.structuralRules.allowUnexpectedTableScan || cStruct.unexpectedTableScans === 0;
    checks.push({
      metric: 'unexpectedTableScans',
      category: 'structural',
      baselineValue: bStruct.unexpectedTableScans ?? 0,
      candidateValue: cStruct.unexpectedTableScans,
      deltaAbs: cStruct.unexpectedTableScans - (bStruct.unexpectedTableScans ?? 0),
      verdict: ok ? 'PASS' : 'FAIL',
      reason: ok
        ? 'All checked SQLite queries use expected indexes.'
        : `Deterministic SQLite plan regression: ${cStruct.unexpectedTableScans} query(ies) fell back to SCAN TABLE.`,
    });
  }

  if (typeof cStruct.unexpectedSeqScans === 'number') {
    const ok = policy.structuralRules.allowUnexpectedSeqScan || cStruct.unexpectedSeqScans === 0;
    checks.push({
      metric: 'unexpectedSeqScans',
      category: 'structural',
      baselineValue: bStruct.unexpectedSeqScans ?? 0,
      candidateValue: cStruct.unexpectedSeqScans,
      deltaAbs: cStruct.unexpectedSeqScans - (bStruct.unexpectedSeqScans ?? 0),
      verdict: ok ? 'PASS' : 'FAIL',
      reason: ok
        ? 'All checked PostgreSQL queries use expected Index Scans.'
        : `Deterministic PostgreSQL plan regression: ${cStruct.unexpectedSeqScans} query(ies) fell back to Seq Scan.`,
    });
  }

  if (typeof cStruct.binarySizeBytes === 'number' && typeof bStruct.binarySizeBytes === 'number') {
    const deltaAbs = cStruct.binarySizeBytes - bStruct.binarySizeBytes;
    const deltaPct =
      bStruct.binarySizeBytes > 0 ? round((deltaAbs / bStruct.binarySizeBytes) * 100, 2) : 0;
    const ok =
      deltaPct <= policy.structuralRules.maxBinarySizeRegressionPct &&
      deltaAbs <= policy.structuralRules.maxBinarySizeAbsBytes;
    checks.push({
      metric: 'binarySizeBytes',
      category: 'structural',
      baselineValue: bStruct.binarySizeBytes,
      candidateValue: cStruct.binarySizeBytes,
      deltaAbs,
      deltaPct,
      verdict: ok ? 'PASS' : 'FAIL',
      reason: ok
        ? `Release binary size within budget (${deltaAbs >= 0 ? '+' : ''}${deltaAbs} B, ${deltaPct}%).`
        : `Deterministic binary size regression: +${deltaAbs} B (+${deltaPct}%) exceeds budget.`,
    });
  }

  // 2. Noise-aware timing checks
  const bTiming = baseline?.timingMetrics ?? {};
  const cTiming = candidate?.timingMetrics ?? {};
  const timingKeys = new Set([...Object.keys(bTiming), ...Object.keys(cTiming)]);
  for (const key of timingKeys) {
    const ruleKey =
      Object.keys(policy.timingRules)
        .sort((a, b) => b.length - a.length)
        .find((rk) => key.startsWith(rk)) ?? key;
    checks.push(
      evaluateTimingMetric({
        name: key,
        baseStat: bTiming[key],
        candStat: cTiming[key],
        rule: policy.timingRules[ruleKey],
        maxCvPct: policy.maxCvPct,
        minSamples: policy.minTimingSamples,
        minFrameSamples: policy.minFrameSamples,
      }),
    );
  }

  // Overall verdict precedence: FAIL > INCONCLUSIVE > UNVERIFIED > PASS
  let verdict = 'PASS';
  if (checks.length === 0) verdict = 'UNVERIFIED';
  else if (checks.some((c) => c.verdict === 'FAIL')) verdict = 'FAIL';
  else if (checks.some((c) => c.verdict === 'INCONCLUSIVE')) verdict = 'INCONCLUSIVE';
  else if (checks.some((c) => c.verdict === 'UNVERIFIED')) verdict = 'UNVERIFIED';

  return {
    verdict,
    failureCode: verdict === 'FAIL' ? 'PERF_REGRESSION' : verdict === 'INCONCLUSIVE' ? 'PERF_INCONCLUSIVE' : null,
    reason:
      verdict === 'PASS'
        ? 'All structural and timing performance checks passed within baseline/budget tolerances.'
        : checks
            .filter((c) => c.verdict !== 'PASS')
            .map((c) => `${c.metric} [${c.verdict}]: ${c.reason}`)
            .join('; '),
    provenance,
    policySummary: {
      maxCvPct: policy.maxCvPct,
      minTimingSamples: policy.minTimingSamples,
    },
    checks,
  };
}

export function renderPerfComparisonMarkdown(comparison) {
  const rows = (comparison.checks ?? [])
    .map((c) => {
      const base = c.baselineValue ?? c.baselineMedian ?? 'N/A';
      const cand = c.candidateValue ?? c.candidateMedian ?? 'N/A';
      const statLabel = c.category === 'structural' ? 'exact' : (c.comparedStat ?? 'median');
      const delta =
        c.deltaPct !== undefined && c.deltaPct !== null
          ? `${c.deltaAbs >= 0 ? '+' : ''}${c.deltaAbs} (${c.deltaPct >= 0 ? '+' : ''}${c.deltaPct}%)`
          : c.deltaAbs !== undefined && c.deltaAbs !== null
            ? `${c.deltaAbs >= 0 ? '+' : ''}${c.deltaAbs}`
            : 'N/A';
      const uncertainty =
        c.category === 'structural'
          ? '0% (deterministic)'
          : `stat=${statLabel}, CV ${c.baselineCvPct ?? '?'}% / ${c.candidateCvPct ?? '?'}% (n=${c.baselineN ?? '?'}/${c.candidateN ?? '?'})`;
      return `| \`${c.metric}\` | ${c.category} | ${base} | ${cand} | ${delta} | ${uncertainty} | **${c.verdict}** |`;
    })
    .join('\n');

  return [
    '## Performance Benchmark & Regression Summary',
    '',
    `- **Overall Verdict:** **${comparison.verdict}**${comparison.failureCode ? ` (\`${comparison.failureCode}\`)` : ''}`,
    `- **Summary:** ${comparison.reason}`,
    '',
    '| Metric / Check | Category | Baseline | Candidate | Delta | Uncertainty | Verdict |',
    '|---|---|---|---|---|---|---|',
    rows || '| N/A | N/A | N/A | N/A | N/A | N/A | **UNVERIFIED** |',
    '',
  ].join('\n');
}
