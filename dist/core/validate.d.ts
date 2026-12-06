#!/usr/bin/env node
/**
 * Canonical repository validator for codewithnabi-engineering-system.
 * Checks version consistency, manifest completeness, agent/skill frontmatter & size caps,
 * denylist terms, dead internal references, unsafe Dart code blocks, and adapter generation.
 */
export declare const REPO_ROOT: string;
export interface RepositoryValidationStats {
    agents: number;
    skills: number;
    standards: number;
    references: number;
    templates: number;
    totalAgentLines: number;
}
export interface RepositoryValidationReport {
    readonly ok: boolean;
    readonly version: string;
    readonly stats: Readonly<RepositoryValidationStats>;
    readonly errors: readonly string[];
}
export declare function validateRepository(rootDir?: string): Promise<RepositoryValidationReport>;
export declare function runValidateCli(): Promise<number>;
