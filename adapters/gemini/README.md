# Gemini CLI / Antigravity Adapter

- **Skill discovery (primary customization mechanism):**
  - Project scope: `<project>/.agents/skills/<skill>/SKILL.md`
  - Global scope: `<home>/.gemini/skills/<skill>/SKILL.md`
- **Project rules:** `AGENTS.md` (and optional `GEMINI.md -> AGENTS.md`).
- **Specialist access:** Gemini CLI and Antigravity use progressive-disclosure **Skills** rather than `.claude/agents/*.md`. The installer generates the `cwn-specialists` skill (identical across tools for shared `.agents/skills/` safety) bundling:
  - Concise task-routing index in `cwn-specialists/SKILL.md`
  - All 17 specialist playbooks under `cwn-specialists/agents/`
  - All 6 canonical `standards/`, 5 `references/`, and 8 `templates/`
- **ACT coexistence:** Upstream ACT symlinks (`act-*`) in `~/.gemini/skills/` remain untouched.
