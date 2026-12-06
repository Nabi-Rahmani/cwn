/**
 * SHA-256 ownership receipt, conflict safety, backup snapshots, and atomic rollback.
 * Zero external dependencies.
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  BackupSnapshot,
  InstallReceipt,
  InstallScope,
  SnapshotBackedUpFile,
} from '../core/contracts.js';
import { lstatOrNull, statOrNull } from '../core/fs-utils.js';
import { parseJsonText, validateReceipt, validateSnapshot } from '../core/validators.js';

export { lstatOrNull, statOrNull };

export const RECEIPT_SCHEMA_VERSION = 1;
export const SYSTEM_NAME = 'codewithnabi-engineering-system';

export interface ScopePathOptions {
  readonly scope: InstallScope;
  readonly projectRoot: string;
  readonly homeDir: string;
}

export interface CreateSnapshotOptions {
  readonly backupsDir: string;
  readonly action: string;
  readonly baseDir: string;
  readonly previousReceipt: InstallReceipt | null;
  readonly filesToBackup: readonly string[];
  readonly createdPaths: readonly string[];
}

export interface CreateSnapshotResult {
  readonly snapshotId: string;
  readonly snapshotDir: string;
  readonly manifest: BackupSnapshot;
}

export interface RestoreSnapshotOptions {
  readonly backupsDir: string;
  readonly snapshotId?: string | null;
  readonly baseDir: string;
  readonly receiptPath: string;
  readonly dryRun?: boolean;
}

export interface RestoreSnapshotSummary {
  readonly snapshotId: string;
  readonly actionRolledBack: string;
  readonly removedCreated: readonly string[];
  readonly restoredFiles: readonly string[];
  readonly restoredReceipt: boolean;
  readonly dryRun: boolean;
}

export function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

export function normalizedRelative(base: string, target: string): string {
  const rel = path.relative(base, target);
  if (
    !rel ||
    rel === '.' ||
    rel === '..' ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel)
  ) {
    throw new Error(`Target path escapes installation root: ${target}`);
  }
  return rel.split(path.sep).join('/');
}

export function resolveSafePath(base: string, relativePath: string): string {
  if (typeof relativePath !== 'string' || !relativePath || path.isAbsolute(relativePath)) {
    throw new Error(`Invalid relative path in receipt/snapshot: ${String(relativePath)}`);
  }
  const resolved = path.resolve(base, relativePath);
  normalizedRelative(base, resolved);
  return resolved;
}

export function stateDirFor({ scope, projectRoot, homeDir }: ScopePathOptions): string {
  return scope === 'project'
    ? path.join(projectRoot, '.codewithnabi')
    : path.join(homeDir, '.config', 'codewithnabi');
}

export function receiptPathFor(opts: ScopePathOptions): string {
  return path.join(stateDirFor(opts), 'engineering-system-receipt.json');
}

export function backupsDirFor(opts: ScopePathOptions): string {
  return path.join(stateDirFor(opts), 'backups');
}

export async function readReceipt(receiptPath: string): Promise<InstallReceipt | null> {
  const st = await lstatOrNull(receiptPath);
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Receipt path must be a regular file: ${receiptPath}`);
  }
  const parsed = parseJsonText(await readFile(receiptPath, 'utf8'), receiptPath);
  return validateReceipt(parsed, SYSTEM_NAME, RECEIPT_SCHEMA_VERSION, receiptPath);
}

export async function writeFileAtomic(targetPath: string, data: string | Buffer): Promise<void> {
  await mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(tmpPath, data);
  await rename(tmpPath, targetPath);
}

export async function writeReceipt(receiptPath: string, receipt: InstallReceipt): Promise<void> {
  const payload = `${JSON.stringify(receipt, null, 2)}\n`;
  await writeFileAtomic(receiptPath, payload);
}

export function assertNotActProtectedPath(relativePath: string): void {
  const segments = relativePath.split('/');
  for (const seg of segments) {
    if (seg === '.agentic-coding-toolkit' || seg.startsWith('act-')) {
      throw new Error(`Refusing to modify ACT-owned path: ${relativePath}`);
    }
  }
}

export async function createSnapshot({
  backupsDir,
  action,
  baseDir,
  previousReceipt,
  filesToBackup,
  createdPaths,
}: CreateSnapshotOptions): Promise<CreateSnapshotResult> {
  const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
  const snapshotId = `${stamp}-${action}-${randomUUID().slice(0, 8)}`;
  const snapshotDir = path.join(backupsDir, snapshotId);
  const filesDir = path.join(snapshotDir, 'files');

  await mkdir(filesDir, { recursive: true });

  const backedUp: SnapshotBackedUpFile[] = [];
  for (const relPath of [...new Set(filesToBackup)].sort()) {
    const absPath = resolveSafePath(baseDir, relPath);
    const st = await lstatOrNull(absPath);
    if (!st) continue;
    if (st.isSymbolicLink()) {
      continue;
    }
    const content = await readFile(absPath);
    const dest = path.join(filesDir, relPath);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
    backedUp.push({ path: relPath, sha256: sha256(content) });
  }

  const manifest: BackupSnapshot = {
    schemaVersion: RECEIPT_SCHEMA_VERSION,
    snapshotId,
    action,
    createdAt: new Date().toISOString(),
    previousReceipt,
    backedUp,
    createdPaths: [...new Set(createdPaths)].sort(),
  };

  await writeFileAtomic(
    path.join(snapshotDir, 'snapshot.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );

  return { snapshotId, snapshotDir, manifest };
}

export async function listSnapshots(backupsDir: string): Promise<string[]> {
  const st = await lstatOrNull(backupsDir);
  if (!st || !st.isDirectory()) return [];
  const entries = await readdir(backupsDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .reverse();
}

export async function removeEmptyParentDirs(filePath: string, stopDir: string): Promise<void> {
  let current = path.dirname(filePath);
  const normalizedStop = path.resolve(stopDir);
  while (
    current !== normalizedStop &&
    current.startsWith(`${normalizedStop}${path.sep}`)
  ) {
    try {
      const remaining = await readdir(current);
      if (remaining.length > 0) break;
      await rmdir(current);
      current = path.dirname(current);
    } catch {
      break;
    }
  }
}

export async function restoreSnapshot({
  backupsDir,
  snapshotId,
  baseDir,
  receiptPath,
  dryRun = false,
}: RestoreSnapshotOptions): Promise<RestoreSnapshotSummary> {
  const available = await listSnapshots(backupsDir);
  const firstAvailable = available[0];
  if (firstAvailable === undefined) {
    throw new Error(`No backup snapshots found under ${backupsDir}`);
  }
  const chosenId = snapshotId ?? firstAvailable;
  if (!available.includes(chosenId)) {
    throw new Error(`Snapshot "${chosenId}" not found under ${backupsDir}`);
  }

  const snapshotDir = path.join(backupsDir, chosenId);
  const snapshotJsonPath = path.join(snapshotDir, 'snapshot.json');
  const parsed = parseJsonText(await readFile(snapshotJsonPath, 'utf8'), snapshotJsonPath);
  const manifest = validateSnapshot(parsed, SYSTEM_NAME, RECEIPT_SCHEMA_VERSION, snapshotJsonPath);

  const summary: RestoreSnapshotSummary = {
    snapshotId: chosenId,
    actionRolledBack: manifest.action,
    removedCreated: [...manifest.createdPaths],
    restoredFiles: manifest.backedUp.map((item) => item.path),
    restoredReceipt: Boolean(manifest.previousReceipt),
    dryRun,
  };

  if (dryRun) {
    return summary;
  }

  for (const relPath of manifest.createdPaths) {
    assertNotActProtectedPath(relPath);
    const absPath = resolveSafePath(baseDir, relPath);
    const st = await lstatOrNull(absPath);
    if (st && st.isFile() && !st.isSymbolicLink()) {
      await rm(absPath);
      await removeEmptyParentDirs(absPath, baseDir);
    }
  }

  for (const item of manifest.backedUp) {
    assertNotActProtectedPath(item.path);
    const absTarget = resolveSafePath(baseDir, item.path);
    const backupFile = path.join(snapshotDir, 'files', item.path);
    const bytes = await readFile(backupFile);
    await writeFileAtomic(absTarget, bytes);
  }

  if (manifest.previousReceipt) {
    await writeReceipt(receiptPath, manifest.previousReceipt);
  } else {
    const st = await lstatOrNull(receiptPath);
    if (st && st.isFile() && !st.isSymbolicLink()) {
      await rm(receiptPath);
    }
  }

  return summary;
}

export async function findBrokenSymlinks(directory: string): Promise<string[]> {
  const broken: string[] = [];
  const rootStat = await lstatOrNull(directory);
  if (!rootStat) return broken;
  if (rootStat.isSymbolicLink()) {
    const targetStat = await statOrNull(directory);
    if (!targetStat) broken.push(directory);
    return broken;
  }
  if (!rootStat.isDirectory()) return broken;

  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const resolved = await statOrNull(full);
        if (!resolved) broken.push(full);
      } else if (entry.isDirectory()) {
        await walk(full);
      }
    }
  }

  await walk(directory);
  return broken.sort();
}
