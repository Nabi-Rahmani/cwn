#!/usr/bin/env node
/**
 * Safe, conflict-aware Flutter/Dart project initializer (`cwn init`).
 * Scaffolds AGENTS.md, docs/project-context.md, and .cwn/config.json from canonical templates.
 * Never overwrites existing user files unless --force is explicitly passed.
 */
import type { InstallResult } from './engine.js';
export interface ProjectInitOptions {
    readonly projectRoot?: string;
    readonly sourceRoot?: string;
    readonly homeDir?: string;
    readonly projectName?: string;
    readonly maxLines?: number;
    readonly install?: boolean;
    readonly tools?: readonly string[];
    readonly dryRun?: boolean;
    readonly force?: boolean;
}
export interface ProjectInitResult {
    readonly ok: true;
    readonly dryRun: boolean;
    readonly version: string;
    readonly projectRoot: string;
    readonly projectName: string;
    readonly created: readonly string[];
    readonly overwritten: readonly string[];
    readonly skippedExisting: readonly string[];
    readonly installResult: InstallResult | null;
}
export declare function runProjectInit(rawOpts?: ProjectInitOptions): Promise<ProjectInitResult>;
export declare function runProjectInitCli(argv: readonly string[]): Promise<number>;
