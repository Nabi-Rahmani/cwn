/**
 * Shared cross-platform filesystem, path, direct-run, and Git boundary utilities.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { lstat, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getErrorCode } from './errors.js';

export function resolvePackageRoot(metaUrl: string): string {
  let current = path.dirname(fileURLToPath(metaUrl));
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(path.join(current, 'package.json')) && existsSync(path.join(current, 'VERSION'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(path.dirname(fileURLToPath(metaUrl)), '..', '..');
}

export async function lstatOrNull(targetPath: string): Promise<Stats | null> {
  try {
    return await lstat(targetPath);
  } catch (err: unknown) {
    const code = getErrorCode(err);
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

export async function statOrNull(targetPath: string): Promise<Stats | null> {
  try {
    return await stat(targetPath);
  } catch (err: unknown) {
    const code = getErrorCode(err);
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

export function canonicalFsPath(targetPath: string): string {
  const resolved =
    typeof realpathSync.native === 'function' ? realpathSync.native(targetPath) : realpathSync(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function isDirectRun(metaUrl: string, argv1: string | undefined = process.argv[1]): boolean {
  if (!argv1) return false;
  try {
    return canonicalFsPath(argv1) === canonicalFsPath(fileURLToPath(metaUrl));
  } catch {
    return path.resolve(argv1) === fileURLToPath(metaUrl);
  }
}

export async function readVersionFile(sourceRoot: string): Promise<string> {
  return (await readFile(path.join(sourceRoot, 'VERSION'), 'utf8')).trim();
}

/**
 * Reads the short HEAD commit SHA ONLY when `sourceRoot` itself is a Git repository root.
 * Never walks up to unrelated parent repositories (such as `/opt/homebrew/.git`).
 */
export function readGitCommit(sourceRoot: string): string | null {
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
    const sha = execFileSync('git', ['-C', sourceRoot, 'rev-parse', '--short', 'HEAD'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    return sha || null;
  } catch {
    return null;
  }
}
