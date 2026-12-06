#!/usr/bin/env node
/**
 * tool/lib/perf-runner.mjs
 * Thin, zero-dependency performance benchmarking orchestrator for CodeWithNabi v1.3.0.
 * Reuses runtime-platforms.mjs and runtime-runner.mjs for safety preflight, target locking,
 * readiness validation, and Darwin caffeinate lifecycle.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareBenchmarks,
  computeStats,
  parseExplainAnalyzeJson,
  parseFlutterAnalyzeSize,
  parseSqliteExplainPlan,
  renderPerfComparisonMarkdown,
} from './perf-analyzer.mjs';
import {
  checkTargetReadiness,
  classifyFailure,
  resolveTargetPlatform,
  runQuickExec,
  safeFirstLine,
  startDarwinCaffeinate,
  stopDarwinCaffeinate,
} from './runtime-platforms.mjs';
import {
  RuntimeSafetyError,
  acquireTargetLock,
  releaseOwnedLock,
  validateSafetyPreflight,
} from './runtime-runner.mjs';

const DEFAULT_PG_IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.075';

function collectHostHardware() {
  const cpuBrand =
    os.platform() === 'darwin'
      ? safeFirstLine('sysctl', ['-n', 'machdep.cpu.brand_string']) ?? os.cpus()?.[0]?.model ?? 'unknown'
      : os.cpus()?.[0]?.model ?? 'unknown';
  return {
    cpu: cpuBrand,
    cores: os.cpus()?.length ?? 0,
    memoryBytes: os.totalmem(),
  };
}

function collectProvenance({
  appDir,
  platform,
  deviceModel,
  deviceOs,
  buildMode,
  workloadId,
  datasetSize,
}) {
  const gitCommit = appDir ? safeFirstLine('git', ['rev-parse', '--short', 'HEAD'], appDir) : null;
  const gitCommitFull = appDir ? safeFirstLine('git', ['rev-parse', 'HEAD'], appDir) : null;
  const gitBranch = appDir ? safeFirstLine('git', ['rev-parse', '--abbrev-ref', 'HEAD'], appDir) : null;
  let dirtyCount = null;
  if (appDir) {
    try {
      const out = execFileSync('git', ['status', '--porcelain'], {
        cwd: appDir,
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf8',
      }).trim();
      dirtyCount = out ? out.split('\n').length : 0;
    } catch {
      dirtyCount = null;
    }
  }

  let environmentCaveat = null;
  if (platform === 'android-emulator') {
    environmentCaveat =
      'emulator_profile_relative_only: Android emulator timings are valid for same-AVD regression comparisons ONLY and do NOT represent physical customer phone performance.';
  } else if (platform === 'ios-simulator') {
    environmentCaveat =
      'ios_simulator_debug_only: Flutter iOS Simulator supports debug mode only; timing metrics are UNVERIFIED.';
  } else if (platform === 'macos') {
    environmentCaveat = 'desktop_host_profile: macOS Desktop profile timings do not extrapolate to mobile devices.';
  }

  return {
    timestampUtc: new Date().toISOString(),
    platform,
    deviceModel: deviceModel ?? platform,
    deviceOs: deviceOs ?? `${os.platform()} ${os.release()}`,
    os: `${os.platform()} ${os.release()} (${os.arch()})`,
    hardware: collectHostHardware(),
    flutterVersion: safeFirstLine('flutter', ['--version']),
    dartVersion: safeFirstLine('dart', ['--version']),
    buildMode,
    workloadId: workloadId ?? 'default',
    datasetSize: Number(datasetSize ?? 0),
    gitCommit,
    gitCommitFull,
    gitBranch,
    dirtyCount,
    environmentCaveat,
  };
}

async function dirSizeBytes(targetPath) {
  const st = await stat(targetPath);
  if (st.isFile()) return st.size;
  if (!st.isDirectory()) return 0;
  let total = 0;
  const entries = await readdir(targetPath, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(targetPath, e.name);
    if (e.isDirectory()) total += await dirSizeBytes(full);
    else if (e.isFile()) total += (await stat(full)).size;
  }
  return total;
}

/**
 * Validates that timing suites never run in debug mode or on debug-only simulators.
 */
export function validatePerfModeAndPlatform({ suite, platform, buildMode }) {
  const timingSuites = new Set(['startup', 'ui-profile']);
  if (!timingSuites.has(suite)) return { supported: true };

  if (buildMode === 'debug') {
    throw new RuntimeSafetyError(
      'DEBUG_MODE_REFUSED',
      `Refusing timing benchmark "${suite}" in debug mode. Use --mode profile or --mode release.`,
    );
  }
  if (platform === 'ios-simulator') {
    return {
      supported: false,
      code: 'UNSUPPORTED_PROFILE_TARGET',
      reason:
        'Flutter iOS Simulator only supports debug mode (supportsRuntimeMode == BuildMode.debug). Timing benchmarks are UNVERIFIED on iOS Simulator; use a physical iOS device for profile/release timing or run deterministic suites (leaks, size, sqlite, postgres).',
    };
  }
  if (platform === 'windows' && os.platform() !== 'win32') {
    return {
      supported: false,
      code: 'UNSUPPORTED_HOST_PLATFORM',
      reason: 'Windows Desktop performance benchmarks require a Windows host.',
    };
  }
  return { supported: true };
}

/**
 * Runs cold and warm startup measurements using a prebuilt --profile binary so build & install
 * overhead are completely excluded from application startup timings.
 */
