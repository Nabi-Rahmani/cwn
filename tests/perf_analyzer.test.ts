import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RuntimeSafetyError } from '../src/core/errors.js';
import {
  checkProvenanceCompatibility,
  compareBenchmarks,
  computeStats,
  parseExplainAnalyzeJson,
  parseFlutterAnalyzeSize,
  parseSqliteExplainPlan,
  renderPerfComparisonMarkdown,
} from '../src/perf/analyzer.js';
import type { PerfBundleProvenance } from '../src/perf/analyzer.js';
import {
  runPerfBenchmark,
  runPostgresSuite,
  validatePerfModeAndPlatform,
} from '../src/perf/runner.js';

function makeProvenance(overrides: Partial<PerfBundleProvenance> = {}): PerfBundleProvenance {
  return {
    platform: 'macos',
    buildMode: 'profile',
    deviceModel: 'macOS Desktop',
    os: 'darwin 27.2.1 (arm64)',
    hardware: { cpu: 'Apple M3 Pro', cores: 11, memoryBytes: 19327352832 },
    workloadId: 'startup-default',
    datasetSize: 10000,
    ...overrides,
  };
}

test('computeStats enforces honest percentile sample thresholds (p95 n>=20, p99 n>=100) and preserves raw samples', () => {
  const tiny = computeStats([100, 102]);
  assert.equal(tiny.n, 2);
  assert.equal(tiny.p95, null);
  assert.equal(tiny.p99, null);
  assert.equal(tiny.iqr, null);
  assert.ok(tiny.insufficientSamplesFor.includes('regression_comparison'));
  assert.ok(tiny.insufficientSamplesFor.some((m) => m.includes('p95')));

  const small = computeStats([100, 102, 104, 106, 108]);
  assert.equal(small.n, 5);
  assert.equal(small.median, 104);
  assert.equal(small.p95, null);
  assert.equal(small.p99, null);
  assert.deepEqual(small.rawSamples, [100, 102, 104, 106, 108]);

  const twenty = computeStats(Array.from({ length: 20 }, (_, i) => i + 1));
  assert.equal(twenty.n, 20);
  assert.notEqual(twenty.p95, null);
  assert.equal(twenty.p99, null);

  const hundred = computeStats(Array.from({ length: 100 }, (_, i) => i + 1));
  assert.equal(hundred.n, 100);
  assert.notEqual(hundred.p95, null);
  assert.notEqual(hundred.p99, null);
  assert.equal(hundred.insufficientSamplesFor.length, 0);
});

test('validatePerfModeAndPlatform refuses debug mode and fails closed on iOS Simulator timing suites', () => {
  assert.throws(
    () => validatePerfModeAndPlatform({ suite: 'startup', platform: 'macos', buildMode: 'debug' }),
    (err: unknown) => err instanceof RuntimeSafetyError && err.code === 'DEBUG_MODE_REFUSED',
  );
  assert.throws(
    () => validatePerfModeAndPlatform({ suite: 'ui-profile', platform: 'android-emulator', buildMode: 'debug' }),
    (err: unknown) => err instanceof RuntimeSafetyError && err.code === 'DEBUG_MODE_REFUSED',
  );

  const iosTiming = validatePerfModeAndPlatform({
    suite: 'startup',
    platform: 'ios-simulator',
    buildMode: 'profile',
  });
  assert.equal(iosTiming.supported, false);
  assert.equal(iosTiming.code, 'UNSUPPORTED_PROFILE_TARGET');

  // Deterministic suites remain supported on iOS Simulator
  const iosSize = validatePerfModeAndPlatform({
    suite: 'size',
    platform: 'ios-simulator',
    buildMode: 'release',
  });
  assert.equal(iosSize.supported, true);

  assert.equal(
    validatePerfModeAndPlatform({ suite: 'startup', platform: 'macos', buildMode: 'profile' }).supported,
    true,
  );
  assert.equal(
    validatePerfModeAndPlatform({ suite: 'ui-profile', platform: 'android-emulator', buildMode: 'profile' }).supported,
    true,
  );
});

