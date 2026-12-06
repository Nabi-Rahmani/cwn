import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ValidationError, classifyFailure } from '../src/core/errors.js';
import {
  isRecord,
  parseNonNegativeIntFlag,
  parsePositiveIntFlag,
  parseRiskTierFlag,
  requireFlagValue,
  validateAppConfirmation,
  validateCustomCommandJson,
  validateDisposableMarker,
  validateManifest,
  validatePackageVersion,
  validateProjectCwnConfig,
  validateReceipt,
  validateSnapshot,
  validateTargetLock,
} from '../src/core/validators.js';
import { REPO_ROOT } from '../src/installer/engine.js';
import { readReceipt, restoreSnapshot } from '../src/installer/receipt.js';

const CWN_BIN = path.join(REPO_ROOT, 'dist', 'bin', 'cwn.js');

function runCwn(args: readonly string[], cwd = REPO_ROOT): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [CWN_BIN, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

async function listFilesRecursive(dir: string, suffix: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(cur: string): Promise<void> {
    const entries = await readdir(cur, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.endsWith(suffix)) {
        out.push(full);
      }
    }
  }
  await walk(dir);
  return out.sort();
}

test('Defect #1 regression: prototype-safe command dispatch rejects constructor, toString, __proto__', () => {
  for (const dangerous of ['constructor', 'toString', '__proto__', 'valueOf', 'hasOwnProperty']) {
    const res = runCwn([dangerous]);
    assert.equal(res.status, 1, `Expected exit 1 for "${dangerous}"`);
    assert.ok(
      res.stderr.includes(`Unknown command "${dangerous}"`),
      `Expected unknown command message for "${dangerous}", got stderr: ${res.stderr}`,
    );
    assert.equal(
      classifyFailure(dangerous),
      'infrastructure',
      `classifyFailure("${dangerous}") must never return Object.prototype properties`,
    );
  }
});

