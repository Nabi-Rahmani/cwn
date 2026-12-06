#!/usr/bin/env node
/**
 * Thin, zero-dependency performance benchmarking orchestrator.
 * Reuses runtime platforms & runner for safety preflight, target locking,
 * readiness validation, and Darwin caffeinate lifecycle.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DeviceReadiness, PerfVerdict } from '../core/contracts.js';
import type { FailureCategory } from '../core/errors.js';
import {
  RuntimeSafetyError,
  ValidationError,
  classifyFailure,
  getErrorCategory,
  getErrorCode,
  getErrorMessage,
} from '../core/errors.js';
import { isDirectRun } from '../core/fs-utils.js';
import {
  isRecord,
  parseJsonText,
  parseNonNegativeIntFlag,
  parsePositiveIntFlag,
  readOptionalNumberProp,
  requireFlagValue,
} from '../core/validators.js';
import {
  checkTargetReadiness,
  isCanonicalPlatform,
  resolveTargetPlatform,
  runQuickExec,
  safeFirstLine,
  startDarwinCaffeinate,
  stopDarwinCaffeinate,
} from '../runtime/platforms.js';
import { acquireTargetLock, releaseOwnedLock, validateSafetyPreflight } from '../runtime/runner.js';
import {
  compareBenchmarks,
  computeStats,
  parseExplainAnalyzeJson,
  parseFlutterAnalyzeSize,
  parseSqliteExplainPlan,
  renderPerfComparisonMarkdown,
} from './analyzer.js';
import type {
  CustomPerfPolicy,
  DescriptiveStats,
  ParsedExplainAnalyze,
  ParsedSizeAnalysis,
  PerfBenchmarkBundle,
  PerfBundleProvenance,
  PerfBundleStructuralMetrics,
  ProvenanceCompatibility,
  StructuralRules,
  TimingRule,
} from './analyzer.js';

const DEFAULT_PG_IMAGE = 'public.ecr.aws/supabase/postgres:17.6.1.075';

export type PerfModeCapability =
  | { readonly supported: true }
  | { readonly supported: false; readonly code: string; readonly reason: string };

export interface PerfBenchmarkOptions {
  readonly suite?: string;
  readonly runId?: string;
  readonly appDir?: string;
  readonly target?: string;
  readonly platform?: string | null;
  readonly mode?: string;
  readonly appId?: string | null;
  readonly driverScript?: string;
  readonly testPath?: string;
  readonly benchSource?: string;
  readonly schema?: string;
  readonly queries?: string;
  readonly pgImage?: string;
  readonly pgHost?: string;
  readonly runs?: number;
  readonly warmup?: number;
  readonly workloadId?: string;
  readonly datasetSize?: number;
  readonly baseline?: string;
  readonly candidate?: string;
  readonly budget?: string;
  readonly evidenceDir?: string;
  readonly lockDir?: string;
  readonly out?: string;
  readonly dartDefines?: readonly string[];
  readonly flavor?: string | null;
  readonly allowPhysicalDevice?: boolean;
  readonly allowPhysicalHardware?: boolean;
  readonly traceToFile?: boolean;
  readonly caffeinate?: boolean;
  readonly skipReadinessCheck?: boolean;
}

export interface PerfSuiteOutput {
  readonly schemaVersion: 1;
  readonly system: string;
  readonly runId: string;
  readonly suite: string;
  readonly verdict: PerfVerdict;
  readonly failureCode?: string | null;
  readonly failureCategory?: FailureCategory | null;
  readonly failureDetail?: string | null;
  readonly reason?: string;
  readonly evidenceDir?: string;
  readonly provenance?: PerfBundleProvenance | ProvenanceCompatibility;
  readonly baselinePath?: string;
  readonly candidatePath?: string;
  readonly baselineProvenance?: PerfBundleProvenance | null;
  readonly candidateProvenance?: PerfBundleProvenance | null;
  readonly structuralMetrics?: PerfBundleStructuralMetrics;
  readonly timingMetrics?: Readonly<Record<string, DescriptiveStats>>;
  readonly [key: string]: unknown;
}

function collectHostHardware(): { readonly cpu: string; readonly cores: number; readonly memoryBytes: number } {
  const cpus = os.cpus();
  const firstModel = cpus[0]?.model ?? 'unknown';
  const cpuBrand =
    os.platform() === 'darwin'
      ? safeFirstLine('sysctl', ['-n', 'machdep.cpu.brand_string']) ?? firstModel
      : firstModel;
  return {
    cpu: cpuBrand,
    cores: cpus.length,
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
}: {
  readonly appDir: string | null;
  readonly platform: string;
  readonly deviceModel?: string;
  readonly deviceOs?: string | null;
  readonly buildMode: string;
  readonly workloadId?: string;
  readonly datasetSize?: number;
}): PerfBundleProvenance {
  const gitCommit = appDir ? safeFirstLine('git', ['rev-parse', '--short', 'HEAD'], appDir) : null;
  const gitCommitFull = appDir ? safeFirstLine('git', ['rev-parse', 'HEAD'], appDir) : null;
  const gitBranch = appDir ? safeFirstLine('git', ['rev-parse', '--abbrev-ref', 'HEAD'], appDir) : null;
  let dirtyCount: number | null = null;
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

  let environmentCaveat: string | null = null;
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

async function dirSizeBytes(targetPath: string): Promise<number> {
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

export function validatePerfModeAndPlatform({
  suite,
  platform,
  buildMode,
}: {
  readonly suite: string;
  readonly platform: string;
  readonly buildMode: string;
}): PerfModeCapability {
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

function extractDescriptiveStats(raw: unknown): DescriptiveStats | null {
  if (!isRecord(raw) || typeof raw['n'] !== 'number') return null;
  const toNumOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    n: raw['n'],
    min: toNumOrNull(raw['min']),
    median: toNumOrNull(raw['median']),
    mean: toNumOrNull(raw['mean']),
    stddev: toNumOrNull(raw['stddev']),
    iqr: toNumOrNull(raw['iqr']),
    cvPct: toNumOrNull(raw['cvPct']),
    p95: toNumOrNull(raw['p95']),
    p99: toNumOrNull(raw['p99']),
    max: toNumOrNull(raw['max']),
    insufficientSamplesFor: Array.isArray(raw['insufficientSamplesFor'])
      ? raw['insufficientSamplesFor'].filter((s): s is string => typeof s === 'string')
      : [],
    rawSamples: Array.isArray(raw['rawSamples'])
      ? raw['rawSamples'].map((v) => toNumOrNull(v))
      : [],
  };
}

function parseBundleJson(raw: unknown, label: string): PerfBenchmarkBundle {
  if (!isRecord(raw)) {
    throw new ValidationError(`Invalid ${label}: expected benchmark JSON object.`);
  }
  let provenance: PerfBundleProvenance | undefined;
  if (isRecord(raw['provenance'])) {
    const p = raw['provenance'];
    const hw = isRecord(p['hardware']) ? p['hardware'] : null;
    provenance = {
      ...(typeof p['timestampUtc'] === 'string' ? { timestampUtc: p['timestampUtc'] } : {}),
      ...(typeof p['platform'] === 'string' ? { platform: p['platform'] } : {}),
      ...(typeof p['deviceModel'] === 'string' ? { deviceModel: p['deviceModel'] } : {}),
      ...(typeof p['deviceOs'] === 'string' ? { deviceOs: p['deviceOs'] } : {}),
      ...(typeof p['os'] === 'string' ? { os: p['os'] } : {}),
      ...(hw
        ? {
            hardware: {
              ...(typeof hw['cpu'] === 'string' ? { cpu: hw['cpu'] } : {}),
              ...(typeof hw['cores'] === 'number' ? { cores: hw['cores'] } : {}),
              ...(typeof hw['memoryBytes'] === 'number' ? { memoryBytes: hw['memoryBytes'] } : {}),
            },
          }
        : {}),
      ...(typeof p['flutterVersion'] === 'string' || p['flutterVersion'] === null
        ? { flutterVersion: p['flutterVersion'] }
        : {}),
      ...(typeof p['dartVersion'] === 'string' || p['dartVersion'] === null
        ? { dartVersion: p['dartVersion'] }
        : {}),
      ...(typeof p['buildMode'] === 'string' ? { buildMode: p['buildMode'] } : {}),
      ...(typeof p['workloadId'] === 'string' ? { workloadId: p['workloadId'] } : {}),
      ...(typeof p['datasetSize'] === 'number' ? { datasetSize: p['datasetSize'] } : {}),
      ...(typeof p['gitCommit'] === 'string' || p['gitCommit'] === null ? { gitCommit: p['gitCommit'] } : {}),
      ...(typeof p['gitCommitFull'] === 'string' || p['gitCommitFull'] === null
        ? { gitCommitFull: p['gitCommitFull'] }
        : {}),
      ...(typeof p['gitBranch'] === 'string' || p['gitBranch'] === null ? { gitBranch: p['gitBranch'] } : {}),
      ...(typeof p['dirtyCount'] === 'number' || p['dirtyCount'] === null ? { dirtyCount: p['dirtyCount'] } : {}),
      ...(typeof p['environmentCaveat'] === 'string' || p['environmentCaveat'] === null
        ? { environmentCaveat: p['environmentCaveat'] }
        : {}),
    };
  }

  let structuralMetrics: PerfBundleStructuralMetrics | undefined;
  if (isRecord(raw['structuralMetrics'])) {
    const s = raw['structuralMetrics'];
    structuralMetrics = {
      ...(typeof s['leakedObjects'] === 'number' ? { leakedObjects: s['leakedObjects'] } : {}),
      ...(typeof s['rebuildCount'] === 'number' ? { rebuildCount: s['rebuildCount'] } : {}),
      ...(typeof s['providerUpdates'] === 'number' ? { providerUpdates: s['providerUpdates'] } : {}),
      ...(typeof s['undisposedProviders'] === 'number' ? { undisposedProviders: s['undisposedProviders'] } : {}),
      ...(typeof s['unexpectedTableScans'] === 'number' ? { unexpectedTableScans: s['unexpectedTableScans'] } : {}),
      ...(typeof s['unexpectedSeqScans'] === 'number' ? { unexpectedSeqScans: s['unexpectedSeqScans'] } : {}),
      ...(typeof s['binarySizeBytes'] === 'number' ? { binarySizeBytes: s['binarySizeBytes'] } : {}),
      ...(typeof s['treemapBytes'] === 'number' ? { treemapBytes: s['treemapBytes'] } : {}),
    };
  }

  let timingMetrics: Record<string, DescriptiveStats> | undefined;
  if (isRecord(raw['timingMetrics'])) {
    timingMetrics = {};
    for (const [k, v] of Object.entries(raw['timingMetrics'])) {
      const statVal = extractDescriptiveStats(v);
      if (statVal) timingMetrics[k] = statVal;
    }
  }

  return {
    ...(provenance !== undefined ? { provenance } : {}),
    ...(structuralMetrics !== undefined ? { structuralMetrics } : {}),
    ...(timingMetrics !== undefined ? { timingMetrics } : {}),
  };
}

function parseCustomPolicyJson(raw: unknown, label: string): CustomPerfPolicy {
  if (!isRecord(raw)) {
    throw new ValidationError(`Invalid ${label}: expected performance budget JSON object.`);
  }
  const timingRules: Record<string, TimingRule> = {};
  if (isRecord(raw['timingRules'])) {
    for (const [k, v] of Object.entries(raw['timingRules'])) {
      if (!isRecord(v)) continue;
      const mode = v['compareMode'];
      const compareMode: 'repeated' | 'percentile' | 'peak' =
        mode === 'percentile' || mode === 'peak' ? mode : 'repeated';
      timingRules[k] = {
        maxRegressionPct: typeof v['maxRegressionPct'] === 'number' ? v['maxRegressionPct'] : 20,
        minAbsDeltaMs: typeof v['minAbsDeltaMs'] === 'number' ? v['minAbsDeltaMs'] : 1.0,
        compareMode,
        ...(typeof v['hardBudgetMs'] === 'number' ? { hardBudgetMs: v['hardBudgetMs'] } : {}),
        ...(typeof v['isFrameMetric'] === 'boolean' ? { isFrameMetric: v['isFrameMetric'] } : {}),
      };
    }
  }
  let structuralRules: Partial<StructuralRules> | undefined;
  if (isRecord(raw['structuralRules'])) {
    const s = raw['structuralRules'];
    structuralRules = {
      ...(typeof s['maxLeakedObjects'] === 'number' ? { maxLeakedObjects: s['maxLeakedObjects'] } : {}),
      ...(typeof s['maxRebuildRegressionPct'] === 'number'
        ? { maxRebuildRegressionPct: s['maxRebuildRegressionPct'] }
        : {}),
      ...(typeof s['allowUnexpectedTableScan'] === 'boolean'
        ? { allowUnexpectedTableScan: s['allowUnexpectedTableScan'] }
        : {}),
      ...(typeof s['allowUnexpectedSeqScan'] === 'boolean'
        ? { allowUnexpectedSeqScan: s['allowUnexpectedSeqScan'] }
        : {}),
      ...(typeof s['maxBinarySizeRegressionPct'] === 'number'
        ? { maxBinarySizeRegressionPct: s['maxBinarySizeRegressionPct'] }
        : {}),
      ...(typeof s['maxBinarySizeAbsBytes'] === 'number'
        ? { maxBinarySizeAbsBytes: s['maxBinarySizeAbsBytes'] }
        : {}),
    };
  }
  return {
    ...(typeof raw['maxCvPct'] === 'number' ? { maxCvPct: raw['maxCvPct'] } : {}),
    ...(typeof raw['minTimingSamples'] === 'number' ? { minTimingSamples: raw['minTimingSamples'] } : {}),
    ...(typeof raw['minFrameSamples'] === 'number' ? { minFrameSamples: raw['minFrameSamples'] } : {}),
    ...(Object.keys(timingRules).length > 0 ? { timingRules } : {}),
    ...(structuralRules !== undefined ? { structuralRules } : {}),
  };
}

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
}: {
  readonly appDir: string;
  readonly platform: string;
  readonly deviceId: string;
  readonly deviceInfo: DeviceReadiness;
  readonly appId: string | null;
  readonly runs: number;
  readonly warmup: number;
  readonly dartDefines: readonly string[];
  readonly workloadId: string;
  readonly datasetSize: number;
  readonly evidenceDir: string;
}) {
  const perfDir = path.join(evidenceDir, 'startup');
  await mkdir(perfDir, { recursive: true });

  const buildStart = Date.now();
  let binaryPath: string;
  const defineArgs = dartDefines.map((d) => `--dart-define=${d}`);
  if (platform === 'macos') {
    execFileSync('flutter', ['build', 'macos', '--profile', ...defineArgs], {
      cwd: appDir,
      stdio: 'pipe',
      timeout: 300000,
    });
    const productsDir = path.join(appDir, 'build', 'macos', 'Build', 'Products', 'Profile');
    const apps = (await readdir(productsDir)).filter((f) => f.endsWith('.app'));
    const firstApp = apps[0];
    if (!firstApp) throw new Error(`No profile .app bundle found in ${productsDir}`);
    binaryPath = path.join(productsDir, firstApp);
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

  const coldFrameworkInitMs: number[] = [];
  const coldFirstFrameMs: number[] = [];
  const coldFirstRasterMs: number[] = [];
  const totalColdIters = warmup + runs;

  for (let i = 0; i < totalColdIters; i += 1) {
    const iterDir = path.join(perfDir, `cold_${i}`);
    await mkdir(iterDir, { recursive: true });
    if (platform === 'android-emulator' && appId) {
      try {
        runQuickExec('adb', ['-s', deviceId, 'shell', 'am', 'force-stop', appId], { timeout: 8000 });
      } catch {
        // Ignore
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
    const rawInfo = parseJsonText(await readFile(infoPath, 'utf8'), infoPath);
    if (isRecord(rawInfo) && i >= warmup) {
      const fw = readOptionalNumberProp(rawInfo, 'timeToFrameworkInitMicros');
      const ff = readOptionalNumberProp(rawInfo, 'timeToFirstFrameMicros');
      const fr = readOptionalNumberProp(rawInfo, 'timeToFirstFrameRasterizedMicros');
      if (fw !== undefined) coldFrameworkInitMs.push(fw / 1000);
      if (ff !== undefined) coldFirstFrameMs.push(ff / 1000);
      if (fr !== undefined) coldFirstRasterMs.push(fr / 1000);
    }
  }

  const warmFirstFrameMs: number[] = [];
  const warmFirstRasterMs: number[] = [];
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
    const infoPath = path.join(iterDir, 'start_up_info.json');
    const rawInfo = parseJsonText(await readFile(infoPath, 'utf8'), infoPath);
    if (isRecord(rawInfo)) {
      const ff = readOptionalNumberProp(rawInfo, 'timeToFirstFrameMicros');
      const fr = readOptionalNumberProp(rawInfo, 'timeToFirstFrameRasterizedMicros');
      if (ff !== undefined) warmFirstFrameMs.push(ff / 1000);
      if (fr !== undefined) warmFirstRasterMs.push(fr / 1000);
    }
  }

  return {
    verdict: 'PASS' as const,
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
}: {
  readonly appDir: string;
  readonly platform: string;
  readonly deviceId: string;
  readonly deviceInfo: DeviceReadiness;
  readonly driverScript: string;
  readonly testPath: string;
  readonly dartDefines: readonly string[];
  readonly workloadId: string;
  readonly datasetSize: number;
  readonly evidenceDir: string;
  readonly runId: string;
  readonly capturePerfettoFile?: boolean;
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
      '--dart-define=CWN_VIRTUAL_HARDWARE=true',
      '--dart-define=CWN_PERF_INSTRUMENT=true',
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
        verdict: 'FAIL' as const,
        failureCode: 'UI_PROFILE_RUN_FAILED',
        failureCategory: 'application' as FailureCategory,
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
    const rawResp = parseJsonText(await readFile(respPath, 'utf8'), respPath);
    if (!isRecord(rawResp)) {
      throw new ValidationError(`Invalid ${respPath}: expected JSON object.`);
    }
    const perfPayload = isRecord(rawResp['perf_metrics']) ? rawResp['perf_metrics'] : rawResp;
    const scrollSummary = isRecord(rawResp['scroll_summary']) ? rawResp['scroll_summary'] : {};

    const frameBuildArr = Array.isArray(perfPayload['frameBuildMs']) ? perfPayload['frameBuildMs'] : [];
    const frameRasterArr = Array.isArray(perfPayload['frameRasterMs']) ? perfPayload['frameRasterMs'] : [];
    const frameBuildStats = computeStats(frameBuildArr);
    const frameRasterStats = computeStats(frameRasterArr);
    const totalFrames = frameBuildStats.n;
    const jankyFrames = frameBuildArr.filter((ms) => Number(ms) > 16.6).length;
    const jankPct = totalFrames > 0 ? Number(((jankyFrames / totalFrames) * 100).toFixed(2)) : null;

    const timingMetrics: Record<string, DescriptiveStats> = {
      frameBuildMs: frameBuildStats,
      frameRasterMs: frameRasterStats,
    };
    if (Array.isArray(perfPayload['cpuSpanMs']) && perfPayload['cpuSpanMs'].length > 0) {
      timingMetrics['cpuSpanMs'] = computeStats(perfPayload['cpuSpanMs']);
    }
    if (
      Array.isArray(perfPayload['memoryHeapDeltaMbSamples']) &&
      perfPayload['memoryHeapDeltaMbSamples'].length > 0
    ) {
      timingMetrics['memoryHeapDeltaMb'] = computeStats(perfPayload['memoryHeapDeltaMbSamples']);
    }
    if (Array.isArray(perfPayload['inAppQueryMs']) && perfPayload['inAppQueryMs'].length > 0) {
      timingMetrics['sqliteQueryMs'] = computeStats(perfPayload['inAppQueryMs']);
    }

    const rebuildCount = readOptionalNumberProp(perfPayload, 'rebuildCount');
    const providerUpdates = readOptionalNumberProp(perfPayload, 'providerUpdates');
    const undisposedProviders = readOptionalNumberProp(perfPayload, 'undisposedProviders');
    const unexpectedTableScans = readOptionalNumberProp(perfPayload, 'unexpectedTableScans');
    const structuralMetrics: PerfBundleStructuralMetrics = {
      ...(rebuildCount !== undefined ? { rebuildCount } : {}),
      ...(providerUpdates !== undefined ? { providerUpdates } : {}),
      ...(undisposedProviders !== undefined ? { undisposedProviders } : {}),
      ...(unexpectedTableScans !== undefined ? { unexpectedTableScans } : {}),
    };

    let traceBytes = 0;
    try {
      traceBytes = (await stat(traceFile)).size;
    } catch {
      traceBytes = 0;
    }

    const rssDeltaBytes = readOptionalNumberProp(perfPayload, 'rssDeltaBytes');

    return {
      verdict: 'PASS' as const,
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
        averageBuildMs:
          readOptionalNumberProp(scrollSummary, 'average_frame_build_time_millis') ?? frameBuildStats.mean,
        p90BuildMs: readOptionalNumberProp(scrollSummary, '90th_percentile_frame_build_time_millis') ?? null,
        p99BuildMs:
          readOptionalNumberProp(scrollSummary, '99th_percentile_frame_build_time_millis') ?? frameBuildStats.p99,
        worstBuildMs: readOptionalNumberProp(scrollSummary, 'worst_frame_build_time_millis') ?? frameBuildStats.max,
        missedBuildBudgetCount:
          readOptionalNumberProp(scrollSummary, 'missed_frame_build_budget_count') ?? jankyFrames,
        averageRasterMs:
          readOptionalNumberProp(scrollSummary, 'average_frame_rasterizer_time_millis') ?? frameRasterStats.mean,
        missedRasterBudgetCount:
          readOptionalNumberProp(scrollSummary, 'missed_frame_rasterizer_budget_count') ?? null,
      },
      memorySummary: {
        rssBeforeBytes: readOptionalNumberProp(perfPayload, 'rssBeforeBytes') ?? null,
        rssAfterBytes: readOptionalNumberProp(perfPayload, 'rssAfterBytes') ?? null,
        rssDeltaMb: rssDeltaBytes !== undefined ? Number((rssDeltaBytes / (1024 * 1024)).toFixed(3)) : null,
        retainedBufferBytes: readOptionalNumberProp(perfPayload, 'retainedBufferBytes') ?? 0,
      },
      structuralMetrics,
      timingMetrics,
    };
  } finally {
    await rm(path.dirname(dataDir), { recursive: true, force: true }).catch(() => {});
  }
}

async function runLeaksSuite({
  appDir,
  testPath,
  dartDefines,
  workloadId,
  datasetSize,
  evidenceDir,
}: {
  readonly appDir: string;
  readonly testPath: string;
  readonly dartDefines: readonly string[];
  readonly workloadId: string;
  readonly datasetSize: number;
  readonly evidenceDir: string;
}) {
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

  let parsed: Record<string, unknown> = {};
  try {
    const raw = parseJsonText(await readFile(metricsFile, 'utf8'), metricsFile);
    if (isRecord(raw)) parsed = raw;
  } catch {
    parsed = {};
  }

  const combinedOut = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  let reportedLeaks = 0;
  for (const m of combinedOut.matchAll(/(?:notDisposed|notGCed|gcedLate):\s*\n\s*total:\s*(\d+)/g)) {
    if (m[1] !== undefined) reportedLeaks += Number(m[1]);
  }
  const leakMatches = combinedOut.match(/notDisposed|notGCed|gcedLate/gi) ?? [];
  const parsedLeaks = readOptionalNumberProp(parsed, 'leakedObjects') ?? 0;
  const leakedObjects = Math.max(
    parsedLeaks,
    reportedLeaks > 0 ? reportedLeaks : res.status !== 0 && leakMatches.length > 0 ? 1 : 0,
  );
  const rebuildCount = readOptionalNumberProp(parsed, 'rebuildCount');
  const providerUpdates = readOptionalNumberProp(parsed, 'providerUpdates');
  const undisposedProviders = readOptionalNumberProp(parsed, 'undisposedProviders');

  return {
    verdict: (res.status === 0 && leakedObjects === 0 ? 'PASS' : 'FAIL') as PerfVerdict,
    failureCode: res.status === 0 && leakedObjects === 0 ? null : 'LEAK_OR_REBUILD_REGRESSION',
    failureCategory: (res.status === 0 && leakedObjects === 0 ? null : 'application') as FailureCategory | null,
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
      ...(rebuildCount !== undefined ? { rebuildCount } : {}),
      ...(providerUpdates !== undefined ? { providerUpdates } : {}),
      ...(undisposedProviders !== undefined ? { undisposedProviders } : {}),
    },
    timingMetrics: {},
  };
}

async function runSizeSuite({
  appDir,
  platform,
  dartDefines,
  workloadId,
  evidenceDir,
}: {
  readonly appDir: string;
  readonly platform: string;
  readonly dartDefines: readonly string[];
  readonly workloadId: string;
  readonly evidenceDir: string;
}) {
  const sizeDir = path.join(evidenceDir, 'size');
  await mkdir(sizeDir, { recursive: true });
  const defineArgs = dartDefines.map((d) => `--dart-define=${d}`);

  let buildArgs: string[];
  let artifactPath: string;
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
      verdict: 'UNVERIFIED' as const,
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
      verdict: 'FAIL' as const,
      failureCode: 'BUILD_FAILED',
      failureCategory: 'infrastructure' as FailureCategory,
      failureDetail: `Size build failed (exit ${res.status}): ${res.stderr ?? ''}`,
      suite: 'size',
      provenance: collectProvenance({
        appDir,
        platform,
        deviceModel: `${platform}-release-artifact`,
        buildMode: 'release',
        workloadId,
        datasetSize: 0,
      }),
      structuralMetrics: {},
      timingMetrics: {},
    };
  }

  let resolvedArtifact = artifactPath;
  if (platform === 'macos') {
    const apps = (await readdir(artifactPath)).filter((f) => f.endsWith('.app'));
    const firstApp = apps[0];
    if (firstApp) resolvedArtifact = path.join(artifactPath, firstApp);
  }
  const binarySizeBytes = await dirSizeBytes(resolvedArtifact);

  let analysis: ParsedSizeAnalysis = { treemapBytes: 0, topPackages: [] };
  let analysisPath: string | null = null;
  const summaryMatch = (res.stdout ?? '').match(/analysis can be found at:\s*(\S+\.json)/i);
  if (summaryMatch?.[1]) {
    analysisPath = summaryMatch[1];
  } else {
    const jsonFiles = (await readdir(sizeDir)).filter(
      (f) => f.endsWith('.json') && (f.includes('code-size-analysis') || f.startsWith('snapshot.')),
    );
    const firstJson = jsonFiles[0];
    if (firstJson) analysisPath = path.join(sizeDir, firstJson);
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
    verdict: 'PASS' as const,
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
}: {
  readonly appDir: string;
  readonly benchSource: string;
  readonly runs: number;
  readonly warmup: number;
  readonly datasetSize: number;
  readonly dartDefines: readonly string[];
  readonly workloadId: string;
  readonly evidenceDir: string;
  readonly runId: string;
}) {
  const sqliteDir = path.join(evidenceDir, 'sqlite');
  await mkdir(sqliteDir, { recursive: true });
  const tmpRoot = path.join(await realpath(os.tmpdir()), 'cwn-perf', runId);
  const dataDir = path.join(tmpRoot, 'data');
  await mkdir(dataDir, { recursive: true });
  const bundleOutDir = path.join(tmpRoot, 'aot_bundle');
  const dbPath = path.join(dataDir, 'bench_catalog.sqlite');

  try {
    const compileStart = Date.now();
    const defineEnv: Record<string, string> = {};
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
    const firstBin = bins[0];
    if (!firstBin) {
      throw new Error(`No compiled AOT executable found in ${bundleBinDir}`);
    }
    const binPath = path.join(bundleBinDir, firstBin);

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

    const rawPayload = parseJsonText(runRes.stdout ?? '', 'SQLite AOT benchmark stdout');
    if (!isRecord(rawPayload)) {
      throw new ValidationError('Invalid SQLite AOT benchmark JSON output: expected object.');
    }
    const timingMetrics: Record<string, DescriptiveStats> = {};
    const plans: Record<string, unknown> = {};
    let unexpectedTableScans = 0;

    const queries = Array.isArray(rawPayload['queries']) ? rawPayload['queries'] : [];
    for (const q of queries) {
      if (!isRecord(q) || typeof q['name'] !== 'string') continue;
      const qName = q['name'];
      timingMetrics[`sqliteQueryMs_${qName}`] = computeStats(q['samplesMs'] ?? []);
      const plan = parseSqliteExplainPlan(q['explainPlan'] ?? []);
      const expectIndex = q['expectIndex'] !== false;
      plans[qName] = { ...plan, expectIndex };
      if (expectIndex && plan.hasTableScan) {
        unexpectedTableScans += 1;
      }
    }
    if (Array.isArray(rawPayload['transactionSamplesMs']) && rawPayload['transactionSamplesMs'].length > 0) {
      timingMetrics['sqliteTransactionMs'] = computeStats(rawPayload['transactionSamplesMs']);
    }

    const payloadDatasetSize = readOptionalNumberProp(rawPayload, 'datasetSize') ?? datasetSize;
    const sqliteVersion =
      typeof rawPayload['sqliteVersion'] === 'string'
        ? rawPayload['sqliteVersion']
        : safeFirstLine('sqlite3', ['--version']);

    return {
      verdict: (unexpectedTableScans === 0 ? 'PASS' : 'FAIL') as PerfVerdict,
      failureCode: unexpectedTableScans === 0 ? null : 'SQLITE_PLAN_REGRESSION',
      failureCategory: (unexpectedTableScans === 0 ? null : 'application') as FailureCategory | null,
      suite: 'sqlite',
      provenance: collectProvenance({
        appDir,
        platform: 'dart-aot-local',
        deviceModel: 'local-host-aot',
        buildMode: 'release',
        workloadId,
        datasetSize: payloadDatasetSize,
      }),
      overhead: { compileSeconds, warmupIterationsDiscarded: warmup, measuredRunsPerQuery: runs },
      sqliteVersion,
      explainPlans: plans,
      structuralMetrics: { unexpectedTableScans },
      timingMetrics,
    };
  } finally {
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

export interface PostgresSuiteOptions {
  readonly schemaPath: string;
  readonly queriesPath: string;
  readonly pgImage?: string;
  readonly pgHost?: string;
  readonly runs?: number;
  readonly warmup?: number;
  readonly workloadId?: string;
  readonly datasetSize?: number;
  readonly evidenceDir: string;
  readonly runId: string;
}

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
}: PostgresSuiteOptions) {
  if (pgHost !== '127.0.0.1' && pgHost !== 'localhost') {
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
  let interruptedSignal: NodeJS.Signals | null = null;
  const forceRemoveContainer = (): void => {
    if (!containerStarted) return;
    try {
      execFileSync('docker', ['rm', '-f', '-v', containerName], { stdio: 'pipe', timeout: 15000 });
    } catch {
      // Best-effort cleanup
    }
  };
  const onSignal = (sig: NodeJS.Signals): void => {
    interruptedSignal = sig;
    forceRemoveContainer();
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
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
    const hostPort = portMatch?.[1];
    if (!hostPort) throw new Error(`Could not resolve mapped Postgres port from "${portOut}"`);

    const psqlEnv: NodeJS.ProcessEnv = { ...process.env, PGPASSWORD: dbPass };

    let ready = false;
    for (let i = 0; i < 120; i += 1) {
      if (interruptedSignal) {
        throw new RuntimeSafetyError('INTERRUPTED', `PostgreSQL benchmark interrupted by ${interruptedSignal}.`);
      }
      const probe = spawnSync(
        'psql',
        ['-h', '127.0.0.1', '-p', hostPort, '-U', dbUser, '-d', dbName, '-t', '-A', '-c', 'SELECT 1;'],
        { env: psqlEnv, encoding: 'utf8', timeout: 5000 },
      );
      if (probe.status === 0 && (probe.stdout ?? '').trim() === '1') {
        ready = true;
        break;
      }
      await new Promise<void>((r) => setTimeout(r, 500));
    }
    if (!ready) throw new Error(`Disposable PostgreSQL container "${containerName}" did not become ready in time.`);

    const runPsql = (sql: string, extraArgs: readonly string[] = []): string =>
      execFileSync(
        'psql',
        [
          '-h',
          '127.0.0.1',
          '-p',
          hostPort,
          '-U',
          dbUser,
          '-d',
          dbName,
          '-v',
          'ON_ERROR_STOP=1',
          '-t',
          '-A',
          ...extraArgs,
          '-c',
          sql,
        ],
        { env: psqlEnv, encoding: 'utf8', timeout: 60000 },
      ).trim();

    const pgVersion = runPsql('SELECT version();');
    const sharedBuffers = runPsql('SHOW shared_buffers;');
    const workMem = runPsql('SHOW work_mem;');

    const seedStart = Date.now();
    execFileSync(
      'psql',
      ['-h', '127.0.0.1', '-p', hostPort, '-U', dbUser, '-d', dbName, '-v', 'ON_ERROR_STOP=1', '-f', schemaPath],
      { env: psqlEnv, stdio: 'pipe', timeout: 120000 },
    );
    runPsql('ANALYZE;');
    const seedSeconds = Number(((Date.now() - seedStart) / 1000).toFixed(2));

    const rawSpec = parseJsonText(await readFile(queriesPath, 'utf8'), queriesPath);
    const rawQueries = isRecord(rawSpec) && Array.isArray(rawSpec['queries']) ? rawSpec['queries'] : rawSpec;
    if (!Array.isArray(rawQueries)) {
      throw new ValidationError(`Invalid Postgres queries spec at ${queriesPath}: expected queries array.`);
    }

    const timingMetrics: Record<string, DescriptiveStats> = {};
    const queryPlans: Record<string, unknown> = {};
    let unexpectedSeqScans = 0;

    for (const q of rawQueries) {
      if (!isRecord(q) || typeof q['name'] !== 'string' || typeof q['sql'] !== 'string') {
        throw new ValidationError(`Invalid query entry in ${queriesPath}: expected { name, sql }.`);
      }
      const qName = q['name'];
      const qSql = q['sql'];
      const isMutating = Boolean(q['mutating']);
      const expectIndexScan = q['expectIndexScan'] !== false;
      const execTimes: number[] = [];
      const planTimes: number[] = [];
      let lastPlan: ParsedExplainAnalyze | null = null;
      const totalIters = warmup + runs;

      for (let i = 0; i < totalIters; i += 1) {
        if (interruptedSignal) {
          throw new RuntimeSafetyError('INTERRUPTED', `PostgreSQL benchmark interrupted by ${interruptedSignal}.`);
        }
        const explainSql = isMutating
          ? `BEGIN; EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${qSql}; ROLLBACK;`
          : `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${qSql};`;
        const rawOut = runPsql(explainSql);
        const jsonStart = rawOut.indexOf('[');
        const jsonEnd = rawOut.lastIndexOf(']');
        if (jsonStart === -1 || jsonEnd === -1) {
          throw new Error(`Failed to locate EXPLAIN JSON output for "${qName}": ${rawOut.slice(0, 200)}`);
        }
        const plan = parseExplainAnalyzeJson(rawOut.slice(jsonStart, jsonEnd + 1));
        if (i >= warmup) {
          if (plan.executionTimeMs !== null) execTimes.push(plan.executionTimeMs);
          if (plan.planningTimeMs !== null) planTimes.push(plan.planningTimeMs);
          lastPlan = plan;
        }
      }

      if (!lastPlan) {
        throw new Error(`No measured EXPLAIN iterations completed for query "${qName}".`);
      }
      timingMetrics[`postgresQueryMs_${qName}`] = computeStats(execTimes);
      queryPlans[qName] = {
        expectIndexScan,
        mutatingRollbackProtected: isMutating,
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
      if (expectIndexScan && lastPlan.hasSeqScan) {
        unexpectedSeqScans += 1;
      }
    }

    await writeFile(path.join(pgDir, 'postgres_plans.json'), `${JSON.stringify(queryPlans, null, 2)}\n`);

    return {
      verdict: (unexpectedSeqScans === 0 ? 'PASS' : 'FAIL') as PerfVerdict,
      failureCode: unexpectedSeqScans === 0 ? null : 'POSTGRES_PLAN_REGRESSION',
      failureCategory: (unexpectedSeqScans === 0 ? null : 'application') as FailureCategory | null,
      suite: 'postgres',
      provenance: collectProvenance({
        appDir: null,
        platform: 'postgres-docker-local',
        deviceModel: `docker-${pgImage}`,
        deviceOs: pgVersion.split(',')[0] ?? pgVersion,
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
    await writeFile(
      path.join(pgDir, 'cleanup.json'),
      `${JSON.stringify({ containerName, containerRemoved, cleanedAtUtc: new Date().toISOString() }, null, 2)}\n`,
    ).catch(() => {});
  }
}

export async function runPerfBenchmark(rawOpts: PerfBenchmarkOptions = {}): Promise<PerfSuiteOutput> {
  const suite = rawOpts.suite ?? 'compare';
  const runId =
    rawOpts.runId ??
    `perf-${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}-${randomUUID().slice(0, 8)}`;

  if (suite === 'compare') {
    if (!rawOpts.baseline) {
      throw new ValidationError('Missing required --baseline <json> for --suite compare.', 'INVALID_CLI_ARGUMENT');
    }
    if (!rawOpts.candidate) {
      throw new ValidationError('Missing required --candidate <json> for --suite compare.', 'INVALID_CLI_ARGUMENT');
    }
    const baselinePath = path.resolve(rawOpts.baseline);
    const candidatePath = path.resolve(rawOpts.candidate);
    const baseline = parseBundleJson(parseJsonText(await readFile(baselinePath, 'utf8'), baselinePath), baselinePath);
    const candidate = parseBundleJson(
      parseJsonText(await readFile(candidatePath, 'utf8'), candidatePath),
      candidatePath,
    );
    const policy = rawOpts.budget
      ? parseCustomPolicyJson(
          parseJsonText(await readFile(path.resolve(rawOpts.budget), 'utf8'), rawOpts.budget),
          rawOpts.budget,
        )
      : {};
    const comparison = compareBenchmarks({ baseline, candidate, policy });
    const result: PerfSuiteOutput = {
      schemaVersion: 1,
      system: 'codewithnabi-engineering-system',
      suite: 'compare',
      runId,
      baselinePath,
      candidatePath,
      baselineProvenance: baseline.provenance ?? null,
      candidateProvenance: candidate.provenance ?? null,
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
    if (!rawOpts.schema) {
      throw new ValidationError('Missing required --schema <sql> for --suite postgres.', 'INVALID_CLI_ARGUMENT');
    }
    if (!rawOpts.queries) {
      throw new ValidationError('Missing required --queries <json> for --suite postgres.', 'INVALID_CLI_ARGUMENT');
    }
    const res = await runPostgresSuite({
      schemaPath: path.resolve(rawOpts.schema),
      queriesPath: path.resolve(rawOpts.queries),
      pgImage: rawOpts.pgImage ?? DEFAULT_PG_IMAGE,
      pgHost: rawOpts.pgHost ?? '127.0.0.1',
      runs: rawOpts.runs ?? 25,
      warmup: rawOpts.warmup ?? 3,
      workloadId: rawOpts.workloadId ?? 'postgres-catalog-bench',
      datasetSize: rawOpts.datasetSize ?? 20000,
      evidenceDir,
      runId,
    });
    const outObj: PerfSuiteOutput = {
      schemaVersion: 1,
      system: 'codewithnabi-engineering-system',
      runId,
      evidenceDir,
      ...res,
    };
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

  await validateSafetyPreflight({
    appDir,
    flavor: rawOpts.flavor ?? null,
    dartDefines,
    allowPhysicalHardware: Boolean(rawOpts.allowPhysicalHardware),
  });

  const { platform, deviceId } = resolveTargetPlatform({
    target: rawTarget,
    explicitPlatform: rawOpts.platform ?? null,
    allowPhysicalDevice: Boolean(rawOpts.allowPhysicalDevice),
  });

  const cap = validatePerfModeAndPlatform({ suite, platform, buildMode });
  if (!cap.supported) {
    const unverifiedResult: PerfSuiteOutput = {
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
        datasetSize: rawOpts.datasetSize ?? 0,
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
  let deviceInfo: DeviceReadiness = {
    ok: true,
    platform: isCanonicalPlatform(platform) ? platform : 'macos',
    deviceId,
    model: deviceId,
    osVersion: null,
  };
  if (needsDevice && !rawOpts.skipReadinessCheck) {
    deviceInfo = await checkTargetReadiness({ platform, deviceId });
  }

  const canonicalTmp = await realpath(os.tmpdir());
  const lockDir = path.resolve(rawOpts.lockDir ?? path.join(canonicalTmp, 'cwn-runtime', 'locks'));
  const { lockPath } = await acquireTargetLock({ lockDir, target: `${deviceId}-perf`, runId });
  const caffeinateHandle = startDarwinCaffeinate({ enabled: rawOpts.caffeinate !== false });

  try {
    let suiteResult: Record<string, unknown> & { readonly suite: string; readonly verdict: PerfVerdict };
    if (suite === 'startup') {
      suiteResult = await runStartupSuite({
        appDir,
        platform,
        deviceId,
        deviceInfo,
        appId: rawOpts.appId ?? null,
        runs: rawOpts.runs ?? 5,
        warmup: rawOpts.warmup ?? 1,
        dartDefines,
        workloadId: rawOpts.workloadId ?? 'startup-default',
        datasetSize: rawOpts.datasetSize ?? 0,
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
        datasetSize: rawOpts.datasetSize ?? 10000,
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
        datasetSize: rawOpts.datasetSize ?? 0,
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
        runs: rawOpts.runs ?? 25,
        warmup: rawOpts.warmup ?? 3,
        datasetSize: rawOpts.datasetSize ?? 10000,
        dartDefines,
        workloadId: rawOpts.workloadId ?? 'sqlite-catalog-10k',
        evidenceDir,
        runId,
      });
    } else {
      throw new RuntimeSafetyError('RUNNER_ERROR', `Unknown --suite "${suite}".`);
    }

    const outObj: PerfSuiteOutput = {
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

type ParsedPerfCliArgs =
  | { readonly help: true }
  | {
      readonly help: false;
      readonly json: boolean;
      readonly opts: PerfBenchmarkOptions;
    };

function parsePerfCliArgs(argv: readonly string[]): ParsedPerfCliArgs {
  const dartDefines: string[] = [];
  let json = false;
  let suite: string | undefined;
  let appDir: string | undefined;
  let target: string | undefined;
  let platform: string | undefined;
  let mode: string | undefined;
  let appId: string | undefined;
  let driverScript: string | undefined;
  let testPath: string | undefined;
  let benchSource: string | undefined;
  let schema: string | undefined;
  let queries: string | undefined;
  let pgImage: string | undefined;
  let pgHost: string | undefined;
  let runs: number | undefined;
  let warmup: number | undefined;
  let workloadId: string | undefined;
  let datasetSize: number | undefined;
  let baseline: string | undefined;
  let candidate: string | undefined;
  let budget: string | undefined;
  let evidenceDir: string | undefined;
  let out: string | undefined;
  let flavor: string | undefined;
  let allowPhysicalDevice = false;
  let allowPhysicalHardware = false;
  let traceToFile = false;
  let caffeinate = true;
  let skipReadinessCheck = false;

  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === undefined) continue;
    if (t === '-h' || t === '--help') return { help: true };
    if (t === '--suite') {
      suite = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--app-dir') {
      appDir = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--target') {
      target = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--platform') {
      platform = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--mode') {
      mode = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--app-id') {
      appId = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--driver-script') {
      driverScript = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--test') {
      testPath = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--bench-source') {
      benchSource = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--schema') {
      schema = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--queries') {
      queries = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--pg-image') {
      pgImage = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--pg-host') {
      pgHost = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--runs') {
      runs = parsePositiveIntFlag(requireFlagValue(argv, i, t), t);
      i += 1;
    } else if (t === '--warmup') {
      warmup = parseNonNegativeIntFlag(requireFlagValue(argv, i, t), t);
      i += 1;
    } else if (t === '--workload-id') {
      workloadId = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--dataset-size') {
      datasetSize = parseNonNegativeIntFlag(requireFlagValue(argv, i, t), t);
      i += 1;
    } else if (t === '--baseline') {
      baseline = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--candidate') {
      candidate = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--budget') {
      budget = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--evidence-dir') {
      evidenceDir = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--out') {
      out = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--dart-define') {
      dartDefines.push(requireFlagValue(argv, i, t));
      i += 1;
    } else if (t === '--flavor') {
      flavor = requireFlagValue(argv, i, t);
      i += 1;
    } else if (t === '--allow-physical-device') {
      allowPhysicalDevice = true;
    } else if (t === '--allow-physical-hardware') {
      allowPhysicalHardware = true;
    } else if (t === '--trace-to-file') {
      traceToFile = true;
    } else if (t === '--no-caffeinate') {
      caffeinate = false;
    } else if (t === '--skip-readiness-check') {
      skipReadinessCheck = true;
    } else if (t === '--json') {
      json = true;
    } else {
      throw new ValidationError(`Unknown argument: ${t}`, 'INVALID_CLI_ARGUMENT');
    }
  }

  return {
    help: false,
    json,
    opts: {
      dartDefines,
      allowPhysicalDevice,
      allowPhysicalHardware,
      traceToFile,
      caffeinate,
      skipReadinessCheck,
      ...(suite !== undefined ? { suite } : {}),
      ...(appDir !== undefined ? { appDir } : {}),
      ...(target !== undefined ? { target } : {}),
      ...(platform !== undefined ? { platform } : {}),
      ...(mode !== undefined ? { mode } : {}),
      ...(appId !== undefined ? { appId } : {}),
      ...(driverScript !== undefined ? { driverScript } : {}),
      ...(testPath !== undefined ? { testPath } : {}),
      ...(benchSource !== undefined ? { benchSource } : {}),
      ...(schema !== undefined ? { schema } : {}),
      ...(queries !== undefined ? { queries } : {}),
      ...(pgImage !== undefined ? { pgImage } : {}),
      ...(pgHost !== undefined ? { pgHost } : {}),
      ...(runs !== undefined ? { runs } : {}),
      ...(warmup !== undefined ? { warmup } : {}),
      ...(workloadId !== undefined ? { workloadId } : {}),
      ...(datasetSize !== undefined ? { datasetSize } : {}),
      ...(baseline !== undefined ? { baseline } : {}),
      ...(candidate !== undefined ? { candidate } : {}),
      ...(budget !== undefined ? { budget } : {}),
      ...(evidenceDir !== undefined ? { evidenceDir } : {}),
      ...(out !== undefined ? { out } : {}),
      ...(flavor !== undefined ? { flavor } : {}),
    },
  };
}

export async function runPerfCli(argv: readonly string[]): Promise<number> {
  try {
    const parsed = parsePerfCliArgs(argv);
    if (parsed.help) {
      console.log(
        'Usage: run_perf_bench.sh --suite <startup|ui-profile|leaks|size|sqlite|postgres|compare> [--app-dir <dir>] [--target macos|<udid>|emulator-5554] [--mode profile|release] [--runs 5] [--warmup 1] [--baseline <json>] [--candidate <json>] [--budget <json>] [--out <json>] [--json]',
      );
      return 0;
    }
    const result = await runPerfBenchmark(parsed.opts);
    if (parsed.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`${result.verdict}: suite=${result.suite} runId=${result.runId}`);
      if (result.failureDetail || result.reason) {
        console.log(result.failureDetail ?? result.reason);
      }
    }
    if (result.verdict === 'FAIL') return 1;
    if (result.verdict === 'INCONCLUSIVE' || result.verdict === 'UNVERIFIED') return 2;
    return 0;
  } catch (err: unknown) {
    const code = getErrorCode(err) ?? 'RUNNER_ERROR';
    const cat = getErrorCategory(err) ?? classifyFailure(code);
    console.error(`ERROR [${code} | ${cat}]: ${getErrorMessage(err)}`);
    return 1;
  }
}

if (isDirectRun(import.meta.url)) {
  const code = await runPerfCli(process.argv.slice(2));
  if (code !== 0) process.exitCode = code;
}