test('checkProvenanceCompatibility and compareBenchmarks reject mismatched hardware, OS, mode, or workload as UNVERIFIED', () => {
  const base = {
    provenance: makeProvenance(),
    timingMetrics: { coldStartupMs: computeStats([400, 405, 410, 415, 420]) },
  };
  const mismatchedHardware = {
    provenance: makeProvenance({ hardware: { cpu: 'Intel Core i9', cores: 8, memoryBytes: 17179869184 } }),
    timingMetrics: { coldStartupMs: computeStats([400, 405, 410, 415, 420]) },
  };

  const prov = checkProvenanceCompatibility(base, mismatchedHardware);
  assert.equal(prov.compatible, false);
  assert.ok(prov.mismatches.some((m) => m.field === 'cpu'));

  const cmp = compareBenchmarks({ baseline: base, candidate: mismatchedHardware });
  assert.equal(cmp.verdict, 'UNVERIFIED');
  assert.equal(cmp.failureCode, 'INCOMPARABLE_BASELINE');

  // Debug candidate timing claims are unconditionally refused
  const debugCand = {
    provenance: makeProvenance({ buildMode: 'debug' }),
    timingMetrics: { coldStartupMs: computeStats([400, 405, 410, 415, 420]) },
  };
  const debugCmp = compareBenchmarks({ baseline: base, candidate: debugCand });
  assert.equal(debugCmp.verdict, 'UNVERIFIED');
  assert.equal(debugCmp.failureCode, 'DEBUG_MODE_REFUSED');
});

test('compareBenchmarks separates noisy INCONCLUSIVE runs from real timing FAIL and clean PASS', () => {
  const baseline = {
    provenance: makeProvenance(),
    timingMetrics: {
      coldStartupMs: computeStats([400, 404, 408, 410, 412]),
    },
  };

  // Clean steady candidate -> PASS
  const steady = {
    provenance: makeProvenance(),
    timingMetrics: {
      coldStartupMs: computeStats([405, 409, 412, 415, 418]),
    },
  };
  const passCmp = compareBenchmarks({ baseline, candidate: steady });
  assert.equal(passCmp.verdict, 'PASS');

  // Statistically valid +300ms startup regression -> FAIL
  const regressed = {
    provenance: makeProvenance(),
    timingMetrics: {
      coldStartupMs: computeStats([705, 710, 715, 718, 722]),
    },
  };
  const failCmp = compareBenchmarks({ baseline, candidate: regressed });
  assert.equal(failCmp.verdict, 'FAIL');
  assert.equal(failCmp.failureCode, 'PERF_REGRESSION');
  assert.equal(failCmp.checks[0]?.verdict, 'FAIL');

  // High variance (CV > 15%) -> INCONCLUSIVE, never fake PASS/FAIL
  const noisy = {
    provenance: makeProvenance(),
    timingMetrics: {
      coldStartupMs: computeStats([300, 950, 320, 980, 400]),
    },
  };
  const noisyCmp = compareBenchmarks({ baseline, candidate: noisy });
  assert.equal(noisyCmp.verdict, 'INCONCLUSIVE');
  assert.equal(noisyCmp.failureCode, 'PERF_INCONCLUSIVE');

  // Single-sample (n < 3) -> INCONCLUSIVE
  const single = {
    provenance: makeProvenance(),
    timingMetrics: {
      coldStartupMs: computeStats([720]),
    },
  };
  const singleCmp = compareBenchmarks({ baseline, candidate: single });
  assert.equal(singleCmp.verdict, 'INCONCLUSIVE');
});

