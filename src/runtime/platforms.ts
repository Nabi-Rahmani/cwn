/**
 * Cross-platform normalization, readiness checks, Darwin caffeinate lifecycle,
 * native continuous video recording + ffprobe validation, and Android app-sandbox bridge.
 */

import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  CanonicalPlatform,
  ContinuousRecordingMetadata,
  DeviceReadiness,
  IsolationVerificationResult,
  SqliteVerificationResult,
} from '../core/contracts.js';
import {
  FAILURE_CATEGORIES,
  RuntimeSafetyError,
  classifyFailure,
  getErrorCode,
  getErrorMessage,
  getExecStderr,
} from '../core/errors.js';
import {
  isRecord,
  parseJsonText,
  validateAppConfirmation,
  validateDisposableMarker,
} from '../core/validators.js';

export { FAILURE_CATEGORIES, classifyFailure };

export const CANONICAL_PLATFORMS: readonly CanonicalPlatform[] = Object.freeze([
  'macos',
  'windows',
  'ios-simulator',
  'android-emulator',
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHYSICAL_APPLE_UDID_RE = /^[0-9a-f]{8}-[0-9a-f]{16}$/i;
const ANDROID_EMULATOR_RE = /^emulator-\d+$/;
const APP_ID_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_-]+)+$/;

export type SafetyErrorConstructor = new (code: string, message: string) => Error;

export interface QuickExecOptions {
  readonly cwd?: string;
  readonly timeout?: number;
}

export interface CaffeinateHandle {
  readonly enabled: boolean;
  readonly active: boolean;
  readonly pid: number | null;
  readonly proc: ChildProcess | null;
}

export interface CaffeinateStopResult {
  readonly active: boolean;
  readonly pid: number | null;
  readonly cleanedUp: boolean;
}

export interface VideoProbeResult {
  readonly ok: boolean;
  readonly reason: string;
  readonly bytes?: number;
  readonly codec?: string | null;
  readonly width?: number | null;
  readonly height?: number | null;
  readonly durationSeconds?: number | null;
  readonly frameCount?: number | null;
}

export interface CustomContinuousRecorderInput {
  readonly mp4Path: string;
  readonly logPath: string;
  readonly platform: string;
  readonly deviceId: string;
  readonly runId: string;
}

export type CustomContinuousRecorder = (
  input: CustomContinuousRecorderInput,
) => Promise<{ readonly stop?: () => Promise<void> } | null | undefined>;

export type ContinuousRecordingHandle =
  | {
      readonly supported: false;
      readonly platform: string;
      readonly reason: string;
      readonly mp4Path: null;
    }
  | {
      readonly supported: true;
      readonly platform: string;
      readonly deviceId?: string;
      readonly mp4Path: string;
      readonly remotePath?: string;
      readonly logPath: string;
      readonly proc?: ChildProcess;
      readonly chunks?: Buffer[];
      readonly commandDisplay?: string;
      readonly customStop?: () => Promise<void>;
    };

export type AndroidSandboxPullResult =
  | {
      readonly ok: true;
      readonly runRoot?: string;
      readonly dataDir: string;
      readonly screenshotsDir: string;
      readonly logsDir: string;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

export function isCanonicalPlatform(value: string): value is CanonicalPlatform {
  return (CANONICAL_PLATFORMS as readonly string[]).includes(value);
}

export function validateAppId(
  appId: string | null | undefined,
  SafetyErrorClass: SafetyErrorConstructor = RuntimeSafetyError,
): void {
  if (!appId) return;
  if (!APP_ID_RE.test(String(appId))) {
    throw new SafetyErrorClass(
      'RUNNER_ERROR',
      `Invalid --app-id "${appId}". Expected reverse-DNS bundle/package identifier (letters, digits, dots, underscores, hyphens).`,
    );
  }
}

export function runQuickExec(bin: string, args: readonly string[], opts: QuickExecOptions = {}): string {
  return execFileSync(bin, [...args], {
    ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: opts.timeout ?? 10000,
  }).trim();
}

export function safeFirstLine(bin: string, args: readonly string[], cwd?: string): string | null {
  try {
    const execOpts: QuickExecOptions = cwd !== undefined ? { cwd, timeout: 5000 } : { timeout: 5000 };
    return runQuickExec(bin, args, execOpts).split(/\r?\n/)[0]?.trim() || null;
  } catch {
    return null;
  }
}

export function findExecutable(bin: string): string | null {
  const lookup = os.platform() === 'win32' ? 'where' : 'which';
  return safeFirstLine(lookup, [bin]);
}

export function killProcessGroup(
  pid: number | null | undefined,
  signal: NodeJS.Signals = 'SIGTERM',
): void {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already exited
    }
  }
}

