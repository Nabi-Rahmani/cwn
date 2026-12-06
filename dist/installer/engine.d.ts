#!/usr/bin/env node
/**
 * CodeWithNabi Engineering System — Multi-Provider Installer & Lifecycle Engine
 */
import type { DoctorReport, InstallScope, ToolId } from '../core/contracts.js';
import { ConflictError } from '../core/errors.js';
import { readGitCommit } from '../core/fs-utils.js';
export { ConflictError, readGitCommit };
export declare const REPO_ROOT: string;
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
export declare function buildDesiredPlan({ sourceRoot, scope, projectRoot, homeDir, tools, }: BuildPlanOptions): Promise<DesiredPlan>;
export declare function runInstall({ action, sourceRoot, scope, projectRoot, homeDir, tools, dryRun, backupConflicts, }: RunInstallOptions): Promise<InstallResult>;
export declare function runUninstall({ scope, projectRoot, homeDir, tools, dryRun, }: RunUninstallOptions): Promise<UninstallResult>;
export declare function runDoctor({ sourceRoot, scope, projectRoot, homeDir, }?: RunDoctorOptions): Promise<DoctorReport>;
export declare function runInstallerCli(argv: readonly string[]): Promise<number>;