test('Defect #2 regression: cwn check rejects missing, non-numeric, and non-positive --max-lines cleanly', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'cwn-defect2-'));
  try {
    await mkdir(path.join(tmp, 'lib', 'features', 'demo', 'domain'), { recursive: true });
    await writeFile(path.join(tmp, 'lib', 'features', 'demo', 'domain', 'x.dart'), 'class X {}\n');

    for (const args of [
      ['check', '--root', tmp, '--max-lines'],
      ['check', '--root', tmp, '--max-lines', 'abc'],
      ['check', '--root', tmp, '--max-lines', '0'],
      ['check', '--root', tmp, '--max-lines', '-10'],
      ['check', '--root', tmp, '--max-lines', '200.5'],
    ]) {
      const res = runCwn(args);
      assert.notEqual(res.status, 0, `Expected non-zero exit for ${args.join(' ')}`);
      assert.equal(res.stdout.includes('NaN'), false, 'Must never output NaN');
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('Defect #3 regression: cwn init rejects invalid --max-lines without writing any files', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'cwn-defect3-'));
  try {
    for (const args of [
      ['init', '--root', tmp, '--max-lines', 'abc'],
      ['init', '--root', tmp, '--max-lines'],
      ['init', '--root', tmp, '--max-lines', '0'],
    ]) {
      const res = runCwn(args);
      assert.notEqual(res.status, 0, `Expected non-zero exit for ${args.join(' ')}`);
      assert.equal(existsSync(path.join(tmp, '.cwn', 'config.json')), false, 'Must not write config.json on invalid flag');
      assert.equal(existsSync(path.join(tmp, 'AGENTS.md')), false, 'Must not write AGENTS.md on invalid flag');
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('Defect #4 regression: readReceipt and restoreSnapshot validate JSON schema and reject malformed structures', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'cwn-defect4-'));
  try {
    const badReceipt = path.join(tmp, 'bad-receipt.json');
    await writeFile(
      badReceipt,
      JSON.stringify({
        schemaVersion: 1,
        system: 'codewithnabi-engineering-system',
        systemVersion: '1.6.0',
        installedAt: '2026-12-06T00:00:00.000Z',
        scope: 'project',
        tools: ['claude'],
        entries: 'not-an-array',
      }),
    );
    await assert.rejects(
      () => readReceipt(badReceipt),
      (err: unknown) => err instanceof ValidationError && err.message.includes('"entries" array'),
    );

    const backupsDir = path.join(tmp, 'backups');
    const snapDir = path.join(backupsDir, 'snap-bad');
    await mkdir(snapDir, { recursive: true });
    await writeFile(
      path.join(snapDir, 'snapshot.json'),
      JSON.stringify({ schemaVersion: 1, snapshotId: 'snap-bad', backedUp: 'corrupted' }),
    );
    await assert.rejects(
      () =>
        restoreSnapshot({
          backupsDir,
          snapshotId: 'snap-bad',
          baseDir: tmp,
          receiptPath: badReceipt,
        }),
      (err: unknown) => err instanceof ValidationError && err.message.includes('"backedUp" array'),
    );
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('Defect #5 regression: cwn perf and cwn review reject missing/invalid CLI flags cleanly without raw TypeError', () => {
  const pgMissing = runCwn(['perf', '--suite', 'postgres']);
  assert.notEqual(pgMissing.status, 0);
  assert.equal(pgMissing.stderr.includes('ERR_INVALID_ARG_TYPE'), false, 'Must never leak raw Node TypeError');
  assert.ok(pgMissing.stderr.includes('--schema'), `Expected clear --schema message, got: ${pgMissing.stderr}`);

  const badRuns = runCwn(['perf', '--suite', 'compare', '--runs', '-1']);
  assert.notEqual(badRuns.status, 0);
  assert.ok(badRuns.stderr.includes('--runs'));

  const badTier = runCwn(['review', '--escalate-tier', '9']);
  assert.notEqual(badTier.status, 0);
  assert.ok(badTier.stderr.includes('--escalate-tier'));
});

test('runtime validators enforce strict schemas at every external JSON and CLI boundary', () => {
  // Flag helpers
  assert.equal(requireFlagValue(['--root', '/a'], 0, '--root'), '/a');
  assert.throws(() => requireFlagValue(['--root'], 0, '--root'), ValidationError);
  assert.equal(parsePositiveIntFlag('42', '--runs'), 42);
  assert.throws(() => parsePositiveIntFlag('0', '--runs'), ValidationError);
  assert.throws(() => parsePositiveIntFlag('abc', '--runs'), ValidationError);
  assert.equal(parseNonNegativeIntFlag('0', '--warmup'), 0);
  assert.throws(() => parseNonNegativeIntFlag('-1', '--warmup'), ValidationError);
  assert.equal(parseRiskTierFlag('3', '--escalate-tier'), 3);
  assert.throws(() => parseRiskTierFlag('4', '--escalate-tier'), ValidationError);

  // Custom command JSON
  assert.deepEqual(validateCustomCommandJson('["node","-v"]'), ['node', '-v']);
  assert.throws(() => validateCustomCommandJson('[]'), ValidationError);
  assert.throws(() => validateCustomCommandJson('[123]'), ValidationError);
  assert.throws(() => validateCustomCommandJson('not-json'), ValidationError);

  // Manifest
  assert.throws(() => validateManifest({ schemaVersion: 1 }, 'manifest.json'), ValidationError);
  const validManifest = validateManifest(
    {
      schemaVersion: 1,
      system: 'codewithnabi-engineering-system',
      version: '1.6.0',
      agents: ['flutter-architect.md'],
      skills: ['cwn-verify'],
      standards: ['architecture.md'],
      references: ['riverpod/patterns.md'],
      templates: ['AGENTS.md.template'],
    },
    'manifest.json',
  );
  assert.equal(validManifest.version, '1.6.0');

  // Receipt
  assert.throws(
    () => validateReceipt({ schemaVersion: '1', entries: [] }, 'codewithnabi-engineering-system', 1, 'receipt.json'),
    ValidationError,
  );

  // Snapshot
  assert.throws(
    () => validateSnapshot({ id: '', files: [] }, 'codewithnabi-engineering-system', 1, 'snapshot.json'),
    ValidationError,
  );

  // Project CWN config
  assert.throws(() => validateProjectCwnConfig({ maxLines: null }, '.cwn/config.json'), ValidationError);
  const validCfg = validateProjectCwnConfig(
    {
      schemaVersion: 1,
      system: 'codewithnabi-engineering-system',
      initializedWithVersion: '1.6.0',
      projectName: 'Demo',
      architecture: { maxLines: 230, strictWarnings: false },
    },
    '.cwn/config.json',
  );
  assert.equal(validCfg.architecture.maxLines, 230);

  // Target lock, disposable marker, app confirmation, package version
  assert.equal(validateTargetLock({ pid: '123' }), null);
  assert.equal(validateTargetLock({ target: 'macos', runId: 'r1', pid: 1234 })?.pid, 1234);
  assert.equal(validateDisposableMarker({ runId: 'r1', disposable: false }), null);
  assert.equal(validateDisposableMarker({ runId: 'r1', disposable: true })?.runId, 'r1');
  assert.equal(validateAppConfirmation({ runId: '' }), null);
  assert.equal(
    validateAppConfirmation({ runId: 'r1', resolvedDataDir: '/tmp/x' })?.resolvedDataDir,
    '/tmp/x',
  );
  assert.throws(() => validatePackageVersion({ version: '' }, 'package.json'), ValidationError);
  assert.equal(validatePackageVersion({ version: '1.6.0' }, 'package.json'), '1.6.0');
});

test('static architecture invariant: zero circular dependencies across src/**/*.ts', async () => {
  const srcRoot = path.join(REPO_ROOT, 'src');
  const files = await listFilesRecursive(srcRoot, '.ts');
  assert.ok(files.length >= 15, `Expected at least 15 TS modules, found ${files.length}`);

  const graph = new Map<string, string[]>();
  const importRe = /^\s*(?:import|export)\s+(?:type\s+)?[\s\S]*?\s+from\s+['"](\.[^'"]+)['"]/gm;

  for (const file of files) {
    const text = await readFile(file, 'utf8');
    const deps: string[] = [];
    for (const match of text.matchAll(importRe)) {
      const spec = match[1];
      if (!spec) continue;
      const targetTs = path.resolve(path.dirname(file), spec.replace(/\.js$/, '.ts'));
      deps.push(targetTs);
    }
    graph.set(file, deps);
  }

  const state = new Map<string, 'visiting' | 'visited'>();
  const cycles: string[] = [];

  function dfs(node: string, trail: string[]): void {
    state.set(node, 'visiting');
    for (const next of graph.get(node) ?? []) {
      const nextState = state.get(next);
      if (nextState === 'visiting') {
        const startIdx = trail.indexOf(next);
        const cycle = [...trail.slice(startIdx), next].map((p) => path.relative(REPO_ROOT, p));
        cycles.push(cycle.join(' -> '));
      } else if (!nextState && graph.has(next)) {
        dfs(next, [...trail, next]);
      }
    }
    state.set(node, 'visited');
  }

  for (const file of files) {
    if (!state.has(file)) {
      dfs(file, [file]);
    }
  }

  assert.deepEqual(cycles, [], `Circular dependencies detected:\n${cycles.join('\n')}`);
});

test('strict TypeScript hygiene: zero any, zero @ts-ignore/@ts-expect-error/@ts-nocheck in src/**/*.ts', async () => {
  const srcFiles = await listFilesRecursive(path.join(REPO_ROOT, 'src'), '.ts');
  const violations: string[] = [];
  const forbiddenPatterns: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
    { label: 'explicit any type', re: /(?::\s*any\b|\bas\s+any\b|<any>|Array<any>)/ },
    { label: 'TS suppression directive', re: /@ts-(?:ignore|expect-error|nocheck)\b/ },
  ];

  for (const file of srcFiles) {
    const lines = (await readFile(file, 'utf8')).split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const rule of forbiddenPatterns) {
        if (rule.re.test(line)) {
          violations.push(`${path.relative(REPO_ROOT, file)}:${idx + 1}: ${rule.label} -> ${line.trim()}`);
        }
      }
    });
  }

  assert.deepEqual(violations, [], `Type hygiene violations:\n${violations.join('\n')}`);
});

