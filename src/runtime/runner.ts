#!/usr/bin/env node
/**
 * Deterministic, provider-independent Flutter & Maestro Runtime Verification Orchestrator.
 */

import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  ContinuousRecordingMetadata,
  DeviceReadiness,
  InvalidScreenshotEntry,
  IsolationMode,
  IsolationVerificationResult,
  ReelRecordingMetadata,
  RuntimeVerdict,
  ScreenshotEntry,
  ScreenshotSummary,
  SqliteVerificationResult,
} from '../core/contracts.js';
import type { FailureCategory } from '../core/errors.js';
import {
  RuntimeSafetyError,
  ValidationError,
  classifyFailure,
  getErrorCategory,
  getErrorCode,
  getErrorMessage,
} from '../core/errors.js';
import { isDirectRun, lstatOrNull } from '../core/fs-utils.js';
import {
  parseJsonText,
  parseNonNegativeIntFlag,
  parsePositiveIntFlag,
  requireFlagValue,
  validateAppConfirmation,
  validateCustomCommandJson,
  validateDisposableMarker,
  validateTargetLock,
} from '../core/validators.js';
import {
  CANONICAL_PLATFORMS,
  checkTargetReadiness,
  cleanupAndroidSandboxRun,
  copyFilesIfDirExists,
  findExecutable,
  isCanonicalPlatform,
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
} from './platforms.js';
import type {
  AndroidSandboxPullResult,
  CaffeinateHandle,
  ContinuousRecordingHandle,
  CustomContinuousRecorder,
} from './platforms.js';

export { CANONICAL_PLATFORMS, RuntimeSafetyError, classifyFailure, probeVideoFile, resolveTargetPlatform };

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const FORBIDDEN_FLAVORS: ReadonlySet<string> = new Set(['prod', 'production', 'release', 'store', 'live']);
const REMOTE_PROD_URL_RE = /https?:\/\/[a-z0-9-]+\.supabase\.co\b/i;

export interface SafetyPreflightOptions {
  readonly appDir: string;
  readonly flavor?: string | null;
  readonly dartDefines?: readonly string[];
  readonly dataDir?: string | null;
  readonly allowPhysicalHardware?: boolean;
}

export interface StaleLockRecovery {
  readonly staleRunId: string;
  readonly stalePid: number | null;
  readonly recoveredAtUtc: string;
}

export type SandboxBridgeFn = (input: {
  readonly deviceId: string;
  readonly appId: string;
  readonly runId: string;
  readonly destDir: string;
}) => Promise<AndroidSandboxPullResult>;

export interface RuntimeVerificationOptions {
  readonly runId?: string;
  readonly appDir?: string;
  readonly target?: string;
  readonly platform?: string | null;
  readonly driver?: 'flutter-test' | 'maestro' | string;
  readonly testPath?: string;
  readonly flowPath?: string | null;
  readonly appId?: string | null;
  readonly buildApp?: boolean;
  readonly isolationMode?: 'auto' | IsolationMode | string;
  readonly fixtureId?: string;
  readonly specId?: string | null;
  readonly acceptanceCriteria?: readonly string[];
  readonly flavor?: string | null;
  readonly dataDir?: string | null;
  readonly evidenceDir?: string;
  readonly lockDir?: string;
  readonly timeoutSec?: number;
  readonly startupTimeoutSec?: number;
  readonly requireScreenshots?: number;
  readonly requireIsolation?: boolean;
  readonly recordReel?: boolean;
  readonly recordContinuous?: boolean;
  readonly verifySqlite?: boolean;
  readonly uninstallAfter?: boolean;
  readonly caffeinate?: boolean;
  readonly skipReadinessCheck?: boolean;
  readonly allowPhysicalHardware?: boolean;
  readonly allowPhysicalDevice?: boolean;
  readonly dartDefines?: readonly string[];
  readonly customCommand?: readonly string[] | null;
  readonly customContinuousRecorder?: CustomContinuousRecorder | null;
  readonly sandboxBridge?: SandboxBridgeFn | null;
}