test('compareBenchmarks catches all deterministic structural regressions (leaks, rebuilds, table scans, seq scans, binary size) and supports custom budgets', () => {
  const baseline = {
    provenance: makeProvenance({ buildMode: 'release' }),
    structuralMetrics: {
      leakedObjects: 0,
      rebuildCount: 12,
      unexpectedTableScans: 0,
      unexpectedSeqScans: 0,
      binarySizeBytes: 20_000_000,
    },
  };
  const regressed = {
    provenance: makeProvenance({ buildMode: 'release' }),
    structuralMetrics: {
      leakedObjects: 2,
      rebuildCount: 48,
      unexpectedTableScans: 1,
      unexpectedSeqScans: 1,
      binarySizeBytes: 22_000_000,
    },
  };

  const cmp = compareBenchmarks({ baseline, candidate: regressed });
  assert.equal(cmp.verdict, 'FAIL');
  assert.equal(cmp.checks.length, 5);
  assert.ok(cmp.checks.every((c) => c.category === 'structural' && c.verdict === 'FAIL'));

  const md = renderPerfComparisonMarkdown(cmp);
  assert.ok(md.includes('## Performance Benchmark & Regression Summary'));
  assert.ok(md.includes('leakedObjects'));
  assert.ok(md.includes('0% (deterministic)'));

  // Custom project budget override for binary size
  const sizeOnlyBase = {
    provenance: makeProvenance({ buildMode: 'release' }),
    structuralMetrics: { binarySizeBytes: 20_000_000 },
  };
  const sizeOnlyCand = {
    provenance: makeProvenance({ buildMode: 'release' }),
    structuralMetrics: { binarySizeBytes: 21_500_000 },
  };
  const customPass = compareBenchmarks({
    baseline: sizeOnlyBase,
    candidate: sizeOnlyCand,
    policy: {
      structuralRules: {
        maxBinarySizeRegressionPct: 10,
        maxBinarySizeAbsBytes: 2 * 1024 * 1024,
      },
    },
  });
  assert.equal(customPass.verdict, 'PASS');
});

test('SQLite EXPLAIN QUERY PLAN, PostgreSQL EXPLAIN ANALYZE JSON, and Flutter --analyze-size parsers work accurately', () => {
  const sqliteIndexed = parseSqliteExplainPlan([
    'SEARCH products USING INDEX idx_products_category_price (category=? AND price>?)',
  ]);
  assert.equal(sqliteIndexed.hasTableScan, false);
  assert.equal(sqliteIndexed.indexScans.length, 1);

  const sqliteScan = parseSqliteExplainPlan(['SCAN products']);
  assert.equal(sqliteScan.hasTableScan, true);
  assert.deepEqual(sqliteScan.scannedTables, ['products']);

  const pgIndexed = parseExplainAnalyzeJson([
    {
      Plan: {
        'Node Type': 'Limit',
        'Total Cost': 12.4,
        'Actual Rows': 20,
        'Shared Hit Blocks': 4,
        'Shared Read Blocks': 0,
        Plans: [
          {
            'Node Type': 'Index Scan',
            'Relation Name': 'products',
            'Index Name': 'idx_products_cat_price',
            'Actual Rows': 20,
            'Shared Hit Blocks': 8,
            'Shared Read Blocks': 1,
          },
        ],
      },
      'Planning Time': 0.21,
      'Execution Time': 0.45,
    },
  ]);
  assert.equal(pgIndexed.hasIndexScan, true);
  assert.equal(pgIndexed.hasSeqScan, false);
  assert.equal(pgIndexed.executionTimeMs, 0.45);
  assert.equal(pgIndexed.sharedHitBlocks, 12);
  assert.equal(pgIndexed.sharedReadBlocks, 1);

  const pgSeq = parseExplainAnalyzeJson([
    {
      Plan: {
        'Node Type': 'Seq Scan',
        'Relation Name': 'products',
        Filter: "(category = 'beverages'::text)",
        'Actual Rows': 400,
        'Total Cost': 612.5,
      },
      'Planning Time': 0.15,
      'Execution Time': 14.8,
    },
  ]);
  assert.equal(pgSeq.hasSeqScan, true);
  assert.equal(pgSeq.seqScans[0]?.relation, 'products');

  const sizeInfo = parseFlutterAnalyzeSize({
    n: 'root',
    children: [
      { n: 'package:flutter/src/widgets.dart', value: 500000 },
      { n: 'package:drift/src/runtime.dart', value: 180000 },
      { n: 'dart:core', value: 120000 },
    ],
  });
  assert.equal(sizeInfo.treemapBytes, 800000);
  assert.equal(sizeInfo.topPackages[0]?.name, 'package:flutter');
  assert.equal(sizeInfo.topPackages[0]?.bytes, 500000);
});

