/**
 * SHA-256 ownership receipt, conflict safety, backup snapshots, and atomic rollback.
 * Zero external dependencies.
 */
import type { BackupSnapshot, InstallReceipt, InstallScope } from '../core/contracts.js';
import { lstatOrNull, statOrNull } from '../core/fs-utils.js';
export { lstatOrNull, statOrNull };
export declare const RECEIPT_SCHEMA_VERSION = 1;
export declare const SYSTEM_NAME = "codewithnabi-engineering-system";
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
export declare function sha256(content: string | Buffer): string;
export declare function normalizedRelative(base: string, target: string): string;
export declare function resolveSafePath(base: string, relativePath: string): string;
export declare function stateDirFor({ scope, projectRoot, homeDir }: ScopePathOptions): string;
export declare function receiptPathFor(opts: ScopePathOptions): string;
export declare function backupsDirFor(opts: ScopePathOptions): string;
export declare function readReceipt(receiptPath: string): Promise<InstallReceipt | null>;
export declare function writeFileAtomic(targetPath: string, data: string | Buffer): Promise<void>;
export declare function writeReceipt(receiptPath: string, receipt: InstallReceipt): Promise<void>;
export declare function assertNotActProtectedPath(relativePath: string): void;
export declare function createSnapshot({ backupsDir, action, baseDir, previousReceipt, filesToBackup, createdPaths, }: CreateSnapshotOptions): Promise<CreateSnapshotResult>;
export declare function listSnapshots(backupsDir: string): Promise<string[]>;
export declare function removeEmptyParentDirs(filePath: string, stopDir: string): Promise<void>;
export declare function restoreSnapshot({ backupsDir, snapshotId, baseDir, receiptPath, dryRun, }: RestoreSnapshotOptions): Promise<RestoreSnapshotSummary>;
export declare function findBrokenSymlinks(directory: string): Promise<string[]>;
