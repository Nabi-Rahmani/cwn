import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { REPO_ROOT, validateRepository } from '../src/core/validate.js';

async function withClonedRepo<T>(fn: (tmp: string) => Promise<T>): Promise<T> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'cwn-validate-test-'));
  try {
    for (const item of [
      'VERSION',
      'package.json',
      'config',
      'standards',
      'agents',
      'skills',
      'references',
      'templates',
    ]) {
      await cp(path.join(REPO_ROOT, item), path.join(tmp, item), { recursive: true });
    }
    return await fn(tmp);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

test('canonical repository passes full validation cleanly', async () => {
  const report = await validateRepository(REPO_ROOT);
  assert.equal(report.ok, true, `Expected zero errors, got:\n${report.errors.join('\n')}`);
  assert.equal(report.stats.agents, 17);
  assert.equal(report.stats.skills, 9);
  assert.equal(report.stats.standards, 9);
  assert.equal(report.stats.references, 7);
  assert.equal(report.stats.templates, 9);
});

test('validator rejects project-specific denylist leak and hardcoded model', async () => {
  await withClonedRepo(async (tmp) => {
    const target = path.join(tmp, 'agents', 'drift-expert.md');
    const orig = await readFile(target, 'utf8');
    await writeFile(
      target,
      orig
        .replace(/name: drift-expert\r?\n/, 'name: drift-expert\nmodel: sonnet\n')
        .concat('\nUses AcmePrivateApp schema v19.\n'),
    );
    const report = await validateRepository(tmp);
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((e) => e.includes('model:')));
    assert.ok(report.errors.some((e) => e.includes('AcmePrivateApp')));
  });
});

test('validator rejects dead internal reference', async () => {
  await withClonedRepo(async (tmp) => {
    const target = path.join(tmp, 'agents', 'flutter-architect.md');
    const orig = await readFile(target, 'utf8');
    await writeFile(target, `${orig}\nSee \`references/flutter/nonexistent.md\`.\n`);
    const report = await validateRepository(tmp);
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((e) => e.includes('Dead internal reference')));
  });
});

test('validator rejects unsafe credential queue, removed Riverpod 2 APIs, Freezed 2, and Future.delayed in Dart code blocks', async () => {
  await withClonedRepo(async (tmp) => {
    const target = path.join(tmp, 'references', 'riverpod', 'patterns.md');
    const orig = await readFile(target, 'utf8');
    const badSnippet = [
      '```dart',
      'class Bad extends AutoDisposeAsyncNotifier<void> {',
      '  Future<void> go(ProductStreamRef ref) async {',
      '    await _queue.add(LoginAction(email, password));',
      '    await Future.delayed(Duration(seconds: 1));',
      '    final x = state.valueOrNull;',
      '  }',
      '  Widget _buildHeader() => const SizedBox();',
      '}',
      '@freezed',
      'class LegacyModel with _$LegacyModel {}',
      '```',
    ].join('\n');
    await writeFile(target, `${orig}\n${badSnippet}\n`);
    const report = await validateRepository(tmp);
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((e) => e.includes('Unsafe offline password queue')));
    assert.ok(report.errors.some((e) => e.includes('AutoDisposeNotifier')));
    assert.ok(report.errors.some((e) => e.includes('generated *Ref')));
    assert.ok(report.errors.some((e) => e.includes('Future.delayed')));
    assert.ok(report.errors.some((e) => e.includes('.valueOrNull')));
    assert.ok(report.errors.some((e) => e.includes('Widget _build*')));
    assert.ok(report.errors.some((e) => e.includes('Freezed 2')));
  });
});