export interface RuntimeVerificationMeta {
  readonly schemaVersion: 2;
  readonly system: string;
  readonly runId: string;
  readonly startedAtUtc: string;
  readonly durationSeconds: number;
  readonly verdict: RuntimeVerdict;
  readonly failureCode: string | null;
  readonly failureCategory: FailureCategory | null;
  readonly failureDetail: string | null;
  readonly processExitCode: number | null;
  readonly platform: string;
  readonly deviceId: string;
  readonly target: string;
  readonly device: {
    readonly model: string;
    readonly osVersion: string | null;
    readonly simctlDisplayArg: string | null;
  };
  readonly driver: string;
  readonly isolationMode: IsolationMode;
  readonly appId: string | null;
  readonly fixtureId: string;
  readonly specId: string | null;
  readonly acceptanceCriteria: readonly string[];
  readonly virtualHardware: boolean;
  readonly appDir: string;
  readonly evidenceDir: string;
  readonly buildCommandDisplay: string | null;
  readonly commandDisplay: string;
  readonly git: {
    readonly commit: string | null;
    readonly commitFull: string | null;
    readonly branch: string | null;
    readonly dirtyCount: number | null;
  };
  readonly environment: {
    readonly os: string;
    readonly flutterVersion: string | null;
    readonly dartVersion: string | null;
    readonly maestroVersion: string | null;
  };
  readonly caffeinate: {
    readonly enabled: boolean;
    readonly active: boolean;
    readonly pid: number | null;
    readonly cleanedUp: boolean;
  };
  readonly isolation: IsolationVerificationResult;
  readonly sqliteVerification: SqliteVerificationResult;
  readonly recoveredStaleLock: StaleLockRecovery | null;
  readonly screenshots: ScreenshotSummary;
  readonly continuousRecording: ContinuousRecordingMetadata;
  readonly recording: ReelRecordingMetadata;
  readonly cleanup: {
    readonly dataDirRemoved: boolean;
    readonly dataDirReason: string;
    readonly lockReleased: boolean;
    readonly caffeinateStopped?: boolean;
  };
  readonly unverifiedPlatforms: readonly string[];
}

function sanitizeTarget(target: string): string {
  return String(target).replace(/[^A-Za-z0-9._-]+/g, '_');
}

