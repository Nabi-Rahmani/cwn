import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import type { ExecFileOptions } from 'node:child_process';
import { mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { isRecord } from '../src/core/validators.js';
import { REPO_ROOT } from '../src/installer/engine.js';
import { findExecutable } from '../src/runtime/platforms.js';

const execFileAsync = promisify(execFile);
const CWN_BIN = path.join(REPO_ROOT, 'dist', 'bin', 'cwn.js');

interface CmdResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function runCmd(bin: string, args: readonly string[], opts: ExecFileOptions = {}): Promise<CmdResult> {
  try {
    const res = await execFileAsync(bin, args, { timeout: 20000, encoding: 'utf8', ...opts });
    return { code: 0, stdout: String(res.stdout), stderr: String(res.stderr) };
  } catch (err: unknown) {
    if (isRecord(err)) {
      return {
        code: typeof err.code === 'number' ? err.code : 1,
        stdout: typeof err.stdout === 'string' ? err.stdout : '',
        stderr: typeof err.stderr === 'string' ? err.stderr : '',
      };
    }
    return { code: 1, stdout: '', stderr: String(err) };
  }
}

function parseJsonRecord(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  assert.ok(isRecord(parsed), 'Expected JSON object output');
  return parsed;
}

test('disposable git repository pilot: install -> doctor -> collect_evidence -> live CLI discovery -> uninstall', async () => {
  const tmpBase = await realpath(await mkdtemp(path.join(os.tmpdir(), 'cwn-pilot-repo-')));
  const pilotRepo = path.join(tmpBase, 'pilot-app');
  const fakeHome = path.join(tmpBase, 'fake-home');
  await mkdir(pilotRepo, { recursive: true });
  await mkdir(path.join(fakeHome, '.gemini'), { recursive: true });
  // Mark disposable temp project trusted inside isolated fakeHome for Gemini CLI discovery test
  await writeFile(
    path.join(fakeHome, '.gemini', 'trustedFolders.json'),
    `${JSON.stringify({ [pilotRepo]: 'TRUST_FOLDER' }, null, 2)}\n`,
  );

  try {
    // Initialize disposable git repo
    const init = await runCmd('git', ['init', '-b', 'main', pilotRepo]);
    assert.equal(init.code, 0, init.stderr);

    // 1. Run cwn install (dry-run then real install — portable across macOS/Linux/Windows)
    const dry = await runCmd(process.execPath, [
      CWN_BIN,
      'install',
      '--tool',
      'all',
      '--scope',
      'project',
      '--root',
      pilotRepo,
      '--home',
      fakeHome,
      '--dry-run',
      '--json',
    ]);
    assert.equal(dry.code, 0, dry.stderr);
    const dryJson = parseJsonRecord(dry.stdout);
    assert.equal(dryJson.dryRun, true);
    assert.ok(Array.isArray(dryJson.created) && dryJson.created.length > 80);

    const inst = await runCmd(process.execPath, [
      CWN_BIN,
      'install',
      '--tool',
      'all',
      '--scope',
      'project',
      '--root',
      pilotRepo,
      '--home',
      fakeHome,
      '--json',
    ]);
    assert.equal(inst.code, 0, inst.stderr);
    const instJson = parseJsonRecord(inst.stdout);
    assert.equal(instJson.noop, false);
    assert.ok(Array.isArray(instJson.created));
    const createdCount = instJson.created.length;

    // 2. Run cwn doctor
    const doc = await runCmd(process.execPath, [
      CWN_BIN,
      'doctor',
      '--scope',
      'project',
      '--root',
      pilotRepo,
      '--home',
      fakeHome,
      '--json',
    ]);
    assert.equal(doc.code, 0, doc.stdout + doc.stderr);
    const docJson = parseJsonRecord(doc.stdout);
    assert.equal(docJson.ok, true);
    assert.equal(docJson.healthyManaged, createdCount);

    // 3. Run collect_evidence.sh on POSIX hosts
    if (process.platform !== 'win32') {
      const evidenceFile = path.join(tmpBase, 'evidence.md');
      const ev = await runCmd('bash', [
        path.join(REPO_ROOT, 'tool', 'collect_evidence.sh'),
        '--root',
        pilotRepo,
        '--out',
        evidenceFile,
      ]);
      assert.equal(ev.code, 0, ev.stderr);
      const evText = await readFile(evidenceFile, 'utf8');
      assert.ok(evText.includes('# Collected Repository Evidence'));
    }

    // 4. Verify live OpenCode discovery if installed locally (isolated XDG/HOME)
    // Capture stdout via regular file fd to avoid 64KB non-blocking pipe truncation on Bun CLIs
    if (findExecutable('opencode')) {
      const ocOutPath = path.join(tmpBase, 'opencode-agents.txt');
      const fh = await open(ocOutPath, 'w');
      let ocStderr = '';
      const ocCode = await new Promise<number>((resolve) => {
        const child = spawn('opencode', ['agent', 'list', '--pure'], {
          cwd: pilotRepo,
          env: { ...process.env, HOME: fakeHome, XDG_CONFIG_HOME: path.join(fakeHome, '.config') },
          stdio: ['ignore', fh.fd, 'pipe'],
        });
        child.stderr?.on('data', (d: Buffer) => {
          ocStderr += d.toString();
        });
        child.on('close', (code) => resolve(code ?? 1));
      });
      await fh.close();
      assert.equal(ocCode, 0, ocStderr);
      const ocStdout = await readFile(ocOutPath, 'utf8');
      for (const expectedAgent of [
        'flutter-architect (subagent)',
        'riverpod-expert (subagent)',
        'security-engineer (subagent)',
        'drift-expert (subagent)',
        'tech-stack-researcher (subagent)',
        'technical-writer (subagent)',
      ]) {
        assert.ok(
          ocStdout.includes(expectedAgent),
          `Expected opencode agent list to discover ${expectedAgent}`,
        );
      }
    }

    // 5. Verify live Gemini skills discovery if installed locally (isolated fakeHome)
    if (findExecutable('gemini')) {
      const gm = await runCmd('gemini', ['skills', 'list'], {
        cwd: pilotRepo,
        env: { ...process.env, HOME: fakeHome },
      });
      assert.equal(gm.code, 0, gm.stderr);
      for (const expectedSkill of [
        'cwn-grill',
        'cwn-runtime',
        'cwn-perf',
        'cwn-verify',
        'cwn-evidence',
        'cwn-review',
        'cwn-release',
        'cwn-retro',
        'cwn-guardrails',
        'cwn-specialists',
      ]) {
        assert.ok(
          gm.stdout.includes(expectedSkill),
          `Expected gemini skills list to discover ${expectedSkill}, got:\n${gm.stdout}`,
        );
      }
    }

    // 6. Clean uninstall
    const uninst = await runCmd(process.execPath, [
      CWN_BIN,
      'uninstall',
      '--tool',
      'all',
      '--scope',
      'project',
      '--root',
      pilotRepo,
      '--home',
      fakeHome,
      '--json',
    ]);
    assert.equal(uninst.code, 0, uninst.stderr);
    const uninstJson = parseJsonRecord(uninst.stdout);
    assert.ok(Array.isArray(uninstJson.removed));
    assert.equal(uninstJson.removed.length, createdCount);
  } finally {
    await rm(tmpBase, { recursive: true, force: true });
  }
});
