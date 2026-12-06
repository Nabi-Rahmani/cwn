/**
 * Zero-dependency statistical analyzer, plan/size parser, provenance validator,
 * and structural-vs-timing regression comparator.
 */

import type { PerfVerdict } from '../core/contracts.js';
import { isRecord, parseJsonText } from '../core/validators.js';

export interface TimingRule {
  readonly maxRegressionPct: number;
  readonly minAbsDeltaMs: number;
  readonly hardBudgetMs?: number;
  readonly compareMode: 'repeated' | 'percentile' | 'peak';
  readonly isFrameMetric?: boolean;
}

export interface StructuralRules {
  readonly maxLeakedObjects: number;
  readonly maxRebuildRegressionPct: number;
  readonly allowUnexpectedTableScan: boolean;
  readonly allowUnexpectedSeqScan: boolean;
  readonly maxBinarySizeRegressionPct: number;
  readonly maxBinarySizeAbsBytes: number;
}

export interface PerfPolicyConfig {
  readonly maxCvPct: number;
  readonly minTimingSamples: number;
  readonly minFrameSamples: number;
  readonly timingRules: Readonly<Record<string, TimingRule>>;
  readonly structuralRules: StructuralRules;
}

export interface CustomPerfPolicy {
  readonly maxCvPct?: number;
  readonly minTimingSamples?: number;
  readonly minFrameSamples?: number;
  readonly timingRules?: Readonly<Record<string, TimingRule>>;
  readonly structuralRules?: Partial<StructuralRules>;
}

export interface DescriptiveStats {
  readonly n: number;
  readonly min: number | null;
  readonly median: number | null;
  readonly mean: number | null;
  readonly stddev: number | null;
  readonly iqr: number | null;
  readonly cvPct: number | null;
  readonly p95: number | null;
  readonly p99: number | null;
  readonly max: number | null;
  readonly insufficientSamplesFor: readonly string[];
  readonly rawSamples: readonly (number | null)[];
}

export interface PostgresSeqScan {
  readonly relation: string | null;
  readonly actualRows: number | null;
  readonly filter: string | null;
}

export interface PostgresIndexScan {
  readonly type: string;
  readonly relation: string | null;
  readonly indexName: string | null;
  readonly actualRows: number | null;
}

export interface ParsedExplainAnalyze {
  readonly planningTimeMs: number | null;
  readonly executionTimeMs: number | null;
  readonly totalCost: number | null;
  readonly actualRows: number | null;
  readonly nodeTypes: readonly string[];
  readonly seqScans: readonly PostgresSeqScan[];
  readonly indexScans: readonly PostgresIndexScan[];
  readonly hasSeqScan: boolean;
  readonly hasIndexScan: boolean;
  readonly sharedHitBlocks: number;
  readonly sharedReadBlocks: number;
}

export interface ParsedSqliteExplain {
  readonly hasTableScan: boolean;
  readonly scannedTables: readonly string[];
  readonly indexScans: readonly string[];
  readonly rawLines: readonly string[];
}

export interface ParsedSizeAnalysis {
  readonly treemapBytes: number;
  readonly topPackages: readonly { readonly name: string; readonly bytes: number }[];
}

export interface PerfBundleProvenance {
  readonly timestampUtc?: string;
  readonly platform?: string;
  readonly deviceModel?: string;
  readonly deviceOs?: string;
  readonly os?: string;
  readonly hardware?: {
    readonly cpu?: string;
    readonly cores?: number;
    readonly memoryBytes?: number;
  };
  readonly flutterVersion?: string | null;
  readonly dartVersion?: string | null;
  readonly buildMode?: string;
  readonly workloadId?: string;
  readonly datasetSize?: number;
  readonly gitCommit?: string | null;
  readonly gitCommitFull?: string | null;
  readonly gitBranch?: string | null;
  readonly dirtyCount?: number | null;
  readonly environmentCaveat?: string | null;
}

export interface PerfBundleStructuralMetrics {
  readonly leakedObjects?: number;
  readonly rebuildCount?: number;
  readonly providerUpdates?: number;
  readonly undisposedProviders?: number;
  readonly unexpectedTableScans?: number;
  readonly unexpectedSeqScans?: number;
  readonly binarySizeBytes?: number;
  readonly treemapBytes?: number;
}