test('runPostgresSuite refuses non-localhost hosts to protect production Supabase/customer databases', async () => {
  await assert.rejects(
    () =>
      runPostgresSuite({
        schemaPath: '/tmp/nonexistent.sql',
        queriesPath: '/tmp/nonexistent.json',
        pgHost: 'db.abcdefg.supabase.co',
        evidenceDir: '/tmp/cwn-pg-refuse-test',
        runId: 'test-refuse-prod',
      }),
    (err: unknown) => err instanceof RuntimeSafetyError && err.code === 'UNSAFE_PRODUCTION_URL',
  );
});

test('runPerfBenchmark compare suite writes JSON and Markdown summary files cleanly', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'cwn-perf-cmp-'));
  try {
    const basePath = path.join(tmp, 'base.json');
    const candPath = path.join(tmp, 'cand.json');
    const outPath = path.join(tmp, 'compare.json');

    await writeFile(
      basePath,
      JSON.stringify({
        provenance: makeProvenance(),
        timingMetrics: { coldStartupMs: computeStats([400, 405, 410, 412, 415]) },
      }),
    );
    await writeFile(
      candPath,
      JSON.stringify({
        provenance: makeProvenance(),
        timingMetrics: { coldStartupMs: computeStats([720, 725, 730, 735, 740]) },
      }),
    );

    const res = await runPerfBenchmark({
      suite: 'compare',
      baseline: basePath,
      candidate: candPath,
      out: outPath,
    });
    assert.equal(res.verdict, 'FAIL');
    assert.equal(res.failureCode, 'PERF_REGRESSION');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('compareBenchmarks evaluates frame distributions by p95 (not CV%) and monotonic memory leaks by peak budget', () => {
  // Natural frame distribution mixes idle 0.2ms frames and scroll 2.0ms frames (high CV%, low p95)
  const cleanFrames = Array.from({ length: 100 }, (_, i) => (i % 10 === 0 ? 2.0 : 0.2));
  const jankyFrames = Array.from({ length: 100 }, (_, i) => (i % 10 === 0 ? 22.5 : 0.2));

  const base = {
    provenance: makeProvenance({ workloadId: 'ui-scroll-10k' }),
    timingMetrics: {
      frameBuildMs: computeStats(cleanFrames),
      memoryHeapDeltaMb: computeStats([-2.0, -1.5, -1.0, -0.5, 0.0]),
    },
  };
  const steadyCand = {
    provenance: makeProvenance({ workloadId: 'ui-scroll-10k' }),
    timingMetrics: {
      frameBuildMs: computeStats(cleanFrames),
      memoryHeapDeltaMb: computeStats([0.5, 1.0, 1.2, 1.5, 1.8]),
    },
  };
  assert.equal(compareBenchmarks({ baseline: base, candidate: steadyCand }).verdict, 'PASS');

  // Monotonic linear leak (high CV% precisely because memory grows linearly) MUST FAIL hard 10 MB budget
  const leakCand = {
    provenance: makeProvenance({ workloadId: 'ui-scroll-10k' }),
    timingMetrics: {
      frameBuildMs: computeStats(jankyFrames),
      memoryHeapDeltaMb: computeStats([4.0, 8.0, 12.0, 16.0, 20.0]),
    },
  };
  const failCmp = compareBenchmarks({ baseline: base, candidate: leakCand });
  assert.equal(failCmp.verdict, 'FAIL');
  assert.equal(failCmp.checks.find((c) => c.metric === 'frameBuildMs')?.verdict, 'FAIL');
  assert.equal(failCmp.checks.find((c) => c.metric === 'memoryHeapDeltaMb')?.verdict, 'FAIL');
  // True median is preserved separately from comparedStat value (p95 / peak)
  const frameCheck = failCmp.checks.find((c) => c.metric === 'frameBuildMs');
  assert.ok(frameCheck);
  assert.equal(frameCheck.comparedStat, 'p95');
  assert.notEqual(frameCheck.candidateValue, frameCheck.candidateMedian);
  const memCheck = failCmp.checks.find((c) => c.metric === 'memoryHeapDeltaMb');
  assert.ok(memCheck);
  assert.equal(memCheck.comparedStat, 'peak');
  assert.equal(memCheck.candidateValue, 20);
  assert.equal(memCheck.candidateMedian, 12);
});

test('v1.3.0 audit regressions: treemap avoids container double-counting, minFrameSamples=60 enforced, SDK provenance locked, negative RSS baseline clamped', () => {
  // 1. Nested Flutter --analyze-size treemap where container nodes carry aggregate value + children
  const nestedTree = {
    n: 'app.app',
    value: 1000,
    children: [
      {
        n: 'package:flutter',
        value: 600,
        children: [
          { n: 'package:flutter/widgets.dart', value: 400 },
          { n: 'package:flutter/rendering.dart', value: 200 },
        ],
      },
      { n: 'package:drift', value: 300 },
    ],
  };
  const parsedSize = parseFlutterAnalyzeSize(nestedTree);
  assert.equal(parsedSize.treemapBytes, 1000);
  assert.equal(parsedSize.topPackages[0]?.name, 'package:flutter');
  assert.equal(parsedSize.topPackages[0]?.bytes, 600);
  assert.equal(parsedSize.topPackages[1]?.name, 'package:drift');
  assert.equal(parsedSize.topPackages[1]?.bytes, 300);

  // 2. Frame metrics with < 60 frames MUST return INCONCLUSIVE (never silently degrade p95 -> median)
  const shortFramesBase = {
    provenance: makeProvenance({ workloadId: 'ui-scroll-10k' }),
    timingMetrics: { frameBuildMs: computeStats(Array.from({ length: 15 }, () => 1.0)) },
  };
  const shortFramesCand = {
    provenance: makeProvenance({ workloadId: 'ui-scroll-10k' }),
    timingMetrics: { frameBuildMs: computeStats(Array.from({ length: 15 }, () => 1.2)) },
  };
  const shortCmp = compareBenchmarks({ baseline: shortFramesBase, candidate: shortFramesCand });
  assert.equal(shortCmp.verdict, 'INCONCLUSIVE');
  assert.ok(shortCmp.checks[0]?.reason.includes('requires n >= 60'));

  // 3. SDK / deviceOs / cores / RAM provenance drift MUST fail closed as INCOMPARABLE_BASELINE
  const sdkBase = {
    provenance: makeProvenance({ flutterVersion: 'Flutter 3.47.5', deviceOs: 'Android 17 (API 37)' }),
    timingMetrics: { coldStartupMs: computeStats([400, 405, 410]) },
  };
  const sdkCand = {
    provenance: makeProvenance({ flutterVersion: 'Flutter 3.48.0', deviceOs: 'Android 17 (API 37)' }),
    timingMetrics: { coldStartupMs: computeStats([400, 405, 410]) },
  };
  const sdkCmp = compareBenchmarks({ baseline: sdkBase, candidate: sdkCand });
  assert.equal(sdkCmp.verdict, 'UNVERIFIED');
  assert.equal(sdkCmp.failureCode, 'INCOMPARABLE_BASELINE');

  // 4. Negative baseline RSS GC dip (-3 MB) clamped to 0 does not false-fail candidate peak 4 MB (< 5 MB minAbs & < 10 MB budget)
  const negMemBase = {
    provenance: makeProvenance({ workloadId: 'ui-scroll-10k' }),
    timingMetrics: { memoryHeapDeltaMb: computeStats([-9, -7, -5, -4, -3]) },
  };
  const okMemCand = {
    provenance: makeProvenance({ workloadId: 'ui-scroll-10k' }),
    timingMetrics: { memoryHeapDeltaMb: computeStats([1, 2, 2.5, 3, 4]) },
  };
  assert.equal(compareBenchmarks({ baseline: negMemBase, candidate: okMemCand }).verdict, 'PASS');
});
