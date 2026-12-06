#!/usr/bin/env node
/**
 * CodeWithNabi Engineering System — Multi-Provider Installer & Lifecycle Engine
 */

import { readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ADAPTERS, SUPPORTED_TOOLS, normalizeTools } from '../adapters/registry.js';
import type {
  CanonicalManifest,
  DoctorReport,
  InstallReceipt,
  InstallScope,
  ReceiptEntry,
  ToolId,
} from '../core/contracts.js';
import { ConflictError, ValidationError, getErrorMessage } from '../core/errors.js';
import {
  isDirectRun,
  lstatOrNull,
  readGitCommit,
  readVersionFile,
  resolvePackageRoot,
  statOrNull,
} from '../core/fs-utils.js';
import { isInstallScope, parseJsonText, requireFlagValue, validateManifest } from '../core/validators.js';
import {
  parseFrontmatter,
  renderClaudeAgent,
  renderCodexAgent,
  renderOpenCodeAgent,
  renderSpecialistsRouterSkill,
} from './frontmatter.js';
import {
  RECEIPT_SCHEMA_VERSION,
  SYSTEM_NAME,
  assertNotActProtectedPath,
  backupsDirFor,
  createSnapshot,
  findBrokenSymlinks,
  listSnapshots,
  normalizedRelative,
  readReceipt,
  receiptPathFor,
  removeEmptyParentDirs,
  resolveSafePath,
  restoreSnapshot,
  sha256,
  writeFileAtomic,
  writeReceipt,
} from './receipt.js';

export { ConflictError, readGitCommit };

export const REPO_ROOT = resolvePackageRoot(import.meta.url);

interface CollectedFile {
  readonly abs: string;
  readonly rel: string;
}

interface LoadedAgent {
  readonly name: string;
  readonly filename: string;
  readonly description: string;
  readonly sourcePath: string;
  readonly source: string;
}

interface LoadedSkill {
  readonly name: string;
  readonly files: readonly CollectedFile[];
}

interface LoadedBundleFile {
  readonly rel: string;
  readonly bytes: Buffer;
}

interface CanonicalContent {
  readonly version: string;
  readonly manifest: CanonicalManifest;
  readonly agents: readonly LoadedAgent[];
  readonly skills: readonly LoadedSkill[];
  readonly bundleFiles: readonly LoadedBundleFile[];
}

export interface DesiredEntry {
  readonly path: string;
  readonly targetAbs: string;
  readonly bytes: Buffer;
  readonly sha256: string;
  readonly kind: 'agent' | 'skill';
  readonly name: string;
  readonly tools: Set<ToolId>;
  readonly source: string;
  readonly generated: boolean;
}

export interface BuildPlanOptions {
  readonly sourceRoot?: string;
  readonly scope?: InstallScope;
  readonly projectRoot?: string;
  readonly homeDir?: string;
  readonly tools: readonly string[];
}

export interface DesiredPlan {
  readonly sourceRoot: string;
  readonly systemVersion: string;
  readonly sourceCommit: string | null;
  readonly scope: InstallScope;
  readonly baseDir: string;
  readonly tools: readonly ToolId[];
  readonly desired: Map<string, DesiredEntry>;
  readonly receiptPath: string;
  readonly backupsDir: string;
}

export interface RunInstallOptions extends BuildPlanOptions {
  readonly action?: 'install' | 'update';
  readonly dryRun?: boolean;
  readonly backupConflicts?: boolean;
}

export interface InstallResult {
  readonly action: 'install' | 'update';
  readonly systemVersion: string;
  readonly scope: InstallScope;
  readonly baseDir: string;
  readonly tools: readonly ToolId[];
  readonly dryRun: boolean;
  readonly noop: boolean;
  readonly created: readonly string[];
  readonly updated: readonly string[];
  readonly unchangedCount: number;
  snapshotId: string | null;
}

export interface RunUninstallOptions {
  readonly scope?: InstallScope;
  readonly projectRoot?: string;
  readonly homeDir?: string;
  readonly tools: readonly string[];
  readonly dryRun?: boolean;
}

export interface UninstallResult {
  readonly action: 'uninstall';
  readonly scope: InstallScope;
  readonly baseDir: string;
  readonly tools: readonly ToolId[];
  readonly dryRun: boolean;
  readonly noop: boolean;
  readonly removed: readonly string[];
  readonly retainedShared: readonly string[];
  readonly skippedMissing: readonly string[];
  snapshotId: string | null;
}

export interface RunDoctorOptions {
  readonly sourceRoot?: string;
  readonly scope?: InstallScope;
  readonly projectRoot?: string;
  readonly homeDir?: string;
}