async function runStartupSuite({
  appDir,
  platform,
  deviceId,
  deviceInfo,
  appId,
  runs,
  warmup,
  dartDefines,
  workloadId,
  datasetSize,
  evidenceDir,
}) {
  const perfDir = path.join(evidenceDir, 'startup');
  await mkdir(perfDir, { recursive: true });

  // 1. Prebuild --profile binary once upfront (excluded from startup metrics)
  const buildStart = Date.now();
  let binaryPath;
  const defineArgs = dartDefines.map((d) => `--dart-define=${d}`);
  if (platform === 'macos') {
    execFileSync('flutter', ['build', 'macos', '--profile', ...defineArgs], {
      cwd: appDir,
      stdio: 'pipe',
      timeout: 300000,
    });
    const productsDir = path.join(appDir, 'build', 'macos', 'Build', 'Products', 'Profile');
    const apps = (await readdir(productsDir)).filter((f) => f.endsWith('.app'));
    if (apps.length === 0) throw new Error(`No profile .app bundle found in ${productsDir}`);
    binaryPath = path.join(productsDir, apps[0]);
  } else if (platform === 'android-emulator') {
    execFileSync(
      'flutter',
      ['build', 'apk', '--profile', '--target-platform', 'android-arm64', ...defineArgs],
      { cwd: appDir, stdio: 'pipe', timeout: 300000 },
    );
    binaryPath = path.join(appDir, 'build', 'app', 'outputs', 'flutter-apk', 'app-profile.apk');
  } else {
    throw new RuntimeSafetyError('UNSUPPORTED_PROFILE_TARGET', `Startup suite unsupported on ${platform}`);
  }
  const buildSeconds = Number(((Date.now() - buildStart) / 1000).toFixed(2));

  // 2. Cold startup loop: 1+ discarded warm-up + N measured launches using prebuilt binary
  const coldFrameworkInitMs = [];
  const coldFirstFrameMs = [];
  const coldFirstRasterMs = [];
  const totalColdIters = warmup + runs;

  for (let i = 0; i < totalColdIters; i += 1) {
    const iterDir = path.join(perfDir, `cold_${i}`);
    await mkdir(iterDir, { recursive: true });
    if (platform === 'android-emulator' && appId) {
      try {
        runQuickExec('adb', ['-s', deviceId, 'shell', 'am', 'force-stop', appId], { timeout: 8000 });
      } catch {
        // Ignore if not running
      }
    }
    const res = spawnSync(
      'flutter',
      [
        'run',
        '--profile',
        '--trace-startup',
        '--no-dds',
        '--use-application-binary',
        binaryPath,
        '-d',
        deviceId,
      ],
      {
        cwd: appDir,
        env: { ...process.env, FLUTTER_TEST_OUTPUTS_DIR: iterDir },
        encoding: 'utf8',
        timeout: 120000,
      },
    );
    if (res.status !== 0) {
      throw new Error(`Startup trace iteration ${i} failed (exit ${res.status}): ${res.stderr || res.stdout}`);
    }
    const infoPath = path.join(iterDir, 'start_up_info.json');
    const info = JSON.parse(await readFile(infoPath, 'utf8'));
    if (i >= warmup) {
      if (typeof info.timeToFrameworkInitMicros === 'number') {
        coldFrameworkInitMs.push(info.timeToFrameworkInitMicros / 1000);
      }
      if (typeof info.timeToFirstFrameMicros === 'number') {
        coldFirstFrameMs.push(info.timeToFirstFrameMicros / 1000);
      }
      if (typeof info.timeToFirstFrameRasterizedMicros === 'number') {
        coldFirstRasterMs.push(info.timeToFirstFrameRasterizedMicros / 1000);
      }
    }
  }

  // 3. Warm startup loop (OS page-cache / activity warm relaunch, separate from cold)
  const warmFirstFrameMs = [];
  const warmFirstRasterMs = [];
  const totalWarmIters = runs;
  for (let i = 0; i < totalWarmIters; i += 1) {
    const iterDir = path.join(perfDir, `warm_${i}`);
    await mkdir(iterDir, { recursive: true });
    const res = spawnSync(
      'flutter',
      [
        'run',
        '--profile',
        '--trace-startup',
        '--no-dds',
        '--use-application-binary',
        binaryPath,
        '-d',
        deviceId,
      ],
      {
        cwd: appDir,
        env: { ...process.env, FLUTTER_TEST_OUTPUTS_DIR: iterDir },
        encoding: 'utf8',
        timeout: 120000,
      },
    );
    if (res.status !== 0) {
      throw new Error(`Warm startup trace iteration ${i} failed (exit ${res.status}): ${res.stderr || res.stdout}`);
    }
    const info = JSON.parse(await readFile(path.join(iterDir, 'start_up_info.json'), 'utf8'));
    if (typeof info.timeToFirstFrameMicros === 'number') {
      warmFirstFrameMs.push(info.timeToFirstFrameMicros / 1000);
    }
    if (typeof info.timeToFirstFrameRasterizedMicros === 'number') {
      warmFirstRasterMs.push(info.timeToFirstFrameRasterizedMicros / 1000);
    }
  }

  return {
    verdict: 'PASS',
    suite: 'startup',
    provenance: collectProvenance({
      appDir,
      platform,
      deviceModel: deviceInfo.model,
      deviceOs: deviceInfo.osVersion,
      buildMode: 'profile',
      workloadId,
      datasetSize,
    }),
    overhead: {
      buildSeconds,
      warmupIterationsDiscarded: warmup,
      measuredColdRuns: runs,
      measuredWarmRuns: totalWarmIters,
      note: 'Profile binary was compiled once upfront; build/install time is strictly excluded from startup latencies.',
    },
    structuralMetrics: {},
    timingMetrics: {
      coldStartupFrameworkInitMs: computeStats(coldFrameworkInitMs),
      coldStartupMs: computeStats(coldFirstFrameMs),
      coldStartupRasterizedMs: computeStats(coldFirstRasterMs),
      warmStartupMs: computeStats(warmFirstFrameMs),
      warmStartupRasterizedMs: computeStats(warmFirstRasterMs),
    },
  };
}

/**
 * Runs profile-mode `flutter drive --profile` for UI/raster frame timings, scrolling,
 * CPU profiling spans, post-GC memory/RSS growth, and Riverpod rebuild instrumentation.
 */
