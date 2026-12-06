# OpenCode Adapter

- **Agent discovery:**
  - Project scope: `<project>/.opencode/agents/<name>.md`
  - Global scope: `<home>/.config/opencode/agents/<name>.md`
- **Skill discovery:**
  - Project scope: `<project>/.agents/skills/<skill>/SKILL.md`
  - Global scope: `<home>/.config/opencode/skills/<skill>/SKILL.md`
- **Project rules:** `AGENTS.md`.
- **Agent format:** Generated Markdown with YAML front-matter `description` and `mode: subagent` (stripping Claude-only keys).
- **ACT coexistence:** Upstream ACT OpenCode symlinks and hooks plugin under `~/.config/opencode/` remain untouched.
