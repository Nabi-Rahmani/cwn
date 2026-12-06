# Claude Code Adapter

- **Agent discovery:**
  - Project scope: `<project>/.claude/agents/<name>.md`
  - Global scope: `<home>/.claude/agents/<name>.md`
- **Skill discovery:**
  - Project scope: `<project>/.claude/skills/<skill>/SKILL.md`
  - Global scope: `<home>/.claude/skills/<skill>/SKILL.md`
- **Project rules:** `CLAUDE.md -> AGENTS.md` symlink recommended.
- **Agent format:** Markdown with clean YAML front-matter (`name`, `description`). No hardcoded `model:` so Claude Code inherits the user's configured model cleanly.
- **ACT coexistence:** Upstream `act-*` skills remain untouched; CWN installs only `cwn-*` skills and receipt-tracked agents.