function isInsideDir(candidateAbs: string, parentAbs: string): boolean {
  const rel = path.relative(parentAbs, candidateAbs);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export async function validateSafetyPreflight(opts: SafetyPreflightOptions): Promise<void> {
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
  const envSupabase = process.env['SUPABASE_URL'] ?? '';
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
    let canonicalTarget: string;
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

export async function acquireTargetLock({
  lockDir,
  target,
  runId,
}: {
  readonly lockDir: string;
  readonly target: string;
  readonly runId: string;
}): Promise<{ readonly lockPath: string; readonly recoveredStaleLock: StaleLockRecovery | null }> {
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

  let recoveredStaleLock: StaleLockRecovery | null = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fh = await open(lockPath, 'wx');
      await fh.writeFile(payload, 'utf8');
      await fh.close();
      return { lockPath, recoveredStaleLock };
    } catch (err: unknown) {
      if (getErrorCode(err) !== 'EEXIST') throw err;
      let existing = null;
      try {
        existing = validateTargetLock(parseJsonText(await readFile(lockPath, 'utf8'), lockPath));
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

export async function releaseOwnedLock({
  lockPath,
  runId,
}: {
  readonly lockPath: string | null | undefined;
  readonly runId: string;
}): Promise<boolean> {
  if (!lockPath) return false;
  const st = await lstatOrNull(lockPath);
  if (!st || !st.isFile()) return false;
  try {
    const existing = validateTargetLock(parseJsonText(await readFile(lockPath, 'utf8'), lockPath));
    if (!existing || existing.runId !== runId || existing.pid !== process.pid) {
      return false;
    }
    await rm(lockPath, { force: true });
    return true;
  } catch {
    return false;
  }
}

async function cleanupOwnedDataDir({
  dataDir,
  runId,
}: {
  readonly dataDir: string | null;
  readonly runId: string;
}): Promise<{ readonly removed: boolean; readonly reason: string }> {
  if (!dataDir) return { removed: false, reason: 'no_data_dir' };
  const markerPath = path.join(dataDir, '.cwn-disposable-runtime');
  const st = await lstatOrNull(markerPath);
  if (!st || !st.isFile() || st.isSymbolicLink()) {
    return { removed: false, reason: 'missing_marker_refused' };
  }
  try {
    const marker = validateDisposableMarker(
      parseJsonText(await readFile(markerPath, 'utf8'), markerPath),
    );
    if (!marker || marker.runId !== runId || marker.disposable !== true) {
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

async function verifyHostIsolationConfirmation({
  dataDir,
  runId,
}: {
  readonly dataDir: string;
  readonly runId: string;
}): Promise<IsolationVerificationResult> {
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
    data = validateAppConfirmation(parseJsonText(await readFile(confirmPath, 'utf8'), confirmPath));
  } catch (err: unknown) {
    return { ok: false, reason: `Malformed .cwn-app-confirmed.json: ${getErrorMessage(err)}`, data: null };
  }
  if (!data) {
    return { ok: false, reason: 'Malformed .cwn-app-confirmed.json: missing runId or resolvedDataDir.', data: null };
  }
  const canonicalExpected = await realpath(dataDir);
  let canonicalActual: string | null = null;
  if (data.resolvedDataDir) {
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

async function verifyScreenshots({
  screenshotsDir,
  minRequired,
}: {
  readonly screenshotsDir: string;
  readonly minRequired: number;
}): Promise<ScreenshotSummary> {
  const st = await lstatOrNull(screenshotsDir);
  const valid: ScreenshotEntry[] = [];
  const invalid: InvalidScreenshotEntry[] = [];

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

async function findMaestroFailureScreenshots(maestroDebugDir: string, screenshotsDir: string): Promise<number> {
  const found: string[] = [];
  async function walk(dir: string): Promise<void> {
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

async function buildScreenshotReel({
  screenshots,
  recordingsDir,
}: {
  readonly screenshots: readonly ScreenshotEntry[];
  readonly recordingsDir: string;
}): Promise<ReelRecordingMetadata> {
  const stepPngs = screenshots.filter((s) => !s.name.startsWith('FAILURE_'));
  const sourceList = stepPngs.length > 0 ? stepPngs : screenshots;
  const lastItem = sourceList[sourceList.length - 1];
  if (!lastItem) {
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
  lines.push(`file '${lastItem.path.replaceAll("'", "'\\''")}'`);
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
  } catch (err: unknown) {
    return {
      created: false,
      recordingType: 'none',
      reason: `ffmpeg_error: ${getErrorMessage(err)}`,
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
}: {
  readonly bin: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly startupTimeoutSec: number;
  readonly timeoutSec: number;
  readonly onChildCreated?: (child: ChildProcess) => void;
}): Promise<{
  readonly exitCode: number;
  readonly timedOutKind: 'STARTUP_TIMEOUT' | 'EXECUTION_TIMEOUT' | null;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
}> {
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let gotFirstOutput = false;
  let timedOutKind: 'STARTUP_TIMEOUT' | 'EXECUTION_TIMEOUT' | null = null;

  const exitCode = await new Promise<number>((resolve) => {
    const child = spawn(bin, [...args], {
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

    child.stdout.on('data', (chunk: Buffer) => {
      gotFirstOutput = true;
      clearTimeout(startupTimer);
      stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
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

function renderMarkdownReport(meta: RuntimeVerificationMeta): string {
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

  const continuousLine = meta.continuousRecording.created
    ? `- **Continuous Video (\`continuous_screen_recording\`):** \`${path.basename(meta.continuousRecording.mp4Path)}\` (${meta.continuousRecording.bytes} bytes, ${meta.continuousRecording.codec}, ${meta.continuousRecording.width}x${meta.continuousRecording.height}, ${meta.continuousRecording.durationSeconds}s, ${meta.continuousRecording.frameCount ?? '?'} frames)`
    : `- **Continuous Video:** none (${meta.continuousRecording.reason})`;

  const reelLine = meta.recording.created
    ? `- **Screenshot Reel (\`screenshot_reel\` — NOT continuous video):** \`${path.basename(meta.recording.mp4Path)}\` & \`${path.basename(meta.recording.gifPath)}\` (${meta.recording.frameCount} PNG frames stitched via ffmpeg)`
    : `- **Screenshot Reel:** none (${meta.recording.reason})`;

  const sqliteLine = meta.sqliteVerification.checked
    ? `${meta.sqliteVerification.ok ? 'PASS' : 'FAIL'} (${meta.sqliteVerification.reason}; rows=${JSON.stringify(meta.sqliteVerification.rowCounts ?? {})})`
    : `not_run (${meta.sqliteVerification.reason})`;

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
    `| Target Device ID | \`${meta.deviceId}\` (${meta.device.model}; ${meta.device.osVersion ?? 'N/A'}) |`,
    `| Driver | \`${meta.driver}\` |`,
    `| Isolation Mode | \`${meta.isolationMode}\` |`,
    `| Host OS | \`${meta.environment.os}\` |`,
    `| Flutter / Dart SDK | \`${meta.environment.flutterVersion ?? 'N/A'}\` / \`${meta.environment.dartVersion ?? 'N/A'}\` |`,
    `| Fixture / Seed ID | \`${meta.fixtureId}\` |`,
    `| Virtual Hardware Enforced | \`${meta.virtualHardware}\` |`,
    `| App Isolation Confirmed | **${meta.isolation.ok ? 'PASS' : 'FAIL'}** (${meta.isolation.reason}) |`,
    `| SQLite Verification | \`${sqliteLine}\` |`,
    `| Darwin Caffeinate | active=\`${meta.caffeinate.active}\`, cleanedUp=\`${meta.caffeinate.cleanedUp}\` |`,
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

export async function runRuntimeVerification(
  rawOpts: RuntimeVerificationOptions = {},
): Promise<RuntimeVerificationMeta> {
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
  const timeoutSec = rawOpts.timeoutSec ?? 300;
  const startupTimeoutSec = rawOpts.startupTimeoutSec ?? 120;
  const requireScreenshots = rawOpts.requireScreenshots ?? 1;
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

  const { platform, deviceId } = resolveTargetPlatform({
    target: rawTarget,
    explicitPlatform: rawOpts.platform ?? null,
    allowPhysicalDevice,
  });

  if (driver !== 'flutter-test' && driver !== 'maestro') {
    throw new RuntimeSafetyError('UNSUPPORTED_DRIVER', `Unsupported --driver "${driver}". Use flutter-test or maestro.`);
  }
  if (driver === 'maestro') {
    if (platform !== 'ios-simulator' && platform !== 'android-emulator') {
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
  let isolationMode: IsolationMode;
  if (requestedIsoMode === 'auto') {
    isolationMode = platform === 'android-emulator' ? 'app_sandbox' : 'host';
  } else if (requestedIsoMode === 'host' || requestedIsoMode === 'app_sandbox') {
    isolationMode = requestedIsoMode;
  } else {
    throw new RuntimeSafetyError(
      'RUNNER_ERROR',
      `Unsupported --isolation-mode "${requestedIsoMode}". Expected auto, host, or app_sandbox.`,
    );
  }

  if (isolationMode === 'app_sandbox' && !appId && !rawOpts.sandboxBridge) {
    throw new RuntimeSafetyError(
      'RUNNER_ERROR',
      'Android app_sandbox isolation requires --app-id <applicationId> so run-as can bridge and verify isolated storage.',
    );
  }

  if (appId) {
    validateAppId(appId);
  }

  await validateSafetyPreflight({
    appDir,
    flavor: rawOpts.flavor ?? null,
    dartDefines,
    dataDir: rawOpts.dataDir ?? null,
    allowPhysicalHardware,
  });

  let deviceInfo: DeviceReadiness = {
    ok: true,
    platform: isCanonicalPlatform(platform) ? platform : 'macos',
    deviceId,
    model: deviceId,
    osVersion: null,
    simctlDisplayArg: null,
  };
  if (!rawOpts.customCommand && !rawOpts.skipReadinessCheck) {
    deviceInfo = await checkTargetReadiness({ platform, deviceId });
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

  const { lockPath, recoveredStaleLock } = await acquireTargetLock({ lockDir, target: deviceId, runId });

  const activeChildRef: { current: ChildProcess | null } = { current: null };
  let interruptedSignal: NodeJS.Signals | null = null;
  let failureCode: string | null = null;
  let failureDetail: string | null = null;
  let processExitCode: number | null = null;
  let isolation: IsolationVerificationResult = {
    ok: !requireIsolation,
    reason: requireIsolation ? 'not_checked' : 'check_disabled',
    data: null,
  };
  let screenshots: ScreenshotSummary = {
    ok: requireScreenshots === 0,
    minRequired: requireScreenshots,
    valid: [],
    invalid: [],
  };
  let recording: ReelRecordingMetadata = {
    created: false,
    recordingType: 'none',
    reason: 'not_requested',
    mp4Path: null,
    gifPath: null,
  };
  let continuousRecording: ContinuousRecordingMetadata = {
    requested: recordContinuous,
    created: false,
    recordingType: 'none',
    reason: 'not_requested',
    mp4Path: null,
  };
  let sqliteVerification: SqliteVerificationResult = { checked: false, ok: true, reason: 'not_requested' };
  let cleanup: {
    dataDirRemoved: boolean;
    dataDirReason: string;
    lockReleased: boolean;
    caffeinateStopped?: boolean;
  } = { dataDirRemoved: false, dataDirReason: 'pending', lockReleased: false };
  let canonicalDataDir: string | null = null;
  let sandboxStageDir: string | null = null;
  let continuousHandle: ContinuousRecordingHandle | null = null;
  let caffeinateHandle: CaffeinateHandle | null = null;
  let caffeinateInfo = { enabled: false, active: false, pid: null as number | null, cleanedUp: true };
  let commandBin = '';
  let commandArgs: string[] = [];
  let buildCommandDisplay: string | null = null;

  const handleSignal = (sig: NodeJS.Signals): void => {
    interruptedSignal = sig;
    const childPid = activeChildRef.current?.pid;
    if (childPid) {
      killProcessGroup(childPid, 'SIGTERM');
      setTimeout(() => killProcessGroup(childPid, 'SIGKILL'), 1500).unref();
    }
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  try {
    caffeinateHandle = startDarwinCaffeinate({ enabled: useCaffeinate });
    caffeinateInfo = {
      enabled: caffeinateHandle.enabled,
      active: caffeinateHandle.active,
      pid: caffeinateHandle.pid,
      cleanedUp: !caffeinateHandle.active,
    };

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

    const sharedEnv: NodeJS.ProcessEnv = {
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

    let buildFailed = false;
    if (driver === 'maestro' && buildApp && !rawOpts.customCommand && appId) {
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
          activeChildRef.current = c;
        },
      });
      activeChildRef.current = null;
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
        } catch (err: unknown) {
          failureCode = 'BUILD_FAILED';
          failureDetail = `Failed to install debug build on ${deviceId}: ${getErrorMessage(err)}`;
          processExitCode = 1;
          buildFailed = true;
        }
      }
    }

    if (!buildFailed && recordContinuous) {
      continuousHandle = await startContinuousRecording({
        platform,
        deviceId,
        runId,
        recordingsDir,
        logsDir,
        simctlDisplayArg: deviceInfo.simctlDisplayArg ?? null,
        timeoutSec,
        customRecorder: rawOpts.customContinuousRecorder ?? null,
      });
    }

    let timedOutKind: 'STARTUP_TIMEOUT' | 'EXECUTION_TIMEOUT' | null = null;
    if (!buildFailed && !interruptedSignal) {
      let runCwd = appDir;
      if (rawOpts.customCommand && rawOpts.customCommand.length > 0) {
        const [firstBin, ...restArgs] = rawOpts.customCommand;
        if (!firstBin) {
          throw new RuntimeSafetyError('RUNNER_ERROR', 'Empty customCommand binary.');
        }
        commandBin = firstBin;
        commandArgs = restArgs;
      } else if (driver === 'maestro' && flowPath) {
        const maestroDebugDir = path.join(canonicalEvidenceDir, 'maestro-debug');
        await mkdir(maestroDebugDir, { recursive: true });
        commandBin = 'maestro';
        commandArgs = ['--udid', deviceId, 'test', '--debug-output', maestroDebugDir, flowPath];
        runCwd = screenshotsDir;
      } else {
        commandBin = 'flutter';
        commandArgs = ['test', testPath, '-d', deviceId, '--reporter', 'expanded'];
        if (isolationMode === 'app_sandbox') {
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
          activeChildRef.current = c;
        },
      });
      activeChildRef.current = null;
      processExitCode = runRes.exitCode;
      timedOutKind = runRes.timedOutKind;

      await writeFile(path.join(logsDir, 'command.stdout.log'), runRes.stdout);
      await writeFile(path.join(logsDir, 'command.stderr.log'), runRes.stderr);

      if (driver === 'maestro' && processExitCode !== 0) {
        await findMaestroFailureScreenshots(path.join(canonicalEvidenceDir, 'maestro-debug'), screenshotsDir);
      }
    }

    if (continuousHandle) {
      continuousRecording = await stopAndValidateContinuousRecording(continuousHandle);
      continuousHandle = null;
    }

    let pulledDataDirForSqlite = canonicalDataDir;
    let sandboxBridgeFailedReason: string | null = null;
    if (!buildFailed && isolationMode === 'app_sandbox') {
      sandboxStageDir = path.join(canonicalTmp, 'cwn-runtime-stage', runId);
      const effectiveAppId = appId ?? '';
      const bridgeResult =
        typeof rawOpts.sandboxBridge === 'function'
          ? await rawOpts.sandboxBridge({ deviceId, appId: effectiveAppId, runId, destDir: sandboxStageDir })
          : await pullAndroidSandboxRun({ deviceId, appId: effectiveAppId, runId, destDir: sandboxStageDir });

      if (bridgeResult.ok) {
        pulledDataDirForSqlite = bridgeResult.dataDir;
        await copyFilesIfDirExists(bridgeResult.screenshotsDir, screenshotsDir, (n) => n.endsWith('.png'));
        await copyFilesIfDirExists(bridgeResult.logsDir, logsDir);
        if (requireIsolation) {
          isolation = await verifyAndroidSandboxConfirmation({
            pulledDataDir: bridgeResult.dataDir,
            appId: effectiveAppId,
            runId,
          });
        }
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

    screenshots = await verifyScreenshots({ screenshotsDir, minRequired: requireScreenshots });
    if (recordReel && screenshots.valid.length > 0) {
      recording = await buildScreenshotReel({ screenshots: screenshots.valid, recordingsDir });
    }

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
      !continuousRecording.created &&
      continuousRecording.reason !== 'unsupported_on_target_platform'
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

    const remainingPid = activeChildRef.current?.pid;
    if (remainingPid && isPidAlive(remainingPid)) {
      killProcessGroup(remainingPid, 'SIGKILL');
    }
    if (continuousHandle) {
      await stopAndValidateContinuousRecording(continuousHandle).catch(() => {});
    }

    let sandboxClean: { readonly removed: boolean; readonly reason: string } | null = null;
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
  const verdict: RuntimeVerdict = failureCode ? 'FAIL' : 'PASS';
  const failureCategory = classifyFailure(failureCode);
  const unverifiedPlatforms = CANONICAL_PLATFORMS.filter((p) => p !== platform);

  const meta: RuntimeVerificationMeta = {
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

type ParsedRuntimeCliArgs =
  | { readonly help: true }
  | {
      readonly help: false;
      readonly json: boolean;
      readonly opts: RuntimeVerificationOptions;
    };

function parseRuntimeCliArgs(argv: readonly string[]): ParsedRuntimeCliArgs {
  const dartDefines: string[] = [];
  const acceptanceCriteria: string[] = [];
  let requireIsolation = true;
  let recordReel = false;
  let recordContinuous = false;
  let buildApp = false;
  let verifySqlite = false;
  let uninstallAfter = false;
  let caffeinate = true;
  let skipReadinessCheck = false;
  let allowPhysicalHardware = false;
  let allowPhysicalDevice = false;
  let json = false;
  let appDir: string | undefined;
  let target: string | undefined;
  let platform: string | undefined;
  let driver: string | undefined;
  let testPath: string | undefined;
  let flowPath: string | undefined;
  let appId: string | undefined;
  let isolationMode: string | undefined;
  let fixtureId: string | undefined;
  let specId: string | undefined;
  let flavor: string | undefined;
  let dataDir: string | undefined;
  let evidenceDir: string | undefined;
  let lockDir: string | undefined;
  let timeoutSec: number | undefined;
  let startupTimeoutSec: number | undefined;
  let requireScreenshots: number | undefined;
  let customCommand: string[] | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token === '-h' || token === '--help') return { help: true };
    if (token === '--app-dir') {
      appDir = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--target') {
      target = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--platform') {
      platform = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--driver') {
      driver = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--test') {
      testPath = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--flow') {
      flowPath = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--app-id') {
      appId = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--build-app') {
      buildApp = true;
    } else if (token === '--isolation-mode') {
      isolationMode = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--fixture') {
      fixtureId = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--spec') {
      specId = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--ac') {
      acceptanceCriteria.push(
        ...requireFlagValue(argv, i, token)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
      i += 1;
    } else if (token === '--flavor') {
      flavor = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--data-dir') {
      dataDir = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--evidence-dir') {
      evidenceDir = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--lock-dir') {
      lockDir = requireFlagValue(argv, i, token);
      i += 1;
    } else if (token === '--timeout-sec') {
      timeoutSec = parsePositiveIntFlag(requireFlagValue(argv, i, token), token);
      i += 1;
    } else if (token === '--startup-timeout-sec') {
      startupTimeoutSec = parsePositiveIntFlag(requireFlagValue(argv, i, token), token);
      i += 1;
    } else if (token === '--require-screenshots') {
      requireScreenshots = parseNonNegativeIntFlag(requireFlagValue(argv, i, token), token);
      i += 1;
    } else if (token === '--no-require-isolation') {
      requireIsolation = false;
    } else if (token === '--record-reel') {
      recordReel = true;
    } else if (token === '--record-continuous') {
      recordContinuous = true;
    } else if (token === '--verify-sqlite') {
      verifySqlite = true;
    } else if (token === '--uninstall-after') {
      uninstallAfter = true;
    } else if (token === '--no-caffeinate') {
      caffeinate = false;
    } else if (token === '--skip-readiness-check') {
      skipReadinessCheck = true;
    } else if (token === '--allow-physical-hardware') {
      allowPhysicalHardware = true;
    } else if (token === '--allow-physical-device') {
      allowPhysicalDevice = true;
    } else if (token === '--dart-define') {
      dartDefines.push(requireFlagValue(argv, i, token));
      i += 1;
    } else if (token === '--custom-command') {
      customCommand = validateCustomCommandJson(requireFlagValue(argv, i, token));
      i += 1;
    } else if (token === '--json') {
      json = true;
    } else {
      throw new ValidationError(`Unknown argument: ${token}`, 'INVALID_CLI_ARGUMENT');
    }
  }

  return {
    help: false,
    json,
    opts: {
      dartDefines,
      acceptanceCriteria,
      requireIsolation,
      recordReel,
      recordContinuous,
      buildApp,
      verifySqlite,
      uninstallAfter,
      caffeinate,
      skipReadinessCheck,
      allowPhysicalHardware,
      allowPhysicalDevice,
      ...(appDir !== undefined ? { appDir } : {}),
      ...(target !== undefined ? { target } : {}),
      ...(platform !== undefined ? { platform } : {}),
      ...(driver !== undefined ? { driver } : {}),
      ...(testPath !== undefined ? { testPath } : {}),
      ...(flowPath !== undefined ? { flowPath } : {}),
      ...(appId !== undefined ? { appId } : {}),
      ...(isolationMode !== undefined ? { isolationMode } : {}),
      ...(fixtureId !== undefined ? { fixtureId } : {}),
      ...(specId !== undefined ? { specId } : {}),
      ...(flavor !== undefined ? { flavor } : {}),
      ...(dataDir !== undefined ? { dataDir } : {}),
      ...(evidenceDir !== undefined ? { evidenceDir } : {}),
      ...(lockDir !== undefined ? { lockDir } : {}),
      ...(timeoutSec !== undefined ? { timeoutSec } : {}),
      ...(startupTimeoutSec !== undefined ? { startupTimeoutSec } : {}),
      ...(requireScreenshots !== undefined ? { requireScreenshots } : {}),
      ...(customCommand !== undefined ? { customCommand } : {}),
    },
  };
}

export async function runRuntimeCli(argv: readonly string[]): Promise<number> {
  try {
    const parsed = parseRuntimeCliArgs(argv);
    if (parsed.help) {
      console.log(
        'Usage: run_runtime_verify.sh --app-dir <dir> [--target macos|<udid>|emulator-5554] [--platform macos|windows|ios-simulator|android-emulator] [--driver flutter-test|maestro] [--test <path>] [--flow <yaml>] [--app-id <id>] [--build-app] [--isolation-mode auto|host|app_sandbox] [--fixture <id>] [--spec <id>] [--ac AC1,AC2] [--record-continuous] [--record-reel] [--verify-sqlite] [--timeout-sec 300] [--require-screenshots 1] [--no-caffeinate] [--json]',
      );
      return 0;
    }
    const meta = await runRuntimeVerification(parsed.opts);
    if (parsed.json) {
      console.log(JSON.stringify(meta, null, 2));
    } else {
      console.log(
        `${meta.verdict}: run ${meta.runId} [${meta.platform}/${meta.driver}] (${meta.durationSeconds}s) | screenshots=${meta.screenshots.valid.length} | continuous=${meta.continuousRecording.created ? 'YES' : 'NO'} | isolation=${meta.isolation.ok ? 'PASS' : 'FAIL'} | evidence=${meta.evidenceDir}`,
      );
      if (meta.failureCode) {
        console.error(`FAILURE [${meta.failureCode} | ${meta.failureCategory}]: ${meta.failureDetail}`);
      }
    }
    return meta.verdict === 'PASS' ? 0 : 1;
  } catch (err: unknown) {
    const code = getErrorCode(err) ?? 'RUNNER_ERROR';
    const category = getErrorCategory(err) ?? classifyFailure(code);
    console.error(`ERROR [${code} | ${category}]: ${getErrorMessage(err)}`);
    return 1;
  }
}

if (isDirectRun(import.meta.url)) {
  const code = await runRuntimeCli(process.argv.slice(2));
  if (code !== 0) process.exitCode = code;
}