async function collectFiles(rootDir: string, relPrefix = ''): Promise<CollectedFile[]> {
  const results: CollectedFile[] = [];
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

async function loadCanonicalContent(sourceRoot: string): Promise<CanonicalContent> {
  const version = await readVersionFile(sourceRoot);
  const manifestPath = path.join(sourceRoot, 'config', 'manifest.json');
  const manifest = validateManifest(
    parseJsonText(await readFile(manifestPath, 'utf8'), manifestPath),
    manifestPath,
  );

  const agents: LoadedAgent[] = [];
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

  const skills: LoadedSkill[] = [];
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

  const bundleFiles: LoadedBundleFile[] = [];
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
}: BuildPlanOptions): Promise<DesiredPlan> {
  if (!isInstallScope(scope)) {
    throw new ValidationError(`Unsupported scope "${String(scope)}". Expected "project" or "global".`);
  }
  const normalizedTools = normalizeTools(tools);
  const baseDir = path.resolve(scope === 'project' ? projectRoot : homeDir);
  const content = await loadCanonicalContent(sourceRoot);
  const desired = new Map<string, DesiredEntry>();

  function addEntry(item: {
    readonly targetAbs: string;
    readonly bytes: Buffer | string;
    readonly kind: 'agent' | 'skill';
    readonly name: string;
    readonly tool: ToolId;
    readonly sourcePath: string;
    readonly generated: boolean;
  }): void {
    const relPath = normalizedRelative(baseDir, item.targetAbs);
    assertNotActProtectedPath(relPath);
    const buf = Buffer.isBuffer(item.bytes) ? item.bytes : Buffer.from(item.bytes, 'utf8');
    const hash = sha256(buf);
    const existing = desired.get(relPath);
    if (existing) {
      if (existing.sha256 !== hash) {
        throw new Error(`Adapter collision with differing content at ${relPath}`);
      }
      existing.tools.add(item.tool);
      return;
    }
    desired.set(relPath, {
      path: relPath,
      targetAbs: item.targetAbs,
      bytes: buf,
      sha256: hash,
      kind: item.kind,
      name: item.name,
      tools: new Set<ToolId>([item.tool]),
      source: item.sourcePath,
      generated: item.generated,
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

    if (adapter.supportsNativeAgents && agentsRel) {
      const agentsDir = path.resolve(baseDir, agentsRel);
      for (const agent of content.agents) {
        let filename = agent.filename;
        let rendered: string;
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
          generated: true,
        });
      }
    }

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
}: RunInstallOptions): Promise<InstallResult> {
  const plan = await buildDesiredPlan({ sourceRoot, scope, projectRoot, homeDir, tools });
  const previousReceipt = await readReceipt(plan.receiptPath);
  const existingMap = new Map<string, ReceiptEntry>((previousReceipt?.entries ?? []).map((e) => [e.path, e]));

  const conflicts: string[] = [];
  const toCreate: DesiredEntry[] = [];
  const toUpdate: DesiredEntry[] = [];
  const unchanged: DesiredEntry[] = [];
  const filesToBackup: string[] = [];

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

  interface MutableMergedEntry {
    readonly path: string;
    readonly sha256: string;
    readonly kind: 'agent' | 'skill';
    readonly name: string;
    readonly tools: Set<ToolId>;
    readonly source: string;
    readonly generated: boolean;
  }

  const mergedEntries = new Map<string, MutableMergedEntry>();
  for (const prev of previousReceipt?.entries ?? []) {
    mergedEntries.set(prev.path, {
      ...prev,
      tools: new Set<ToolId>(prev.tools),
    });
  }
  for (const entry of plan.desired.values()) {
    const prev = mergedEntries.get(entry.path);
    const toolSet = new Set<ToolId>([...(prev?.tools ?? []), ...entry.tools]);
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

  const nextReceiptEntries: ReceiptEntry[] = [...mergedEntries.values()]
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

  const result: InstallResult = {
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

  const allInstalledTools: ToolId[] = [
    ...new Set<ToolId>([...(previousReceipt?.tools ?? []), ...plan.tools]),
  ].sort();

  const nextReceipt: InstallReceipt = {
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
}: RunUninstallOptions): Promise<UninstallResult> {
  if (!isInstallScope(scope)) {
    throw new ValidationError(`Unsupported scope "${String(scope)}". Expected "project" or "global".`);
  }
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

  const removeSet = new Set<ToolId>(normalizedTools);
  const conflicts: string[] = [];
  const toRemove: { readonly entry: ReceiptEntry; readonly absPath: string }[] = [];
  const retainedEntries: ReceiptEntry[] = [];
  const retainedShared: string[] = [];
  const skippedMissing: string[] = [];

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

  const result: UninstallResult = {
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
    const remainingTools: ToolId[] = [...new Set<ToolId>(retainedEntries.flatMap((e) => e.tools))].sort();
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
}: RunDoctorOptions = {}): Promise<DoctorReport> {
  if (!isInstallScope(scope)) {
    throw new ValidationError(`Unsupported scope "${String(scope)}". Expected "project" or "global".`);
  }
  const baseDir = path.resolve(scope === 'project' ? projectRoot : homeDir);
  const receiptPath = receiptPathFor({ scope, projectRoot, homeDir });
  const backupsDir = backupsDirFor({ scope, projectRoot, homeDir });
  const repoVersion = await readVersionFile(sourceRoot);
  const receipt = await readReceipt(receiptPath);

  const scanDirs = new Set<string>();
  for (const tool of SUPPORTED_TOOLS) {
    const adapter = ADAPTERS[tool];
    const agentDir = adapter.agents[scope];
    if (agentDir) scanDirs.add(path.resolve(baseDir, agentDir));
    const skillDir = adapter.skills[scope];
    if (skillDir) scanDirs.add(path.resolve(baseDir, skillDir));
  }

  const brokenSymlinks: string[] = [];
  for (const dir of [...scanDirs].sort()) {
    const found = await findBrokenSymlinks(dir);
    for (const item of found) {
      brokenSymlinks.push(normalizedRelative(baseDir, item));
    }
  }

  const missingManaged: string[] = [];
  const modifiedManaged: string[] = [];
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

  const actVersionPath = path.join(homeDir, '.agentic-coding-toolkit', 'VERSION');
  let actVersion: string | null = null;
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

interface ParsedInstallerArgs {
  command: string | null;
  tools: string[];
  scope: InstallScope;
  projectRoot: string;
  homeDir: string;
  sourceRoot: string;
  dryRun: boolean;
  backupConflicts: boolean;
  snapshotId: string | null;
  json: boolean;
}

function parseInstallerArgs(argv: readonly string[]): ParsedInstallerArgs {
  const args: ParsedInstallerArgs = {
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
  const first = argv[0];
  if (first !== undefined && !first.startsWith('-')) {
    args.command = first;
    i = 1;
  }

  for (; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;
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
      args.tools.push(requireFlagValue(argv, i, token));
      i += 1;
    } else if (token === '--scope') {
      const val = requireFlagValue(argv, i, token);
      i += 1;
      if (!isInstallScope(val)) {
        throw new ValidationError(`Unsupported scope "${val}". Expected "project" or "global".`, 'INVALID_CLI_ARGUMENT');
      }
      args.scope = val;
    } else if (token === '--root') {
      args.projectRoot = path.resolve(requireFlagValue(argv, i, token));
      i += 1;
    } else if (token === '--home') {
      args.homeDir = path.resolve(requireFlagValue(argv, i, token));
      i += 1;
    } else if (token === '--source') {
      args.sourceRoot = path.resolve(requireFlagValue(argv, i, token));
      i += 1;
    } else if (token === '--snapshot') {
      args.snapshotId = requireFlagValue(argv, i, token);
      i += 1;
    } else {
      throw new ValidationError(`Unknown argument: ${token}`, 'INVALID_CLI_ARGUMENT');
    }
  }
  return args;
}

function printInstallerHelp(): void {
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

export async function runInstallerCli(argv: readonly string[]): Promise<number> {
  try {
    const args = parseInstallerArgs(argv);
    if (!args.command || args.command === 'help') {
      printInstallerHelp();
      return 0;
    }
    if (args.command === 'version') {
      console.log(await readVersionFile(args.sourceRoot));
      return 0;
    }

    let output: unknown;
    let exitCode = 0;

    if (args.command === 'install' || args.command === 'update') {
      let tools: readonly string[] = args.tools;
      if (args.command === 'update' && tools.length === 0) {
        const existing = await readReceipt(receiptPathFor(args));
        if (!existing || existing.tools.length === 0) {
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
      let tools: readonly string[] = args.tools;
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
      const report = await runDoctor(args);
      output = report;
      if (!report.ok) exitCode = 1;
    } else if (args.command === 'list') {
      const receipt = await readReceipt(receiptPathFor(args));
      output = receipt ?? { installed: false, scope: args.scope, entries: [] };
    } else {
      throw new ValidationError(`Unknown command: ${args.command}`, 'UNKNOWN_COMMAND');
    }

    console.log(JSON.stringify(output, null, 2));
    return exitCode;
  } catch (error: unknown) {
    console.error(`ERROR: ${getErrorMessage(error)}`);
    return 1;
  }
}

if (isDirectRun(import.meta.url)) {
  const code = await runInstallerCli(process.argv.slice(2));
  if (code !== 0) process.exitCode = code;
}
