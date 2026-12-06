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

export function parseFrontmatter(source: string, sourcePath: string): ParsedFrontmatter {
  const normalized = source.replaceAll('\r\n', '\n');
  if (!normalized.startsWith('---\n')) {
    throw new Error(`Missing YAML frontmatter: ${sourcePath}`);
  }
  const closing = normalized.indexOf('\n---\n', 4);
  if (closing === -1) {
    throw new Error(`Missing closing YAML frontmatter delimiter: ${sourcePath}`);
  }
  const rawMeta = normalized.slice(4, closing);
  const metadata: Record<string, string> = {};

  for (const line of rawMeta.split('\n')) {
    if (!line.trim()) continue;
    const match = /^([A-Za-z][A-Za-z0-9_-]*):\s+(.+)$/.exec(line);
    if (!match || match[1] === undefined || match[2] === undefined) {
      throw new Error(`Unsupported frontmatter line in ${sourcePath}: ${line}`);
    }
    const key = match[1];
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    metadata[key] = value;
  }

  const name = metadata['name'];
  const description = metadata['description'];
  if (!name || !description) {
    throw new Error(`Frontmatter requires both name and description: ${sourcePath}`);
  }

  const body = normalized.slice(closing + '\n---\n'.length).replace(/^\n+/, '');
  return {
    name,
    description,
    metadata,
    body,
  };
}

function escapeTomlMultiline(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"""', '\\"\\"\\"');
}

export function renderClaudeAgent(source: string, sourcePath: string, systemVersion = ''): string {
  const parsed = parseFrontmatter(source, sourcePath);
  const versionSuffix = systemVersion ? ` v${systemVersion}` : '';
  return [
    '---',
    `name: ${parsed.name}`,
    `description: ${JSON.stringify(parsed.description)}`,
    '---',
    `<!-- CWN-MANAGED: codewithnabi-engineering-system${versionSuffix} | source: ${sourcePath} | tracked in engineering-system-receipt.json -->`,
    '',
    parsed.body.endsWith('\n') ? parsed.body : `${parsed.body}\n`,
  ].join('\n');
}

export function renderOpenCodeAgent(source: string, sourcePath: string, systemVersion = ''): string {
  const parsed = parseFrontmatter(source, sourcePath);
  const versionSuffix = systemVersion ? ` v${systemVersion}` : '';
  return [
    '---',
    `description: ${JSON.stringify(parsed.description)}`,
    'mode: subagent',
    '---',
    `<!-- CWN-MANAGED: codewithnabi-engineering-system${versionSuffix} | source: ${sourcePath} | tracked in engineering-system-receipt.json -->`,
    '',
    parsed.body.endsWith('\n') ? parsed.body : `${parsed.body}\n`,
  ].join('\n');
}

export function renderCodexAgent(source: string, sourcePath: string, systemVersion = ''): string {
  const parsed = parseFrontmatter(source, sourcePath);
  const body = parsed.body.endsWith('\n') ? parsed.body : `${parsed.body}\n`;
  return [
    `# CWN-GENERATED: codewithnabi-engineering-system v${systemVersion}`,
    `# CWN-SOURCE: ${sourcePath}`,
    '# CWN-OWNERSHIP: managed via engineering-system-receipt.json (do not edit installed copy)',
    `name = ${JSON.stringify(parsed.name)}`,
    `description = ${JSON.stringify(parsed.description)}`,
    `developer_instructions = """\n${escapeTomlMultiline(body)}"""`,
    '',
  ].join('\n');
}

export function renderSpecialistsRouterSkill({
  agents,
  standards,
  references,
  templates,
  systemVersion,
}: RouterSkillInput): string {
  const agentRows = agents
    .map(
      (agent) =>
        `| \`${agent.name}\` | ${agent.description.replaceAll('|', '\\|')} | \`agents/${agent.filename}\` |`,
    )
    .join('\n');

  const standardList = standards.map((item) => `- \`${item}\``).join('\n');
  const referenceList = references.map((item) => `- \`${item}\``).join('\n');
  const templateList = templates.map((item) => `- \`${item}\``).join('\n');

  return [
    '---',
    'name: cwn-specialists',
    'description: "Progressive-loading router to CodeWithNabi canonical standards, 17 specialist engineering playbooks, modernized references, and templates. Use when applying 4-layer Clean Architecture, Riverpod 3, Drift, Supabase, security, testing, or multi-stack standards."',
    '---',
    `<!-- CWN-MANAGED: codewithnabi-engineering-system v${systemVersion} | generated router | tracked in engineering-system-receipt.json -->`,
    '',
    `# CodeWithNabi Engineering System Router (v${systemVersion})`,
    '',
    'This bundled skill provides provider-independent access to canonical standards, specialist playbooks, deep references, and templates inside the same directory.',
    '',
    '## Progressive Loading Rule',
    '1. Verify project `AGENTS.md`, `docs/project-context.md`, and lockfiles first.',
    '2. Load only the relevant standard(s) and 1–2 matching specialist files below.',
    '3. Load `references/` only when concrete code patterns are needed.',
    '4. CodeWithNabi `standards/architecture.md` overrides conflicting upstream ACT `folder-structure.md`.',
    '',
    '## Canonical Standards',
    standardList,
    '',
    '## 17 Specialist Playbooks',
    '',
    '| Specialist | Use For | File (relative to this skill) |',
    '|---|---|---|',
    agentRows,
    '',
    '## Deep References (Load On Demand)',
    referenceList,
    '',
    '## Standardized Templates',
    templateList,
    '',
  ].join('\n');
}
