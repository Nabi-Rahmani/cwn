/**
 * Authoritative adapter registry for supported AI coding CLIs.
 *
 * Verified against locally installed CLI versions and upstream ACT v1.1.0:
 * - Claude Code (2.1.x): .claude/agents/*.md, .claude/skills/<skill>/SKILL.md
 * - Codex CLI (0.172.x): .codex/agents/*.toml, project .agents/skills/, global ~/.codex/skills/
 * - OpenCode (1.18.x):   project .opencode/agents/*.md & .agents/skills/,
 *                        global ~/.config/opencode/agents/*.md & ~/.config/opencode/skills/
 * - Gemini CLI (0.57.x) / Antigravity (1.5.x):
 *                        project .agents/skills/, global ~/.gemini/skills/
 *                        (discovers skills; specialist agents routed via cwn-specialists skill)
 */

export const SUPPORTED_TOOLS = Object.freeze(['claude', 'codex', 'opencode', 'gemini']);

export const ADAPTERS = Object.freeze({
  claude: Object.freeze({
    id: 'claude',
    label: 'Claude Code',
    agentFormat: 'claude-markdown',
    supportsNativeAgents: true,
    agents: Object.freeze({
      project: '.claude/agents',
      global: '.claude/agents',
    }),
    skills: Object.freeze({
      project: '.claude/skills',
      global: '.claude/skills',
    }),
    rulesFiles: Object.freeze(['CLAUDE.md', 'AGENTS.md']),
  }),
  codex: Object.freeze({
    id: 'codex',
    label: 'Codex CLI',
    agentFormat: 'codex-toml',
    supportsNativeAgents: true,
    agents: Object.freeze({
      project: '.codex/agents',
      global: '.codex/agents',
    }),
    skills: Object.freeze({
      project: '.agents/skills',
      global: '.codex/skills',
    }),
    rulesFiles: Object.freeze(['AGENTS.md']),
  }),
  opencode: Object.freeze({
    id: 'opencode',
    label: 'OpenCode',
    agentFormat: 'opencode-markdown',
    supportsNativeAgents: true,
    agents: Object.freeze({
      project: '.opencode/agents',
      global: '.config/opencode/agents',
    }),
    skills: Object.freeze({
      project: '.agents/skills',
      global: '.config/opencode/skills',
    }),
    rulesFiles: Object.freeze(['AGENTS.md']),
  }),
  gemini: Object.freeze({
    id: 'gemini',
    label: 'Gemini CLI / Antigravity',
    agentFormat: 'skill-router',
    supportsNativeAgents: false,
    agents: Object.freeze({
      project: null,
      global: null,
    }),
    skills: Object.freeze({
      project: '.agents/skills',
      global: '.gemini/skills',
    }),
    rulesFiles: Object.freeze(['AGENTS.md', 'GEMINI.md']),
  }),
});

export function normalizeTools(rawTools) {
  const tokens = [];
  for (const item of rawTools ?? []) {
    for (const part of String(item).split(',')) {
      const trimmed = part.trim().toLowerCase();
      if (trimmed) tokens.push(trimmed);
    }
  }
  if (tokens.length === 0) {
    throw new Error(`At least one --tool is required (${SUPPORTED_TOOLS.join(', ')}, or all).`);
  }
  const expanded = [];
  for (const token of tokens) {
    if (token === 'all') {
      expanded.push(...SUPPORTED_TOOLS);
    } else if (token === 'antigravity' || token === 'agy') {
      expanded.push('gemini');
    } else if (SUPPORTED_TOOLS.includes(token)) {
      expanded.push(token);
    } else {
      throw new Error(
        `Unsupported tool "${token}". Supported: ${SUPPORTED_TOOLS.join(', ')}, antigravity, all.`,
      );
    }
  }
  return [...new Set(expanded)].sort();
}
