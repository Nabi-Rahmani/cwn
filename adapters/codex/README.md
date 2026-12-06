# Codex CLI Adapter

- **Agent discovery:**
  - Project scope: `<project>/.codex/agents/<name>.toml`
  - Global scope: `<home>/.codex/agents/<name>.toml`
- **Skill discovery:**
  - Project scope: `<project>/.agents/skills/<skill>/SKILL.md`
  - Global scope: `<home>/.codex/skills/<skill>/SKILL.md`
- **Project rules:** `AGENTS.md`.
- **Agent format:** Generated TOML with `name`, `description`, and multiline `developer_instructions`. Canonical source remains Markdown under `agents/`.
- **ACT coexistence:** Upstream ACT Codex skills/agents in `~/.codex/` are never overwritten or removed by CWN.
