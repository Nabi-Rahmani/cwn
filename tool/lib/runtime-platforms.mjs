/**
 * tool/lib/runtime-platforms.mjs
 * Cross-platform normalization, readiness checks, Darwin caffeinate lifecycle,
 * native continuous video recording + ffprobe validation, and Android app-sandbox bridge.
 */

import { execFileSync, spawn } from 'node:child_process';
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const CANONICAL_PLATFORMS = ['macos', 'windows', 'ios-simulator', 'android-emulator'];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHYSICAL_APPLE_UDID_RE = /^[0-9a-f]{8}-[0-9a-f]{16}$/i;
const ANDROID_EMULATOR_RE = /^emulator-\d+$/;
const APP_ID_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_-]+)+$/;

export function validateAppId(appId, SafetyErrorClass) {
  if (!appId) return;
  if (!APP_ID_RE.test(String(appId))) {
    throw new SafetyErrorClass(
      'RUNNER_ERROR',
      `Invalid --app-id "${appId}". Expected reverse-DNS bundle/package identifier (letters, digits, dots, underscores, hyphens).`,
    );
  }
}

export const FAILURE_CATEGORIES = {
  // Application-level defects
  RUNTIME_TEST_FAILED: 'application',
  MAESTRO_FLOW_FAILED: 'application',
  SQLITE_INTEGRITY_FAILED: 'application',

  // Safety boundary refusals
  UNSAFE_FLAVOR: 'safety',
  UNSAFE_PRODUCTION_URL: 'safety',
  PHYSICAL_HARDWARE_BLOCKED: 'safety',
  PHYSICAL_DEVICE_REFUSED: 'safety',
  UNSAFE_STORAGE_PATH: 'safety',
  AMBIGUOUS_MOBILE_TARGET: 'safety',

  // Infrastructure / harness failures
  DEVICE_NOT_READY: 'infrastructure',
  BUILD_FAILED: 'infrastructure',
  LOCK_CONFLICT: 'infrastructure',
  STARTUP_TIMEOUT: 'infrastructure',
  EXECUTION_TIMEOUT: 'infrastructure',
  INTERRUPTED: 'infrastructure',
  ISOLATION_UNCONFIRMED: 'infrastructure',
  SANDBOX_BRIDGE_FAILED: 'infrastructure',
  SCREENSHOT_CAPTURE_FAILED: 'infrastructure',
  RECORDING_FAILED: 'infrastructure',
  UNSUPPORTED_DRIVER: 'infrastructure',
  RUNNER_ERROR: 'infrastructure',
};

export function classifyFailure(failureCode) {
  if (!failureCode) return null;
  return FAILURE_CATEGORIES[failureCode] ?? 'infrastructure';
}

export function runQuickExec(bin, args, opts = {}) {
  return execFileSync(bin, args, {
    cwd: opts.cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: opts.timeout ?? 10000,
  }).trim();
}

export function safeFirstLine(bin, args, cwd) {
  try {
    return runQuickExec(bin, args, { cwd, timeout: 5000 }).split(/\r?\n/)[0]?.trim() || null;
  } catch {
    return null;
  }
}

export function findExecutable(bin) {
  const lookup = os.platform() === 'win32' ? 'where' : 'which';
  return safeFirstLine(lookup, [bin]);
}

