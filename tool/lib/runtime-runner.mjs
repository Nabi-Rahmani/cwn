#!/usr/bin/env node
/**
 * tool/lib/runtime-runner.mjs
 * Deterministic, provider-independent Flutter & Maestro Runtime Verification Orchestrator (v1.2.0).
 *
 * Enforces:
 * - Cross-platform target normalization (macos, windows, ios-simulator, android-emulator) & physical device refusal
 * - Platform readiness preflight checks + Darwin caffeinate (-di -w) owned-process sleep guard
 * - Unique per-run disposable storage (host tmp or Android app-sandbox run-as bridge) with ownership markers
 * - Runtime confirmation via `.cwn-app-confirmed.json` + optional host sqlite3 PRAGMA verification
 * - Atomic per-target concurrency locking with dead-PID stale lock recovery
 * - Bounded startup & execution timeouts with process-group termination
 * - Integrated `--driver flutter-test` and `--driver maestro` execution
 * - Separate `--record-continuous` (native OS video + ffprobe check) vs `--record-reel` (ffmpeg PNG reel)
 * - Explicit failure classification (`application` vs `infrastructure` vs `safety`)
 * - Guaranteed owned-resource cleanup across normal completion, failure, timeout, and SIGINT/SIGTERM
 */

import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CANONICAL_PLATFORMS,
  checkTargetReadiness,
  classifyFailure,
  cleanupAndroidSandboxRun,
  copyFilesIfDirExists,
  findExecutable,
  isPidAlive,
  killProcessGroup,
  probeVideoFile,
  pullAndroidSandboxRun,
  resolveTargetPlatform,
  runQuickExec,
  safeFirstLine,
  startContinuousRecording,
  startDarwinCaffeinate,
  stopAndValidateContinuousRecording,
  stopDarwinCaffeinate,
  validateAppId,
  verifyAndroidSandboxConfirmation,
  verifySqliteFile,
} from './runtime-platforms.mjs';

export { CANONICAL_PLATFORMS, classifyFailure, probeVideoFile, resolveTargetPlatform };

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const FORBIDDEN_FLAVORS = new Set(['prod', 'production', 'release', 'store', 'live']);
const REMOTE_PROD_URL_RE = /https?:\/\/[a-z0-9-]+\.supabase\.co\b/i;

export class RuntimeSafetyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RuntimeSafetyError';
    this.code = code;
    this.category = classifyFailure(code);
  }
}