export interface PerfBenchmarkBundle {
  readonly provenance?: PerfBundleProvenance;
  readonly structuralMetrics?: PerfBundleStructuralMetrics;
  readonly timingMetrics?: Readonly<Record<string, DescriptiveStats>>;
}

export interface ProvenanceMismatch {
  readonly field: string;
  readonly baseline: string | number | null;
  readonly candidate: string | number | null;
}

export interface ProvenanceCompatibility {
  readonly compatible: boolean;
  readonly reason: string;
  readonly mismatches: readonly ProvenanceMismatch[];
}

export interface PerfCheckEvaluation {
  readonly metric: string;
  readonly category: 'structural' | 'timing';
  readonly verdict: PerfVerdict;
  readonly reason: string;
  readonly compareMode?: 'repeated' | 'percentile' | 'peak';
  readonly comparedStat?: 'median' | 'p95' | 'peak';
  readonly baselineValue?: number | null;
  readonly candidateValue?: number | null;
  readonly baselineMedian?: number | null;
  readonly candidateMedian?: number | null;
  readonly deltaAbs?: number | null;
  readonly deltaPct?: number | null;
  readonly baselineCvPct?: number;
  readonly candidateCvPct?: number;
  readonly baselineN?: number;
  readonly candidateN?: number;
}

export interface BenchmarkComparison {
  readonly verdict: PerfVerdict;
  readonly failureCode: string | null;
  readonly reason: string;
  readonly provenance: ProvenanceCompatibility;
  readonly policySummary?: {
    readonly maxCvPct: number;
    readonly minTimingSamples: number;
  };
  readonly checks: readonly PerfCheckEvaluation[];
}