export function isPidAlive(pid: number | null | undefined): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    return getErrorCode(err) === 'EPERM';
  }
}

export interface ResolveTargetPlatformOptions {
  readonly target?: string | null;
  readonly explicitPlatform?: string | null;
  readonly allowPhysicalDevice?: boolean;
  readonly SafetyErrorClass?: SafetyErrorConstructor;
}

export function resolveTargetPlatform({
  target,
  explicitPlatform = null,
  allowPhysicalDevice = false,
  SafetyErrorClass = RuntimeSafetyError,
}: ResolveTargetPlatformOptions): { readonly platform: string; readonly deviceId: string } {
  const raw = String(target ?? 'macos').trim();

  if (explicitPlatform) {
    if (!isCanonicalPlatform(explicitPlatform)) {
      throw new SafetyErrorClass(
        'RUNNER_ERROR',
        `Unsupported --platform "${explicitPlatform}". Expected one of: ${CANONICAL_PLATFORMS.join(', ')}.`,
      );
    }
  }

  if (PHYSICAL_APPLE_UDID_RE.test(raw) && !allowPhysicalDevice) {
    throw new SafetyErrorClass(
      'PHYSICAL_DEVICE_REFUSED',
      `Refusing to target physical iOS device "${raw}". Pass an iOS Simulator UUID or explicitly approve --allow-physical-device.`,
    );
  }

  if ((raw === 'ios' || raw === 'android') && !allowPhysicalDevice) {
    throw new SafetyErrorClass(
      'AMBIGUOUS_MOBILE_TARGET',
      `Refusing ambiguous mobile target "${raw}" (could hit a wirelessly connected physical device). Pass an explicit simulator UUID or emulator-* serial.`,
    );
  }

  if (explicitPlatform) {
    if (explicitPlatform === 'android-emulator' && !ANDROID_EMULATOR_RE.test(raw) && !allowPhysicalDevice) {
      throw new SafetyErrorClass(
        'PHYSICAL_DEVICE_REFUSED',
        `Refusing non-emulator Android target "${raw}" without --allow-physical-device. Expected emulator-<port>.`,
      );
    }
    return { platform: explicitPlatform, deviceId: raw };
  }

  if (raw === 'macos') return { platform: 'macos', deviceId: 'macos' };
  if (raw === 'windows') return { platform: 'windows', deviceId: 'windows' };
  if (ANDROID_EMULATOR_RE.test(raw)) return { platform: 'android-emulator', deviceId: raw };
  if (UUID_RE.test(raw)) return { platform: 'ios-simulator', deviceId: raw };

  if (!allowPhysicalDevice) {
    throw new SafetyErrorClass(
      'PHYSICAL_DEVICE_REFUSED',
      `Unrecognized device target "${raw}". Specify macos, windows, an iOS Simulator UUID, or an Android emulator-* serial (or pass --platform with --allow-physical-device).`,
    );
  }
  return { platform: raw, deviceId: raw };
}

export interface CheckTargetReadinessOptions {
  readonly platform: string;
  readonly deviceId: string;
  readonly SafetyErrorClass?: SafetyErrorConstructor;
}