async function lstatOrNull(p) {
  try {
    return await lstat(p);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function sanitizeTarget(target) {
  return String(target).replace(/[^A-Za-z0-9._-]+/g, '_');
}

function isInsideDir(candidateAbs, parentAbs) {
  const rel = path.relative(parentAbs, candidateAbs);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Validates safety invariants BEFORE spawning any application process.
 */
export async function validateSafetyPreflight(opts) {
  if (opts.flavor && FORBIDDEN_FLAVORS.has(String(opts.flavor).toLowerCase())) {
    throw new RuntimeSafetyError(
      'UNSAFE_FLAVOR',
      `Refusing to run automated runtime verification against forbidden flavor "${opts.flavor}".`,
    );
  }

  for (const def of opts.dartDefines ?? []) {
    if (REMOTE_PROD_URL_RE.test(def)) {
      throw new RuntimeSafetyError(
        'UNSAFE_PRODUCTION_URL',
        `Refusing remote production Supabase URL in --dart-define: ${def}`,
      );
    }
    if (/^CWN_VIRTUAL_HARDWARE=false$/i.test(def) && !opts.allowPhysicalHardware) {
      throw new RuntimeSafetyError(
        'PHYSICAL_HARDWARE_BLOCKED',
        'Disabling CWN_VIRTUAL_HARDWARE requires explicit --allow-physical-hardware human approval.',
      );
    }
  }
  const envSupabase = process.env.SUPABASE_URL ?? '';
  if (envSupabase && REMOTE_PROD_URL_RE.test(envSupabase)) {
    throw new RuntimeSafetyError(
      'UNSAFE_PRODUCTION_URL',
      `Refusing remote production SUPABASE_URL in environment: ${envSupabase}`,
    );
  }

  const canonicalTmp = await realpath(os.tmpdir());
  const canonicalHome = await realpath(os.homedir());
  const canonicalApp = await realpath(path.resolve(opts.appDir));

  if (opts.dataDir) {
    const requested = path.resolve(opts.dataDir);
    const st = await lstatOrNull(requested);
    let canonicalTarget;
    if (st) {
      if (st.isSymbolicLink()) {
        throw new RuntimeSafetyError(
          'UNSAFE_STORAGE_PATH',
          `Refusing symlinked CWN_DATA_DIR: ${opts.dataDir}`,
        );
      }
      canonicalTarget = await realpath(requested);
    } else {
      const parent = path.dirname(requested);
      const parentSt = await lstatOrNull(parent);
      const canonicalParent = parentSt ? await realpath(parent) : parent;
      canonicalTarget = path.join(canonicalParent, path.basename(requested));
    }

    if (
      !isInsideDir(canonicalTarget, canonicalTmp) ||
      canonicalTarget === canonicalHome ||
      isInsideDir(canonicalTarget, path.join(canonicalHome, 'Library')) ||
      isInsideDir(canonicalTarget, path.join(canonicalHome, 'Documents')) ||
      isInsideDir(canonicalTarget, canonicalApp)
    ) {
      throw new RuntimeSafetyError(
        'UNSAFE_STORAGE_PATH',
        `CWN_DATA_DIR must resolve strictly inside OS temporary storage (${canonicalTmp}), got: ${canonicalTarget}`,
      );
    }
  }
}

export async function acquireTargetLock({ lockDir, target, runId }) {
  await mkdir(lockDir, { recursive: true });
  const lockPath = path.join(lockDir, `${sanitizeTarget(target)}.lock`);
  const payload = `${JSON.stringify(
    {
      system: 'codewithnabi-engineering-system',
      target,
      runId,
      pid: process.pid,
      acquiredAtUtc: new Date().toISOString(),
    },
    null,
    2,
  )}\n`;

  let recoveredStaleLock = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fh = await open(lockPath, 'wx');
      await fh.writeFile(payload, 'utf8');
      await fh.close();
      return { lockPath, recoveredStaleLock };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let existing = null;
      try {
        existing = JSON.parse(await readFile(lockPath, 'utf8'));
      } catch {
        existing = null;
      }
      if (existing && isPidAlive(existing.pid)) {
        throw new RuntimeSafetyError(
          'LOCK_CONFLICT',
          `Target "${target}" is locked by active run ${existing.runId} (PID ${existing.pid}). Wait for completion or inspect ${lockPath}.`,
        );
      }
      recoveredStaleLock = {
        staleRunId: existing?.runId ?? 'unknown',
        stalePid: existing?.pid ?? null,
        recoveredAtUtc: new Date().toISOString(),
      };
      await rm(lockPath, { force: true });
    }
  }

  throw new RuntimeSafetyError('LOCK_CONFLICT', `Unable to acquire lock for target "${target}".`);
}

export async function releaseOwnedLock({ lockPath, runId }) {
  if (!lockPath) return false;
  const st = await lstatOrNull(lockPath);
  if (!st || !st.isFile()) return false;
  try {
    const existing = JSON.parse(await readFile(lockPath, 'utf8'));
    if (existing.runId !== runId || existing.pid !== process.pid) {
      return false;
    }
    await rm(lockPath, { force: true });
    return true;
  } catch {
    return false;
  }
}

async function cleanupOwnedDataDir({ dataDir, runId }) {
  if (!dataDir) return { removed: false, reason: 'no_data_dir' };
  const markerPath = path.join(dataDir, '.cwn-disposable-runtime');
  const st = await lstatOrNull(markerPath);
  if (!st || !st.isFile() || st.isSymbolicLink()) {
    return { removed: false, reason: 'missing_marker_refused' };
  }
  try {
    const marker = JSON.parse(await readFile(markerPath, 'utf8'));
    if (marker.runId !== runId || marker.disposable !== true) {
      return { removed: false, reason: 'marker_owner_mismatch' };
    }
    await rm(dataDir, { recursive: true, force: true });
    if (path.basename(dataDir) === 'data' && path.basename(path.dirname(dataDir)) === runId) {
      await rmdir(path.dirname(dataDir)).catch(() => {});
    }
    return { removed: true, reason: 'owned_disposable_removed' };
  } catch {
    return { removed: false, reason: 'marker_parse_error' };
  }
}

async function verifyHostIsolationConfirmation({ dataDir, runId }) {
  const confirmPath = path.join(dataDir, '.cwn-app-confirmed.json');
  const st = await lstatOrNull(confirmPath);
  if (!st || !st.isFile() || st.isSymbolicLink()) {
    return {
      ok: false,
      reason: 'App did not write .cwn-app-confirmed.json inside CWN_DATA_DIR (isolation unconfirmed).',
      data: null,
    };
  }
  let data;
  try {
    data = JSON.parse(await readFile(confirmPath, 'utf8'));
  } catch (err) {
    return { ok: false, reason: `Malformed .cwn-app-confirmed.json: ${err.message}`, data: null };
  }
  const canonicalExpected = await realpath(dataDir);
  let canonicalActual = null;
  if (typeof data.resolvedDataDir === 'string' && data.resolvedDataDir) {
    try {
      canonicalActual = await realpath(data.resolvedDataDir);
    } catch {
      canonicalActual = null;
    }
  }
  if (data.runId !== runId) {
    return {
      ok: false,
      reason: `Isolation runId mismatch: expected "${runId}", got "${data.runId}".`,
      data,
    };
  }
  if (canonicalActual !== canonicalExpected) {
    return {
      ok: false,
      reason: `App resolvedDataDir "${data.resolvedDataDir}" did not match canonical CWN_DATA_DIR "${canonicalExpected}".`,
      data,
    };
  }
  if (typeof data.dbPath === 'string' && data.dbPath) {
    const dbSt = await lstatOrNull(data.dbPath);
    if (!dbSt || dbSt.isSymbolicLink()) {
      return {
        ok: false,
        reason: `Confirmed dbPath does not exist or is a symlink: ${data.dbPath}`,
        data,
      };
    }
    const canonicalDb = await realpath(data.dbPath);
    if (!isInsideDir(canonicalDb, canonicalExpected)) {
      return {
        ok: false,
        reason: `Database path "${canonicalDb}" escaped disposable CWN_DATA_DIR "${canonicalExpected}".`,
        data,
      };
    }
  }
  return { ok: true, reason: 'verified', data };
}

async function verifyScreenshots({ screenshotsDir, minRequired }) {
  const st = await lstatOrNull(screenshotsDir);
  const valid = [];
  const invalid = [];

  if (st?.isDirectory()) {
    const entries = (await readdir(screenshotsDir, { withFileTypes: true }))
      .filter((e) => e.isFile() && e.name.endsWith('.png'))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const abs = path.join(screenshotsDir, entry.name);
      const bytes = await readFile(abs);
      if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
        valid.push({ name: entry.name, path: abs, bytes: bytes.length });
      } else {
        invalid.push({ name: entry.name, path: abs, bytes: bytes.length, reason: 'invalid_png_signature' });
      }
    }
  }

  const ok = invalid.length === 0 && valid.length >= minRequired;
  return { ok, minRequired, valid, invalid };
}

async function findMaestroFailureScreenshots(maestroDebugDir, screenshotsDir) {
  const found = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        await walk(full);
      } else if (e.isFile() && e.name.endsWith('.png') && e.name.includes('screenshot')) {
        found.push(full);
      }
    }
  }
  await walk(maestroDebugDir);
  let idx = 0;
  for (const src of found) {
    idx += 1;
    const dest = path.join(screenshotsDir, idx === 1 ? 'FAILURE_maestro.png' : `FAILURE_maestro_${idx}.png`);
    await writeFile(dest, await readFile(src));
  }
  return found.length;
}