export const DEFAULT_PERF_POLICY: PerfPolicyConfig = {
  maxCvPct: 15,
  minTimingSamples: 3,
  minFrameSamples: 60,
  timingRules: {
    coldStartupFrameworkInitMs: { maxRegressionPct: 20, minAbsDeltaMs: 30, compareMode: 'repeated' },
    coldStartupRasterizedMs: { maxRegressionPct: 15, minAbsDeltaMs: 50, compareMode: 'repeated' },
    coldStartupMs: { maxRegressionPct: 15, minAbsDeltaMs: 50, compareMode: 'repeated' },
    warmStartupRasterizedMs: { maxRegressionPct: 15, minAbsDeltaMs: 40, compareMode: 'repeated' },
    warmStartupMs: { maxRegressionPct: 15, minAbsDeltaMs: 30, compareMode: 'repeated' },
    frameBuildMs: {
      maxRegressionPct: 20,
      minAbsDeltaMs: 2.0,
      hardBudgetMs: 16.6,
      compareMode: 'percentile',
      isFrameMetric: true,
    },
    frameRasterMs: {
      maxRegressionPct: 20,
      minAbsDeltaMs: 2.0,
      hardBudgetMs: 16.6,
      compareMode: 'percentile',
      isFrameMetric: true,
    },
    frameBuildP95Ms: {
      maxRegressionPct: 20,
      minAbsDeltaMs: 2.0,
      hardBudgetMs: 16.6,
      compareMode: 'percentile',
      isFrameMetric: true,
    },
    frameRasterP95Ms: {
      maxRegressionPct: 20,
      minAbsDeltaMs: 2.0,
      hardBudgetMs: 16.6,
      compareMode: 'percentile',
      isFrameMetric: true,
    },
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

function round(value: number | null | undefined, digits = 3): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function percentileSorted(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const first = sorted[0];
  if (sorted.length === 1) return first ?? null;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const loVal = sorted[lo];
  const hiVal = sorted[hi];
  if (loVal === undefined || hiVal === undefined) return null;
  if (lo === hi) return loVal;
  const weight = idx - lo;
  return loVal * (1 - weight) + hiVal * weight;
}

export function computeStats(rawInput: unknown): DescriptiveStats {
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
  const min = sorted[0] ?? null;
  const max = sorted[n - 1] ?? null;
  const median = percentileSorted(sorted, 50);
  const mean = rawSamples.reduce((acc, v) => acc + v, 0) / n;

  const variance =
    n > 1 ? rawSamples.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1) : 0;
  const stddev = Math.sqrt(variance);
  const q1 = n >= 4 ? percentileSorted(sorted, 25) : null;
  const q3 = n >= 4 ? percentileSorted(sorted, 75) : null;
  const iqr = q1 !== null && q3 !== null ? q3 - q1 : null;
  const cvPct = n > 1 && Math.abs(mean) > 1e-9 ? (stddev / Math.abs(mean)) * 100 : n === 1 ? null : 0;

  const insufficientSamplesFor: string[] = [];
  if (n < 3) insufficientSamplesFor.push('regression_comparison');
  if (n < 4) insufficientSamplesFor.push('iqr');
  let p95: number | null = null;
  if (n >= 20) {
    p95 = percentileSorted(sorted, 95);
  } else {
    insufficientSamplesFor.push('p95 (requires n >= 20)');
  }
  let p99: number | null = null;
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

export function parseExplainAnalyzeJson(jsonInput: unknown): ParsedExplainAnalyze {
  const parsed = typeof jsonInput === 'string' ? parseJsonText(jsonInput, 'EXPLAIN ANALYZE JSON') : jsonInput;
  const top: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!isRecord(top) || !isRecord(top['Plan'])) {
    throw new Error('Invalid EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) payload: missing root Plan.');
  }
  const rootPlan = top['Plan'];

  const nodeTypes: string[] = [];
  const seqScans: PostgresSeqScan[] = [];
  const indexScans: PostgresIndexScan[] = [];
  let sharedHitBlocks = 0;
  let sharedReadBlocks = 0;

  function walk(node: unknown): void {
    if (!isRecord(node)) return;
    const type = typeof node['Node Type'] === 'string' ? node['Node Type'] : '';
    if (type) nodeTypes.push(type);
    const relation = typeof node['Relation Name'] === 'string' ? node['Relation Name'] : null;
    const actualRows = typeof node['Actual Rows'] === 'number' ? node['Actual Rows'] : null;
    if (type === 'Seq Scan') {
      seqScans.push({
        relation,
        actualRows,
        filter: typeof node['Filter'] === 'string' ? node['Filter'] : null,
      });
    } else if (type.includes('Index') && type.includes('Scan')) {
      indexScans.push({
        type,
        relation,
        indexName: typeof node['Index Name'] === 'string' ? node['Index Name'] : null,
        actualRows,
      });
    }
    if (typeof node['Shared Hit Blocks'] === 'number') sharedHitBlocks += node['Shared Hit Blocks'];
    if (typeof node['Shared Read Blocks'] === 'number') sharedReadBlocks += node['Shared Read Blocks'];
    const children = node['Plans'];
    if (Array.isArray(children)) {
      for (const child of children) walk(child);
    }
  }

  walk(rootPlan);

  return {
    planningTimeMs: round(Number(top['Planning Time'] ?? 0)),
    executionTimeMs: round(Number(top['Execution Time'] ?? 0)),
    totalCost: round(Number(rootPlan['Total Cost'] ?? 0)),
    actualRows: typeof rootPlan['Actual Rows'] === 'number' ? rootPlan['Actual Rows'] : null,
    nodeTypes,
    seqScans,
    indexScans,
    hasSeqScan: seqScans.length > 0,
    hasIndexScan: indexScans.length > 0,
    sharedHitBlocks,
    sharedReadBlocks,
  };
}

export function parseSqliteExplainPlan(rawLines: unknown): ParsedSqliteExplain {
  const lines = Array.isArray(rawLines)
    ? rawLines.map((l) => String(l).trim()).filter(Boolean)
    : String(rawLines ?? '')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);

  const scannedTables: string[] = [];
  const indexScans: string[] = [];

  for (const line of lines) {
    const upper = line.toUpperCase();
    const usesIndex =
      upper.includes('USING INDEX') ||
      upper.includes('USING COVERING INDEX') ||
      upper.includes('USING INTEGER PRIMARY KEY');
    if (upper.includes('SCAN ') && !usesIndex) {
      const m = line.match(/SCAN\s+(?:TABLE\s+)?([A-Za-z0-9_]+)/i);
      scannedTables.push(m?.[1] ?? line);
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

export function parseFlutterAnalyzeSize(jsonInput: unknown): ParsedSizeAnalysis {
  const root = typeof jsonInput === 'string' ? parseJsonText(jsonInput, 'Flutter analyze-size JSON') : jsonInput;
  const packageTotals = new Map<string, number>();

  function walk(node: unknown, insidePackage: boolean): number {
    if (!isRecord(node)) return 0;
    const children = Array.isArray(node['children']) ? node['children'] : [];
    const nodeName = typeof node['n'] === 'string' ? node['n'] : null;
    const ownPkg =
      !insidePackage && nodeName !== null && nodeName.startsWith('package:')
        ? (nodeName.split('/')[0] ?? null)
        : null;
    const nextInsidePkg = insidePackage || ownPkg !== null;

    const nodeValue = typeof node['value'] === 'number' ? node['value'] : null;
    let size = 0;
    if (children.length > 0) {
      let childSum = 0;
      for (const child of children) {
        childSum += walk(child, nextInsidePkg);
      }
      size = nodeValue !== null && nodeValue >= childSum ? nodeValue : childSum;
    } else {
      size = nodeValue ?? 0;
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

export function checkProvenanceCompatibility(
  baseline: PerfBenchmarkBundle | null | undefined,
  candidate: PerfBenchmarkBundle | null | undefined,
): ProvenanceCompatibility {
  const mismatches: ProvenanceMismatch[] = [];
  const bProv = baseline?.provenance;
  const cProv = candidate?.provenance;

  const fields: readonly (readonly [string, string | number | null | undefined, string | number | null | undefined])[] =
    [
      ['platform', bProv?.platform, cProv?.platform],
      ['buildMode', bProv?.buildMode, cProv?.buildMode],
      ['deviceModel', bProv?.deviceModel, cProv?.deviceModel],
      ['deviceOs', bProv?.deviceOs, cProv?.deviceOs],
      ['os', bProv?.os, cProv?.os],
      ['cpu', bProv?.hardware?.cpu, cProv?.hardware?.cpu],
      ['cores', bProv?.hardware?.cores, cProv?.hardware?.cores],
      ['memoryBytes', bProv?.hardware?.memoryBytes, cProv?.hardware?.memoryBytes],
      ['flutterVersion', bProv?.flutterVersion, cProv?.flutterVersion],
      ['dartVersion', bProv?.dartVersion, cProv?.dartVersion],
      ['workloadId', bProv?.workloadId, cProv?.workloadId],
      ['datasetSize', bProv?.datasetSize, cProv?.datasetSize],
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

function mergePolicy(customPolicy: CustomPerfPolicy = {}): PerfPolicyConfig {
  return {
    maxCvPct: customPolicy.maxCvPct ?? DEFAULT_PERF_POLICY.maxCvPct,
    minTimingSamples: customPolicy.minTimingSamples ?? DEFAULT_PERF_POLICY.minTimingSamples,
    minFrameSamples: customPolicy.minFrameSamples ?? DEFAULT_PERF_POLICY.minFrameSamples,
    timingRules: {
      ...DEFAULT_PERF_POLICY.timingRules,
      ...(customPolicy.timingRules ?? {}),
    },
    structuralRules: {
      maxLeakedObjects:
        customPolicy.structuralRules?.maxLeakedObjects ?? DEFAULT_PERF_POLICY.structuralRules.maxLeakedObjects,
      maxRebuildRegressionPct:
        customPolicy.structuralRules?.maxRebuildRegressionPct ??
        DEFAULT_PERF_POLICY.structuralRules.maxRebuildRegressionPct,
      allowUnexpectedTableScan:
        customPolicy.structuralRules?.allowUnexpectedTableScan ??
        DEFAULT_PERF_POLICY.structuralRules.allowUnexpectedTableScan,
      allowUnexpectedSeqScan:
        customPolicy.structuralRules?.allowUnexpectedSeqScan ??
        DEFAULT_PERF_POLICY.structuralRules.allowUnexpectedSeqScan,
      maxBinarySizeRegressionPct:
        customPolicy.structuralRules?.maxBinarySizeRegressionPct ??
        DEFAULT_PERF_POLICY.structuralRules.maxBinarySizeRegressionPct,
      maxBinarySizeAbsBytes:
        customPolicy.structuralRules?.maxBinarySizeAbsBytes ??
        DEFAULT_PERF_POLICY.structuralRules.maxBinarySizeAbsBytes,
    },
  };
}

function evaluateTimingMetric({
  name,
  baseStat,
  candStat,
  rule,
  maxCvPct,
  minSamples,
  minFrameSamples,
}: {
  readonly name: string;
  readonly baseStat: DescriptiveStats | undefined;
  readonly candStat: DescriptiveStats | undefined;
  readonly rule: TimingRule | undefined;
  readonly maxCvPct: number;
  readonly minSamples: number;
  readonly minFrameSamples: number;
}): PerfCheckEvaluation {
  if (!baseStat || !candStat) {
    return {
      metric: name,
      category: 'timing',
      verdict: 'UNVERIFIED',
      reason: 'Missing baseline or candidate timing statistics.',
    };
  }
  const compareMode = rule?.compareMode ?? 'repeated';
  const comparedStat: 'median' | 'p95' | 'peak' =
    compareMode === 'percentile' ? 'p95' : compareMode === 'peak' ? 'peak' : 'median';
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

  const effectiveBase = compareMode === 'peak' ? Math.max(0, baseVal) : baseVal;
  const deltaAbs = round(candVal - effectiveBase) ?? 0;
  const deltaPct =
    Math.abs(effectiveBase) > 1e-9 ? round(((candVal - effectiveBase) / Math.abs(effectiveBase)) * 100, 2) : null;

  const baseFields = {
    metric: name,
    category: 'timing' as const,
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
    reason:
      deltaAbs <= 0
        ? `Improved or steady (${deltaPct ?? 0}%).`
        : `Within regression budget (+${deltaPct ?? 0}%, +${deltaAbs}).`,
  };
}

export function compareBenchmarks({
  baseline,
  candidate,
  policy: customPolicy = {},
}: {
  readonly baseline: PerfBenchmarkBundle;
  readonly candidate: PerfBenchmarkBundle;
  readonly policy?: CustomPerfPolicy;
}): BenchmarkComparison {
  const policy = mergePolicy(customPolicy);

  if (
    candidate.provenance?.buildMode === 'debug' &&
    candidate.timingMetrics &&
    Object.keys(candidate.timingMetrics).length > 0
  ) {
    return {
      verdict: 'UNVERIFIED',
      failureCode: 'DEBUG_MODE_REFUSED',
      reason: 'Refusing timing comparison from debug-mode measurements. Run in --profile or --release mode.',
      provenance: { compatible: false, reason: 'debug_mode_refused', mismatches: [] },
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

  const checks: PerfCheckEvaluation[] = [];

  const bStruct = baseline.structuralMetrics ?? {};
  const cStruct = candidate.structuralMetrics ?? {};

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
      bStruct.rebuildCount > 0 ? (round((deltaAbs / bStruct.rebuildCount) * 100, 2) ?? 0) : deltaAbs > 0 ? 100 : 0;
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
      bStruct.binarySizeBytes > 0 ? (round((deltaAbs / bStruct.binarySizeBytes) * 100, 2) ?? 0) : 0;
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

  const bTiming = baseline.timingMetrics ?? {};
  const cTiming = candidate.timingMetrics ?? {};
  const timingKeys = new Set([...Object.keys(bTiming), ...Object.keys(cTiming)]);
  for (const key of timingKeys) {
    const ruleKey =
      Object.keys(policy.timingRules)
        .sort((a, b) => b.length - a.length)
        .find((rk) => key.startsWith(rk)) ?? key;
    checks.push(
      evaluateTimingMetric({
        name: key,
        baseStat: Object.hasOwn(bTiming, key) ? bTiming[key] : undefined,
        candStat: Object.hasOwn(cTiming, key) ? cTiming[key] : undefined,
        rule: Object.hasOwn(policy.timingRules, ruleKey) ? policy.timingRules[ruleKey] : undefined,
        maxCvPct: policy.maxCvPct,
        minSamples: policy.minTimingSamples,
        minFrameSamples: policy.minFrameSamples,
      }),
    );
  }

  let verdict: PerfVerdict = 'PASS';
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

export function renderPerfComparisonMarkdown(comparison: BenchmarkComparison): string {
  const rows = (comparison.checks ?? [])
    .map((c) => {
      const base = c.baselineValue ?? c.baselineMedian ?? 'N/A';
      const cand = c.candidateValue ?? c.candidateMedian ?? 'N/A';
      const statLabel = c.category === 'structural' ? 'exact' : (c.comparedStat ?? 'median');
      const deltaAbsNum = c.deltaAbs ?? null;
      const delta =
        c.deltaPct !== undefined && c.deltaPct !== null && deltaAbsNum !== null
          ? `${deltaAbsNum >= 0 ? '+' : ''}${deltaAbsNum} (${c.deltaPct >= 0 ? '+' : ''}${c.deltaPct}%)`
          : deltaAbsNum !== null
            ? `${deltaAbsNum >= 0 ? '+' : ''}${deltaAbsNum}`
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