async function runUiProfileSuite({
  appDir,
  platform,
  deviceId,
  deviceInfo,
  driverScript,
  testPath,
  dartDefines,
  workloadId,
  datasetSize,
  evidenceDir,
  runId,
  capturePerfettoFile = false,
}) {
  const perfDir = path.join(evidenceDir, 'ui-profile');
  await mkdir(perfDir, { recursive: true });
  const traceFile = path.join(perfDir, 'perfetto_trace.binpb');
  const dataDir = path.join(await realpath(os.tmpdir()), 'cwn-perf', runId, 'data');
  await mkdir(dataDir, { recursive: true });
  await writeFile(
    path.join(dataDir, '.cwn-disposable-runtime'),
    JSON.stringify({ runId, disposable: true, system: 'codewithnabi-engineering-system' }, null, 2),
  );

  const isolationDefines =
    platform === 'android-emulator'
      ? ['--dart-define=CWN_ISOLATION_MODE=app_sandbox']
      : [`--dart-define=CWN_DATA_DIR=${dataDir}`];

  try {
    const args = [
      'drive',
      '--profile',
      '--no-dds',
      '--enable-dart-profiling',
      `--driver=${driverScript}`,
      `--target=${testPath}`,
      '-d',
      deviceId,
      ...(capturePerfettoFile ? [`--trace-to-file=${traceFile}`] : []),
      `--dart-define=CWN_RUN_ID=${runId}`,
      ...isolationDefines,
      `--dart-define=CWN_VIRTUAL_HARDWARE=true`,
      `--dart-define=CWN_PERF_INSTRUMENT=true`,
      ...dartDefines.map((d) => `--dart-define=${d}`),
    ];

    const started = Date.now();
    const res = spawnSync('flutter', args, {
      cwd: appDir,
      env: { ...process.env, FLUTTER_TEST_OUTPUTS_DIR: perfDir },
      encoding: 'utf8',
      timeout: 300000,
    });
    const wallSeconds = Number(((Date.now() - started) / 1000).toFixed(2));
    await writeFile(path.join(perfDir, 'drive.stdout.log'), res.stdout ?? '');
    await writeFile(path.join(perfDir, 'drive.stderr.log'), res.stderr ?? '');

    if (res.status !== 0) {
      return {
        verdict: 'FAIL',
        failureCode: 'UI_PROFILE_RUN_FAILED',
        failureCategory: 'application',
        failureDetail: `flutter drive --profile exited with status ${res.status}. See ${path.join(perfDir, 'drive.stderr.log')}`,
        suite: 'ui-profile',
        provenance: collectProvenance({
          appDir,
          platform,
          deviceModel: deviceInfo.model,
          deviceOs: deviceInfo.osVersion,
          buildMode: 'profile',
          workloadId,
          datasetSize,
        }),
        structuralMetrics: {},
        timingMetrics: {},
      };
    }

    const respPath = path.join(perfDir, 'integration_response_data.json');
    const resp = JSON.parse(await readFile(respPath, 'utf8'));
    const perfPayload = resp.perf_metrics ?? resp;
    const scrollSummary = resp.scroll_summary ?? {};

    const frameBuildStats = computeStats(perfPayload.frameBuildMs ?? []);
    const frameRasterStats = computeStats(perfPayload.frameRasterMs ?? []);
    const totalFrames = frameBuildStats.n;
    const jankyFrames = (perfPayload.frameBuildMs ?? []).filter((ms) => Number(ms) > 16.6).length;
    const jankPct = totalFrames > 0 ? Number(((jankyFrames / totalFrames) * 100).toFixed(2)) : null;

    const timingMetrics = {
      frameBuildMs: frameBuildStats,
      frameRasterMs: frameRasterStats,
      ...(Array.isArray(perfPayload.cpuSpanMs) && perfPayload.cpuSpanMs.length > 0
        ? { cpuSpanMs: computeStats(perfPayload.cpuSpanMs) }
        : {}),
      ...(Array.isArray(perfPayload.memoryHeapDeltaMbSamples) && perfPayload.memoryHeapDeltaMbSamples.length > 0
        ? { memoryHeapDeltaMb: computeStats(perfPayload.memoryHeapDeltaMbSamples) }
        : {}),
      ...(Array.isArray(perfPayload.inAppQueryMs) && perfPayload.inAppQueryMs.length > 0
        ? { sqliteQueryMs: computeStats(perfPayload.inAppQueryMs) }
        : {}),
    };

    const structuralMetrics = {};
    if (typeof perfPayload.rebuildCount === 'number') structuralMetrics.rebuildCount = perfPayload.rebuildCount;
    if (typeof perfPayload.providerUpdates === 'number') structuralMetrics.providerUpdates = perfPayload.providerUpdates;
    if (typeof perfPayload.undisposedProviders === 'number') {
      structuralMetrics.undisposedProviders = perfPayload.undisposedProviders;
    }
    if (typeof perfPayload.unexpectedTableScans === 'number') {
      structuralMetrics.unexpectedTableScans = perfPayload.unexpectedTableScans;
    }

    let traceBytes = 0;
    try {
      traceBytes = (await stat(traceFile)).size;
    } catch {
      traceBytes = 0;
    }

    return {
      verdict: 'PASS',
      suite: 'ui-profile',
      provenance: collectProvenance({
        appDir,
        platform,
        deviceModel: deviceInfo.model,
        deviceOs: deviceInfo.osVersion,
        buildMode: 'profile',
        workloadId,
        datasetSize,
      }),
      overhead: { wallSeconds, traceFile: traceBytes > 0 ? traceFile : null, traceBytes },
      timelineSummary: scrollSummary,
      frameSummary: {
        totalFrames,
        jankyFrames,
        jankPct,
        averageBuildMs: scrollSummary.average_frame_build_time_millis ?? frameBuildStats.mean,
        p90BuildMs: scrollSummary['90th_percentile_frame_build_time_millis'] ?? null,
        p99BuildMs: scrollSummary['99th_percentile_frame_build_time_millis'] ?? frameBuildStats.p99,
        worstBuildMs: scrollSummary.worst_frame_build_time_millis ?? frameBuildStats.max,
        missedBuildBudgetCount: scrollSummary.missed_frame_build_budget_count ?? jankyFrames,
        averageRasterMs: scrollSummary.average_frame_rasterizer_time_millis ?? frameRasterStats.mean,
        missedRasterBudgetCount: scrollSummary.missed_frame_rasterizer_budget_count ?? null,
      },
      memorySummary: {
        rssBeforeBytes: perfPayload.rssBeforeBytes ?? null,
        rssAfterBytes: perfPayload.rssAfterBytes ?? null,
        rssDeltaMb:
          typeof perfPayload.rssDeltaBytes === 'number'
            ? Number((perfPayload.rssDeltaBytes / (1024 * 1024)).toFixed(3))
            : null,
        retainedBufferBytes: perfPayload.retainedBufferBytes ?? 0,
      },
      structuralMetrics,
      timingMetrics,
    };
  } finally {
    await rm(path.dirname(dataDir), { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Runs deterministic `leak_tracker_flutter_testing` and Riverpod rebuild assertions.
 */
async function runLeaksSuite({ appDir, testPath, dartDefines, workloadId, datasetSize, evidenceDir }) {
  const outDir = path.join(evidenceDir, 'leaks');
  await mkdir(outDir, { recursive: true });
  const metricsFile = path.join(outDir, 'leak_metrics.json');
  const args = [
    'test',
    testPath,
    '--reporter',
    'expanded',
    `--dart-define=CWN_PERF_OUT_FILE=${metricsFile}`,
    ...dartDefines.map((d) => `--dart-define=${d}`),
  ];

  const res = spawnSync('flutter', args, { cwd: appDir, encoding: 'utf8', timeout: 180000 });
  await writeFile(path.join(outDir, 'leaks.stdout.log'), res.stdout ?? '');
  await writeFile(path.join(outDir, 'leaks.stderr.log'), res.stderr ?? '');

  let parsed = {};
  try {
    parsed = JSON.parse(await readFile(metricsFile, 'utf8'));
  } catch {
    parsed = {};
  }

  const combinedOut = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  let reportedLeaks = 0;
  for (const m of combinedOut.matchAll(/(?:notDisposed|notGCed|gcedLate):\s*\n\s*total:\s*(\d+)/g)) {
    reportedLeaks += Number(m[1]);
  }
  const leakMatches = combinedOut.match(/notDisposed|notGCed|gcedLate/gi) ?? [];
  const parsedLeaks = typeof parsed.leakedObjects === 'number' ? parsed.leakedObjects : 0;
  const leakedObjects = Math.max(
    parsedLeaks,
    reportedLeaks > 0 ? reportedLeaks : res.status !== 0 && leakMatches.length > 0 ? 1 : 0,
  );

  return {
    verdict: res.status === 0 && leakedObjects === 0 ? 'PASS' : 'FAIL',
    failureCode: res.status === 0 && leakedObjects === 0 ? null : 'LEAK_OR_REBUILD_REGRESSION',
    failureCategory: res.status === 0 && leakedObjects === 0 ? null : 'application',
    suite: 'leaks',
    processExitCode: res.status,
    provenance: collectProvenance({
      appDir,
      platform: 'flutter-test-vm',
      deviceModel: 'flutter_tester',
      deviceOs: `${os.platform()} ${os.release()}`,
      buildMode: 'deterministic-structural',
      workloadId,
      datasetSize,
    }),
    structuralMetrics: {
      leakedObjects,
      ...(typeof parsed.rebuildCount === 'number' ? { rebuildCount: parsed.rebuildCount } : {}),
      ...(typeof parsed.providerUpdates === 'number' ? { providerUpdates: parsed.providerUpdates } : {}),
      ...(typeof parsed.undisposedProviders === 'number'
        ? { undisposedProviders: parsed.undisposedProviders }
        : {}),
    },
    timingMetrics: {},
  };
}

/**
 * Runs `flutter build <target> --release --analyze-size` for zero-noise binary size regression detection.
 */
async function runSizeSuite({ appDir, platform, dartDefines, workloadId, evidenceDir }) {
  const sizeDir = path.join(evidenceDir, 'size');
  await mkdir(sizeDir, { recursive: true });
  const defineArgs = dartDefines.map((d) => `--dart-define=${d}`);

  let buildArgs;
  let artifactPath;
  if (platform === 'macos') {
    buildArgs = ['build', 'macos', '--release', '--analyze-size', `--code-size-directory=${sizeDir}`, ...defineArgs];
    artifactPath = path.join(appDir, 'build', 'macos', 'Build', 'Products', 'Release');
  } else if (platform === 'android-emulator') {
    buildArgs = [
      'build',
      'apk',
      '--release',
      '--target-platform',
      'android-arm64',
      '--analyze-size',
      `--code-size-directory=${sizeDir}`,
      ...defineArgs,
    ];
    artifactPath = path.join(appDir, 'build', 'app', 'outputs', 'flutter-apk', 'app-release.apk');
  } else if (platform === 'ios-simulator') {
    buildArgs = [
      'build',
      'ios',
      '--release',
      '--no-codesign',
      '--analyze-size',
      `--code-size-directory=${sizeDir}`,
      ...defineArgs,
    ];
    artifactPath = path.join(appDir, 'build', 'ios', 'iphoneos', 'Runner.app');
  } else {
    return {
      verdict: 'UNVERIFIED',
      failureCode: 'UNSUPPORTED_SIZE_TARGET',
      suite: 'size',
      provenance: collectProvenance({
        appDir,
        platform,
        deviceModel: platform,
        buildMode: 'release',
        workloadId,
        datasetSize: 0,
      }),
      structuralMetrics: {},
      timingMetrics: {},
    };
  }

  const started = Date.now();
  const res = spawnSync('flutter', buildArgs, { cwd: appDir, encoding: 'utf8', timeout: 360000 });
  const buildSeconds = Number(((Date.now() - started) / 1000).toFixed(2));
  await writeFile(path.join(sizeDir, 'build.stdout.log'), res.stdout ?? '');
  await writeFile(path.join(sizeDir, 'build.stderr.log'), res.stderr ?? '');

  if (res.status !== 0) {
    return {
      verdict: 'FAIL',
      failureCode: 'BUILD_FAILED',
      failureCategory: 'infrastructure',
      failureDetail: `Size build failed (exit ${res.status}): ${res.stderr}`,
      suite: 'size',
      structuralMetrics: {},
      timingMetrics: {},
    };
  }

  let resolvedArtifact = artifactPath;
  if (platform === 'macos') {
    const apps = (await readdir(artifactPath)).filter((f) => f.endsWith('.app'));
    if (apps.length > 0) resolvedArtifact = path.join(artifactPath, apps[0]);
  }
  const binarySizeBytes = await dirSizeBytes(resolvedArtifact);

  let analysis = { treemapBytes: 0, topPackages: [] };
  let analysisPath = null;
  const summaryMatch = (res.stdout ?? '').match(/analysis can be found at:\s*(\S+\.json)/i);
  if (summaryMatch?.[1]) {
    analysisPath = summaryMatch[1];
  } else {
    const jsonFiles = (await readdir(sizeDir)).filter(
      (f) => f.endsWith('.json') && (f.includes('code-size-analysis') || f.startsWith('snapshot.')),
    );
    if (jsonFiles.length > 0) analysisPath = path.join(sizeDir, jsonFiles[0]);
  }
  if (analysisPath) {
    try {
      const rawAnalysis = await readFile(analysisPath, 'utf8');
      analysis = parseFlutterAnalyzeSize(rawAnalysis);
      await writeFile(path.join(sizeDir, 'code-size-analysis.json'), rawAnalysis);
    } catch {
      // Keep zero treemap fallback if unreadable
    }
  }

  return {
    verdict: 'PASS',
    suite: 'size',
    provenance: collectProvenance({
      appDir,
      platform,
      deviceModel: `${platform}-release-artifact`,
      buildMode: 'release',
      workloadId,
      datasetSize: 0,
    }),
    overhead: { buildSeconds },
    sizeAnalysis: {
      artifactPath: resolvedArtifact,
      binarySizeBytes,
      binarySizeMb: Number((binarySizeBytes / (1024 * 1024)).toFixed(3)),
      treemapBytes: analysis.treemapBytes,
      topPackages: analysis.topPackages,
    },
    structuralMetrics: {
      binarySizeBytes,
      treemapBytes: analysis.treemapBytes,
    },
    timingMetrics: {},
  };
}

/**
 * Runs an isolated AOT-compiled Dart SQLite/Drift benchmark inside disposable temp storage.
 */
async function runSqliteSuite({
  appDir,
  benchSource,
  runs,
  warmup,
  datasetSize,
  dartDefines,
  workloadId,
  evidenceDir,
  runId,
}) {
  const sqliteDir = path.join(evidenceDir, 'sqlite');
  await mkdir(sqliteDir, { recursive: true });
  const tmpRoot = path.join(await realpath(os.tmpdir()), 'cwn-perf', runId);
  const dataDir = path.join(tmpRoot, 'data');
  await mkdir(dataDir, { recursive: true });
  const bundleOutDir = path.join(tmpRoot, 'aot_bundle');
  const dbPath = path.join(dataDir, 'bench_catalog.sqlite');

  try {
    // Compile AOT once upfront so compilation time is strictly excluded from query timings.
    // Dart 3.10+ packages with native build hooks (e.g., sqlite3) require `dart build cli`.
    const compileStart = Date.now();
    const defineEnv = {};
    for (const d of dartDefines) {
      const idx = d.indexOf('=');
      if (idx > 0) defineEnv[d.slice(0, idx)] = d.slice(idx + 1);
    }
    const comp = spawnSync('dart', ['build', 'cli', '-t', benchSource, '-o', bundleOutDir], {
      cwd: appDir,
      encoding: 'utf8',
      timeout: 180000,
    });
    const compileSeconds = Number(((Date.now() - compileStart) / 1000).toFixed(2));
    if (comp.status !== 0) {
      throw new Error(`dart build cli failed (exit ${comp.status}): ${comp.stderr || comp.stdout}`);
    }
    const bundleBinDir = path.join(bundleOutDir, 'bundle', 'bin');
    const bins = (await readdir(bundleBinDir)).filter((f) => !f.startsWith('.'));
    if (bins.length === 0) {
      throw new Error(`No compiled AOT executable found in ${bundleBinDir}`);
    }
    const binPath = path.join(bundleBinDir, bins[0]);

    const runRes = spawnSync(
      binPath,
      ['--db', dbPath, '--runs', String(runs), '--warmup', String(warmup), '--rows', String(datasetSize || 10000)],
      { cwd: appDir, env: { ...process.env, ...defineEnv }, encoding: 'utf8', timeout: 180000 },
    );
    await writeFile(path.join(sqliteDir, 'bench.stdout.log'), runRes.stdout ?? '');
    await writeFile(path.join(sqliteDir, 'bench.stderr.log'), runRes.stderr ?? '');
    if (runRes.status !== 0) {
      throw new Error(`SQLite AOT benchmark failed (exit ${runRes.status}): ${runRes.stderr || runRes.stdout}`);
    }

    const payload = JSON.parse(runRes.stdout);
    const timingMetrics = {};
    const plans = {};
    let unexpectedTableScans = 0;

    for (const q of payload.queries ?? []) {
      timingMetrics[`sqliteQueryMs_${q.name}`] = computeStats(q.samplesMs ?? []);
      const plan = parseSqliteExplainPlan(q.explainPlan ?? []);
      plans[q.name] = { ...plan, expectIndex: q.expectIndex !== false };
      if (q.expectIndex !== false && plan.hasTableScan) {
        unexpectedTableScans += 1;
      }
    }
    if (Array.isArray(payload.transactionSamplesMs) && payload.transactionSamplesMs.length > 0) {
      timingMetrics.sqliteTransactionMs = computeStats(payload.transactionSamplesMs);
    }

    return {
      verdict: unexpectedTableScans === 0 ? 'PASS' : 'FAIL',
      failureCode: unexpectedTableScans === 0 ? null : 'SQLITE_PLAN_REGRESSION',
      failureCategory: unexpectedTableScans === 0 ? null : 'application',
      suite: 'sqlite',
      provenance: collectProvenance({
        appDir,
        platform: 'dart-aot-local',
        deviceModel: 'local-host-aot',
        buildMode: 'release',
        workloadId,
        datasetSize: payload.datasetSize ?? datasetSize,
      }),
      overhead: { compileSeconds, warmupIterationsDiscarded: warmup, measuredRunsPerQuery: runs },
      sqliteVersion: payload.sqliteVersion ?? safeFirstLine('sqlite3', ['--version']),
      explainPlans: plans,
      structuralMetrics: { unexpectedTableScans },
      timingMetrics,
    };
  } finally {
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Runs real PostgreSQL EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) benchmarks inside a unique
 * disposable Docker container on 127.0.0.1 and guarantees container + volume removal in finally.
 */
export async function runPostgresSuite({
  schemaPath,
  queriesPath,
  pgImage = DEFAULT_PG_IMAGE,
  pgHost = '127.0.0.1',
  runs = 25,
  warmup = 3,
  workloadId = 'postgres-catalog-bench',
  datasetSize = 20000,
  evidenceDir,
  runId,
}) {
  // Strictly refuse non-localhost hosts so production Supabase / customer DBs can NEVER be touched
  if (!['127.0.0.1', 'localhost'].includes(pgHost)) {
    throw new RuntimeSafetyError(
      'UNSAFE_PRODUCTION_URL',
      `PostgreSQL performance suite strictly requires disposable localhost container; refused host "${pgHost}".`,
    );
  }

  const pgDir = path.join(evidenceDir, 'postgres');
  await mkdir(pgDir, { recursive: true });
  const shortId = runId.replace(/[^a-zA-Z0-9]/g, '').slice(-12).toLowerCase();
  const containerName = `cwn-perf-pg-${shortId}`;
  const isSupabaseImage = pgImage.includes('supabase/postgres');
  const dbUser = isSupabaseImage ? 'supabase_admin' : 'postgres';
  const dbPass = 'cwn_disposable_pw';
  const dbName = 'postgres';

  let containerStarted = false;
  let hostPort = null;
  const forceRemoveContainer = () => {
    if (!containerStarted) return;
    try {
      execFileSync('docker', ['rm', '-f', '-v', containerName], { stdio: 'pipe', timeout: 15000 });
    } catch {
      // Best-effort cleanup
    }
  };
  const onSignal = (sig) => {
    forceRemoveContainer();
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    // 1. Launch unique disposable Postgres container bound strictly to 127.0.0.1 ephemeral port
    const dockerArgs = [
      'run',
      '-d',
      '--name',
      containerName,
      '-p',
      '127.0.0.1:0:5432',
      '-e',
      `POSTGRES_PASSWORD=${dbPass}`,
      ...(isSupabaseImage ? [] : ['-e', `POSTGRES_USER=${dbUser}`, '-e', `POSTGRES_DB=${dbName}`]),
      pgImage,
    ];
    execFileSync('docker', dockerArgs, { stdio: 'pipe', timeout: 60000 });
    containerStarted = true;

    const portOut = runQuickExec('docker', ['port', containerName, '5432/tcp'], { timeout: 10000 });
    const portMatch = portOut.match(/:(\d+)$/);
    if (!portMatch) throw new Error(`Could not resolve mapped Postgres port from "${portOut}"`);
    hostPort = portMatch[1];

    const psqlEnv = { ...process.env, PGPASSWORD: dbPass };

    // 2. Wait for real TCP psql readiness on 127.0.0.1:<hostPort> (after initdb & migrations finish)
    let ready = false;
    for (let i = 0; i < 120; i += 1) {
      const probe = spawnSync(
        'psql',
        ['-h', '127.0.0.1', '-p', hostPort, '-U', dbUser, '-d', dbName, '-t', '-A', '-c', 'SELECT 1;'],
        { env: psqlEnv, encoding: 'utf8', timeout: 5000 },
      );
      if (probe.status === 0 && probe.stdout.trim() === '1') {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!ready) throw new Error(`Disposable PostgreSQL container "${containerName}" did not become ready in time.`);

    const runPsql = (sql, extraArgs = []) =>
      execFileSync(
        'psql',
        ['-h', '127.0.0.1', '-p', hostPort, '-U', dbUser, '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-t', '-A', ...extraArgs, '-c', sql],
        { env: psqlEnv, encoding: 'utf8', timeout: 60000 },
      ).trim();

    // 3. Record PostgreSQL version & key memory settings
    const pgVersion = runPsql('SELECT version();');
    const sharedBuffers = runPsql('SHOW shared_buffers;');
    const workMem = runPsql('SHOW work_mem;');

    // 4. Seed deterministic schema & dataset
    const seedStart = Date.now();
    execFileSync(
      'psql',
      ['-h', '127.0.0.1', '-p', hostPort, '-U', dbUser, '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-f', schemaPath],
      { env: psqlEnv, stdio: 'pipe', timeout: 120000 },
    );
    runPsql('ANALYZE;');
    const seedSeconds = Number(((Date.now() - seedStart) / 1000).toFixed(2));

    // 5. Execute repeated EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) benchmarks
    const spec = JSON.parse(await readFile(queriesPath, 'utf8'));
    const queries = Array.isArray(spec.queries) ? spec.queries : spec;
    const timingMetrics = {};
    const queryPlans = {};
    let unexpectedSeqScans = 0;

    for (const q of queries) {
      const execTimes = [];
      const planTimes = [];
      let lastPlan = null;
      const totalIters = warmup + runs;

      for (let i = 0; i < totalIters; i += 1) {
        // Wrap mutating DML statements in BEGIN ... ROLLBACK so EXPLAIN ANALYZE never corrupts dataset state
        const explainSql = q.mutating
          ? `BEGIN; EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${q.sql}; ROLLBACK;`
          : `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${q.sql};`;
        const rawOut = runPsql(explainSql);
        // Extract JSON array payload cleanly (psql prints BEGIN/ROLLBACK lines around JSON when mutating)
        const jsonStart = rawOut.indexOf('[');
        const jsonEnd = rawOut.lastIndexOf(']');
        if (jsonStart === -1 || jsonEnd === -1) {
          throw new Error(`Failed to locate EXPLAIN JSON output for "${q.name}": ${rawOut.slice(0, 200)}`);
        }
        const plan = parseExplainAnalyzeJson(rawOut.slice(jsonStart, jsonEnd + 1));
        if (i >= warmup) {
          execTimes.push(plan.executionTimeMs);
          planTimes.push(plan.planningTimeMs);
          lastPlan = plan;
        }
      }

      timingMetrics[`postgresQueryMs_${q.name}`] = computeStats(execTimes);
      queryPlans[q.name] = {
        expectIndexScan: q.expectIndexScan !== false,
        mutatingRollbackProtected: Boolean(q.mutating),
        planningTimeMedianMs: computeStats(planTimes).median,
        nodeTypes: lastPlan.nodeTypes,
        hasSeqScan: lastPlan.hasSeqScan,
        hasIndexScan: lastPlan.hasIndexScan,
        seqScans: lastPlan.seqScans,
        indexScans: lastPlan.indexScans,
        sharedHitBlocks: lastPlan.sharedHitBlocks,
        sharedReadBlocks: lastPlan.sharedReadBlocks,
        actualRows: lastPlan.actualRows,
      };
      if (q.expectIndexScan !== false && lastPlan.hasSeqScan) {
        unexpectedSeqScans += 1;
      }
    }

    await writeFile(path.join(pgDir, 'postgres_plans.json'), `${JSON.stringify(queryPlans, null, 2)}\n`);

    return {
      verdict: unexpectedSeqScans === 0 ? 'PASS' : 'FAIL',
      failureCode: unexpectedSeqScans === 0 ? null : 'POSTGRES_PLAN_REGRESSION',
      failureCategory: unexpectedSeqScans === 0 ? null : 'application',
      suite: 'postgres',
      provenance: collectProvenance({
        appDir: null,
        platform: 'postgres-docker-local',
        deviceModel: `docker-${pgImage}`,
        deviceOs: pgVersion.split(',')[0],
        buildMode: 'release',
        workloadId,
        datasetSize,
      }),
      postgresConfig: {
        image: pgImage,
        version: pgVersion,
        sharedBuffers,
        workMem,
        ephemeralPort: Number(hostPort),
      },
      overhead: { seedSeconds, warmupIterationsDiscarded: warmup, measuredRunsPerQuery: runs },
      queryPlans,
      structuralMetrics: { unexpectedSeqScans },
      timingMetrics,
    };
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    let containerRemoved = true;
    if (containerStarted) {
      forceRemoveContainer();
      const inspect = spawnSync('docker', ['inspect', containerName], { stdio: 'ignore', timeout: 5000 });
      containerRemoved = inspect.status !== 0;
    }
    // Attach cleanup note to disk for auditability
    await writeFile(
      path.join(pgDir, 'cleanup.json'),
      `${JSON.stringify({ containerName, containerRemoved, cleanedAtUtc: new Date().toISOString() }, null, 2)}\n`,
    ).catch(() => {});
  }
}

export async function runPerfBenchmark(rawOpts) {
  const suite = rawOpts.suite ?? 'compare';
  const runId = rawOpts.runId ?? `perf-${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}-${randomUUID().slice(0, 8)}`;

  if (suite === 'compare') {
    const baseline = JSON.parse(await readFile(path.resolve(rawOpts.baseline), 'utf8'));
    const candidate = JSON.parse(await readFile(path.resolve(rawOpts.candidate), 'utf8'));
    const policy = rawOpts.budget ? JSON.parse(await readFile(path.resolve(rawOpts.budget), 'utf8')) : {};
    const comparison = compareBenchmarks({ baseline, candidate, policy });
    const result = {
      schemaVersion: 1,
      system: 'codewithnabi-engineering-system',
      suite: 'compare',
      runId,
      baselinePath: path.resolve(rawOpts.baseline),
      candidatePath: path.resolve(rawOpts.candidate),
      baselineProvenance: baseline?.provenance ?? null,
      candidateProvenance: candidate?.provenance ?? null,
      ...comparison,
    };
    if (rawOpts.out) {
      await mkdir(path.dirname(path.resolve(rawOpts.out)), { recursive: true });
      await writeFile(path.resolve(rawOpts.out), `${JSON.stringify(result, null, 2)}\n`);
      await writeFile(`${path.resolve(rawOpts.out)}.md`, renderPerfComparisonMarkdown(comparison));
    }
    return result;
  }

  const evidenceDir = path.resolve(
    rawOpts.evidenceDir ?? path.join(await realpath(os.tmpdir()), 'cwn-perf-evidence', runId),
  );
  await mkdir(evidenceDir, { recursive: true });

  if (suite === 'postgres') {
    const res = await runPostgresSuite({
      schemaPath: path.resolve(rawOpts.schema),
      queriesPath: path.resolve(rawOpts.queries),
      pgImage: rawOpts.pgImage ?? DEFAULT_PG_IMAGE,
      pgHost: rawOpts.pgHost ?? '127.0.0.1',
      runs: Number(rawOpts.runs ?? 25),
      warmup: Number(rawOpts.warmup ?? 3),
      workloadId: rawOpts.workloadId ?? 'postgres-catalog-bench',
      datasetSize: Number(rawOpts.datasetSize ?? 20000),
      evidenceDir,
      runId,
    });
    const outObj = { schemaVersion: 1, system: 'codewithnabi-engineering-system', runId, evidenceDir, ...res };
    if (rawOpts.out) {
      await mkdir(path.dirname(path.resolve(rawOpts.out)), { recursive: true });
      await writeFile(path.resolve(rawOpts.out), `${JSON.stringify(outObj, null, 2)}\n`);
    }
    await writeFile(path.join(evidenceDir, 'perf-metrics.json'), `${JSON.stringify(outObj, null, 2)}\n`);
    return outObj;
  }

  const appDir = path.resolve(rawOpts.appDir ?? process.cwd());
  const rawTarget = rawOpts.target ?? 'macos';
  const buildMode = rawOpts.mode ?? (suite === 'size' ? 'release' : 'profile');
  const dartDefines = [...(rawOpts.dartDefines ?? [])];

  // Reuse runtime-runner safety preflight
  await validateSafetyPreflight({
    appDir,
    flavor: rawOpts.flavor,
    dartDefines,
    allowPhysicalHardware: Boolean(rawOpts.allowPhysicalHardware),
  });

  const { platform, deviceId } = resolveTargetPlatform({
    target: rawTarget,
    explicitPlatform: rawOpts.platform ?? null,
    allowPhysicalDevice: Boolean(rawOpts.allowPhysicalDevice),
    SafetyErrorClass: RuntimeSafetyError,
  });

  // Fail closed on debug timing claims or debug-only platforms (e.g., iOS Simulator)
  const cap = validatePerfModeAndPlatform({ suite, platform, buildMode });
  if (!cap.supported) {
    const unverifiedResult = {
      schemaVersion: 1,
      system: 'codewithnabi-engineering-system',
      runId,
      suite,
      verdict: 'UNVERIFIED',
      failureCode: cap.code,
      failureCategory: 'infrastructure',
      failureDetail: cap.reason,
      provenance: collectProvenance({
        appDir,
        platform,
        deviceModel: deviceId,
        buildMode,
        workloadId: rawOpts.workloadId ?? `${suite}-default`,
        datasetSize: Number(rawOpts.datasetSize ?? 0),
      }),
      structuralMetrics: {},
      timingMetrics: {},
    };
    if (rawOpts.out) {
      await mkdir(path.dirname(path.resolve(rawOpts.out)), { recursive: true });
      await writeFile(path.resolve(rawOpts.out), `${JSON.stringify(unverifiedResult, null, 2)}\n`);
    }
    await writeFile(path.join(evidenceDir, 'perf-metrics.json'), `${JSON.stringify(unverifiedResult, null, 2)}\n`);
    return unverifiedResult;
  }

  const needsDevice = suite === 'startup' || suite === 'ui-profile';
  let deviceInfo = { ok: true, platform, deviceId, model: deviceId, osVersion: null };
  if (needsDevice && !rawOpts.skipReadinessCheck) {
    deviceInfo = await checkTargetReadiness({ platform, deviceId, SafetyErrorClass: RuntimeSafetyError });
  }

  const canonicalTmp = await realpath(os.tmpdir());
  const lockDir = path.resolve(rawOpts.lockDir ?? path.join(canonicalTmp, 'cwn-runtime', 'locks'));
  const { lockPath } = await acquireTargetLock({ lockDir, target: `${deviceId}-perf`, runId });
  const caffeinateHandle = startDarwinCaffeinate({ enabled: rawOpts.caffeinate !== false });

  try {
    let suiteResult;
    if (suite === 'startup') {
      suiteResult = await runStartupSuite({
        appDir,
        platform,
        deviceId,
        deviceInfo,
        appId: rawOpts.appId ?? null,
        runs: Number(rawOpts.runs ?? 5),
        warmup: Number(rawOpts.warmup ?? 1),
        dartDefines,
        workloadId: rawOpts.workloadId ?? 'startup-default',
        datasetSize: Number(rawOpts.datasetSize ?? 0),
        evidenceDir,
      });
    } else if (suite === 'ui-profile') {
      suiteResult = await runUiProfileSuite({
        appDir,
        platform,
        deviceId,
        deviceInfo,
        driverScript: rawOpts.driverScript ?? 'test_driver/perf_driver.dart',
        testPath: rawOpts.testPath ?? 'integration_test/perf_benchmark_test.dart',
        dartDefines,
        workloadId: rawOpts.workloadId ?? 'ui-scroll-10k',
        datasetSize: Number(rawOpts.datasetSize ?? 10000),
        evidenceDir,
        runId,
        capturePerfettoFile: Boolean(rawOpts.traceToFile),
      });
    } else if (suite === 'leaks') {
      suiteResult = await runLeaksSuite({
        appDir,
        testPath: rawOpts.testPath ?? 'test/perf_leaks_and_rebuilds_test.dart',
        dartDefines,
        workloadId: rawOpts.workloadId ?? 'leaks-and-rebuilds',
        datasetSize: Number(rawOpts.datasetSize ?? 0),
        evidenceDir,
      });
    } else if (suite === 'size') {
      suiteResult = await runSizeSuite({
        appDir,
        platform,
        dartDefines,
        workloadId: rawOpts.workloadId ?? `release-size-${platform}`,
        evidenceDir,
      });
    } else if (suite === 'sqlite') {
      suiteResult = await runSqliteSuite({
        appDir,
        benchSource: rawOpts.benchSource ?? 'bin/drift_perf_bench.dart',
        runs: Number(rawOpts.runs ?? 25),
        warmup: Number(rawOpts.warmup ?? 3),
        datasetSize: Number(rawOpts.datasetSize ?? 10000),
        dartDefines,
        workloadId: rawOpts.workloadId ?? 'sqlite-catalog-10k',
        evidenceDir,
        runId,
      });
    } else {
      throw new RuntimeSafetyError('RUNNER_ERROR', `Unknown --suite "${suite}".`);
    }

    const outObj = {
      schemaVersion: 1,
      system: 'codewithnabi-engineering-system',
      runId,
      evidenceDir,
      ...suiteResult,
    };
    if (rawOpts.out) {
      await mkdir(path.dirname(path.resolve(rawOpts.out)), { recursive: true });
      await writeFile(path.resolve(rawOpts.out), `${JSON.stringify(outObj, null, 2)}\n`);
    }
    await writeFile(path.join(evidenceDir, 'perf-metrics.json'), `${JSON.stringify(outObj, null, 2)}\n`);
    return outObj;
  } finally {
    await releaseOwnedLock({ lockPath, runId });
    await stopDarwinCaffeinate(caffeinateHandle);
  }
}

function parseCliArgs(argv) {
  const opts = { dartDefines: [], json: false };
  const next = (flag, idx) => {
    if (idx + 1 >= argv.length) throw new Error(`Missing value for ${flag}`);
    return argv[idx + 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === '-h' || t === '--help') return { help: true };
    if (t === '--suite') opts.suite = next(t, i++);
    else if (t === '--app-dir') opts.appDir = next(t, i++);
    else if (t === '--target') opts.target = next(t, i++);
    else if (t === '--platform') opts.platform = next(t, i++);
    else if (t === '--mode') opts.mode = next(t, i++);
    else if (t === '--app-id') opts.appId = next(t, i++);
    else if (t === '--driver-script') opts.driverScript = next(t, i++);
    else if (t === '--test') opts.testPath = next(t, i++);
    else if (t === '--bench-source') opts.benchSource = next(t, i++);
    else if (t === '--schema') opts.schema = next(t, i++);
    else if (t === '--queries') opts.queries = next(t, i++);
    else if (t === '--pg-image') opts.pgImage = next(t, i++);
    else if (t === '--pg-host') opts.pgHost = next(t, i++);
    else if (t === '--runs') opts.runs = Number(next(t, i++));
    else if (t === '--warmup') opts.warmup = Number(next(t, i++));
    else if (t === '--workload-id') opts.workloadId = next(t, i++);
    else if (t === '--dataset-size') opts.datasetSize = Number(next(t, i++));
    else if (t === '--baseline') opts.baseline = next(t, i++);
    else if (t === '--candidate') opts.candidate = next(t, i++);
    else if (t === '--budget') opts.budget = next(t, i++);
    else if (t === '--evidence-dir') opts.evidenceDir = next(t, i++);
    else if (t === '--out') opts.out = next(t, i++);
    else if (t === '--dart-define') opts.dartDefines.push(next(t, i++));
    else if (t === '--flavor') opts.flavor = next(t, i++);
    else if (t === '--allow-physical-device') opts.allowPhysicalDevice = true;
    else if (t === '--allow-physical-hardware') opts.allowPhysicalHardware = true;
    else if (t === '--trace-to-file') opts.traceToFile = true;
    else if (t === '--no-caffeinate') opts.caffeinate = false;
    else if (t === '--skip-readiness-check') opts.skipReadinessCheck = true;
    else if (t === '--json') opts.json = true;
    else throw new Error(`Unknown argument: ${t}`);
  }
  return opts;
}

function isDirectRun(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(metaUrl);
  }
}

if (isDirectRun(import.meta.url)) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(
        'Usage: run_perf_bench.sh --suite <startup|ui-profile|leaks|size|sqlite|postgres|compare> [--app-dir <dir>] [--target macos|<udid>|emulator-5554] [--mode profile|release] [--runs 5] [--warmup 1] [--baseline <json>] [--candidate <json>] [--budget <json>] [--out <json>] [--json]',
      );
      process.exit(0);
    }
    const result = await runPerfBenchmark(opts);
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`${result.verdict}: suite=${result.suite} runId=${result.runId}`);
      if (result.failureDetail || result.reason) {
        console.log(result.failureDetail ?? result.reason);
      }
    }
    if (result.verdict === 'FAIL') process.exitCode = 1;
    else if (result.verdict === 'INCONCLUSIVE' || result.verdict === 'UNVERIFIED') process.exitCode = 2;
  } catch (err) {
    const code = err.code ?? 'RUNNER_ERROR';
    const cat = err.category ?? classifyFailure(code);
    console.error(`ERROR [${code} | ${cat}]: ${err.message}`);
    process.exitCode = 1;
  }
}