export async function checkTargetReadiness({
  platform,
  deviceId,
  SafetyErrorClass = RuntimeSafetyError,
}: CheckTargetReadinessOptions): Promise<DeviceReadiness> {
  if (platform === 'macos') {
    if (os.platform() !== 'darwin') {
      throw new SafetyErrorClass('DEVICE_NOT_READY', `Target "macos" requires darwin host, got ${os.platform()}.`);
    }
    return {
      ok: true,
      platform: 'macos',
      deviceId,
      model: 'macOS Desktop',
      osVersion: safeFirstLine('sw_vers', ['-productVersion']) ?? os.release(),
      simctlDisplayArg: null,
    };
  }

  if (platform === 'windows') {
    if (os.platform() !== 'win32') {
      throw new SafetyErrorClass('DEVICE_NOT_READY', `Target "windows" requires Windows host, got ${os.platform()}.`);
    }
    return {
      ok: true,
      platform: 'windows',
      deviceId,
      model: 'Windows Desktop',
      osVersion: os.release(),
      simctlDisplayArg: null,
    };
  }

  if (platform === 'ios-simulator') {
    let parsed: unknown;
    try {
      parsed = parseJsonText(
        runQuickExec('xcrun', ['simctl', 'list', 'devices', '-j'], { timeout: 10000 }),
        'xcrun simctl list devices -j',
      );
    } catch (err: unknown) {
      throw new SafetyErrorClass(
        'DEVICE_NOT_READY',
        `Failed to query iOS simulators via xcrun simctl: ${getErrorMessage(err)}`,
      );
    }
    let foundName: string | null = null;
    let foundState: string | null = null;
    let runtimeName: string | null = null;
    if (isRecord(parsed) && isRecord(parsed['devices'])) {
      for (const [rt, devs] of Object.entries(parsed['devices'])) {
        if (!Array.isArray(devs)) continue;
        for (const d of devs) {
          if (isRecord(d) && d['udid'] === deviceId) {
            foundName = typeof d['name'] === 'string' ? d['name'] : deviceId;
            foundState = typeof d['state'] === 'string' ? d['state'] : 'Unknown';
            runtimeName = rt.replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, '');
            break;
          }
        }
        if (foundName !== null) break;
      }
    }
    if (foundName === null) {
      throw new SafetyErrorClass('DEVICE_NOT_READY', `iOS Simulator "${deviceId}" not found in xcrun simctl list.`);
    }
    if (foundState !== 'Booted') {
      throw new SafetyErrorClass(
        'DEVICE_NOT_READY',
        `iOS Simulator "${foundName}" (${deviceId}) is in state "${foundState}". Boot it first (xcrun simctl boot ${deviceId} && xcrun simctl bootstatus ${deviceId} -b).`,
      );
    }

    let simctlDisplayArg: string | null = null;
    try {
      const enumOut = runQuickExec('xcrun', ['simctl', 'io', deviceId, 'enumerate'], { timeout: 10000 });
      const integratedScreens = (enumOut.match(/Screen Type:\s*Integrated/g) ?? []).length;
      if (integratedScreens > 1 || /Device Name:\s*primary\b/.test(enumOut)) {
        simctlDisplayArg = '--display=primary';
      }
    } catch {
      simctlDisplayArg = null;
    }

    return {
      ok: true,
      platform: 'ios-simulator',
      deviceId,
      model: foundName,
      osVersion: runtimeName,
      simctlDisplayArg,
    };
  }

  if (platform === 'android-emulator') {
    let state: string;
    try {
      state = runQuickExec('adb', ['-s', deviceId, 'get-state'], { timeout: 8000 });
    } catch (err: unknown) {
      throw new SafetyErrorClass(
        'DEVICE_NOT_READY',
        `Android emulator "${deviceId}" is unreachable via adb: ${getErrorMessage(err)}`,
      );
    }
    if (state !== 'device') {
      throw new SafetyErrorClass(
        'DEVICE_NOT_READY',
        `Android emulator "${deviceId}" state is "${state}", expected "device".`,
      );
    }
    const bootCompleted = safeFirstLine('adb', ['-s', deviceId, 'shell', 'getprop', 'sys.boot_completed']);
    const bootAnim = safeFirstLine('adb', ['-s', deviceId, 'shell', 'getprop', 'init.svc.bootanim']);
    if (bootCompleted !== '1' || (bootAnim && bootAnim !== 'stopped')) {
      throw new SafetyErrorClass(
        'DEVICE_NOT_READY',
        `Android emulator "${deviceId}" has not finished booting (sys.boot_completed=${bootCompleted}, bootanim=${bootAnim}).`,
      );
    }
    const model = safeFirstLine('adb', ['-s', deviceId, 'shell', 'getprop', 'ro.product.model']) ?? 'Android Emulator';
    const avd = safeFirstLine('adb', ['-s', deviceId, 'shell', 'getprop', 'ro.boot.qemu.avd_name']);
    const release = safeFirstLine('adb', ['-s', deviceId, 'shell', 'getprop', 'ro.build.version.release']);
    const sdk = safeFirstLine('adb', ['-s', deviceId, 'shell', 'getprop', 'ro.build.version.sdk']);
    try {
      runQuickExec('adb', ['-s', deviceId, 'shell', 'svc', 'power', 'stayon', 'true'], { timeout: 5000 });
    } catch {
      // Best effort
    }
    return {
      ok: true,
      platform: 'android-emulator',
      deviceId,
      model: avd ? `${model} (AVD: ${avd})` : model,
      osVersion: release ? `Android ${release} (API ${sdk ?? '?'})` : `API ${sdk ?? '?'}`,
      simctlDisplayArg: null,
    };
  }

  return {
    ok: true,
    platform: isCanonicalPlatform(platform) ? platform : 'macos',
    deviceId,
    model: deviceId,
    osVersion: null,
    simctlDisplayArg: null,
  };
}