test('compiled dist/ output includes clean relative source maps (.js.map) with zero sourcesContent or private paths', async () => {
  const distDir = path.join(REPO_ROOT, 'dist');
  const jsFiles = await listFilesRecursive(distDir, '.js');
  assert.ok(jsFiles.length >= 15, `Expected compiled JS files in dist/, found ${jsFiles.length}`);

  for (const jsFile of jsFiles) {
    const mapFile = `${jsFile}.map`;
    const dtsFile = jsFile.replace(/\.js$/, '.d.ts');
    assert.equal(existsSync(mapFile), true, `Missing source map for ${path.relative(REPO_ROOT, jsFile)}`);
    assert.equal(existsSync(dtsFile), true, `Missing declaration file for ${path.relative(REPO_ROOT, jsFile)}`);

    const rawMap: unknown = JSON.parse(await readFile(mapFile, 'utf8'));
    assert.ok(isRecord(rawMap), `Source map ${mapFile} must be a JSON object`);
    assert.equal(rawMap.version, 3);
    assert.equal('sourcesContent' in rawMap, false, `Source map ${mapFile} must not embed sourcesContent`);
    assert.ok(Array.isArray(rawMap.sources) && rawMap.sources.length > 0);
    for (const src of rawMap.sources) {
      assert.equal(typeof src, 'string');
      const s = String(src);
      assert.equal(path.isAbsolute(s), false, `Source map ${mapFile} contains absolute path: ${s}`);
      assert.equal(
        s.includes('/Users/') || s.includes('/home/') || s.includes('C:\\'),
        false,
        `Private host path leak in ${mapFile}: ${s}`,
      );
    }
  }
});