async function buildScreenshotReel({ screenshots, recordingsDir }) {
  const stepPngs = screenshots.filter((s) => !s.name.startsWith('FAILURE_'));
  const sourceList = stepPngs.length > 0 ? stepPngs : screenshots;
  if (sourceList.length === 0) {
    return { created: false, recordingType: 'none', reason: 'no_valid_pngs', mp4Path: null, gifPath: null };
  }
  const ffmpegPath = findExecutable('ffmpeg');
  if (!ffmpegPath) {
    return { created: false, recordingType: 'none', reason: 'ffmpeg_not_installed', mp4Path: null, gifPath: null };
  }

  await mkdir(recordingsDir, { recursive: true });
  const concatFile = path.join(recordingsDir, 'frames.ffconcat');
  const lines = ['ffconcat version 1.0'];
  for (const item of sourceList) {
    lines.push(`file '${item.path.replaceAll("'", "'\\''")}'`);
    lines.push('duration 2.0');
  }
  lines.push(`file '${sourceList[sourceList.length - 1].path.replaceAll("'", "'\\''")}'`);
  await writeFile(concatFile, `${lines.join('\n')}\n`);

  const mp4Path = path.join(recordingsDir, 'walkthrough.mp4');
  const gifPath = path.join(recordingsDir, 'walkthrough.gif');

  try {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatFile,
        '-vf',
        'scale=max(2\\,trunc(iw/2)*2):max(2\\,trunc(ih/2)*2),format=yuv420p',
        '-r',
        '30',
        '-c:v',
        'libx264',
        '-movflags',
        '+faststart',
        mp4Path,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], timeout: 30000 },
    );
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatFile,
        '-vf',
        'fps=1,scale=960:-1:flags=lanczos',
        gifPath,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], timeout: 30000 },
    );
    return {
      created: true,
      recordingType: 'screenshot_reel',
      note: 'Screenshot-based evidence reel stitched from captured step PNGs via ffmpeg (NOT a continuous screen recording).',
      frameCount: sourceList.length,
      mp4Path,
      gifPath,
    };
  } catch (err) {
    return {
      created: false,
      recordingType: 'none',
      reason: `ffmpeg_error: ${err.message}`,
      mp4Path: null,
      gifPath: null,
    };
  }
}

async function runBoundedProcess({
  bin,
  args,
  cwd,
  env,
  startupTimeoutSec,
  timeoutSec,
  onChildCreated,
}) {
  const stdoutChunks = [];
  const stderrChunks = [];
  let gotFirstOutput = false;
  let timedOutKind = null;

  const exitCode = await new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
    if (onChildCreated) onChildCreated(child);

    const startupTimer = setTimeout(() => {
      if (!gotFirstOutput) {
        timedOutKind = 'STARTUP_TIMEOUT';
        killProcessGroup(child.pid, 'SIGTERM');
        setTimeout(() => killProcessGroup(child.pid, 'SIGKILL'), 1500).unref();
      }
    }, startupTimeoutSec * 1000);
    startupTimer.unref();

    const execTimer = setTimeout(() => {
      timedOutKind = 'EXECUTION_TIMEOUT';
      killProcessGroup(child.pid, 'SIGTERM');
      setTimeout(() => killProcessGroup(child.pid, 'SIGKILL'), 1500).unref();
    }, timeoutSec * 1000);
    execTimer.unref();

    child.stdout.on('data', (chunk) => {
      gotFirstOutput = true;
      clearTimeout(startupTimer);
      stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      gotFirstOutput = true;
      clearTimeout(startupTimer);
      stderrChunks.push(chunk);
    });

    child.on('error', (err) => {
      clearTimeout(startupTimer);
      clearTimeout(execTimer);
      stderrChunks.push(Buffer.from(`SPAWN_ERROR: ${err.message}\n`));
      resolve(127);
    });

    child.on('close', (code, signal) => {
      clearTimeout(startupTimer);
      clearTimeout(execTimer);
      if (signal && code === null) resolve(128);
      else resolve(code ?? 1);
    });
  });

  return {
    exitCode,
    timedOutKind,
    stdout: Buffer.concat(stdoutChunks),
    stderr: Buffer.concat(stderrChunks),
  };
}

function renderMarkdownReport(meta) {
  const acRows =
    meta.acceptanceCriteria.length > 0
      ? meta.acceptanceCriteria
          .map(
            (ac) =>
              `| ${ac} | ${meta.verdict} | Exit code ${meta.processExitCode}; isolation ${meta.isolation.ok ? 'PASS' : 'FAIL'}; screenshots ${meta.screenshots.valid.length} |`,
          )
          .join('\n')
      : `| N/A | ${meta.verdict} | No explicit --ac list provided |`;

  const screenshotList =
    meta.screenshots.valid.length > 0
      ? meta.screenshots.valid.map((s) => `- \`screenshots/${s.name}\` (${s.bytes} bytes)`).join('\n')
      : '- None captured';

  const continuousLine = meta.continuousRecording?.created
    ? `- **Continuous Video (\`continuous_screen_recording\`):** \`${path.basename(meta.continuousRecording.mp4Path)}\` (${meta.continuousRecording.bytes} bytes, ${meta.continuousRecording.codec}, ${meta.continuousRecording.width}x${meta.continuousRecording.height}, ${meta.continuousRecording.durationSeconds}s, ${meta.continuousRecording.frameCount ?? '?'} frames)`
    : `- **Continuous Video:** none (${meta.continuousRecording?.reason ?? 'not_requested'})`;

  const reelLine = meta.recording.created
    ? `- **Screenshot Reel (\`screenshot_reel\` — NOT continuous video):** \`${path.basename(meta.recording.mp4Path)}\` & \`${path.basename(meta.recording.gifPath)}\` (${meta.recording.frameCount} PNG frames stitched via ffmpeg)`
    : `- **Screenshot Reel:** none (${meta.recording.reason})`;

  const sqliteLine = meta.sqliteVerification?.checked
    ? `${meta.sqliteVerification.ok ? 'PASS' : 'FAIL'} (${meta.sqliteVerification.reason}; rows=${JSON.stringify(meta.sqliteVerification.rowCounts ?? {})})`
    : `not_run (${meta.sqliteVerification?.reason ?? 'not_requested'})`;

  const failureNote = meta.failureCode
    ? `- **Failure Code:** \`${meta.failureCode}\` (category: \`${meta.failureCategory}\`)\n- **Failure Detail:** ${meta.failureDetail}`
    : '- None';

  return [
    '# Runtime Verification Report',
    '',
    `- **Run ID:** \`${meta.runId}\``,
    `- **Timestamp (UTC):** \`${meta.startedAtUtc}\``,
    `- **Git Commit SHA:** \`${meta.git.commit ?? 'N/A'}\` (branch: \`${meta.git.branch ?? 'N/A'}\`, dirty files: \`${meta.git.dirtyCount ?? 'N/A'}\`)`,
    `- **Spec / Work Item:** \`${meta.specId ?? 'N/A'}\``,
    `- **Acceptance Criteria:** \`${meta.acceptanceCriteria.join(', ') || 'N/A'}\``,
    `- **Verdict:** **${meta.verdict}**${meta.failureCategory ? ` (failure category: \`${meta.failureCategory}\`)` : ''}`,
    '',
    '## 1. Runtime Environment & Isolation Proof',
    '',
    '| Field | Value |',
    '|---|---|',
    `| Canonical Platform | \`${meta.platform}\` |`,
    `| Target Device ID | \`${meta.deviceId}\` (${meta.device?.model ?? 'N/A'}; ${meta.device?.osVersion ?? 'N/A'}) |`,
    `| Driver | \`${meta.driver}\` |`,
    `| Isolation Mode | \`${meta.isolationMode}\` |`,
    `| Host OS | \`${meta.environment.os}\` |`,
    `| Flutter / Dart SDK | \`${meta.environment.flutterVersion ?? 'N/A'}\` / \`${meta.environment.dartVersion ?? 'N/A'}\` |`,
    `| Fixture / Seed ID | \`${meta.fixtureId}\` |`,
    `| Virtual Hardware Enforced | \`${meta.virtualHardware}\` |`,
    `| App Isolation Confirmed | **${meta.isolation.ok ? 'PASS' : 'FAIL'}** (${meta.isolation.reason}) |`,
    `| SQLite Verification | \`${sqliteLine}\` |`,
    `| Darwin Caffeinate | active=\`${meta.caffeinate?.active ?? false}\`, cleanedUp=\`${meta.caffeinate?.cleanedUp ?? true}\` |`,
    `| Stale Lock Recovery | \`${meta.recoveredStaleLock ? JSON.stringify(meta.recoveredStaleLock) : 'none'}\` |`,
    `| Post-Run Cleanup | Data removed: \`${meta.cleanup.dataDirRemoved}\` (${meta.cleanup.dataDirReason}); Lock released: \`${meta.cleanup.lockReleased}\` |`,
    '',
    '## 2. Exact Command Executed',
    '',
    '```bash',
    meta.commandDisplay,
    '```',
    `- **Exit Code:** \`${meta.processExitCode}\` | **Duration:** \`${meta.durationSeconds}s\``,
    '',
    '## 3. Failures / Anomalies',
    '',
    failureNote,
    '',
    '## 4. Acceptance Criteria Matrix',
    '',
    '| AC ID | Status | Evidence Summary |',
    '|---|---|---|',
    acRows,
    '',
    '## 5. Captured Visual & Log Artifacts',
    '',
    '### Screenshots',
    screenshotList,
    '',
    '### Recordings (Continuous Video vs. Screenshot Reel)',
    continuousLine,
    reelLine,
    '',
    '### Logs',
    '- `logs/command.stdout.log`',
    '- `logs/command.stderr.log`',
    '',
    '## 6. Known Limitations & Manual Verification Required',
    '',
    '- Screenshots verify visual layout at capture instants only; functional and database durability claims depend strictly on the paired executable assertions.',
    '- Virtual hardware/printer adapters prove command generation and app state transitions only — they do **not** prove physical printer alignment, DPI calibration, or OS spooler hardware compatibility.',
    `- Untested platforms for this run (explicitly **UNVERIFIED**): ${meta.unverifiedPlatforms.join(', ')}.`,
    '',
  ].join('\n');
}

