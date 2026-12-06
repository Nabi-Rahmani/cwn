/**
 * Strict frontmatter parsing and provider-specific agent/skill renderers.
 * Zero external dependencies.
 */
export interface ParsedFrontmatter {
    readonly name: string;
    readonly description: string;
    readonly metadata: Readonly<Record<string, string>>;
    readonly body: string;
}
export interface RouterAgentSummary {
    readonly name: string;
    readonly filename: string;
    readonly description: string;
}
export interface RouterSkillInput {
    readonly agents: readonly RouterAgentSummary[];
    readonly standards: readonly string[];
    readonly references: readonly string[];
    readonly templates: readonly string[];
    readonly systemVersion: string;
}
export declare function parseFrontmatter(source: string, sourcePath: string): ParsedFrontmatter;
export declare function renderClaudeAgent(source: string, sourcePath: string, systemVersion?: string): string;
export declare function renderOpenCodeAgent(source: string, sourcePath: string, systemVersion?: string): string;
export declare function renderCodexAgent(source: string, sourcePath: string, systemVersion?: string): string;
export declare function renderSpecialistsRouterSkill({ agents, standards, references, templates, systemVersion, }: RouterSkillInput): string;
