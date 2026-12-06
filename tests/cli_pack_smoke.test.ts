import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import type { SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isRecord } from '../src/core/validators.js';
import { REPO_ROOT } from '../src/installer/engine.js';

const IS_WIN = process.platform === 'win32';
const NPM_BIN = IS_WIN ? 'npm.cmd' : 'npm';

function quoteWinArg(arg: string): string {
  if (!/[\s"&|<>^]/.test(arg)) return arg;
  return `"${arg.replaceAll('"', '\\"')}"`;
}

function runBin(
  bin: string,
  args: readonly string[],
  opts: Partial<SpawnSyncOptionsWithStringEncoding> = {},
): SpawnSyncReturns<string> {
  if (IS_WIN && (bin.endsWith('.cmd') || bin.endsWith('.bat'))) {
    const cmdLine = `"${quoteWinArg(bin)} ${args.map(quoteWinArg).join(' ')}"`;
    return spawnSync('cmd.exe', ['/d', '/s', '/c', cmdLine], {
      encoding: 'utf8',
      timeout: 60000,
      windowsVerbatimArguments: true,
      ...opts,
    });
  }
  return spawnSync(bin, args, {
    encoding: 'utf8',
    timeout: 60000,
    ...opts,
  });
}

function git(args: readonly string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function parseJsonRecord(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), 'Expected JSON object output');
  return parsed;
}

test('clean-room npm pack: zero postinstall side effects, tarball hygiene, spaces & Unicode paths, and all 12 cwn commands work standalone without ACT', async () => {
  const expectedVersion = (await readFile(path.join(REPO_ROOT, 'VERSION'), 'utf8')).trim();
  const baseTmp = await mkdtemp(path.join(os.tmpdir(), 'cwn-pack-smoke-'));
  // Deliberately exercise spaces + Unicode characters in install prefix, HOME, and project directory!
  const packDir = path.join(baseTmp, 'tarball out');
  const installPrefix = path.join(baseTmp, 'non admin prefix café');
  const cleanHome = path.join(baseTmp, 'clean home café');
  const projectDir = path.join(baseTmp, 'flutter app café');
  await mkdir(packDir, { recursive: true });
  await mkdir(installPrefix, { recursive: true });
  await mkdir(cleanHome, { recursive: true });
  await mkdir(projectDir, { recursive: true });

  const cleanEnv = {
    ...process.env,
    HOME: cleanHome,
    USERPROFILE: cleanHome,
    XDG_CONFIG_HOME: path.join(cleanHome, '.config'),
  };

  try {
    // 1. Audit npm pack --dry-run --json allowlist hygiene
    const dryPack = runBin(NPM_BIN, ['pack', '--dry-run', '--json'], { cwd: REPO_ROOT });
    assert.equal(dryPack.status, 0, dryPack.stderr);
    const packList: unknown = JSON.parse(dryPack.stdout);
    assert.ok(Array.isArray(packList) && packList.length > 0 && isRecord(packList[0]));
    const rawFiles = packList[0].files;
    assert.ok(Array.isArray(rawFiles));
    const packedPaths = rawFiles
      .filter((f): f is Record<string, unknown> => isRecord(f) && typeof f.path === 'string')
      .map((f) => String(f.path));

    assert.ok(packedPaths.includes('dist/bin/cwn.js'));
    assert.ok(packedPaths.includes('dist/bin/cwn.js.map'));
    assert.ok(packedPaths.includes('dist/bin/cwn.d.ts'));
    assert.ok(packedPaths.includes('LICENSE'));
    assert.ok(packedPaths.includes('SECURITY.md'));
    assert.ok(packedPaths.includes('standards/automated-review-gates.md'));
    assert.equal(
      packedPaths.some(
        (p) =>
          p.startsWith('tests/') ||
          p.startsWith('src/') ||
          p.startsWith('dist-test/') ||
          p.includes('denylist.local') ||
          p.includes('.git/'),
      ),
      false,
      'Tarball must never include tests, raw src/, dist-test/, private denylists, or .git',
    );

    // 2. Pack real tarball & install into isolated non-admin prefix (no root/sudo!)
    const packRes = runBin(NPM_BIN, ['pack', '--pack-destination', packDir], { cwd: REPO_ROOT });
    assert.equal(packRes.status, 0, packRes.stderr);
    const tgzName = packRes.stdout.trim().split('\n').pop()?.trim() ?? '';
    const tgzPath = path.join(packDir, tgzName);
    assert.equal(existsSync(tgzPath), true);

    const npmInst = runBin(NPM_BIN, ['install', '--prefix', installPrefix, '--no-audit', '--no-fund', tgzPath], {
      cwd: baseTmp,
      env: cleanEnv,
    });
    assert.equal(npmInst.status, 0, npmInst.stderr || npmInst.stdout);

    // Zero postinstall side effects: npm install must NOT touch HOME AI directories!
    assert.equal(existsSync(path.join(cleanHome, '.claude')), false);
    assert.equal(existsSync(path.join(cleanHome, '.codex')), false);
    assert.equal(existsSync(path.join(cleanHome, '.gemini')), false);
    assert.equal(existsSync(path.join(cleanHome, '.config', 'opencode')), false);

    const cwnBin = path.join(installPrefix, 'node_modules', '.bin', IS_WIN ? 'cwn.cmd' : 'cwn');
    assert.equal(existsSync(cwnBin), true, `Expected installed cwn bin at ${cwnBin}`);

    // 3. Verify --version, --help, and subcommand --help from installed package (zero reference to REPO_ROOT!)
    const ver = runBin(cwnBin, ['--version'], { cwd: projectDir, env: cleanEnv });
    assert.equal(ver.status, 0, ver.stderr);
    assert.equal(ver.stdout.trim(), expectedVersion);

    const help = runBin(cwnBin, ['--help'], { cwd: projectDir, env: cleanEnv });
    assert.equal(help.status, 0, help.stderr);
    for (const cmd of ['install', 'update', 'doctor', 'init', 'check', 'runtime', 'perf', 'review', 'rollback', 'uninstall']) {
      assert.ok(help.stdout.includes(cmd), `Expected --help to list "${cmd}"`);
    }

    assert.equal(runBin(cwnBin, ['runtime', '--help'], { cwd: projectDir, env: cleanEnv }).status, 0);
    assert.equal(runBin(cwnBin, ['perf', '--help'], { cwd: projectDir, env: cleanEnv }).status, 0);
    assert.equal(runBin(cwnBin, ['review', '--help'], { cwd: projectDir, env: cleanEnv }).status, 0);
    assert.equal(runBin(cwnBin, ['install', '--help'], { cwd: projectDir, env: cleanEnv }).status, 0);
    assert.equal(runBin(cwnBin, ['help', 'check'], { cwd: projectDir, env: cleanEnv }).status, 0);

    // Fail-closed runtime safety check directly via installed cwn runtime (no Flutter SDK needed!)
    const rtUnsafe = runBin(cwnBin, ['runtime', '--app-dir', projectDir, '--flavor', 'prod'], {
      cwd: projectDir,
      env: cleanEnv,
    });
    assert.notEqual(rtUnsafe.status, 0);
    assert.ok((rtUnsafe.stderr + rtUnsafe.stdout).includes('UNSAFE_FLAVOR'));

    // 4. Verify cwn init (dry-run -> real -> safe skip existing)
    const initDry = runBin(cwnBin, ['init', '--root', projectDir, '--project-name', 'Cafe Pilot', '--dry-run', '--json'], {
      cwd: projectDir,
      env: cleanEnv,
    });
    assert.equal(initDry.status, 0, initDry.stderr);
    const initDryJson = parseJsonRecord(initDry.stdout);
    assert.ok(Array.isArray(initDryJson.created) && initDryJson.created.length === 3);
    assert.equal(existsSync(path.join(projectDir, 'AGENTS.md')), false);

    const initReal = runBin(cwnBin, ['init', '--root', projectDir, '--project-name', 'Cafe Pilot', '--json'], {
      cwd: projectDir,
      env: cleanEnv,
    });
    assert.equal(initReal.status, 0, initReal.stderr);
    assert.equal(existsSync(path.join(projectDir, 'AGENTS.md')), true);
    assert.equal(existsSync(path.join(projectDir, 'docs', 'project-context.md')), true);
    assert.equal(existsSync(path.join(projectDir, '.cwn', 'config.json')), true);

    const initSkip = runBin(cwnBin, ['init', '--root', projectDir, '--json'], { cwd: projectDir, env: cleanEnv });
    assert.equal(initSkip.status, 0);
    const initSkipJson = parseJsonRecord(initSkip.stdout);
    assert.ok(Array.isArray(initSkipJson.skippedExisting) && initSkipJson.skippedExisting.length === 3);

    // 5. Verify cwn install -> cwn doctor -> cwn update (idempotent) -> cwn rollback -> cwn uninstall (standalone without ACT!)
    const instRes = runBin(
      cwnBin,
      ['install', '--tool', 'all', '--scope', 'project', '--root', projectDir, '--home', cleanHome, '--json'],
      { cwd: projectDir, env: cleanEnv },
    );
    assert.equal(instRes.status, 0, instRes.stderr);
    const instJson = parseJsonRecord(instRes.stdout);
    assert.ok(Array.isArray(instJson.created) && instJson.created.length > 80);

    const docRes = runBin(
      cwnBin,
      ['doctor', '--scope', 'project', '--root', projectDir, '--home', cleanHome, '--json'],
      { cwd: projectDir, env: cleanEnv },
    );
    assert.equal(docRes.status, 0, docRes.stderr);
    const docJson = parseJsonRecord(docRes.stdout);
    assert.equal(docJson.ok, true);
    assert.equal(docJson.installedVersion, expectedVersion);
    assert.equal(docJson.upstreamActVersion, null);
    const projectReceipt = parseJsonRecord(
      await readFile(path.join(projectDir, '.codewithnabi', 'engineering-system-receipt.json'), 'utf8'),
    );
    assert.equal(projectReceipt.sourceCommit, null, 'Packed npm tarball install must not inherit any parent git SHA');

    const updRes = runBin(
      cwnBin,
      ['update', '--tool', 'all', '--scope', 'project', '--root', projectDir, '--home', cleanHome, '--json'],
      { cwd: projectDir, env: cleanEnv },
    );
    assert.equal(updRes.status, 0, updRes.stderr);
    assert.equal(parseJsonRecord(updRes.stdout).noop, true);

    // 6. Verify cwn check (RED arch violation -> GREEN clean) & cwn review (Tier 1 PASS) inside spaces/Unicode project!
    await mkdir(path.join(projectDir, 'lib', 'features', 'menu', 'domain'), { recursive: true });
    await mkdir(path.join(projectDir, 'lib', 'features', 'menu', 'presentation'), { recursive: true });
    await writeFile(path.join(projectDir, 'pubspec.yaml'), 'name: cafe_pilot\n');
    await writeFile(path.join(projectDir, 'lib', 'features', 'menu', 'domain', 'drink.dart'), 'class Drink {}\n');
    await writeFile(
      path.join(projectDir, 'lib', 'features', 'menu', 'presentation', 'drink_tile.dart'),
      "import 'package:drift/drift.dart';\nclass DrinkTile {}\n",
    );
    const checkFail = runBin(cwnBin, ['check', '--root', projectDir], { cwd: projectDir, env: cleanEnv });
    assert.equal(checkFail.status, 1);
    assert.ok(checkFail.stdout.includes('[VIOLATION]'));

    await writeFile(
      path.join(projectDir, 'lib', 'features', 'menu', 'presentation', 'drink_tile.dart'),
      "import '../domain/drink.dart';\nclass DrinkTile {}\n",
    );
    const checkPass = runBin(cwnBin, ['check', '--root', projectDir], { cwd: projectDir, env: cleanEnv });
    assert.equal(checkPass.status, 0, checkPass.stdout + checkPass.stderr);

    // Git commit + lightweight Tier 1 review via installed cwn review
    git(['init', '-b', 'main'], projectDir);
    git(['config', 'user.email', 'dev@example.com'], projectDir);
    git(['config', 'user.name', 'Clean Room'], projectDir);
    git(['add', '-A'], projectDir);
    git(['commit', '-m', 'chore: initial cafe app'], projectDir);
    await writeFile(path.join(projectDir, 'README.md'), '# Cafe Pilot\n');
    git(['add', 'README.md'], projectDir);
    git(['commit', '-m', 'docs: add README'], projectDir);

    const revRes = runBin(cwnBin, ['review', '--repo', projectDir, '--base', 'HEAD~1', '--head', 'HEAD', '--json'], {
      cwd: projectDir,
      env: cleanEnv,
    });
    assert.equal(revRes.status, 0, revRes.stderr);
    const revJson = parseJsonRecord(revRes.stdout);
    assert.equal(revJson.automatedVerdict, 'PASS');
    assert.ok(isRecord(revJson.classification));
    assert.equal(revJson.classification.effectiveTier, 1);

    // 7. Verify cwn perf --suite compare works cleanly from installed tarball
    const perfBase = path.join(baseTmp, 'perf-base.json');
    const perfCand = path.join(baseTmp, 'perf-cand.json');
    const prov = {
      platform: 'macos',
      buildMode: 'profile',
      deviceModel: 'test-host',
      deviceOs: '1.0',
      os: 'darwin',
      hardware: { cpu: 'TestCPU', cores: 4, memoryBytes: 8000 },
      flutterVersion: '3.47.5',
      dartVersion: '3.13.4',
      workloadId: 'w1',
      datasetSize: 100,
    };
    await writeFile(perfBase, JSON.stringify({ provenance: prov, structuralMetrics: { leakedObjects: 0 } }));
    await writeFile(perfCand, JSON.stringify({ provenance: prov, structuralMetrics: { leakedObjects: 0 } }));
    const perfCmp = runBin(
      cwnBin,
      ['perf', '--suite', 'compare', '--baseline', perfBase, '--candidate', perfCand, '--json'],
      {
        cwd: projectDir,
        env: cleanEnv,
      },
    );
    assert.equal(perfCmp.status, 0, perfCmp.stderr);
    assert.equal(parseJsonRecord(perfCmp.stdout).verdict, 'PASS');

    // 8. Verify cwn rollback restores clean pre-install state (removes newly installed managed files, keeps AGENTS.md!)
    const rbRes = runBin(
      cwnBin,
      ['rollback', '--scope', 'project', '--root', projectDir, '--home', cleanHome, '--json'],
      { cwd: projectDir, env: cleanEnv },
    );
    assert.equal(rbRes.status, 0, rbRes.stderr);
    assert.equal(existsSync(path.join(projectDir, '.claude', 'agents', 'flutter-architect.md')), false);
    assert.equal(existsSync(path.join(projectDir, 'AGENTS.md')), true);

    // Re-install then verify cwn uninstall cleanly removes managed files
    assert.equal(
      runBin(
        cwnBin,
        ['install', '--tool', 'claude', '--scope', 'project', '--root', projectDir, '--home', cleanHome, '--json'],
        {
          cwd: projectDir,
          env: cleanEnv,
        },
      ).status,
      0,
    );
    const uninstRes = runBin(
      cwnBin,
      ['uninstall', '--tool', 'claude', '--scope', 'project', '--root', projectDir, '--home', cleanHome, '--json'],
      { cwd: projectDir, env: cleanEnv },
    );
    assert.equal(uninstRes.status, 0, uninstRes.stderr);
    assert.equal(existsSync(path.join(projectDir, '.claude', 'agents', 'flutter-architect.md')), false);
    assert.equal((await readFile(path.join(projectDir, 'AGENTS.md'), 'utf8')) !== '', true);
  } finally {
    await rm(baseTmp, { recursive: true, force: true });
  }
});
