#!/usr/bin/env node
/**
 * CodeWithNabi Engineering System — Multi-Provider Installer & Lifecycle CLI
 *
 * Commands:
 *   install   --tool <claude|codex|opencode|gemini|all> [--scope project|global] [--root <dir>] [--dry-run] [--backup-conflicts] [--json]
 *   update    --tool <...|all> [--scope project|global] [--root <dir>] [--dry-run] [--json]
 *   uninstall --tool <...|all> [--scope project|global] [--root <dir>] [--dry-run] [--json]
 *   rollback  [--scope project|global] [--root <dir>] [--snapshot <id>] [--dry-run] [--json]
 *   doctor    [--scope project|global] [--root <dir>] [--json]
 *   list      [--scope project|global] [--root <dir>] [--json]
 *   version
 */

import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADAPTERS, SUPPORTED_TOOLS, normalizeTools } from '../../adapters/registry.mjs';
import {
  parseFrontmatter,
  renderClaudeAgent,
  renderCodexAgent,
  renderOpenCodeAgent,
  renderSpecialistsRouterSkill,
} from './frontmatter.mjs';
import {
  RECEIPT_SCHEMA_VERSION,
  SYSTEM_NAME,
  assertNotActProtectedPath,
  backupsDirFor,
  createSnapshot,
  findBrokenSymlinks,
  listSnapshots,
  lstatOrNull,
  normalizedRelative,
  readReceipt,
  receiptPathFor,
  removeEmptyParentDirs,
  resolveSafePath,
  restoreSnapshot,
  sha256,
  statOrNull,
  writeFileAtomic,
  writeReceipt,
} from './receipt.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(MODULE_DIR, '..', '..');

export class ConflictError extends Error {
  constructor(conflicts) {
    const lines = conflicts.map((c) => `  - ${c}`).join('\n');
    super(`Installation conflicts detected (zero files written):\n${lines}`);
    this.name = 'ConflictError';
    this.conflicts = conflicts;
  }
}

async function readVersion(sourceRoot) {
  return (await readFile(path.join(sourceRoot, 'VERSION'), 'utf8')).trim();
}