export async function runRuntimeVerification(rawOpts) {
  const startedAt = Date.now();
  const startedAtUtc = new Date(startedAt).toISOString();
  const runId = rawOpts.runId ?? `${startedAtUtc.replaceAll(':', '-').replaceAll('.', '-')}-${randomUUID().slice(0, 8)}`;
  const appDir = path.resolve(rawOpts.appDir ?? process.cwd());
  const rawTarget = rawOpts.target ?? 'macos';
  const driver = rawOpts.driver ?? 'flutter-test';
  const testPath = rawOpts.testPath ?? 'integration_test/app_runtime_test.dart';
  const flowPath = rawOpts.flowPath ? path.resolve(appDir, rawOpts.flowPath) : null;
  const appId = rawOpts.appId ?? null;
  const buildApp = Boolean(rawOpts.buildApp);
  const fixtureId = rawOpts.fixtureId ?? 'default';
  const specId = rawOpts.specId ?? null;
  const acceptanceCriteria = (rawOpts.acceptanceCriteria ?? []).filter(Boolean);
  const timeoutSec = Number(rawOpts.timeoutSec ?? 300);
  const startupTimeoutSec = Number(rawOpts.startupTimeoutSec ?? 120);
  const requireScreenshots = Number(rawOpts.requireScreenshots ?? 1);
  const requireIsolation = rawOpts.requireIsolation !== false;
  const recordReel = Boolean(rawOpts.recordReel);
  const recordContinuous = Boolean(rawOpts.recordContinuous);
  const verifySqlite = Boolean(rawOpts.verifySqlite || driver === 'maestro');
  const uninstallAfter = Boolean(rawOpts.uninstallAfter || driver === 'maestro');
  const useCaffeinate = rawOpts.caffeinate !== false;
  const allowPhysicalHardware = Boolean(rawOpts.allowPhysicalHardware);
  const allowPhysicalDevice = Boolean(rawOpts.allowPhysicalDevice);
  const virtualHardware = !allowPhysicalHardware;
  const dartDefines = [...(rawOpts.dartDefines ?? [])];

  // 1. Resolve canonical platform & block physical devices/ambiguous targets
  const { platform, deviceId } = resolveTargetPlatform({
    target: rawTarget,
    explicitPlatform: rawOpts.platform ?? null,
    allowPhysicalDevice,
    SafetyErrorClass: RuntimeSafetyError,
  });

  if (!['flutter-test', 'maestro'].includes(driver)) {
    throw new RuntimeSafetyError('UNSUPPORTED_DRIVER', `Unsupported --driver "${driver}". Use flutter-test or maestro.`);
  }
  if (driver === 'maestro') {
    if (!['ios-simulator', 'android-emulator'].includes(platform)) {
      throw new RuntimeSafetyError(
        'UNSUPPORTED_DRIVER',
        `Maestro driver is only supported on mobile targets (ios-simulator, android-emulator), got "${platform}".`,
      );
    }
    if (!flowPath && !rawOpts.customCommand) {
      throw new RuntimeSafetyError('RUNNER_ERROR', '--driver maestro requires --flow <path-to-yaml>.');
    }
    if (!appId && !rawOpts.customCommand) {
      throw new RuntimeSafetyError('RUNNER_ERROR', '--driver maestro requires --app-id <bundle-or-package-id>.');
    }
  }

  const requestedIsoMode = rawOpts.isolationMode ?? 'auto';
  const isolationMode =
    requestedIsoMode === 'auto'
      ? platform === 'android-emulator'
        ? 'app_sandbox'
        : 'host'
      : requestedIsoMode;

  if (isolationMode === 'app_sandbox' && !appId && !rawOpts.sandboxBridge) {
    throw new RuntimeSafetyError(
      'RUNNER_ERROR',
      'Android app_sandbox isolation requires --app-id <applicationId> so run-as can bridge and verify isolated storage.',
    );
  }

  if (appId) {
    validateAppId(appId, RuntimeSafetyError);
  }

  // 2. Fail-closed safety preflight
  await validateSafetyPreflight({
    appDir,
    flavor: rawOpts.flavor,
    dartDefines,
    dataDir: rawOpts.dataDir,
    allowPhysicalHardware,
  });

  // 3. Platform readiness check (skipped only for synthetic unit-test customCommand or explicit skip)
  let deviceInfo = { ok: true, platform, deviceId, model: deviceId, osVersion: null, simctlDisplayArg: null };
  if (!rawOpts.customCommand && !rawOpts.skipReadinessCheck) {
    deviceInfo = await checkTargetReadiness({
      platform,
      deviceId,
      SafetyErrorClass: RuntimeSafetyError,
    });
  }

  const canonicalTmp = await realpath(os.tmpdir());
  const lockDir = path.resolve(rawOpts.lockDir ?? path.join(canonicalTmp, 'cwn-runtime', 'locks'));
  const dataDir = rawOpts.dataDir
    ? path.resolve(rawOpts.dataDir)
    : path.join(canonicalTmp, 'cwn-runtime', runId, 'data');
  const evidenceDir = rawOpts.evidenceDir
    ? path.resolve(rawOpts.evidenceDir)
    : path.join(canonicalTmp, 'cwn-runtime-evidence', runId);

  const logsDir = path.join(evidenceDir, 'logs');
  const screenshotsDir = path.join(evidenceDir, 'screenshots');
  const recordingsDir = path.join(evidenceDir, 'recordings');

  // 4. Acquire atomic per-target lock BEFORE creating resources or spawning children
  const { lockPath, recoveredStaleLock } = await acquireTargetLock({ lockDir, target: deviceId, runId });

  let activeChild = null;
  let interruptedSignal = null;
  let failureCode = null;
  let failureDetail = null;
  let processExitCode = null;
  let isolation = { ok: !requireIsolation, reason: requireIsolation ? 'not_checked' : 'check_disabled', data: null };
  let screenshots = { ok: requireScreenshots === 0, minRequired: requireScreenshots, valid: [], invalid: [] };
  let recording = { created: false, recordingType: 'none', reason: 'not_requested', mp4Path: null, gifPath: null };
  let continuousRecording = {
    requested: recordContinuous,
    created: false,
    recordingType: 'none',
    reason: 'not_requested',
    mp4Path: null,
  };
  let sqliteVerification = { checked: false, ok: true, reason: 'not_requested' };
  let cleanup = { dataDirRemoved: false, dataDirReason: 'pending', lockReleased: false };
  let canonicalDataDir = null;
  let sandboxStageDir = null;
  let continuousHandle = null;
  let caffeinateHandle = null;
  let caffeinateInfo = { enabled: false, active: false, pid: null, cleanedUp: true };
  let commandBin = '';
  let commandArgs = [];
  let buildCommandDisplay = null;

  const handleSignal = (sig) => {
    interruptedSignal = sig;
    if (activeChild?.pid) {
      killProcessGroup(activeChild.pid, 'SIGTERM');
      setTimeout(() => killProcessGroup(activeChild.pid, 'SIGKILL'), 1500).unref();
    }
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  try {
    // 5. Start Darwin caffeinate sleep guard (bound to runner PID via -w)
    caffeinateHandle = startDarwinCaffeinate({ enabled: useCaffeinate });
    caffeinateInfo = {
      enabled: caffeinateHandle.enabled,
      active: caffeinateHandle.active,
      pid: caffeinateHandle.pid,
      cleanedUp: !caffeinateHandle.active,
    };

    // 6. Create disposable host directory + ownership marker + evidence dirs
    await mkdir(dataDir, { recursive: true });
    canonicalDataDir = await realpath(dataDir);
    await writeFile(
      path.join(canonicalDataDir, '.cwn-disposable-runtime'),
      `${JSON.stringify(
        {
          system: 'codewithnabi-engineering-system',
          runId,
          ownerPid: process.pid,
          platform,
          target: deviceId,
          isolationMode,
          createdAtUtc: startedAtUtc,
          disposable: true,
        },
        null,
        2,
      )}\n`,
    );
    await mkdir(logsDir, { recursive: true });
    await mkdir(screenshotsDir, { recursive: true });

    const canonicalEvidenceDir = await realpath(evidenceDir);
    const fullDefines = [
      `CWN_RUN_ID=${runId}`,
      `CWN_ISOLATION_MODE=${isolationMode}`,
      `CWN_DATA_DIR=${isolationMode === 'app_sandbox' ? '' : canonicalDataDir}`,
      `CWN_EVIDENCE_DIR=${isolationMode === 'app_sandbox' ? '' : canonicalEvidenceDir}`,
      `CWN_FIXTURE=${fixtureId}`,
      `CWN_VIRTUAL_HARDWARE=${virtualHardware}`,
      'CWN_DISABLE_DESTRUCTIVE_OPS=true',
      ...(appId ? [`CWN_APP_ID=${appId}`] : []),
      ...dartDefines,
    ];

    const sharedEnv = {
      ...process.env,
      CWN_RUN_ID: runId,
      CWN_PLATFORM: platform,
      CWN_ISOLATION_MODE: isolationMode,
      CWN_DATA_DIR: canonicalDataDir,
      CWN_EVIDENCE_DIR: canonicalEvidenceDir,
      CWN_FIXTURE: fixtureId,
      CWN_VIRTUAL_HARDWARE: String(virtualHardware),
      CWN_DISABLE_DESTRUCTIVE_OPS: 'true',
      ...(appId ? { CWN_APP_ID: appId } : {}),
    };

    // 7. Optional build & install step for Maestro driver (fail-fast as BUILD_FAILED / infrastructure)
    let buildFailed = false;
    if (driver === 'maestro' && buildApp && !rawOpts.customCommand) {
      const buildArgs =
        platform === 'ios-simulator'
          ? ['build', 'ios', '--simulator', '--debug']
          : ['build', 'apk', '--debug'];
      if (rawOpts.flavor) buildArgs.push('--flavor', rawOpts.flavor);
      for (const def of fullDefines) buildArgs.push(`--dart-define=${def}`);
      buildCommandDisplay = `flutter ${buildArgs.join(' ')}`;

      const buildRes = await runBoundedProcess({
        bin: 'flutter',
        args: buildArgs,
        cwd: appDir,
        env: sharedEnv,
        startupTimeoutSec,
        timeoutSec,
        onChildCreated: (c) => {
          activeChild = c;
        },
      });
      activeChild = null;
      await writeFile(path.join(logsDir, 'build.stdout.log'), buildRes.stdout);
      await writeFile(path.join(logsDir, 'build.stderr.log'), buildRes.stderr);

      if (interruptedSignal) {
        failureCode = 'INTERRUPTED';
        failureDetail = `Build interrupted by ${interruptedSignal}.`;
        buildFailed = true;
      } else if (buildRes.timedOutKind) {
        failureCode = buildRes.timedOutKind;
        failureDetail = `App build hit ${buildRes.timedOutKind}.`;
        buildFailed = true;
      } else if (buildRes.exitCode !== 0) {
        failureCode = 'BUILD_FAILED';
        failureDetail = `App build exited with status ${buildRes.exitCode}. Inspect logs/build.stderr.log.`;
        processExitCode = buildRes.exitCode;
        buildFailed = true;
      } else {
        // Install safely ONLY onto the targeted simulator/emulator
        try {
          if (platform === 'ios-simulator') {
            try {
              runQuickExec('xcrun', ['simctl', 'uninstall', deviceId, appId], { timeout: 15000 });
            } catch {
              // Not previously installed
            }
            runQuickExec(
              'xcrun',
              ['simctl', 'install', deviceId, path.join(appDir, 'build', 'ios', 'iphonesimulator', 'Runner.app')],
              { timeout: 30000 },
            );
          } else if (platform === 'android-emulator') {
            try {
              runQuickExec('adb', ['-s', deviceId, 'uninstall', appId], { timeout: 15000 });
            } catch {
              // Not previously installed
            }
            const apkName = rawOpts.flavor ? `app-${rawOpts.flavor}-debug.apk` : 'app-debug.apk';
            const apkPath = path.join(appDir, 'build', 'app', 'outputs', 'flutter-apk', apkName);
            runQuickExec('adb', ['-s', deviceId, 'install', '-r', apkPath], { timeout: 30000 });
          }
        } catch (err) {
          failureCode = 'BUILD_FAILED';
          failureDetail = `Failed to install debug build on ${deviceId}: ${err.message}`;
          processExitCode = 1;
          buildFailed = true;
        }
      }
    }

    // 8. Start continuous device recording BEFORE executing test/flow
    if (!buildFailed && recordContinuous) {
      continuousHandle = await startContinuousRecording({
        platform,
        deviceId,
        runId,
        recordingsDir,
        logsDir,
        simctlDisplayArg: deviceInfo.simctlDisplayArg,
        timeoutSec,
        customRecorder: rawOpts.customContinuousRecorder ?? null,
      });
    }

    // 9. Execute runtime driver command
    let timedOutKind = null;
    if (!buildFailed && !interruptedSignal) {
      let runCwd = appDir;
      if (rawOpts.customCommand && rawOpts.customCommand.length > 0) {
        [commandBin, ...commandArgs] = rawOpts.customCommand;
      } else if (driver === 'maestro') {
        const maestroDebugDir = path.join(canonicalEvidenceDir, 'maestro-debug');
        await mkdir(maestroDebugDir, { recursive: true });
        commandBin = 'maestro';
        commandArgs = ['--udid', deviceId, 'test', '--debug-output', maestroDebugDir, flowPath];
        runCwd = screenshotsDir;
      } else {
        commandBin = 'flutter';
        commandArgs = ['test', testPath, '-d', deviceId, '--reporter', 'expanded'];
        if (isolationMode === 'app_sandbox') {
          // Keep APK installed until runner pulls & verifies sandbox evidence, then runner uninstalls cleanly in finally
          commandArgs.push('--no-uninstall');
        }
        if (rawOpts.flavor) commandArgs.push('--flavor', rawOpts.flavor);
        for (const def of fullDefines) commandArgs.push(`--dart-define=${def}`);
      }

      const runRes = await runBoundedProcess({
        bin: commandBin,
        args: commandArgs,
        cwd: runCwd,
        env: sharedEnv,
        startupTimeoutSec,
        timeoutSec,
        onChildCreated: (c) => {
          activeChild = c;
        },
      });
      activeChild = null;
      processExitCode = runRes.exitCode;
      timedOutKind = runRes.timedOutKind;

      await writeFile(path.join(logsDir, 'command.stdout.log'), runRes.stdout);
      await writeFile(path.join(logsDir, 'command.stderr.log'), runRes.stderr);

      // Copy Maestro auto-captured failure screenshots into screenshots/FAILURE_maestro.png
      if (driver === 'maestro' && processExitCode !== 0) {
        await findMaestroFailureScreenshots(path.join(canonicalEvidenceDir, 'maestro-debug'), screenshotsDir);
      }
    }

    // 10. Stop & validate continuous recording (must finalize cleanly before evaluating verdict)
    if (continuousHandle) {
      continuousRecording = await stopAndValidateContinuousRecording(continuousHandle);
      continuousHandle = null;
    }

    // 11. Pull Android app-sandbox artifacts BEFORE cleanup (captures FAILURE_*.png even on test fail!)
    let pulledDataDirForSqlite = canonicalDataDir;
    let sandboxBridgeFailedReason = null;
    if (!buildFailed && isolationMode === 'app_sandbox') {
      sandboxStageDir = path.join(canonicalTmp, 'cwn-runtime-stage', runId);
      const bridgeResult =
        typeof rawOpts.sandboxBridge === 'function'
          ? await rawOpts.sandboxBridge({ deviceId, appId, runId, destDir: sandboxStageDir })
          : await pullAndroidSandboxRun({ deviceId, appId, runId, destDir: sandboxStageDir });

      if (bridgeResult.ok) {
        pulledDataDirForSqlite = bridgeResult.dataDir;
        await copyFilesIfDirExists(bridgeResult.screenshotsDir, screenshotsDir, (n) => n.endsWith('.png'));
        await copyFilesIfDirExists(bridgeResult.logsDir, logsDir);
        if (requireIsolation) {
          isolation = await verifyAndroidSandboxConfirmation({
            pulledDataDir: bridgeResult.dataDir,
            appId,
            runId,
          });
        }
        // Preserve confirmation copy inside evidence/
        try {
          const rawConfirm = await readFile(path.join(bridgeResult.dataDir, '.cwn-app-confirmed.json'));
          await writeFile(path.join(canonicalEvidenceDir, 'app-confirmed.json'), rawConfirm);
        } catch {
          // Handled by isolation check
        }
      } else {
        sandboxBridgeFailedReason = bridgeResult.reason;
        isolation = { ok: false, reason: bridgeResult.reason, data: null };
      }
    } else if (!buildFailed && requireIsolation) {
      isolation = await verifyHostIsolationConfirmation({ dataDir: canonicalDataDir, runId });
      if (isolation.ok) {
        try {
          const rawConfirm = await readFile(path.join(canonicalDataDir, '.cwn-app-confirmed.json'));
          await writeFile(path.join(canonicalEvidenceDir, 'app-confirmed.json'), rawConfirm);
        } catch {
          // Best effort
        }
      }
    }

    // 12. Optional host sqlite3 PRAGMA integrity check on confirmed disposable DB
    if (!buildFailed && verifySqlite && isolation.ok && isolation.data?.dbPath) {
      const dbHostPath =
        isolationMode === 'app_sandbox'
          ? path.join(pulledDataDirForSqlite, path.basename(isolation.data.dbPath))
          : isolation.data.dbPath;
      sqliteVerification = await verifySqliteFile({
        dbFilePath: dbHostPath,
        logPath: path.join(logsDir, 'sqlite_verification.log'),
      });
    }

    // 13. Verify PNG screenshots & optional ffmpeg screenshot_reel
    screenshots = await verifyScreenshots({ screenshotsDir, minRequired: requireScreenshots });
    if (recordReel && screenshots.valid.length > 0) {
      recording = await buildScreenshotReel({ screenshots: screenshots.valid, recordingsDir });
    }

    // 14. Determine verdict & failure classification with strict precedence
    if (failureCode) {
      // Already set during build/install
    } else if (interruptedSignal) {
      failureCode = 'INTERRUPTED';
      failureDetail = `Execution interrupted by ${interruptedSignal}; owned child process group terminated and resources cleaned up.`;
    } else if (timedOutKind === 'STARTUP_TIMEOUT') {
      failureCode = 'STARTUP_TIMEOUT';
      failureDetail = `No runtime output received within startup timeout (${startupTimeoutSec}s).`;
    } else if (timedOutKind === 'EXECUTION_TIMEOUT') {
      failureCode = 'EXECUTION_TIMEOUT';
      failureDetail = `Runtime execution exceeded bounded timeout (${timeoutSec}s).`;
    } else if (processExitCode !== 0) {
      failureCode = driver === 'maestro' ? 'MAESTRO_FLOW_FAILED' : 'RUNTIME_TEST_FAILED';
      failureDetail = `Runtime ${driver} command exited with status ${processExitCode}. Inspect logs/command.stdout.log, logs/command.stderr.log, and any FAILURE_*.png screenshots.`;
    } else if (requireIsolation && !isolation.ok) {
      failureCode = sandboxBridgeFailedReason ? 'SANDBOX_BRIDGE_FAILED' : 'ISOLATION_UNCONFIRMED';
      failureDetail = isolation.reason;
    } else if (verifySqlite && sqliteVerification.checked && !sqliteVerification.ok) {
      failureCode = 'SQLITE_INTEGRITY_FAILED';
      failureDetail = `SQLite integrity verification failed: ${sqliteVerification.reason}`;
    } else if (
      recordContinuous &&
      continuousRecording.requested &&
      continuousRecording.reason !== 'unsupported_on_target_platform' &&
      !continuousRecording.created
    ) {
      failureCode = 'RECORDING_FAILED';
      failureDetail = `Continuous screen recording failed validation: ${continuousRecording.reason}`;
    } else if (!screenshots.ok) {
      failureCode = 'SCREENSHOT_CAPTURE_FAILED';
      failureDetail = `Expected >= ${requireScreenshots} valid PNG screenshot(s); found ${screenshots.valid.length} valid and ${screenshots.invalid.length} invalid.`;
    }
  } finally {
    process.off('SIGINT', handleSignal);
    process.off('SIGTERM', handleSignal);

    if (activeChild?.pid && isPidAlive(activeChild.pid)) {
      killProcessGroup(activeChild.pid, 'SIGKILL');
    }
    if (continuousHandle) {
      await stopAndValidateContinuousRecording(continuousHandle).catch(() => {});
    }

    // Clean owned sandbox & device app state
    let sandboxClean = null;
    if (isolationMode === 'app_sandbox' && appId && !rawOpts.sandboxBridge && !rawOpts.customCommand) {
      sandboxClean = cleanupAndroidSandboxRun({
        deviceId,
        appId,
        runId,
        uninstall: true,
      });
    } else if (platform === 'ios-simulator' && appId && uninstallAfter && !rawOpts.customCommand) {
      try {
        runQuickExec('xcrun', ['simctl', 'terminate', deviceId, appId], { timeout: 8000 });
      } catch {
        // Already stopped
      }
      try {
        runQuickExec('xcrun', ['simctl', 'uninstall', deviceId, appId], { timeout: 15000 });
      } catch {
        // Already absent
      }
    }

    if (sandboxStageDir) {
      await rm(sandboxStageDir, { recursive: true, force: true }).catch(() => {});
    }

    const dirClean = await cleanupOwnedDataDir({ dataDir: canonicalDataDir, runId });
    const lockReleased = await releaseOwnedLock({ lockPath, runId });
    if (caffeinateHandle) {
      const stopRes = await stopDarwinCaffeinate(caffeinateHandle);
      caffeinateInfo = {
        enabled: caffeinateHandle.enabled,
        active: stopRes.active,
        pid: stopRes.pid,
        cleanedUp: stopRes.cleanedUp,
      };
    }

    cleanup = {
      dataDirRemoved: sandboxClean ? dirClean.removed && sandboxClean.removed : dirClean.removed,
      dataDirReason: sandboxClean ? `${dirClean.reason}; ${sandboxClean.reason}` : dirClean.reason,
      lockReleased,
      caffeinateStopped: caffeinateInfo.cleanedUp,
    };
  }

  const durationSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(2));
  const verdict = failureCode ? 'FAIL' : 'PASS';
  const failureCategory = classifyFailure(failureCode);
  const unverifiedPlatforms = CANONICAL_PLATFORMS.filter((p) => p !== platform);

  const meta = {
    schemaVersion: 2,
    system: 'codewithnabi-engineering-system',
    runId,
    startedAtUtc,
    durationSeconds,
    verdict,
    failureCode,
    failureCategory,
    failureDetail,
    processExitCode,
    platform,
    deviceId,
    target: deviceId,
    device: {
      model: deviceInfo.model,
      osVersion: deviceInfo.osVersion,
      simctlDisplayArg: deviceInfo.simctlDisplayArg ?? null,
    },
    driver,
    isolationMode,
    appId,
    fixtureId,
    specId,
    acceptanceCriteria,
    virtualHardware,
    appDir,
    evidenceDir,
    buildCommandDisplay,
    commandDisplay: commandBin ? [commandBin, ...commandArgs].join(' ') : buildCommandDisplay ?? '',
    git: {
      commit: safeFirstLine('git', ['rev-parse', '--short', 'HEAD'], appDir),
      commitFull: safeFirstLine('git', ['rev-parse', 'HEAD'], appDir),
      branch: safeFirstLine('git', ['rev-parse', '--abbrev-ref', 'HEAD'], appDir),
      dirtyCount: (() => {
        try {
          const out = execFileSync('git', ['status', '--porcelain'], {
            cwd: appDir,
            stdio: ['ignore', 'pipe', 'ignore'],
            encoding: 'utf8',
          }).trim();
          return out ? out.split('\n').length : 0;
        } catch {
          return null;
        }
      })(),
    },
    environment: {
      os: `${os.platform()} ${os.release()} (${os.arch()})`,
      flutterVersion: safeFirstLine('flutter', ['--version']),
      dartVersion: safeFirstLine('dart', ['--version']),
      maestroVersion: driver === 'maestro' ? safeFirstLine('maestro', ['--version']) : null,
    },
    caffeinate: caffeinateInfo,
    isolation,
    sqliteVerification,
    recoveredStaleLock,
    screenshots,
    continuousRecording,
    recording,
    cleanup,
    unverifiedPlatforms,
  };

  await writeFile(path.join(evidenceDir, 'run-meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  await writeFile(path.join(evidenceDir, 'runtime-report.md'), renderMarkdownReport(meta));

  return meta;
}

function parseCliArgs(argv) {
  const opts = {
    dartDefines: [],
    acceptanceCriteria: [],
    requireIsolation: true,
    recordReel: false,
    recordContinuous: false,
    buildApp: false,
    verifySqlite: false,
    uninstallAfter: false,
    caffeinate: true,
    skipReadinessCheck: false,
    allowPhysicalHardware: false,
    allowPhysicalDevice: false,
    json: false,
  };

  function nextVal(flag, idx) {
    if (idx + 1 >= argv.length) throw new Error(`Missing value for ${flag}`);
    return argv[idx + 1];
  }

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      opts.help = true;
      return opts;
    }
    if (token === '--app-dir') {
      opts.appDir = nextVal(token, i++);
    } else if (token === '--target') {
      opts.target = nextVal(token, i++);
    } else if (token === '--platform') {
      opts.platform = nextVal(token, i++);
    } else if (token === '--driver') {
      opts.driver = nextVal(token, i++);
    } else if (token === '--test') {
      opts.testPath = nextVal(token, i++);
    } else if (token === '--flow') {
      opts.flowPath = nextVal(token, i++);
    } else if (token === '--app-id') {
      opts.appId = nextVal(token, i++);
    } else if (token === '--build-app') {
      opts.buildApp = true;
    } else if (token === '--isolation-mode') {
      opts.isolationMode = nextVal(token, i++);
    } else if (token === '--fixture') {
      opts.fixtureId = nextVal(token, i++);
    } else if (token === '--spec') {
      opts.specId = nextVal(token, i++);
    } else if (token === '--ac') {
      opts.acceptanceCriteria.push(
        ...nextVal(token, i++)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
    } else if (token === '--flavor') {
      opts.flavor = nextVal(token, i++);
    } else if (token === '--data-dir') {
      opts.dataDir = nextVal(token, i++);
    } else if (token === '--evidence-dir') {
      opts.evidenceDir = nextVal(token, i++);
    } else if (token === '--lock-dir') {
      opts.lockDir = nextVal(token, i++);
    } else if (token === '--timeout-sec') {
      opts.timeoutSec = Number(nextVal(token, i++));
    } else if (token === '--startup-timeout-sec') {
      opts.startupTimeoutSec = Number(nextVal(token, i++));
    } else if (token === '--require-screenshots') {
      opts.requireScreenshots = Number(nextVal(token, i++));
    } else if (token === '--no-require-isolation') {
      opts.requireIsolation = false;
    } else if (token === '--record-reel') {
      opts.recordReel = true;
    } else if (token === '--record-continuous') {
      opts.recordContinuous = true;
    } else if (token === '--verify-sqlite') {
      opts.verifySqlite = true;
    } else if (token === '--uninstall-after') {
      opts.uninstallAfter = true;
    } else if (token === '--no-caffeinate') {
      opts.caffeinate = false;
    } else if (token === '--skip-readiness-check') {
      opts.skipReadinessCheck = true;
    } else if (token === '--allow-physical-hardware') {
      opts.allowPhysicalHardware = true;
    } else if (token === '--allow-physical-device') {
      opts.allowPhysicalDevice = true;
    } else if (token === '--dart-define') {
      opts.dartDefines.push(nextVal(token, i++));
    } else if (token === '--custom-command') {
      opts.customCommand = JSON.parse(nextVal(token, i++));
    } else if (token === '--json') {
      opts.json = true;
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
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
        'Usage: run_runtime_verify.sh --app-dir <dir> [--target macos|<udid>|emulator-5554] [--platform macos|windows|ios-simulator|android-emulator] [--driver flutter-test|maestro] [--test <path>] [--flow <yaml>] [--app-id <id>] [--build-app] [--isolation-mode auto|host|app_sandbox] [--fixture <id>] [--spec <id>] [--ac AC1,AC2] [--record-continuous] [--record-reel] [--verify-sqlite] [--timeout-sec 300] [--require-screenshots 1] [--no-caffeinate] [--json]',
      );
      process.exit(0);
    }
    const meta = await runRuntimeVerification(opts);
    if (opts.json) {
      console.log(JSON.stringify(meta, null, 2));
    } else {
      console.log(
        `${meta.verdict}: run ${meta.runId} [${meta.platform}/${meta.driver}] (${meta.durationSeconds}s) | screenshots=${meta.screenshots.valid.length} | continuous=${meta.continuousRecording.created ? 'YES' : 'NO'} | isolation=${meta.isolation.ok ? 'PASS' : 'FAIL'} | evidence=${meta.evidenceDir}`,
      );
      if (meta.failureCode) {
        console.error(`FAILURE [${meta.failureCode} | ${meta.failureCategory}]: ${meta.failureDetail}`);
      }
    }
    if (meta.verdict !== 'PASS') process.exitCode = 1;
  } catch (err) {
    const code = err.code ?? 'RUNNER_ERROR';
    const category = err.category ?? classifyFailure(code);
    console.error(`ERROR [${code} | ${category}]: ${err.message}`);
    process.exitCode = 1;
  }
}