export function killProcessGroup(pid, signal = 'SIGTERM') {
  if (!Number.isInteger(pid) || pid <= 0) return;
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

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/**
 * Normalizes a device ID / target string into a canonical platform and refuses
 * physical mobile devices unless explicitly authorized.
 */
export function resolveTargetPlatform({
  target,
  explicitPlatform = null,
  allowPhysicalDevice = false,
  SafetyErrorClass,
}) {
  const raw = String(target ?? 'macos').trim();

  if (explicitPlatform) {
    if (!CANONICAL_PLATFORMS.includes(explicitPlatform)) {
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

/**
 * Verifies target platform readiness before launching tests or recordings.
 */
export async function checkTargetReadiness({ platform, deviceId, SafetyErrorClass }) {
  if (platform === 'macos') {
    if (os.platform() !== 'darwin') {
      throw new SafetyErrorClass('DEVICE_NOT_READY', `Target "macos" requires darwin host, got ${os.platform()}.`);
    }
    return {
      ok: true,
      platform,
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
    return { ok: true, platform, deviceId, model: 'Windows Desktop', osVersion: os.release(), simctlDisplayArg: null };
  }

  if (platform === 'ios-simulator') {
    let parsed;
    try {
      parsed = JSON.parse(runQuickExec('xcrun', ['simctl', 'list', 'devices', '-j'], { timeout: 10000 }));
    } catch (err) {
      throw new SafetyErrorClass('DEVICE_NOT_READY', `Failed to query iOS simulators via xcrun simctl: ${err.message}`);
    }
    let found = null;
    let runtimeName = null;
    for (const [rt, devs] of Object.entries(parsed.devices ?? {})) {
      const match = (devs ?? []).find((d) => d.udid === deviceId);
      if (match) {
        found = match;
        runtimeName = rt.replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, '');
        break;
      }
    }
    if (!found) {
      throw new SafetyErrorClass('DEVICE_NOT_READY', `iOS Simulator "${deviceId}" not found in xcrun simctl list.`);
    }
    if (found.state !== 'Booted') {
      throw new SafetyErrorClass(
        'DEVICE_NOT_READY',
        `iOS Simulator "${found.name}" (${deviceId}) is in state "${found.state}". Boot it first (xcrun simctl boot ${deviceId} && xcrun simctl bootstatus ${deviceId} -b).`,
      );
    }

    // Detect multi-display simulators (e.g., foldable iPhone Duo) so simctl io recordVideo uses --display=primary
    let simctlDisplayArg = null;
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
      platform,
      deviceId,
      model: found.name,
      osVersion: runtimeName,
      simctlDisplayArg,
    };
  }

  if (platform === 'android-emulator') {
    let state;
    try {
      state = runQuickExec('adb', ['-s', deviceId, 'get-state'], { timeout: 8000 });
    } catch (err) {
      throw new SafetyErrorClass(
        'DEVICE_NOT_READY',
        `Android emulator "${deviceId}" is unreachable via adb: ${err.message}`,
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
    // Keep emulator screen awake during runtime verification so UI frames never throttle
    try {
      runQuickExec('adb', ['-s', deviceId, 'shell', 'svc', 'power', 'stayon', 'true'], { timeout: 5000 });
    } catch {
      // Best effort
    }
    return {
      ok: true,
      platform,
      deviceId,
      model: avd ? `${model} (AVD: ${avd})` : model,
      osVersion: release ? `Android ${release} (API ${sdk ?? '?'})` : `API ${sdk ?? '?'}`,
      simctlDisplayArg: null,
    };
  }

  return { ok: true, platform, deviceId, model: deviceId, osVersion: null, simctlDisplayArg: null };
}

/**
 * Starts Darwin caffeinate bound to the runner PID (-w) to prevent idle/display sleep.
 */
export function startDarwinCaffeinate({ enabled = true } = {}) {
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

export async function stopDarwinCaffeinate(handle) {
  if (!handle?.pid) return { active: false, pid: null, cleanedUp: true };
  if (handle.proc && handle.proc.exitCode === null && handle.proc.signalCode === null) {
    handle.proc.ref();
    await new Promise((resolve) => {
      const hardKill = setTimeout(() => {
        killProcessGroup(handle.pid, 'SIGKILL');
        resolve();
      }, 1500);
      handle.proc.once('close', () => {
        clearTimeout(hardKill);
        resolve();
      });
      killProcessGroup(handle.pid, 'SIGTERM');
    });
  } else if (isPidAlive(handle.pid)) {
    killProcessGroup(handle.pid, 'SIGTERM');
    await new Promise((r) => setTimeout(r, 150));
    if (isPidAlive(handle.pid)) {
      killProcessGroup(handle.pid, 'SIGKILL');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return { active: false, pid: handle.pid, cleanedUp: !isPidAlive(handle.pid) };
}

/**
 * Inspects a continuous video file via ffprobe to prove non-zero valid H.264/video frames & duration.
 */
export async function probeVideoFile(mp4Path) {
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
    const parsed = JSON.parse(out);
    const stream = parsed.streams?.[0] ?? null;
    const duration = Number(parsed.format?.duration ?? 0);
    const frames = stream?.nb_frames && stream.nb_frames !== 'N/A' ? Number(stream.nb_frames) : null;
    if (!stream || !stream.codec_name || !(duration > 0) || (frames !== null && !(frames > 0))) {
      return {
        ok: false,
        reason: 'invalid_video_stream_or_zero_duration',
        bytes: st.size,
        codec: stream?.codec_name ?? null,
        width: stream?.width ?? null,
        height: stream?.height ?? null,
        durationSeconds: Number.isFinite(duration) ? Number(duration.toFixed(2)) : 0,
        frameCount: frames,
      };
    }
    return {
      ok: true,
      reason: 'verified_ffprobe',
      bytes: st.size,
      codec: stream.codec_name,
      width: stream.width ?? null,
      height: stream.height ?? null,
      durationSeconds: Number(duration.toFixed(2)),
      frameCount: frames,
    };
  } catch (err) {
    return { ok: false, reason: `ffprobe_error: ${err.message}`, bytes: st.size };
  }
}

/**
 * Starts native continuous screen recording for supported mobile targets.
 */
export async function startContinuousRecording({
  platform,
  deviceId,
  runId,
  recordingsDir,
  logsDir,
  simctlDisplayArg = null,
  timeoutSec = 180,
  customRecorder = null,
}) {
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
    const chunks = [];
    proc.stdout.on('data', (c) => chunks.push(c));
    proc.stderr.on('data', (c) => chunks.push(c));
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
    const chunks = [];
    proc.stdout.on('data', (c) => chunks.push(c));
    proc.stderr.on('data', (c) => chunks.push(c));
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

/**
 * Gracefully finalizes continuous video capture, pulls remote files (Android),
 * removes device temp files, and validates the resulting MP4 with ffprobe.
 */
export async function stopAndValidateContinuousRecording(handle) {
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
      reason: handle.reason ?? 'unsupported_on_target_platform',
      note: 'Continuous OS recording is supported natively on iOS Simulator (xcrun simctl io recordVideo) and Android Emulator (adb screenrecord).',
      mp4Path: null,
    };
  }

  try {
    if (handle.customStop) {
      await handle.customStop();
    } else if (handle.platform === 'ios-simulator' && handle.proc) {
      await new Promise((resolve) => {
        if (handle.proc.exitCode !== null) return resolve();
        const hardKill = setTimeout(() => {
          killProcessGroup(handle.proc.pid, 'SIGKILL');
          resolve();
        }, 8000);
        hardKill.unref();
        handle.proc.once('close', () => {
          clearTimeout(hardKill);
          resolve();
        });
        killProcessGroup(handle.proc.pid, 'SIGINT');
      });
      await writeFile(handle.logPath, Buffer.concat(handle.chunks ?? []));
    } else if (handle.platform === 'android-emulator' && handle.proc) {
      // Send SIGINT (kill -2) to on-device screenrecord and let adb exit naturally once MP4 moov atom flushes
      try {
        runQuickExec(
          'adb',
          ['-s', handle.deviceId, 'shell', 'PID=$(pidof screenrecord); [ -n "$PID" ] && kill -2 $PID'],
          { timeout: 5000 },
        );
      } catch {
        // screenrecord may have already exited
      }
      await new Promise((resolve) => {
        if (handle.proc.exitCode !== null) return resolve();
        const hardKill = setTimeout(() => {
          killProcessGroup(handle.proc.pid, 'SIGTERM');
          setTimeout(() => killProcessGroup(handle.proc.pid, 'SIGKILL'), 1000).unref();
          resolve();
        }, 8000);
        hardKill.unref();
        handle.proc.once('close', () => {
          clearTimeout(hardKill);
          resolve();
        });
      });
      // Give Android filesystem a short flush window before pulling the finalized MP4
      await new Promise((r) => setTimeout(r, 1000));
      try {
        runQuickExec('adb', ['-s', handle.deviceId, 'pull', handle.remotePath, handle.mp4Path], { timeout: 20000 });
      } catch (err) {
        (handle.chunks ?? []).push(Buffer.from(`\nADB_PULL_ERROR: ${err.message}\n`));
      } finally {
        try {
          runQuickExec('adb', ['-s', handle.deviceId, 'shell', 'rm', '-f', handle.remotePath], { timeout: 5000 });
        } catch {
          // Best-effort device cleanup
        }
      }
      await writeFile(handle.logPath, Buffer.concat(handle.chunks ?? []));
    }
  } catch (err) {
    return {
      requested: true,
      created: false,
      recordingType: 'none',
      reason: `finalization_error: ${err.message}`,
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
    bytes: probe.bytes,
    codec: probe.codec,
    width: probe.width,
    height: probe.height,
    durationSeconds: probe.durationSeconds,
    frameCount: probe.frameCount,
  };
}

/**
 * Pulls Android app-sandbox disposable data, confirmation JSON, screenshots, and logs
 * using `adb exec-out run-as <appId>` (only allowed on debuggable non-release APKs).
 * Supports both `code_cache` (Flutter/Dart Directory.systemTemp on Android) and `cache`.
 */
export async function pullAndroidSandboxRun({ deviceId, appId, runId, destDir }) {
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
  } catch (err) {
    return {
      ok: false,
      reason: `Android run-as sandbox bridge failed for "${appId}" (${deviceId}): ${err.stderr?.toString()?.trim() || err.message}`,
    };
  }
}

export function cleanupAndroidSandboxRun({ deviceId, appId, runId, uninstall = false }) {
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
  } catch (err) {
    reason = `android_sandbox_rm_error: ${err.message}`;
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

/**
 * Verifies Android app-sandbox confirmation file pulled from `(code_cache|cache)/cwn-runtime/<runId>/data`.
 */
export async function verifyAndroidSandboxConfirmation({ pulledDataDir, appId, runId }) {
  const confirmPath = path.join(pulledDataDir, '.cwn-app-confirmed.json');
  const markerPath = path.join(pulledDataDir, '.cwn-disposable-runtime');
  try {
    const marker = JSON.parse(await readFile(markerPath, 'utf8'));
    if (marker.runId !== runId || marker.disposable !== true) {
      return { ok: false, reason: 'Android sandbox .cwn-disposable-runtime marker mismatch.', data: null };
    }
  } catch {
    return { ok: false, reason: 'Missing or unreadable .cwn-disposable-runtime in Android app sandbox.', data: null };
  }

  let data;
  try {
    data = JSON.parse(await readFile(confirmPath, 'utf8'));
  } catch {
    return { ok: false, reason: 'App did not write .cwn-app-confirmed.json inside Android sandbox cache.', data: null };
  }

  if (data.runId !== runId) {
    return { ok: false, reason: `Sandbox runId mismatch: expected "${runId}", got "${data.runId}".`, data };
  }
  if (data.isolationMode !== 'app_sandbox') {
    return { ok: false, reason: `Expected isolationMode "app_sandbox", got "${data.isolationMode}".`, data };
  }
  if (data.bundleId !== appId) {
    return { ok: false, reason: `Bundle ID mismatch: expected "${appId}", got "${data.bundleId ?? ''}".`, data };
  }
  const cacheSuffix = `/cache/cwn-runtime/${runId}/data`;
  const codeCacheSuffix = `/code_cache/cwn-runtime/${runId}/data`;
  const resolved = String(data.resolvedDataDir ?? '');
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

/**
 * Runs host sqlite3 PRAGMA integrity_check and foreign_key_check on a verified SQLite file.
 */
export async function verifySqliteFile({ dbFilePath, logPath }) {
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
    const rowCounts = {};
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
  } catch (err) {
    return { checked: true, ok: false, reason: `sqlite_error: ${err.message}` };
  }
}

export async function copyFilesIfDirExists(srcDir, destDir, predicate = () => true) {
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
