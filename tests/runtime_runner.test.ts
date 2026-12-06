import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isRecord } from '../src/core/validators.js';
import { REPO_ROOT } from '../src/installer/engine.js';
import { findExecutable } from '../src/runtime/platforms.js';
import {
  RuntimeSafetyError,
  acquireTargetLock,
  classifyFailure,
  releaseOwnedLock,
  resolveTargetPlatform,
  runRuntimeVerification,
} from '../src/runtime/runner.js';

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

interface TmpEnv {
  readonly base: string;
  readonly appDir: string;
  readonly lockDir: string;
  readonly evidenceDir: string;
}

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function withTmpEnv<T>(fn: (env: TmpEnv) => Promise<T>): Promise<T> {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'cwn-rt-infra-test-')));
  const appDir = path.join(base, 'app');
  const lockDir = path.join(base, 'locks');
  const evidenceDir = path.join(base, 'evidence');
  await mkdir(appDir, { recursive: true });
  await mkdir(lockDir, { recursive: true });
  try {
    return await fn({ base, appDir, lockDir, evidenceDir });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test('safety preflight rejects prod flavor, remote prod Supabase URL, physical hardware without approval, and unsafe storage paths', async () => {
  await withTmpEnv(async ({ base, appDir, lockDir, evidenceDir }) => {
    // 1. Forbidden prod flavor
    await assert.rejects(
      () => runRuntimeVerification({ appDir, lockDir, evidenceDir, flavor: 'prod' }),
      (e: unknown) => e instanceof RuntimeSafetyError && e.code === 'UNSAFE_FLAVOR',
    );

    // 2. Remote production Supabase URL in dart-define
    await assert.rejects(
      () =>
        runRuntimeVerification({
          appDir,
          lockDir,
          evidenceDir,
          dartDefines: ['SUPABASE_URL=https://abcd1234.supabase.co'],
        }),
      (e: unknown) => e instanceof RuntimeSafetyError && e.code === 'UNSAFE_PRODUCTION_URL',
    );

    // 3. Disabling virtual hardware without explicit approval flag
    await assert.rejects(
      () =>
        runRuntimeVerification({
          appDir,
          lockDir,
          evidenceDir,
          dartDefines: ['CWN_VIRTUAL_HARDWARE=false'],
        }),
      (e: unknown) => e instanceof RuntimeSafetyError && e.code === 'PHYSICAL_HARDWARE_BLOCKED',
    );

    // 4. Unsafe storage path inside home or app directory
    await assert.rejects(
      () =>
        runRuntimeVerification({
          appDir,
          lockDir,
          evidenceDir,
          dataDir: path.join(os.homedir(), 'Documents', 'customer-data'),
        }),
      (e: unknown) => e instanceof RuntimeSafetyError && e.code === 'UNSAFE_STORAGE_PATH',
    );

    // 5. Symlinked dataDir rejected
    const linkPath = path.join(base, 'symlink-data');
    await symlink(appDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(
      () => runRuntimeVerification({ appDir, lockDir, evidenceDir, dataDir: linkPath }),
      (e: unknown) => e instanceof RuntimeSafetyError && e.code === 'UNSAFE_STORAGE_PATH',
    );
  });
});

test('PASS path: confirms app isolation proof, validates PNG screenshots, builds ffmpeg screenshot_reel, and cleans up disposable DB', async () => {
  await withTmpEnv(async ({ base, appDir, lockDir, evidenceDir }) => {
    const dataDir = path.join(base, 'run-data');
    // Simulated compliant Flutter app: creates sqlite file in CWN_DATA_DIR, writes .cwn-app-confirmed.json, emits valid PNG
    const script = `
      const fs = require('fs');
      const path = require('path');
      const dataDir = process.env.CWN_DATA_DIR;
      const evDir = process.env.CWN_EVIDENCE_DIR;
      const runId = process.env.CWN_RUN_ID;
      const dbPath = path.join(dataDir, 'pilot.sqlite');
      fs.writeFileSync(dbPath, 'SQLite test payload');
      fs.writeFileSync(path.join(dataDir, '.cwn-app-confirmed.json'), JSON.stringify({
        runId,
        resolvedDataDir: dataDir,
        dbPath,
        fixtureId: process.env.CWN_FIXTURE,
        virtualHardware: process.env.CWN_VIRTUAL_HARDWARE === 'true',
      }));
      fs.writeFileSync(path.join(evDir, 'screenshots', '01_home.png'), Buffer.from('${VALID_PNG.toString('base64')}', 'base64'));
      console.log('ALL TESTS PASSED');
    `;

    const meta = await runRuntimeVerification({
      appDir,
      target: 'macos',
      dataDir,
      lockDir,
      evidenceDir,
      fixtureId: 'catalog-v1',
      specId: 'SPEC-PILOT',
      acceptanceCriteria: ['AC1', 'AC2'],
      requireScreenshots: 1,
      recordReel: true,
      customCommand: ['node', '-e', script],
    });

    assert.equal(meta.verdict, 'PASS', JSON.stringify(meta));
    assert.equal(meta.isolation?.ok, true);
    assert.equal(meta.screenshots.valid.length, 1);
    assert.equal(meta.virtualHardware, true);
    assert.equal(meta.cleanup.dataDirRemoved, true);
    assert.equal(meta.cleanup.lockReleased, true);
    assert.equal(await exists(dataDir), false, 'Disposable dataDir must be cleaned up');
    assert.equal(await exists(path.join(evidenceDir, 'run-meta.json')), true);
    assert.equal(await exists(path.join(evidenceDir, 'runtime-report.md')), true);

    // Check reel metadata distinguishes screenshot_reel from continuous video
    if (meta.recording.created) {
      assert.equal(meta.recording.recordingType, 'screenshot_reel');
      assert.ok(meta.recording.mp4Path);
      assert.ok(meta.recording.gifPath);
      assert.equal(await exists(meta.recording.mp4Path), true);
      assert.equal(await exists(meta.recording.gifPath), true);
    }
  });
});

test('RED proof: fails with ISOLATION_UNCONFIRMED when app ignores CWN_DATA_DIR', async () => {
  await withTmpEnv(async ({ base, appDir, lockDir, evidenceDir }) => {
    const dataDir = path.join(base, 'run-data');
    const script = `
      const fs = require('fs');
      const path = require('path');
      fs.writeFileSync(path.join(process.env.CWN_EVIDENCE_DIR, 'screenshots', '01.png'), Buffer.from('${VALID_PNG.toString('base64')}', 'base64'));
      console.log('app exited 0 without writing confirmation');
    `;
    const meta = await runRuntimeVerification({
      appDir,
      target: 'macos',
      dataDir,
      lockDir,
      evidenceDir,
      requireScreenshots: 1,
      requireIsolation: true,
      customCommand: ['node', '-e', script],
    });
    assert.equal(meta.verdict, 'FAIL');
    assert.equal(meta.failureCode, 'ISOLATION_UNCONFIRMED');
    assert.equal(await exists(dataDir), false, 'Owned dataDir cleaned even on isolation failure');
  });
});

test('RED proof: fails with SCREENSHOT_CAPTURE_FAILED on missing or corrupt 0-byte screenshot', async () => {
  await withTmpEnv(async ({ base, appDir, lockDir, evidenceDir }) => {
    const dataDir = path.join(base, 'run-data');
    const script = `
      const fs = require('fs');
      const path = require('path');
      const dataDir = process.env.CWN_DATA_DIR;
      fs.writeFileSync(path.join(dataDir, '.cwn-app-confirmed.json'), JSON.stringify({
        runId: process.env.CWN_RUN_ID,
        resolvedDataDir: dataDir,
      }));
      // Corrupt 0-byte PNG
      fs.writeFileSync(path.join(process.env.CWN_EVIDENCE_DIR, 'screenshots', '01_corrupt.png'), '');
      console.log('done');
    `;
    const meta = await runRuntimeVerification({
      appDir,
      target: 'macos',
      dataDir,
      lockDir,
      evidenceDir,
      requireScreenshots: 1,
      customCommand: ['node', '-e', script],
    });
    assert.equal(meta.verdict, 'FAIL');
    assert.equal(meta.failureCode, 'SCREENSHOT_CAPTURE_FAILED');
    assert.equal(meta.screenshots.invalid.length, 1);
  });
});

test('RED proof: catches startup timeout and application crash while cleaning up disposable data and lock', async () => {
  await withTmpEnv(async ({ base, appDir, lockDir, evidenceDir }) => {
    // 1. Startup timeout (produces no output before startupTimeoutSec)
    const dataDir1 = path.join(base, 'timeout-data');
    const timeoutMeta = await runRuntimeVerification({
      appDir,
      target: 'macos',
      dataDir: dataDir1,
      lockDir,
      evidenceDir: path.join(evidenceDir, 'timeout'),
      startupTimeoutSec: 1,
      timeoutSec: 5,
      requireScreenshots: 0,
      requireIsolation: false,
      customCommand: ['node', '-e', 'setTimeout(() => {}, 10000);'],
    });
    assert.equal(timeoutMeta.verdict, 'FAIL');
    assert.equal(timeoutMeta.failureCode, 'STARTUP_TIMEOUT');
    assert.equal(timeoutMeta.cleanup.dataDirRemoved, true);
    assert.equal(timeoutMeta.cleanup.lockReleased, true);
    assert.equal(await exists(dataDir1), false);

    // 2. Application crash (unhandled exception / non-zero exit)
    const dataDir2 = path.join(base, 'crash-data');
    const crashMeta = await runRuntimeVerification({
      appDir,
      target: 'macos',
      dataDir: dataDir2,
      lockDir,
      evidenceDir: path.join(evidenceDir, 'crash'),
      requireScreenshots: 0,
      requireIsolation: false,
      customCommand: ['node', '-e', 'console.error("FATAL: unhandled Flutter crash"); process.exit(2);'],
    });
    assert.equal(crashMeta.verdict, 'FAIL');
    assert.equal(crashMeta.failureCode, 'RUNTIME_TEST_FAILED');
    assert.equal(crashMeta.processExitCode, 2);
    assert.equal(await exists(dataDir2), false);
    const stderrLog = await readFile(path.join(evidenceDir, 'crash', 'logs', 'command.stderr.log'), 'utf8');
    assert.ok(stderrLog.includes('FATAL: unhandled Flutter crash'));
  });
});

test('RED proof: enforces concurrent lock conflict on live PID and recovers stale lock from dead PID', async () => {
  await withTmpEnv(async ({ appDir, lockDir, evidenceDir }) => {
    // 1. Acquire lock owned by current live process -> second concurrent run MUST fail fast with LOCK_CONFLICT
    const markerFile = path.join(evidenceDir, 'should-not-exist.txt');
    const { lockPath } = await acquireTargetLock({ lockDir, target: 'macos', runId: 'active-run-1' });
    try {
      await assert.rejects(
        () =>
          runRuntimeVerification({
            appDir,
            target: 'macos',
            lockDir,
            evidenceDir,
            requireScreenshots: 0,
            requireIsolation: false,
            customCommand: ['node', '-e', `require('fs').writeFileSync(${JSON.stringify(markerFile)}, 'ran')`],
          }),
        (e: unknown) => e instanceof RuntimeSafetyError && e.code === 'LOCK_CONFLICT',
      );
      assert.equal(await exists(markerFile), false, 'Locked command must never execute');
    } finally {
      await releaseOwnedLock({ lockPath, runId: 'active-run-1' });
    }

    // 2. Write stale lock pointing to a dead PID -> runner recovers stale lock cleanly and succeeds
    await writeFile(
      path.join(lockDir, 'macos.lock'),
      JSON.stringify({ target: 'macos', runId: 'dead-run', pid: 99999999 }),
    );
    const meta = await runRuntimeVerification({
      appDir,
      target: 'macos',
      lockDir,
      evidenceDir,
      requireScreenshots: 0,
      requireIsolation: false,
      customCommand: ['node', '-e', 'console.log("recovered ok");'],
    });
    assert.equal(meta.verdict, 'PASS');
    assert.equal(meta.recoveredStaleLock?.staleRunId, 'dead-run');
  });
});

test(
  'RED proof: interrupted runtime execution (SIGTERM) terminates child, removes owned temp DB, and releases lock',
  { skip: process.platform === 'win32' ? 'POSIX SIGTERM graceful handler not applicable on win32' : false },
  async () => {
    await withTmpEnv(async ({ base, appDir, lockDir, evidenceDir }) => {
      const dataDir = path.join(base, 'sigterm-data');
      const runnerPath = path.join(REPO_ROOT, 'dist', 'runtime', 'runner.js');

      const proc = spawn(
        process.execPath,
        [
          runnerPath,
          '--app-dir',
          appDir,
          '--target',
          'macos',
          '--data-dir',
          dataDir,
          '--lock-dir',
          lockDir,
          '--evidence-dir',
          evidenceDir,
          '--require-screenshots',
          '0',
          '--no-require-isolation',
          '--custom-command',
          JSON.stringify([
            'node',
            '-e',
            'require("fs").writeFileSync(require("path").join(process.env.CWN_DATA_DIR, ".child-ready"), "ok"); console.log("RUNNING"); setInterval(() => {}, 1000);',
          ]),
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );

      // Wait deterministically until lockfile, disposable marker, and child readiness all exist before SIGTERM
      const lockFile = path.join(lockDir, 'macos.lock');
      const markerPath = path.join(dataDir, '.cwn-disposable-runtime');
      const childReadyPath = path.join(dataDir, '.child-ready');
      const deadline = Date.now() + 5000;
      while (
        (!(await exists(lockFile)) || !(await exists(markerPath)) || !(await exists(childReadyPath))) &&
        Date.now() < deadline
      ) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(await exists(lockFile), true, 'Expected active lock before SIGTERM');
      assert.equal(await exists(markerPath), true, 'Expected disposable data dir & ownership marker before SIGTERM');
      assert.equal(await exists(childReadyPath), true, 'Expected child process to be running before SIGTERM');

      proc.kill('SIGTERM');
      const exitCode = await new Promise<number | null>((resolve) => proc.on('close', (code) => resolve(code)));
      assert.notEqual(exitCode, 0);
      assert.equal(await exists(dataDir), false, 'Owned disposable data dir must be removed on SIGTERM');
      assert.equal(await exists(lockFile), false, 'Owned lockfile must be released on SIGTERM');
      const rawMeta: unknown = JSON.parse(await readFile(path.join(evidenceDir, 'run-meta.json'), 'utf8'));
      assert.ok(isRecord(rawMeta));
      assert.equal(rawMeta.failureCode, 'INTERRUPTED');
      assert.equal(rawMeta.failureCategory, 'infrastructure');
    });
  },
);

test('v1.2.0: UDID & emulator serial normalization fixes unverifiedPlatforms and refuses physical/ambiguous targets', async () => {
  const iosRes = resolveTargetPlatform({
    target: '06549A07-790E-494A-B9D7-BE2CB168034B',
  });
  assert.equal(iosRes.platform, 'ios-simulator');

  const androidRes = resolveTargetPlatform({
    target: 'emulator-5554',
  });
  assert.equal(androidRes.platform, 'android-emulator');

  // Physical Apple wireless iPhone UDID MUST be refused by default
  assert.throws(
    () =>
      resolveTargetPlatform({
        target: '00008140-00011DEC3462801C',
      }),
    (e: unknown) => e instanceof RuntimeSafetyError && e.code === 'PHYSICAL_DEVICE_REFUSED' && e.category === 'safety',
  );

  // Ambiguous generic mobile aliases refused
  assert.throws(
    () => resolveTargetPlatform({ target: 'ios' }),
    (e: unknown) => e instanceof RuntimeSafetyError && e.code === 'AMBIGUOUS_MOBILE_TARGET' && e.category === 'safety',
  );
  assert.throws(
    () => resolveTargetPlatform({ target: 'android' }),
    (e: unknown) => e instanceof RuntimeSafetyError && e.code === 'AMBIGUOUS_MOBILE_TARGET' && e.category === 'safety',
  );

  // Verify unverifiedPlatforms excludes ios-simulator when target is an iOS Simulator UUID
  await withTmpEnv(async ({ base, appDir, lockDir, evidenceDir }) => {
    const meta = await runRuntimeVerification({
      appDir,
      target: '06549A07-790E-494A-B9D7-BE2CB168034B',
      dataDir: path.join(base, 'ios-data'),
      lockDir,
      evidenceDir,
      requireScreenshots: 0,
      requireIsolation: false,
      customCommand: ['node', '-e', 'console.log("ios sim ok")'],
    });
    assert.equal(meta.verdict, 'PASS');
    assert.equal(meta.platform, 'ios-simulator');
    assert.equal(meta.unverifiedPlatforms.includes('ios-simulator'), false);
    assert.deepEqual(meta.unverifiedPlatforms, ['macos', 'windows', 'android-emulator']);
  });
});

test('v1.2.0: failure classification separates application defects from infrastructure & safety errors, and cleans up Darwin caffeinate', async () => {
  assert.equal(classifyFailure('RUNTIME_TEST_FAILED'), 'application');
  assert.equal(classifyFailure('MAESTRO_FLOW_FAILED'), 'application');
  assert.equal(classifyFailure('SQLITE_INTEGRITY_FAILED'), 'application');
  assert.equal(classifyFailure('DEVICE_NOT_READY'), 'infrastructure');
  assert.equal(classifyFailure('BUILD_FAILED'), 'infrastructure');
  assert.equal(classifyFailure('RECORDING_FAILED'), 'infrastructure');
  assert.equal(classifyFailure('ISOLATION_UNCONFIRMED'), 'infrastructure');
  assert.equal(classifyFailure('SANDBOX_BRIDGE_FAILED'), 'infrastructure');
  assert.equal(classifyFailure('UNSAFE_FLAVOR'), 'safety');
  assert.equal(classifyFailure('PHYSICAL_DEVICE_REFUSED'), 'safety');

  await withTmpEnv(async ({ base, appDir, lockDir, evidenceDir }) => {
    const meta = await runRuntimeVerification({
      appDir,
      target: 'macos',
      dataDir: path.join(base, 'caff-data'),
      lockDir,
      evidenceDir,
      requireScreenshots: 0,
      requireIsolation: false,
      customCommand: ['node', '-e', 'console.log("app fail"); process.exit(1);'],
    });
    assert.equal(meta.verdict, 'FAIL');
    assert.equal(meta.failureCode, 'RUNTIME_TEST_FAILED');
    assert.equal(meta.failureCategory, 'application');
    if (os.platform() === 'darwin') {
      assert.equal(meta.caffeinate.enabled, true);
      assert.ok(Number.isInteger(meta.caffeinate.pid));
      assert.equal(meta.caffeinate.cleanedUp, true);
      assert.equal(meta.cleanup.caffeinateStopped, true);
    }
  });
});

test(
  'v1.2.0 RED-GREEN: --record-continuous validates continuous MP4 with ffprobe and fails with RECORDING_FAILED on corrupt video',
  { skip: !findExecutable('ffmpeg') || !findExecutable('ffprobe') ? 'ffmpeg/ffprobe unavailable on host' : false },
  async () => {
    await withTmpEnv(async ({ base, appDir, lockDir, evidenceDir }) => {
      // RED: corrupt 0-byte continuous.mp4 must fail with RECORDING_FAILED (infrastructure)
      const redMeta = await runRuntimeVerification({
        appDir,
        target: '06549A07-790E-494A-B9D7-BE2CB168034B',
        dataDir: path.join(base, 'rec-red'),
        lockDir,
        evidenceDir: path.join(evidenceDir, 'rec-red'),
        requireScreenshots: 0,
        requireIsolation: false,
        recordContinuous: true,
        customContinuousRecorder: async ({ mp4Path }) => ({
          stop: async () => {
            await writeFile(mp4Path, '');
          },
        }),
        customCommand: ['node', '-e', 'console.log("ok")'],
      });
      assert.equal(redMeta.verdict, 'FAIL');
      assert.equal(redMeta.failureCode, 'RECORDING_FAILED');
      assert.equal(redMeta.failureCategory, 'infrastructure');
      assert.equal(redMeta.continuousRecording.created, false);

      // GREEN: real H.264 MP4 generated by ffmpeg passes ffprobe stream + duration validation
      const pngPath = path.join(base, 'seed.png');
      await writeFile(pngPath, VALID_PNG);
      const greenMeta = await runRuntimeVerification({
        appDir,
        target: '06549A07-790E-494A-B9D7-BE2CB168034B',
        dataDir: path.join(base, 'rec-green'),
        lockDir,
        evidenceDir: path.join(evidenceDir, 'rec-green'),
        requireScreenshots: 1,
        requireIsolation: false,
        recordContinuous: true,
        recordReel: true,
        customContinuousRecorder: async ({ mp4Path }) => ({
          stop: async () => {
            execFileSync(
              'ffmpeg',
              [
                '-y',
                '-f',
                'lavfi',
                '-i',
                'color=c=blue:s=320x480:d=1',
                '-c:v',
                'libx264',
                '-pix_fmt',
                'yuv420p',
                mp4Path,
              ],
              { stdio: 'ignore', timeout: 15000 },
            );
          },
        }),
        customCommand: [
          'node',
          '-e',
          `require('fs').writeFileSync(require('path').join(process.env.CWN_EVIDENCE_DIR, 'screenshots', '01.png'), Buffer.from('${VALID_PNG.toString('base64')}', 'base64')); console.log('ok');`,
        ],
      });
      assert.equal(greenMeta.verdict, 'PASS', JSON.stringify(greenMeta));
      assert.equal(greenMeta.continuousRecording.created, true);
      assert.equal(greenMeta.continuousRecording.recordingType, 'continuous_screen_recording');
      assert.ok((greenMeta.continuousRecording.durationSeconds ?? 0) > 0);
      assert.equal(greenMeta.recording.recordingType, 'screenshot_reel');
    });
  },
);

test(
  'v1.2.0 RED-GREEN: Android app_sandbox isolation bridge rejects missing/tampered sandbox and verifies valid SQLite PRAGMA',
  { skip: !findExecutable('sqlite3') ? 'sqlite3 CLI unavailable on host' : false },
  async () => {
    await withTmpEnv(async ({ appDir, lockDir, evidenceDir }) => {
      const appId = 'dev.cwn.pilot.cwn_runtime_pilot';

      // RED 1: sandbox bridge failure -> SANDBOX_BRIDGE_FAILED (infrastructure)
      const bridgeFail = await runRuntimeVerification({
        appDir,
        target: 'emulator-5554',
        appId,
        isolationMode: 'app_sandbox',
        lockDir,
        evidenceDir: path.join(evidenceDir, 'sb-fail'),
        requireScreenshots: 0,
        sandboxBridge: async () => ({ ok: false, reason: 'adb run-as rejected non-debuggable build' }),
        customCommand: ['node', '-e', 'console.log("test ran")'],
      });
      assert.equal(bridgeFail.verdict, 'FAIL');
      assert.equal(bridgeFail.failureCode, 'SANDBOX_BRIDGE_FAILED');
      assert.equal(bridgeFail.failureCategory, 'infrastructure');

      // RED 2: app wrote confirmation pointing at production /app_flutter -> ISOLATION_UNCONFIRMED
      const tampered = await runRuntimeVerification({
        appDir,
        target: 'emulator-5554',
        appId,
        isolationMode: 'app_sandbox',
        lockDir,
        evidenceDir: path.join(evidenceDir, 'sb-tamper'),
        requireScreenshots: 0,
        sandboxBridge: async ({ runId, destDir }) => {
          const pulledDataDir = path.join(destDir, 'data');
          await mkdir(pulledDataDir, { recursive: true });
          await writeFile(
            path.join(pulledDataDir, '.cwn-disposable-runtime'),
            JSON.stringify({ runId, disposable: true }),
          );
          await writeFile(
            path.join(pulledDataDir, '.cwn-app-confirmed.json'),
            JSON.stringify({
              runId,
              isolationMode: 'app_sandbox',
              bundleId: appId,
              resolvedDataDir: `/data/user/0/${appId}/app_flutter`,
            }),
          );
          return {
            ok: true,
            dataDir: pulledDataDir,
            screenshotsDir: path.join(destDir, 'screenshots'),
            logsDir: path.join(destDir, 'logs'),
          };
        },
        customCommand: ['node', '-e', 'console.log("tampered")'],
      });
      assert.equal(tampered.verdict, 'FAIL');
      assert.equal(tampered.failureCode, 'ISOLATION_UNCONFIRMED');
      assert.equal(tampered.failureCategory, 'infrastructure');

      // GREEN: valid sandbox bundle + real SQLite DB + PNG screenshot
      const valid = await runRuntimeVerification({
        appDir,
        target: 'emulator-5554',
        appId,
        isolationMode: 'app_sandbox',
        verifySqlite: true,
        lockDir,
        evidenceDir: path.join(evidenceDir, 'sb-pass'),
        requireScreenshots: 1,
        sandboxBridge: async ({ runId, destDir }) => {
          const pulledDataDir = path.join(destDir, 'data');
          const pulledShots = path.join(destDir, 'evidence', 'screenshots');
          const pulledLogs = path.join(destDir, 'evidence', 'logs');
          await mkdir(pulledDataDir, { recursive: true });
          await mkdir(pulledShots, { recursive: true });
          await mkdir(pulledLogs, { recursive: true });
          const dbLocal = path.join(pulledDataDir, 'pilot_catalog.sqlite');
          execFileSync('sqlite3', [
            dbLocal,
            'CREATE TABLE products(id TEXT PRIMARY KEY, name TEXT); INSERT INTO products VALUES("p1","Halva");',
          ]);
          const androidSandboxPath = `/data/user/0/${appId}/cache/cwn-runtime/${runId}/data`;
          await writeFile(
            path.join(pulledDataDir, '.cwn-disposable-runtime'),
            JSON.stringify({ runId, disposable: true, isolationMode: 'app_sandbox' }),
          );
          await writeFile(
            path.join(pulledDataDir, '.cwn-app-confirmed.json'),
            JSON.stringify({
              runId,
              isolationMode: 'app_sandbox',
              bundleId: appId,
              resolvedDataDir: androidSandboxPath,
              dbPath: `${androidSandboxPath}/pilot_catalog.sqlite`,
              fixtureId: 'catalog-v1',
              virtualHardware: true,
            }),
          );
          await writeFile(path.join(pulledShots, '01_android_home.png'), VALID_PNG);
          return { ok: true, dataDir: pulledDataDir, screenshotsDir: pulledShots, logsDir: pulledLogs };
        },
        customCommand: ['node', '-e', 'console.log("android ok")'],
      });
      assert.equal(valid.verdict, 'PASS', JSON.stringify(valid));
      assert.equal(valid.platform, 'android-emulator');
      assert.equal(valid.unverifiedPlatforms.includes('android-emulator'), false);
      assert.equal(valid.isolation?.ok, true);
      assert.equal(valid.sqliteVerification?.ok, true);
      assert.equal(valid.sqliteVerification?.rowCounts?.products, 1);
      assert.equal(valid.screenshots.valid.length, 1);
    });
  },
);

test('v1.2.0 RED-GREEN: --driver maestro refuses desktop, classifies flow failures as application, and rescues failure screenshots', async () => {
  await withTmpEnv(async ({ base, appDir, lockDir, evidenceDir }) => {
    // Refuses desktop target
    await assert.rejects(
      () =>
        runRuntimeVerification({
          appDir,
          target: 'macos',
          driver: 'maestro',
          flowPath: 'smoke.yaml',
          appId: 'dev.cwn.pilot.app',
          lockDir,
          evidenceDir,
        }),
      (e: unknown) => e instanceof RuntimeSafetyError && e.code === 'UNSUPPORTED_DRIVER',
    );

    // RED: Maestro exit 1 -> MAESTRO_FLOW_FAILED (application) + copies screenshot from maestro-debug/
    const failMeta = await runRuntimeVerification({
      appDir,
      target: '06549A07-790E-494A-B9D7-BE2CB168034B',
      driver: 'maestro',
      appId: 'dev.cwn.pilot.cwnRuntimePilot',
      dataDir: path.join(base, 'm-fail'),
      lockDir,
      evidenceDir: path.join(evidenceDir, 'm-fail'),
      requireScreenshots: 0,
      requireIsolation: false,
      customCommand: [
        'node',
        '-e',
        `
          const fs = require('fs');
          const path = require('path');
          const dbg = path.join(process.env.CWN_EVIDENCE_DIR, 'maestro-debug', 'run1');
          fs.mkdirSync(dbg, { recursive: true });
          fs.writeFileSync(path.join(dbg, 'screenshot-fail.png'), Buffer.from('${VALID_PNG.toString('base64')}', 'base64'));
          console.error('Assertion failed');
          process.exit(1);
        `,
      ],
    });
    assert.equal(failMeta.verdict, 'FAIL');
    assert.equal(failMeta.failureCode, 'MAESTRO_FLOW_FAILED');
    assert.equal(failMeta.failureCategory, 'application');
    assert.equal(
      failMeta.screenshots.valid.some((s) => s.name === 'FAILURE_maestro.png'),
      true,
      'Expected FAILURE_maestro.png rescued from maestro-debug',
    );
  });
});
