import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  ConflictError,
  REPO_ROOT,
  readGitCommit,
  runDoctor,
  runInstall,
  runUninstall,
} from '../src/installer/engine.js';
import {
  assertNotActProtectedPath,
  backupsDirFor,
  listSnapshots,
  receiptPathFor,
  restoreSnapshot,
} from '../src/installer/receipt.js';

interface TempDirs {
  readonly root: string;
  readonly projectRoot: string;
  readonly homeDir: string;
}

async function withTempDirs<T>(fn: (dirs: TempDirs) => Promise<T>): Promise<T> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cwn-installer-test-'));
  const projectRoot = path.join(root, 'project');
  const homeDir = path.join(root, 'home');
  await mkdir(projectRoot, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  try {
    return await fn({ root, projectRoot, homeDir });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

test('dry-run previews full plan and writes zero files or receipts', async () => {
  await withTempDirs(async ({ projectRoot, homeDir }) => {
    const res = await runInstall({
      scope: 'project',
      projectRoot,
      homeDir,
      tools: ['all'],
      dryRun: true,
    });
    assert.equal(res.dryRun, true);
    assert.equal(res.noop, false);
    assert.ok(res.created.length > 80);
    assert.equal(res.snapshotId, null);
    assert.equal(await exists(path.join(projectRoot, '.claude')), false);
    assert.equal(await exists(path.join(projectRoot, '.codex')), false);
    assert.equal(await exists(path.join(projectRoot, '.opencode')), false);
    assert.equal(await exists(path.join(projectRoot, '.agents')), false);
    assert.equal(await exists(receiptPathFor({ scope: 'project', projectRoot, homeDir })), false);
  });
});

test('multi-provider project install preserves identical standards across claude, codex, opencode, and gemini and is idempotent', async () => {
  const expectedVersion = (await readFile(path.join(REPO_ROOT, 'VERSION'), 'utf8')).trim();
  await withTempDirs(async ({ projectRoot, homeDir }) => {
    const first = await runInstall({
      scope: 'project',
      projectRoot,
      homeDir,
      tools: ['all'],
    });
    assert.equal(first.noop, false);
    assert.ok(first.snapshotId);
    assert.deepEqual(first.tools, ['claude', 'codex', 'gemini', 'opencode']);

    // Verify native agents per provider
    const claudeAgents = await readdir(path.join(projectRoot, '.claude', 'agents'));
    const codexAgents = await readdir(path.join(projectRoot, '.codex', 'agents'));
    const opencodeAgents = await readdir(path.join(projectRoot, '.opencode', 'agents'));
    assert.equal(claudeAgents.length, 17);
    assert.equal(codexAgents.length, 17);
    assert.equal(opencodeAgents.length, 17);
    assert.ok(codexAgents.every((f) => f.endsWith('.toml')));

    // Verify OpenCode format, Claude ownership metadata & Codex TOML format
    const claudeSample = await readFile(
      path.join(projectRoot, '.claude', 'agents', 'riverpod-expert.md'),
      'utf8',
    );
    assert.ok(claudeSample.includes(`CWN-MANAGED: codewithnabi-engineering-system v${expectedVersion}`));

    const ocSample = await readFile(
      path.join(projectRoot, '.opencode', 'agents', 'riverpod-expert.md'),
      'utf8',
    );
    assert.ok(ocSample.includes('mode: subagent'));
    assert.ok(ocSample.includes(`CWN-MANAGED: codewithnabi-engineering-system v${expectedVersion}`));

    const codexSample = await readFile(
      path.join(projectRoot, '.codex', 'agents', 'riverpod-expert.toml'),
      'utf8',
    );
    assert.ok(codexSample.includes(`# CWN-GENERATED: codewithnabi-engineering-system v${expectedVersion}`));
    assert.ok(codexSample.includes('name = "riverpod-expert"'));
    assert.ok(codexSample.includes('developer_instructions = """'));

    // Verify provider-switch parity: Claude (.claude/skills/cwn-specialists) and
    // Codex/OpenCode/Gemini (.agents/skills/cwn-specialists) have byte-identical canonical standards
    const claudeArch = await readFile(
      path.join(projectRoot, '.claude', 'skills', 'cwn-specialists', 'standards', 'architecture.md'),
      'utf8',
    );
    const sharedArch = await readFile(
      path.join(projectRoot, '.agents', 'skills', 'cwn-specialists', 'standards', 'architecture.md'),
      'utf8',
    );
    const canonicalArch = await readFile(path.join(REPO_ROOT, 'standards', 'architecture.md'), 'utf8');
    assert.equal(claudeArch, canonicalArch);
    assert.equal(sharedArch, canonicalArch);

    // Idempotency: second run writes zero files and creates zero extra snapshots
    const snapsBefore = await listSnapshots(backupsDirFor({ scope: 'project', projectRoot, homeDir }));
    const second = await runInstall({
      scope: 'project',
      projectRoot,
      homeDir,
      tools: ['all'],
    });
    const snapsAfter = await listSnapshots(backupsDirFor({ scope: 'project', projectRoot, homeDir }));
    assert.equal(second.noop, true);
    assert.equal(second.created.length, 0);
    assert.equal(second.updated.length, 0);
    assert.equal(second.snapshotId, null);
    assert.deepEqual(snapsAfter, snapsBefore);

    // Doctor reports healthy
    const doc = await runDoctor({ scope: 'project', projectRoot, homeDir });
    assert.equal(doc.ok, true);
    assert.equal(doc.installedVersion, expectedVersion);
    assert.equal(doc.brokenSymlinks.length, 0);
    assert.equal(doc.modifiedManaged.length, 0);
    assert.equal(doc.missingManaged.length, 0);
  });
});

test('conflict detection blocks overwriting untracked user file or user-modified managed file', async () => {
  await withTempDirs(async ({ projectRoot, homeDir }) => {
    // 1. Untracked pre-existing file
    const userAgentPath = path.join(projectRoot, '.claude', 'agents', 'flutter-architect.md');
    await mkdir(path.dirname(userAgentPath), { recursive: true });
    await writeFile(userAgentPath, '# User custom flutter-architect\n');

    await assert.rejects(
      () => runInstall({ scope: 'project', projectRoot, homeDir, tools: ['claude'] }),
      (err: unknown) => err instanceof ConflictError && err.conflicts.some((c) => c.includes('untracked')),
    );
    // Original file intact and zero sibling files written
    assert.equal(await readFile(userAgentPath, 'utf8'), '# User custom flutter-architect\n');
    assert.equal(await exists(path.join(projectRoot, '.claude', 'agents', 'riverpod-expert.md')), false);

    // 2. Clean install on codex, then user modifies one managed file -> update & uninstall refuse
    await runInstall({ scope: 'project', projectRoot, homeDir, tools: ['codex'] });
    const managedCodex = path.join(projectRoot, '.codex', 'agents', 'drift-expert.toml');
    await writeFile(managedCodex, '# user edited this\n');

    await assert.rejects(
      () => runInstall({ action: 'update', scope: 'project', projectRoot, homeDir, tools: ['codex'] }),
      (err: unknown) => err instanceof ConflictError && err.conflicts.some((c) => c.includes('modified by user')),
    );
    await assert.rejects(
      () => runUninstall({ scope: 'project', projectRoot, homeDir, tools: ['codex'] }),
      (err: unknown) => err instanceof ConflictError && err.conflicts.some((c) => c.includes('modified by user')),
    );
    assert.equal(await readFile(managedCodex, 'utf8'), '# user edited this\n');
  });
});

test('backup-conflicts + rollback restores exact pre-existing user files and removes newly created files', async () => {
  await withTempDirs(async ({ projectRoot, homeDir }) => {
    const existingPath = path.join(projectRoot, '.claude', 'agents', 'flutter-architect.md');
    const unrelatedPath = path.join(projectRoot, '.claude', 'agents', 'my-personal-agent.md');
    await mkdir(path.dirname(existingPath), { recursive: true });
    await writeFile(existingPath, '# ORIGINAL LEGACY AGENT\n');
    await writeFile(unrelatedPath, '# UNRELATED USER AGENT\n');

    const installed = await runInstall({
      scope: 'project',
      projectRoot,
      homeDir,
      tools: ['claude'],
      backupConflicts: true,
    });
    assert.ok(installed.snapshotId);
    assert.notEqual(await readFile(existingPath, 'utf8'), '# ORIGINAL LEGACY AGENT\n');
    assert.equal(await exists(path.join(projectRoot, '.claude', 'agents', 'security-engineer.md')), true);

    // Roll back snapshot
    const rb = await restoreSnapshot({
      backupsDir: backupsDirFor({ scope: 'project', projectRoot, homeDir }),
      snapshotId: installed.snapshotId,
      baseDir: projectRoot,
      receiptPath: receiptPathFor({ scope: 'project', projectRoot, homeDir }),
    });
    assert.ok(rb.restoredFiles.includes('.claude/agents/flutter-architect.md'));
    assert.equal(await readFile(existingPath, 'utf8'), '# ORIGINAL LEGACY AGENT\n');
    assert.equal(await readFile(unrelatedPath, 'utf8'), '# UNRELATED USER AGENT\n');
    assert.equal(await exists(path.join(projectRoot, '.claude', 'agents', 'security-engineer.md')), false);
    assert.equal(await exists(receiptPathFor({ scope: 'project', projectRoot, homeDir })), false);
  });
});

test('versioned update upgrades managed files and rollback restores previous version cleanly', async () => {
  const baselineVersion = (await readFile(path.join(REPO_ROOT, 'VERSION'), 'utf8')).trim();
  const nextVersion = '1.7.0';
  await withTempDirs(async ({ root, projectRoot, homeDir }) => {
    const srcCopy = path.join(root, 'source-repo');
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
      await cp(path.join(REPO_ROOT, item), path.join(srcCopy, item), { recursive: true });
    }

    await runInstall({
      sourceRoot: srcCopy,
      scope: 'project',
      projectRoot,
      homeDir,
      tools: ['claude', 'codex'],
    });

    // Bump version in temp source repo to 1.7.0 and tweak one agent
    await writeFile(path.join(srcCopy, 'VERSION'), `${nextVersion}\n`);
    const agentSrc = path.join(srcCopy, 'agents', 'security-engineer.md');
    await writeFile(agentSrc, `${await readFile(agentSrc, 'utf8')}\n<!-- v${nextVersion} marker -->\n`);

    const updated = await runInstall({
      action: 'update',
      sourceRoot: srcCopy,
      scope: 'project',
      projectRoot,
      homeDir,
      tools: ['claude', 'codex'],
    });
    assert.equal(updated.systemVersion, nextVersion);
    assert.ok(updated.updated.length > 0);
    assert.ok(updated.snapshotId);
    const upgradedContent = await readFile(
      path.join(projectRoot, '.claude', 'agents', 'security-engineer.md'),
      'utf8',
    );
    assert.ok(upgradedContent.includes(`v${nextVersion} marker`));

    // Rollback to baselineVersion
    await restoreSnapshot({
      backupsDir: backupsDirFor({ scope: 'project', projectRoot, homeDir }),
      snapshotId: updated.snapshotId,
      baseDir: projectRoot,
      receiptPath: receiptPathFor({ scope: 'project', projectRoot, homeDir }),
    });
    const revertedContent = await readFile(
      path.join(projectRoot, '.claude', 'agents', 'security-engineer.md'),
      'utf8',
    );
    assert.equal(revertedContent.includes(`v${nextVersion} marker`), false);
    const doc = await runDoctor({ sourceRoot: REPO_ROOT, scope: 'project', projectRoot, homeDir });
    assert.equal(doc.installedVersion, baselineVersion);
    assert.equal(doc.ok, true);
  });
});

test('shared-destination uninstall keeps files until final owning tool is removed and preserves unrelated + ACT files', async () => {
  await withTempDirs(async ({ projectRoot, homeDir }) => {
    // Seed unrelated user files & ACT skill
    const actSkill = path.join(projectRoot, '.claude', 'skills', 'act-implement', 'SKILL.md');
    const userSkill = path.join(projectRoot, '.agents', 'skills', 'my-custom-skill', 'SKILL.md');
    await mkdir(path.dirname(actSkill), { recursive: true });
    await mkdir(path.dirname(userSkill), { recursive: true });
    await writeFile(actSkill, '# ACT upstream\n');
    await writeFile(userSkill, '# User custom\n');

    await runInstall({ scope: 'project', projectRoot, homeDir, tools: ['all'] });

    // Remove codex only -> .codex/agents removed, shared .agents/skills retained (still owned by gemini + opencode)
    const partial = await runUninstall({ scope: 'project', projectRoot, homeDir, tools: ['codex'] });
    assert.equal(await exists(path.join(projectRoot, '.codex', 'agents', 'flutter-architect.toml')), false);
    assert.equal(await exists(path.join(projectRoot, '.agents', 'skills', 'cwn-verify', 'SKILL.md')), true);
    assert.ok(partial.retainedShared.length > 0);

    // Remove remaining tools -> all managed files removed; ACT & user files untouched
    await runUninstall({
      scope: 'project',
      projectRoot,
      homeDir,
      tools: ['claude', 'opencode', 'gemini'],
    });
    assert.equal(await exists(path.join(projectRoot, '.claude', 'agents', 'flutter-architect.md')), false);
    assert.equal(await exists(path.join(projectRoot, '.agents', 'skills', 'cwn-verify', 'SKILL.md')), false);
    assert.equal(await exists(receiptPathFor({ scope: 'project', projectRoot, homeDir })), false);
    assert.equal(await readFile(actSkill, 'utf8'), '# ACT upstream\n');
    assert.equal(await readFile(userSkill, 'utf8'), '# User custom\n');
  });
});

test('broken symlink detection flags broken symlinks in doctor and blocks unsafe install clobbering', async () => {
  await withTempDirs(async ({ projectRoot, homeDir }) => {
    const skillsDir = path.join(projectRoot, '.claude', 'skills');
    await mkdir(skillsDir, { recursive: true });
    await symlink('../../.agents/skills/does-not-exist', path.join(skillsDir, 'dart-add-unit-test'));

    const doc = await runDoctor({ scope: 'project', projectRoot, homeDir });
    assert.equal(doc.ok, false);
    assert.deepEqual(doc.brokenSymlinks, ['.claude/skills/dart-add-unit-test']);

    // Broken symlink directly at a managed target path blocks install safely
    const agentsDir = path.join(projectRoot, '.claude', 'agents');
    await mkdir(agentsDir, { recursive: true });
    await symlink('/nonexistent/target.md', path.join(agentsDir, 'flutter-architect.md'));

    await assert.rejects(
      () => runInstall({ scope: 'project', projectRoot, homeDir, tools: ['claude'] }),
      (err: unknown) => err instanceof ConflictError && err.conflicts.some((c) => c.includes('broken symlink')),
    );
  });
});

test('global scope install isolates into --home, respects ACT coexistence, and preserves legacy ai-pack.json', async () => {
  await withTempDirs(async ({ projectRoot, homeDir }) => {
    // Simulate upstream ACT v1.1.0 and legacy @codewithnabi/ai receipt inside temp home
    await mkdir(path.join(homeDir, '.agentic-coding-toolkit'), { recursive: true });
    await writeFile(path.join(homeDir, '.agentic-coding-toolkit', 'VERSION'), '1.1.0\n');
    await mkdir(path.join(homeDir, '.config', 'codewithnabi'), { recursive: true });
    const legacyReceipt = path.join(homeDir, '.config', 'codewithnabi', 'ai-pack.json');
    await writeFile(legacyReceipt, '{"legacy":true}\n');

    await runInstall({ scope: 'global', projectRoot, homeDir, tools: ['all'] });

    // Verify exact global paths per tool
    assert.equal(await exists(path.join(homeDir, '.claude', 'agents', 'flutter-architect.md')), true);
    assert.equal(await exists(path.join(homeDir, '.claude', 'skills', 'cwn-verify', 'SKILL.md')), true);
    assert.equal(await exists(path.join(homeDir, '.codex', 'agents', 'flutter-architect.toml')), true);
    assert.equal(await exists(path.join(homeDir, '.codex', 'skills', 'cwn-verify', 'SKILL.md')), true);
    assert.equal(
      await exists(path.join(homeDir, '.config', 'opencode', 'agents', 'flutter-architect.md')),
      true,
    );
    assert.equal(
      await exists(path.join(homeDir, '.config', 'opencode', 'skills', 'cwn-verify', 'SKILL.md')),
      true,
    );
    assert.equal(
      await exists(path.join(homeDir, '.gemini', 'skills', 'cwn-specialists', 'SKILL.md')),
      true,
    );

    // Doctor sees upstream ACT v1.1.0 untouched & legacy ai-pack.json untouched
    const doc = await runDoctor({ scope: 'global', projectRoot, homeDir });
    assert.equal(doc.ok, true);
    assert.equal(doc.upstreamActVersion, '1.1.0');
    assert.equal(await readFile(legacyReceipt, 'utf8'), '{"legacy":true}\n');

    // Hard ACT protection invariant
    assert.throws(() => assertNotActProtectedPath('.claude/skills/act-implement/SKILL.md'));
    assert.throws(() => assertNotActProtectedPath('.agentic-coding-toolkit/VERSION'));
  });
});

test('readGitCommit ignores unrelated parent git repositories (e.g., Homebrew prefix) and only reports own repo HEAD', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cwn-git-detect-test-'));
  const parentRepo = path.join(root, 'fake-homebrew');
  const nestedPkg = path.join(parentRepo, 'lib', 'node_modules', '@codewithnabi', 'cwn');
  const outsideNonGit = path.join(root, 'standalone-non-git');
  await mkdir(nestedPkg, { recursive: true });
  await mkdir(outsideNonGit, { recursive: true });

  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: parentRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: parentRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: parentRepo, stdio: 'ignore' });
    await writeFile(path.join(parentRepo, 'README.md'), 'parent repo\n');
    execFileSync('git', ['add', 'README.md'], { cwd: parentRepo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init parent'], { cwd: parentRepo, stdio: 'ignore' });

    const parentSha = readGitCommit(parentRepo);
    assert.match(parentSha ?? '', /^[0-9a-f]{7,}$/, 'Expected short commit SHA for actual git repo root');
    assert.equal(
      readGitCommit(nestedPkg),
      null,
      'Non-git subdirectory inside an unrelated parent git repo MUST return null (never leak parent repo HEAD)',
    );
    assert.equal(
      readGitCommit(outsideNonGit),
      null,
      'Standalone non-git directory outside any git repo MUST return null',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