export function startDarwinCaffeinate({ enabled = true }: { readonly enabled?: boolean } = {}): CaffeinateHandle {
  if (!enabled || os.platform() !== 'darwin') {
    return { enabled: false, active: false, pid: null, proc: null };
  }
  try {
    const proc = spawn('caffeinate', ['-di', '-w', String(process.pid)], {
      detached: true,
      stdio: 'ignore',
    });
    proc.unref();
    return { enabled: true, active: Boolean(proc.pid), pid: proc.pid ?? null, proc };
  } catch {
    return { enabled: true, active: false, pid: null, proc: null };
  }
}

export async function stopDarwinCaffeinate(handle: CaffeinateHandle | null | undefined): Promise<CaffeinateStopResult> {
  if (!handle?.pid) return { active: false, pid: null, cleanedUp: true };
  const pid = handle.pid;
  const proc = handle.proc;
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    proc.ref();
    await new Promise<void>((resolve) => {
      const hardKill = setTimeout(() => {
        killProcessGroup(pid, 'SIGKILL');
        resolve();
      }, 1500);
      proc.once('close', () => {
        clearTimeout(hardKill);
        resolve();
      });
      killProcessGroup(pid, 'SIGTERM');
    });
  } else if (isPidAlive(pid)) {
    killProcessGroup(pid, 'SIGTERM');
    await new Promise<void>((r) => setTimeout(r, 150));
    if (isPidAlive(pid)) {
      killProcessGroup(pid, 'SIGKILL');
      await new Promise<void>((r) => setTimeout(r, 100));
    }
  }
  return { active: false, pid, cleanedUp: !isPidAlive(pid) };
}

export async function probeVideoFile(mp4Path: string): Promise<VideoProbeResult> {
  let st;
  try {
    st = await lstat(mp4Path);
  } catch {
    return { ok: false, reason: 'video_file_missing' };
  }
  if (!st.isFile() || st.size === 0) {
    return { ok: false, reason: 'video_file_empty', bytes: st.size };
  }

  const ffprobePath = findExecutable('ffprobe');
  if (!ffprobePath) {
    return {
      ok: st.size > 1024,
      reason: st.size > 1024 ? 'ffprobe_unavailable_size_only' : 'video_too_small',
      bytes: st.size,
      codec: null,
      width: null,
      height: null,
      durationSeconds: null,
      frameCount: null,
    };
  }

  try {
    const out = runQuickExec(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'format=duration,size,format_name',
        '-show_entries',
        'stream=codec_name,width,height,nb_frames',
        '-of',
        'json',
        mp4Path,
      ],
      { timeout: 10000 },
    );
    const parsed = parseJsonText(out, 'ffprobe');
    const rawStreams = isRecord(parsed) && Array.isArray(parsed['streams']) ? parsed['streams'] : [];
    const firstStream = isRecord(rawStreams[0]) ? rawStreams[0] : null;
    const rawFormat = isRecord(parsed) && isRecord(parsed['format']) ? parsed['format'] : null;

    const codec = firstStream && typeof firstStream['codec_name'] === 'string' ? firstStream['codec_name'] : null;
    const width = firstStream && typeof firstStream['width'] === 'number' ? firstStream['width'] : null;
    const height = firstStream && typeof firstStream['height'] === 'number' ? firstStream['height'] : null;
    const duration = Number(rawFormat?.['duration'] ?? 0);
    const rawNbFrames = firstStream?.['nb_frames'];
    const frames =
      rawNbFrames !== undefined && rawNbFrames !== null && rawNbFrames !== 'N/A'
        ? Number(rawNbFrames)
        : null;

    if (!firstStream || !codec || !(duration > 0) || (frames !== null && !(frames > 0))) {
      return {
        ok: false,
        reason: 'invalid_video_stream_or_zero_duration',
        bytes: st.size,
        codec,
        width,
        height,
        durationSeconds: Number.isFinite(duration) ? Number(duration.toFixed(2)) : 0,
        frameCount: frames,
      };
    }
    return {
      ok: true,
      reason: 'verified_ffprobe',
      bytes: st.size,
      codec,
      width,
      height,
      durationSeconds: Number(duration.toFixed(2)),
      frameCount: frames,
    };
  } catch (err: unknown) {
    return { ok: false, reason: `ffprobe_error: ${getErrorMessage(err)}`, bytes: st.size };
  }
}

