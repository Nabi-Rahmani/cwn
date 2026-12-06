/**
 * Shared cross-platform filesystem, path, direct-run, and Git boundary utilities.
 */
import type { Stats } from 'node:fs';
export declare function resolvePackageRoot(metaUrl: string): string;
export declare function lstatOrNull(targetPath: string): Promise<Stats | null>;
export declare function statOrNull(targetPath: string): Promise<Stats | null>;
export declare function canonicalFsPath(targetPath: string): string;
export declare function isDirectRun(metaUrl: string, argv1?: string | undefined): boolean;
export declare function readVersionFile(sourceRoot: string): Promise<string>;
/**
 * Reads the short HEAD commit SHA ONLY when `sourceRoot` itself is a Git repository root.
 * Never walks up to unrelated parent repositories (such as `/opt/homebrew/.git`).
 */
export declare function readGitCommit(sourceRoot: string): string | null;