function canonicalFsPath(p) {
  const resolved = typeof realpathSync.native === 'function' ? realpathSync.native(p) : realpathSync(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function readGitCommit(sourceRoot) {
  try {
    if (!existsSync(path.join(sourceRoot, '.git'))) {
      return null;
    }
    const topLevel = execFileSync('git', ['-C', sourceRoot, 'rev-parse', '--show-toplevel'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    if (!topLevel || canonicalFsPath(topLevel) !== canonicalFsPath(sourceRoot)) {
      return null;
    }
    return execFileSync('git', ['-C', sourceRoot, 'rev-parse', '--short', 'HEAD'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
  } catch {
    return null;
  }
}

async function collectFiles(rootDir, relPrefix = '') {
  const results = [];
  const entries = await readdir(rootDir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isSymbolicLink()) {
      throw new Error(`Canonical source must not contain symlinks: ${path.join(rootDir, entry.name)}`);
    }
    const abs = path.join(rootDir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...(await collectFiles(abs, rel)));
    } else if (entry.isFile()) {
      results.push({ abs, rel });
    }
  }
  return results;
}

async function loadCanonicalContent(sourceRoot) {
  const version = await readVersion(sourceRoot);
  const manifest = JSON.parse(
    await readFile(path.join(sourceRoot, 'config', 'manifest.json'), 'utf8'),
  );

  // Load 17 agents
  const agents = [];
  for (const name of manifest.agents) {
    const filename = `${name}.md`;
    const sourcePath = `agents/${filename}`;
    const abs = path.join(sourceRoot, sourcePath);
    const st = await lstatOrNull(abs);
    if (!st || !st.isFile() || st.isSymbolicLink()) {
      throw new Error(`Missing or invalid canonical agent: ${sourcePath}`);
    }
    const source = await readFile(abs, 'utf8');
    const parsed = parseFrontmatter(source, sourcePath);
    if (parsed.name !== name) {
      throw new Error(`Agent name mismatch in ${sourcePath}: expected "${name}", got "${parsed.name}"`);
    }
    agents.push({
      name,
      filename,
      description: parsed.description,
      sourcePath,
      source,
    });
  }

  // Load 7 CWN skills
  const skills = [];
  for (const skillName of manifest.skills) {
    const skillRoot = path.join(sourceRoot, 'skills', skillName);
    const skillMd = path.join(skillRoot, 'SKILL.md');
    const st = await lstatOrNull(skillMd);
    if (!st || !st.isFile() || st.isSymbolicLink()) {
      throw new Error(`Missing or invalid canonical skill: skills/${skillName}/SKILL.md`);
    }
    const source = await readFile(skillMd, 'utf8');
    const parsed = parseFrontmatter(source, `skills/${skillName}/SKILL.md`);
    if (parsed.name !== skillName) {
      throw new Error(`Skill name mismatch in skills/${skillName}/SKILL.md`);
    }
    const files = await collectFiles(skillRoot);
    skills.push({ name: skillName, files });
  }

  // Load standards, references, templates for bundled cwn-specialists router skill
  const bundleFiles = [];
  for (const relPath of [...manifest.standards, ...manifest.references, ...manifest.templates]) {
    const abs = path.join(sourceRoot, relPath);
    const st = await lstatOrNull(abs);
    if (!st || !st.isFile() || st.isSymbolicLink()) {
      throw new Error(`Missing canonical resource declared in manifest: ${relPath}`);
    }
    bundleFiles.push({
      rel: relPath,
      bytes: await readFile(abs),
    });
  }

  return { version, manifest, agents, skills, bundleFiles };
}

export async function buildDesiredPlan({
  sourceRoot = REPO_ROOT,
  scope = 'project',
  projectRoot = process.cwd(),
  homeDir = os.homedir(),
  tools,
}) {
  if (scope !== 'project' && scope !== 'global') {
    throw new Error(`Unsupported scope "${scope}". Expected "project" or "global".`);
  }
  const normalizedTools = normalizeTools(tools);
  const baseDir = path.resolve(scope === 'project' ? projectRoot : homeDir);
  const content = await loadCanonicalContent(sourceRoot);
  const desired = new Map();

  function addEntry({ targetAbs, bytes, kind, name, tool, sourcePath, generated }) {
    const relPath = normalizedRelative(baseDir, targetAbs);
    assertNotActProtectedPath(relPath);
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'utf8');
    const hash = sha256(buf);
    const existing = desired.get(relPath);
    if (existing) {
      if (existing.sha256 !== hash) {
        throw new Error(`Adapter collision with differing content at ${relPath}`);
      }
      existing.tools.add(tool);
      return;
    }
    desired.set(relPath, {
      path: relPath,
      targetAbs,
      bytes: buf,
      sha256: hash,
      kind,
      name,
      tools: new Set([tool]),
      source: sourcePath,
      generated,
    });
  }

  const routerSkillMd = renderSpecialistsRouterSkill({
    agents: content.agents,
    standards: content.manifest.standards,
    references: content.manifest.references,
    templates: content.manifest.templates,
    systemVersion: content.version,
  });

  for (const tool of normalizedTools) {
    const adapter = ADAPTERS[tool];
    const agentsRel = adapter.agents[scope];
    const skillsRel = adapter.skills[scope];

    // 1. Native agents (Claude, Codex TOML, OpenCode)
    if (adapter.supportsNativeAgents && agentsRel) {
      const agentsDir = path.resolve(baseDir, agentsRel);
      for (const agent of content.agents) {
        let filename = agent.filename;
        let rendered;
        let generated = true;
        if (adapter.agentFormat === 'codex-toml') {
          filename = `${agent.name}.toml`;
          rendered = renderCodexAgent(agent.source, agent.sourcePath, content.version);
        } else if (adapter.agentFormat === 'opencode-markdown') {
          rendered = renderOpenCodeAgent(agent.source, agent.sourcePath, content.version);
        } else {
          rendered = renderClaudeAgent(agent.source, agent.sourcePath, content.version);
        }
        addEntry({
          targetAbs: path.join(agentsDir, filename),
          bytes: rendered,
          kind: 'agent',
          name: agent.name,
          tool,
          sourcePath: agent.sourcePath,
          generated,
        });
      }
    }

    // 2. CWN lifecycle skills
    const skillsDir = path.resolve(baseDir, skillsRel);
    for (const skill of content.skills) {
      for (const file of skill.files) {
        addEntry({
          targetAbs: path.join(skillsDir, skill.name, file.rel),
          bytes: await readFile(file.abs),
          kind: 'skill',
          name: skill.name,
          tool,
          sourcePath: `skills/${skill.name}/${file.rel}`,
          generated: false,
        });
      }
    }

    // 3. Bundled progressive-disclosure router skill (cwn-specialists)
    // Identical across all 4 tools so shared .agents/skills/ never collides,
    // and guarantees Gemini/Antigravity + all CLIs resolve standards, agents, references & templates.
    const routerRoot = path.join(skillsDir, 'cwn-specialists');
    addEntry({
      targetAbs: path.join(routerRoot, 'SKILL.md'),
      bytes: routerSkillMd,
      kind: 'skill',
      name: 'cwn-specialists',
      tool,
      sourcePath: 'generated:cwn-specialists',
      generated: true,
    });
    for (const agent of content.agents) {
      addEntry({
        targetAbs: path.join(routerRoot, 'agents', agent.filename),
        bytes: renderClaudeAgent(agent.source, agent.sourcePath, content.version),
        kind: 'skill',
        name: 'cwn-specialists',
        tool,
        sourcePath: agent.sourcePath,
        generated: true,
      });
    }
    for (const res of content.bundleFiles) {
      addEntry({
        targetAbs: path.join(routerRoot, res.rel),
        bytes: res.bytes,
        kind: 'skill',
        name: 'cwn-specialists',
        tool,
        sourcePath: res.rel,
        generated: false,
      });
    }
  }

  return {
    sourceRoot: path.resolve(sourceRoot),
    systemVersion: content.version,
    sourceCommit: readGitCommit(sourceRoot),
    scope,
    baseDir,
    tools: normalizedTools,
    desired,
    receiptPath: receiptPathFor({ scope, projectRoot, homeDir }),
    backupsDir: backupsDirFor({ scope, projectRoot, homeDir }),
  };
}

export async function runInstall({
  action = 'install',
  sourceRoot = REPO_ROOT,
  scope = 'project',
  projectRoot = process.cwd(),
  homeDir = os.homedir(),
  tools,
  dryRun = false,
  backupConflicts = false,
}) {
  const plan = await buildDesiredPlan({ sourceRoot, scope, projectRoot, homeDir, tools });
  const previousReceipt = await readReceipt(plan.receiptPath);
  const existingMap = new Map((previousReceipt?.entries ?? []).map((e) => [e.path, e]));

  const conflicts = [];
  const toCreate = [];
  const toUpdate = [];
  const unchanged = [];
  const filesToBackup = [];

  // Preflight every desired target BEFORE writing a single byte
  for (const entry of plan.desired.values()) {
    const st = await lstatOrNull(entry.targetAbs);
    const tracked = existingMap.get(entry.path);

    if (!st) {
      toCreate.push(entry);
      continue;
    }

    if (st.isSymbolicLink()) {
      const targetStat = await statOrNull(entry.targetAbs);
      const label = targetStat ? 'existing symlink' : 'broken symlink';
      conflicts.push(`${entry.path} (${label} — resolve manually before installing)`);
      continue;
    }

    if (!st.isFile()) {
      conflicts.push(`${entry.path} (existing non-file directory/device)`);
      continue;
    }

    const diskBytes = await readFile(entry.targetAbs);
    const diskHash = sha256(diskBytes);

    if (!tracked) {
      if (backupConflicts) {
        filesToBackup.push(entry.path);
        toUpdate.push(entry);
      } else {
        conflicts.push(`${entry.path} (untracked existing file — will not overwrite without --backup-conflicts)`);
      }
      continue;
    }

    if (diskHash !== tracked.sha256) {
      if (backupConflicts) {
        filesToBackup.push(entry.path);
        toUpdate.push(entry);
      } else {
        conflicts.push(`${entry.path} (managed file modified by user — will not overwrite without --backup-conflicts)`);
      }
      continue;
    }

    if (diskHash === entry.sha256) {
      unchanged.push(entry);
    } else {
      filesToBackup.push(entry.path);
      toUpdate.push(entry);
    }
  }

  // Merge new tool ownership with retained entries from other already-installed tools
  const mergedEntries = new Map();
  for (const prev of previousReceipt?.entries ?? []) {
    mergedEntries.set(prev.path, {
      ...prev,
      tools: new Set(prev.tools),
    });
  }
  for (const entry of plan.desired.values()) {
    const prev = mergedEntries.get(entry.path);
    const toolSet = new Set([...(prev?.tools ?? []), ...entry.tools]);
    mergedEntries.set(entry.path, {
      path: entry.path,
      sha256: entry.sha256,
      kind: entry.kind,
      name: entry.name,
      tools: toolSet,
      source: entry.source,
      generated: entry.generated,
    });
  }

  // Check if receipt itself needs updating (e.g. new tool added to shared path or version changed)
  const nextReceiptEntries = [...mergedEntries.values()]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((e) => ({
      path: e.path,
      sha256: e.sha256,
      kind: e.kind,
      name: e.name,
      tools: [...e.tools].sort(),
      source: e.source,
      generated: e.generated,
    }));

  const prevSerialized = previousReceipt
    ? JSON.stringify({
        version: previousReceipt.systemVersion,
        entries: previousReceipt.entries,
      })
    : null;
  const nextSerialized = JSON.stringify({
    version: plan.systemVersion,
    entries: nextReceiptEntries,
  });
  const receiptChanged = prevSerialized !== nextSerialized;

  if (conflicts.length > 0) {
    throw new ConflictError(conflicts);
  }

  const isNoop = toCreate.length === 0 && toUpdate.length === 0 && !receiptChanged;

  const result = {
    action,
    systemVersion: plan.systemVersion,
    scope: plan.scope,
    baseDir: plan.baseDir,
    tools: plan.tools,
    dryRun,
    noop: isNoop,
    created: toCreate.map((e) => e.path),
    updated: toUpdate.map((e) => e.path),
    unchangedCount: unchanged.length,
    snapshotId: null,
  };

  if (dryRun || isNoop) {
    return result;
  }

  const snapshot = await createSnapshot({
    backupsDir: plan.backupsDir,
    action,
    baseDir: plan.baseDir,
    previousReceipt,
    filesToBackup,
    createdPaths: toCreate.map((e) => e.path),
  });
  result.snapshotId = snapshot.snapshotId;

  for (const entry of [...toCreate, ...toUpdate]) {
    await writeFileAtomic(entry.targetAbs, entry.bytes);
  }

  const allInstalledTools = [
    ...new Set([...(previousReceipt?.tools ?? []), ...plan.tools]),
  ].sort();

  const nextReceipt = {
    schemaVersion: RECEIPT_SCHEMA_VERSION,
    system: SYSTEM_NAME,
    systemVersion: plan.systemVersion,
    sourceCommit: plan.sourceCommit,
    installedAt: new Date().toISOString(),
    scope: plan.scope,
    tools: allInstalledTools,
    entries: nextReceiptEntries,
  };

  await writeReceipt(plan.receiptPath, nextReceipt);
  return result;
}

export async function runUninstall({
  scope = 'project',
  projectRoot = process.cwd(),
  homeDir = os.homedir(),
  tools,
  dryRun = false,
}) {
  const normalizedTools = normalizeTools(tools);
  const baseDir = path.resolve(scope === 'project' ? projectRoot : homeDir);
  const receiptPath = receiptPathFor({ scope, projectRoot, homeDir });
  const backupsDir = backupsDirFor({ scope, projectRoot, homeDir });
  const previousReceipt = await readReceipt(receiptPath);

  if (!previousReceipt) {
    return {
      action: 'uninstall',
      scope,
      baseDir,
      tools: normalizedTools,
      dryRun,
      noop: true,
      removed: [],
      retainedShared: [],
      skippedMissing: [],
      snapshotId: null,
    };
  }

  const removeSet = new Set(normalizedTools);
  const conflicts = [];
  const toRemove = [];
  const retainedEntries = [];
  const retainedShared = [];
  const skippedMissing = [];

  for (const entry of previousReceipt.entries) {
    const remainingTools = entry.tools.filter((t) => !removeSet.has(t));
    if (remainingTools.length > 0) {
      if (remainingTools.length !== entry.tools.length) {
        retainedShared.push(entry.path);
      }
      retainedEntries.push({ ...entry, tools: remainingTools });
      continue;
    }

    assertNotActProtectedPath(entry.path);
    const absPath = resolveSafePath(baseDir, entry.path);
    const st = await lstatOrNull(absPath);
    if (!st) {
      skippedMissing.push(entry.path);
      continue;
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      conflicts.push(`${entry.path} (no longer a regular managed file — refusing removal)`);
      continue;
    }
    const diskHash = sha256(await readFile(absPath));
    if (diskHash !== entry.sha256) {
      conflicts.push(`${entry.path} (modified by user since install — refusing removal)`);
      continue;
    }
    toRemove.push({ entry, absPath });
  }

  if (conflicts.length > 0) {
    throw new ConflictError(conflicts);
  }

  const isNoop =
    toRemove.length === 0 &&
    retainedShared.length === 0 &&
    skippedMissing.length === 0 &&
    retainedEntries.length === previousReceipt.entries.length;

  const result = {
    action: 'uninstall',
    scope,
    baseDir,
    tools: normalizedTools,
    dryRun,
    noop: isNoop,
    removed: toRemove.map((r) => r.entry.path),
    retainedShared,
    skippedMissing,
    snapshotId: null,
  };

  if (dryRun || isNoop) {
    return result;
  }

  const snapshot = await createSnapshot({
    backupsDir,
    action: 'uninstall',
    baseDir,
    previousReceipt,
    filesToBackup: toRemove.map((r) => r.entry.path),
    createdPaths: [],
  });
  result.snapshotId = snapshot.snapshotId;

  for (const item of toRemove) {
    await rm(item.absPath);
    await removeEmptyParentDirs(item.absPath, baseDir);
  }

  if (retainedEntries.length === 0) {
    await rm(receiptPath);
  } else {
    const remainingTools = [...new Set(retainedEntries.flatMap((e) => e.tools))].sort();
    await writeReceipt(receiptPath, {
      ...previousReceipt,
      installedAt: new Date().toISOString(),
      tools: remainingTools,
      entries: retainedEntries,
    });
  }

  return result;
}

export async function runDoctor({
  sourceRoot = REPO_ROOT,
  scope = 'project',
  projectRoot = process.cwd(),
  homeDir = os.homedir(),
}) {
  const baseDir = path.resolve(scope === 'project' ? projectRoot : homeDir);
  const receiptPath = receiptPathFor({ scope, projectRoot, homeDir });
  const backupsDir = backupsDirFor({ scope, projectRoot, homeDir });
  const repoVersion = await readVersion(sourceRoot);
  const receipt = await readReceipt(receiptPath);

  // Check broken symlinks across all provider target directories
  const scanDirs = new Set();
  for (const tool of SUPPORTED_TOOLS) {
    const adapter = ADAPTERS[tool];
    if (adapter.agents[scope]) scanDirs.add(path.resolve(baseDir, adapter.agents[scope]));
    if (adapter.skills[scope]) scanDirs.add(path.resolve(baseDir, adapter.skills[scope]));
  }

  const brokenSymlinks = [];
  for (const dir of [...scanDirs].sort()) {
    const found = await findBrokenSymlinks(dir);
    for (const item of found) {
      brokenSymlinks.push(normalizedRelative(baseDir, item));
    }
  }

  const missingManaged = [];
  const modifiedManaged = [];
  let healthyManaged = 0;

  if (receipt) {
    for (const entry of receipt.entries) {
      const absPath = resolveSafePath(baseDir, entry.path);
      const st = await lstatOrNull(absPath);
      if (!st) {
        missingManaged.push(entry.path);
      } else if (st.isSymbolicLink() || !st.isFile()) {
        modifiedManaged.push(`${entry.path} (non-regular file)`);
      } else {
        const hash = sha256(await readFile(absPath));
        if (hash !== entry.sha256) {
          modifiedManaged.push(entry.path);
        } else {
          healthyManaged += 1;
        }
      }
    }
  }

  // Check ACT coexistence (read-only)
  const actVersionPath = path.join(homeDir, '.agentic-coding-toolkit', 'VERSION');
  let actVersion = null;
  if (await statOrNull(actVersionPath)) {
    actVersion = (await readFile(actVersionPath, 'utf8')).trim();
  }

  const snapshots = await listSnapshots(backupsDir);
  const versionDrift = receipt ? receipt.systemVersion !== repoVersion : false;
  const ok =
    brokenSymlinks.length === 0 &&
    missingManaged.length === 0 &&
    modifiedManaged.length === 0 &&
    !versionDrift;

  return {
    ok,
    scope,
    baseDir,
    repoVersion,
    installed: Boolean(receipt),
    installedVersion: receipt?.systemVersion ?? null,
    installedTools: receipt?.tools ?? [],
    versionDrift,
    healthyManaged,
    missingManaged,
    modifiedManaged,
    brokenSymlinks,
    snapshotsCount: snapshots.length,
    latestSnapshot: snapshots[0] ?? null,
    upstreamActVersion: actVersion,
  };
}

function parseArgs(argv) {
  const args = {
    command: null,
    tools: [],
    scope: 'project',
    projectRoot: process.cwd(),
    homeDir: os.homedir(),
    sourceRoot: REPO_ROOT,
    dryRun: false,
    backupConflicts: false,
    snapshotId: null,
    json: false,
  };

  let i = 0;
  if (argv[0] && !argv[0].startsWith('-')) {
    args.command = argv[0];
    i = 1;
  }

  function nextValue(flag) {
    if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
      throw new Error(`Missing value for ${flag}`);
    }
    i += 1;
    return argv[i];
  }

  for (; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.command = 'help';
      return args;
    }
    if (token === '--version' || token === '-v') {
      args.command = 'version';
      return args;
    }
    if (token === '--dry-run') {
      args.dryRun = true;
    } else if (token === '--backup-conflicts') {
      args.backupConflicts = true;
    } else if (token === '--json') {
      args.json = true;
    } else if (token === '--tool' || token === '--tools') {
      args.tools.push(nextValue(token));
    } else if (token === '--scope') {
      args.scope = nextValue(token);
    } else if (token === '--root') {
      args.projectRoot = path.resolve(nextValue(token));
    } else if (token === '--home') {
      args.homeDir = path.resolve(nextValue(token));
    } else if (token === '--source') {
      args.sourceRoot = path.resolve(nextValue(token));
    } else if (token === '-h' || token === '--help') {
      args.command = 'help';
      return args;
    } else if (token === '--snapshot') {
      args.snapshotId = nextValue(token);
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

function printHelp() {
  console.log(`CWN CLI — Multi-Provider Installer & Lifecycle Manager

Usage:
  cwn <install|update|uninstall|rollback|doctor|list|version> [options]

Options:
  --tool <list>         claude, codex, opencode, gemini, antigravity, or all (comma-separated)
  --scope <scope>       project (default) or global
  --root <dir>          Target project root (default: cwd)
  --home <dir>          Override home directory (for isolated testing)
  --source <dir>        Override canonical source directory
  --dry-run             Preview plan without modifying disk
  --backup-conflicts    Back up conflicting non-ACT files into snapshot before replacing
  --snapshot <id>       Specific backup snapshot ID for rollback (default: latest)
  --json                Emit machine-readable JSON output`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.command || args.command === 'help') {
    printHelp();
    return;
  }
  if (args.command === 'version') {
    console.log(await readVersion(args.sourceRoot));
    return;
  }

  let output;
  if (args.command === 'install' || args.command === 'update') {
    let tools = args.tools;
    if (args.command === 'update' && tools.length === 0) {
      const existing = await readReceipt(receiptPathFor(args));
      if (!existing || !existing.tools?.length) {
        throw new Error('No existing installation receipt found for update; pass --tool explicitly.');
      }
      tools = existing.tools;
    }
    output = await runInstall({
      action: args.command,
      sourceRoot: args.sourceRoot,
      scope: args.scope,
      projectRoot: args.projectRoot,
      homeDir: args.homeDir,
      tools,
      dryRun: args.dryRun,
      backupConflicts: args.backupConflicts,
    });
  } else if (args.command === 'uninstall') {
    let tools = args.tools;
    if (tools.length === 0) {
      const existing = await readReceipt(receiptPathFor(args));
      tools = existing?.tools ?? ['all'];
    }
    output = await runUninstall({
      scope: args.scope,
      projectRoot: args.projectRoot,
      homeDir: args.homeDir,
      tools,
      dryRun: args.dryRun,
    });
  } else if (args.command === 'rollback') {
    const baseDir = path.resolve(args.scope === 'project' ? args.projectRoot : args.homeDir);
    output = await restoreSnapshot({
      backupsDir: backupsDirFor(args),
      snapshotId: args.snapshotId,
      baseDir,
      receiptPath: receiptPathFor(args),
      dryRun: args.dryRun,
    });
  } else if (args.command === 'doctor') {
    output = await runDoctor(args);
  } else if (args.command === 'list') {
    const receipt = await readReceipt(receiptPathFor(args));
    output = receipt ?? { installed: false, scope: args.scope, entries: [] };
  } else {
    throw new Error(`Unknown command: ${args.command}`);
  }

  if (args.json) {
    console.log(JSON.stringify(output, null, 2));
  } else {
    console.log(JSON.stringify(output, null, 2));
  }

  if (args.command === 'doctor' && !output.ok) {
    process.exitCode = 1;
  }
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
  main().catch((error) => {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 1;
  });
}