export interface StartContinuousRecordingOptions {
  readonly platform: string;
  readonly deviceId: string;
  readonly runId: string;
  readonly recordingsDir: string;
  readonly logsDir: string;
  readonly simctlDisplayArg?: string | null;
  readonly timeoutSec?: number;
  readonly customRecorder?: CustomContinuousRecorder | null;
}

export async function startContinuousRecording({
  platform,
  deviceId,
  runId,
  recordingsDir,
  logsDir,
  simctlDisplayArg = null,
  timeoutSec = 180,
  customRecorder = null,
}: StartContinuousRecordingOptions): Promise<ContinuousRecordingHandle> {
  await mkdir(recordingsDir, { recursive: true });
  const mp4Path = path.join(recordingsDir, 'continuous.mp4');
  const logPath = path.join(logsDir, 'continuous_recording.log');

  if (typeof customRecorder === 'function') {
    const handle = await customRecorder({ mp4Path, logPath, platform, deviceId, runId });
    return {
      supported: true,
      platform,
      mp4Path,
      logPath,
      customStop: handle?.stop ?? (async () => {}),
    };
  }

  if (platform === 'ios-simulator') {
    const args = ['simctl', 'io', deviceId, 'recordVideo'];
    if (simctlDisplayArg) args.push(simctlDisplayArg);
    args.push('--codec=h264', '--force', mp4Path);
    const proc = spawn('xcrun', args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.stderr.on('data', (c: Buffer) => chunks.push(c));
    return {
      supported: true,
      platform,
      deviceId,
      mp4Path,
      logPath,
      proc,
      chunks,
      commandDisplay: `xcrun ${args.join(' ')}`,
    };
  }

  if (platform === 'android-emulator') {
    const shortId = runId.replace(/[^A-Za-z0-9_-]/g, '').slice(-16);
    const remotePath = `/sdcard/cwn_rec_${shortId}.mp4`;
    const limitSec = Math.min(Math.max(10, Number(timeoutSec) || 180), 180);
    const args = ['-s', deviceId, 'shell', 'screenrecord', '--time-limit', String(limitSec), remotePath];
    const proc = spawn('adb', args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.stderr.on('data', (c: Buffer) => chunks.push(c));
    return {
      supported: true,
      platform,
      deviceId,
      mp4Path,
      remotePath,
      logPath,
      proc,
      chunks,
      commandDisplay: `adb ${args.join(' ')}`,
    };
  }

  return {
    supported: false,
    platform,
    reason: 'unsupported_on_target_platform',
    mp4Path: null,
  };
}

export async function stopAndValidateContinuousRecording(
  handle: ContinuousRecordingHandle | null | undefined,
): Promise<ContinuousRecordingMetadata> {
  if (!handle) {
    return {
      requested: false,
      created: false,
      recordingType: 'none',
      reason: 'not_requested',
      mp4Path: null,
    };
  }
  if (!handle.supported) {
    return {
      requested: true,
      created: false,
      recordingType: 'none',
      reason: handle.reason || 'unsupported_on_target_platform',
      note: 'Continuous OS recording is supported natively on iOS Simulator (xcrun simctl io recordVideo) and Android Emulator (adb screenrecord).',
      mp4Path: null,
    };
  }

  try {
    if (handle.customStop) {
      await handle.customStop();
    } else if (handle.platform === 'ios-simulator' && handle.proc) {
      const proc = handle.proc;
      await new Promise<void>((resolve) => {
        if (proc.exitCode !== null) {
          resolve();
          return;
        }
        const hardKill = setTimeout(() => {
          killProcessGroup(proc.pid, 'SIGKILL');
          resolve();
        }, 8000);
        hardKill.unref();
        proc.once('close', () => {
          clearTimeout(hardKill);
          resolve();
        });
        killProcessGroup(proc.pid, 'SIGINT');
      });
      await writeFile(handle.logPath, Buffer.concat(handle.chunks ?? []));
    } else if (handle.platform === 'android-emulator' && handle.proc && handle.deviceId && handle.remotePath) {
      const proc = handle.proc;
      try {
        runQuickExec(
          'adb',
          ['-s', handle.deviceId, 'shell', 'PID=$(pidof screenrecord); [ -n "$PID" ] && kill -2 $PID'],
          { timeout: 5000 },
        );
      } catch {
        // screenrecord may have already exited
      }
      await new Promise<void>((resolve) => {
        if (proc.exitCode !== null) {
          resolve();
          return;
        }
        const hardKill = setTimeout(() => {
          killProcessGroup(proc.pid, 'SIGTERM');
          setTimeout(() => killProcessGroup(proc.pid, 'SIGKILL'), 1000).unref();
          resolve();
        }, 8000);
        hardKill.unref();
        proc.once('close', () => {
          clearTimeout(hardKill);
          resolve();
        });
      });
      await new Promise<void>((r) => setTimeout(r, 1000));
      try {
        runQuickExec('adb', ['-s', handle.deviceId, 'pull', handle.remotePath, handle.mp4Path], { timeout: 20000 });
      } catch (err: unknown) {
        (handle.chunks ?? []).push(Buffer.from(`\nADB_PULL_ERROR: ${getErrorMessage(err)}\n`));
      } finally {
        try {
          runQuickExec('adb', ['-s', handle.deviceId, 'shell', 'rm', '-f', handle.remotePath], { timeout: 5000 });
        } catch {
          // Best-effort device cleanup
        }
      }
      await writeFile(handle.logPath, Buffer.concat(handle.chunks ?? []));
    }
  } catch (err: unknown) {
    return {
      requested: true,
      created: false,
      recordingType: 'none',
      reason: `finalization_error: ${getErrorMessage(err)}`,
      mp4Path: null,
    };
  }

  const probe = await probeVideoFile(handle.mp4Path);
  if (!probe.ok) {
    return {
      requested: true,
      created: false,
      recordingType: 'none',
      reason: probe.reason,
      mp4Path: handle.mp4Path,
      bytes: probe.bytes ?? 0,
      durationSeconds: probe.durationSeconds ?? 0,
      frameCount: probe.frameCount ?? 0,
    };
  }

  return {
    requested: true,
    created: true,
    recordingType: 'continuous_screen_recording',
    note: `Actual continuous device screen recording (${handle.platform}, verified via ffprobe — distinct from screenshot_reel).`,
    commandDisplay: handle.commandDisplay ?? null,
    mp4Path: handle.mp4Path,
    bytes: probe.bytes ?? 0,
    codec: probe.codec ?? 'unknown',
    width: probe.width ?? 0,
    height: probe.height ?? 0,
    durationSeconds: probe.durationSeconds ?? 0,
    frameCount: probe.frameCount ?? null,
  };
}

export async function pullAndroidSandboxRun({
  deviceId,
  appId,
  runId,
  destDir,
}: {
  readonly deviceId: string;
  readonly appId: string;
  readonly runId: string;
  readonly destDir: string;
}): Promise<AndroidSandboxPullResult> {
  await mkdir(destDir, { recursive: true });
  const tarPath = path.join(destDir, 'sandbox.tar');
  const safeRun = runId.replace(/[^A-Za-z0-9._-]/g, '');
  const shellCmd = `run-as ${appId} sh -c 'if [ -d code_cache/cwn-runtime/${safeRun} ]; then tar -cf - -C code_cache cwn-runtime/${safeRun}; elif [ -d cache/cwn-runtime/${safeRun} ]; then tar -cf - -C cache cwn-runtime/${safeRun}; else exit 42; fi' 2>/dev/null`;
  try {
    const tarBuf = execFileSync('adb', ['-s', deviceId, 'exec-out', shellCmd], {
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      timeout: 25000,
    });
    if (!tarBuf || tarBuf.length === 0) {
      return {
        ok: false,
        reason: `Empty tar archive pulled from Android sandbox (code_cache|cache)/cwn-runtime/${safeRun}`,
      };
    }
    await writeFile(tarPath, tarBuf);
    execFileSync('tar', ['-xf', tarPath, '-C', destDir], { stdio: 'ignore', timeout: 15000 });
    await rm(tarPath, { force: true });
    const runRoot = path.join(destDir, 'cwn-runtime', safeRun);
    return {
      ok: true,
      runRoot,
      dataDir: path.join(runRoot, 'data'),
      screenshotsDir: path.join(runRoot, 'evidence', 'screenshots'),
      logsDir: path.join(runRoot, 'evidence', 'logs'),
    };
  } catch (err: unknown) {
    return {
      ok: false,
      reason: `Android run-as sandbox bridge failed for "${appId}" (${deviceId}): ${getExecStderr(err) || getErrorMessage(err)}`,
    };
  }
}

export function cleanupAndroidSandboxRun({
  deviceId,
  appId,
  runId,
  uninstall = false,
}: {
  readonly deviceId: string;
  readonly appId: string;
  readonly runId: string;
  readonly uninstall?: boolean;
}): { readonly removed: boolean; readonly reason: string } {
  let removed = false;
  let reason = 'sandbox_cleanup_skipped';
  const safeRun = runId.replace(/[^A-Za-z0-9._-]/g, '');
  try {
    runQuickExec(
      'adb',
      [
        '-s',
        deviceId,
        'shell',
        `run-as ${appId} rm -rf code_cache/cwn-runtime/${safeRun} cache/cwn-runtime/${safeRun}`,
      ],
      { timeout: 10000 },
    );
    removed = true;
    reason = 'android_sandbox_removed';
  } catch (err: unknown) {
    reason = `android_sandbox_rm_error: ${getErrorMessage(err)}`;
  }
  try {
    runQuickExec('adb', ['-s', deviceId, 'shell', 'am', 'force-stop', appId], { timeout: 8000 });
  } catch {
    // Best-effort stop
  }
  if (uninstall) {
    try {
      runQuickExec('adb', ['-s', deviceId, 'uninstall', appId], { timeout: 15000 });
      removed = true;
      reason = `${reason}+uninstalled`;
    } catch {
      // App may already be absent
    }
  }
  return { removed, reason };
}

export async function verifyAndroidSandboxConfirmation({
  pulledDataDir,
  appId,
  runId,
}: {
  readonly pulledDataDir: string;
  readonly appId: string;
  readonly runId: string;
}): Promise<IsolationVerificationResult> {
  const confirmPath = path.join(pulledDataDir, '.cwn-app-confirmed.json');
  const markerPath = path.join(pulledDataDir, '.cwn-disposable-runtime');
  try {
    const marker = validateDisposableMarker(
      parseJsonText(await readFile(markerPath, 'utf8'), markerPath),
    );
    if (!marker || marker.runId !== runId || marker.disposable !== true) {
      return { ok: false, reason: 'Android sandbox .cwn-disposable-runtime marker mismatch.', data: null };
    }
  } catch {
    return { ok: false, reason: 'Missing or unreadable .cwn-disposable-runtime in Android app sandbox.', data: null };
  }

  let data;
  try {
    data = validateAppConfirmation(parseJsonText(await readFile(confirmPath, 'utf8'), confirmPath));
  } catch {
    return { ok: false, reason: 'App did not write .cwn-app-confirmed.json inside Android sandbox cache.', data: null };
  }
  if (!data) {
    return { ok: false, reason: 'Malformed .cwn-app-confirmed.json inside Android sandbox cache.', data: null };
  }

  if (data.runId !== runId) {
    return { ok: false, reason: `Sandbox runId mismatch: expected "${runId}", got "${data.runId}".`, data };
  }
  if (data.isolationMode !== 'app_sandbox') {
    return { ok: false, reason: `Expected isolationMode "app_sandbox", got "${data.isolationMode ?? ''}".`, data };
  }
  if (data.bundleId !== appId) {
    return { ok: false, reason: `Bundle ID mismatch: expected "${appId}", got "${data.bundleId ?? ''}".`, data };
  }
  const cacheSuffix = `/cache/cwn-runtime/${runId}/data`;
  const codeCacheSuffix = `/code_cache/cwn-runtime/${runId}/data`;
  const resolved = data.resolvedDataDir;
  const validSuffix = resolved.endsWith(cacheSuffix) || resolved.endsWith(codeCacheSuffix);
  if (
    !validSuffix ||
    resolved.includes('/app_flutter') ||
    resolved.includes('/databases/') ||
    resolved.includes('/files/')
  ) {
    return {
      ok: false,
      reason: `Android sandbox path "${resolved}" is not strictly inside disposable (code_cache|cache)/cwn-runtime/${runId}/data.`,
      data,
    };
  }
  if (typeof data.dbPath === 'string' && data.dbPath) {
    if (!data.dbPath.startsWith(`${resolved}/`)) {
      return { ok: false, reason: `Database path "${data.dbPath}" escaped sandbox dir "${resolved}".`, data };
    }
    const dbBase = path.basename(data.dbPath);
    try {
      const st = await lstat(path.join(pulledDataDir, dbBase));
      if (!st.isFile() || st.size === 0) {
        return { ok: false, reason: `Pulled SQLite file "${dbBase}" is missing or empty.`, data };
      }
    } catch {
      return { ok: false, reason: `Database file "${dbBase}" not found inside pulled Android sandbox.`, data };
    }
  }
  return { ok: true, reason: 'verified_android_sandbox', data };
}

export async function verifySqliteFile({
  dbFilePath,
  logPath,
}: {
  readonly dbFilePath: string;
  readonly logPath?: string;
}): Promise<SqliteVerificationResult> {
  const sqliteBin = findExecutable('sqlite3');
  if (!sqliteBin) {
    return { checked: false, ok: false, reason: 'sqlite3_not_installed' };
  }
  try {
    const st = await lstat(dbFilePath);
    if (!st.isFile() || st.size === 0) {
      return { checked: true, ok: false, reason: 'sqlite_file_missing_or_empty' };
    }
    const integrity = runQuickExec('sqlite3', [dbFilePath, 'PRAGMA integrity_check;'], { timeout: 10000 });
    const fkCheck = runQuickExec('sqlite3', [dbFilePath, 'PRAGMA foreign_key_check;'], { timeout: 10000 });
    const tables = runQuickExec(
      'sqlite3',
      [dbFilePath, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;"],
      { timeout: 10000 },
    );
    const rowCounts: Record<string, number> = {};
    for (const tbl of tables.split('\n').filter(Boolean)) {
      const cnt = runQuickExec('sqlite3', [dbFilePath, `SELECT COUNT(*) FROM "${tbl.replaceAll('"', '""')}";`], {
        timeout: 5000,
      });
      rowCounts[tbl] = Number(cnt);
    }
    const ok = integrity === 'ok' && fkCheck === '';
    if (logPath) {
      await writeFile(
        logPath,
        `dbPath: ${dbFilePath}\nintegrity_check: ${integrity}\nforeign_key_check: ${fkCheck || '(empty/ok)'}\nrowCounts: ${JSON.stringify(rowCounts)}\n`,
      );
    }
    return {
      checked: true,
      ok,
      reason: ok ? 'verified_pragma_ok' : `pragma_failed (integrity=${integrity}, fk=${fkCheck})`,
      integrityCheck: integrity,
      foreignKeyViolations: fkCheck ? fkCheck.split('\n').length : 0,
      rowCounts,
    };
  } catch (err: unknown) {
    return { checked: true, ok: false, reason: `sqlite_error: ${getErrorMessage(err)}` };
  }
}

export async function copyFilesIfDirExists(
  srcDir: string,
  destDir: string,
  predicate: (name: string) => boolean = () => true,
): Promise<number> {
  try {
    const entries = await readdir(srcDir, { withFileTypes: true });
    await mkdir(destDir, { recursive: true });
    let count = 0;
    for (const entry of entries) {
      if (entry.isFile() && predicate(entry.name)) {
        const bytes = await readFile(path.join(srcDir, entry.name));
        await writeFile(path.join(destDir, entry.name), bytes);
        count += 1;
      }
    }
    return count;
  } catch {
    return 0;
  }
}
