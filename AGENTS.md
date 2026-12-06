# CodeWithNabi Engineering System — Repository Rules

This repository is the **single canonical source of truth** for CodeWithNabi engineering standards, 17 specialist agents, 7 lifecycle workflow skills, technical references, templates, multi-provider adapters, and portable guardrails.

## Governing Principles

1. **Canonical source only**: Edit files here (`standards/`, `agents/`, `skills/`, `references/`, `templates/`, `tool/`). Never edit generated or installed adapter outputs as a second source of truth.
2. **Compose with ACT v1.1.0**: Never fork, modify, or duplicate upstream ACT (`~/.agentic-coding-toolkit`). Where ACT's generic `folder-structure.md` conflicts with `standards/architecture.md`, `standards/architecture.md` wins.
3. **Zero project leakage**: Canonical files under `standards/`, `agents/`, `skills/`, and `references/` must stay free of project-specific facts, machine paths, hardcoded model IDs, or deprecated APIs (enforced by `config/denylist.txt` and `tool/validate.sh`).
4. **Progressive context loading**: Keep agents concise (target <= 120 lines; hard cap 160 lines). Put long code walkthroughs in `references/` and repeatable multi-step procedures in `skills/`.
5. **Executable enforcement over prose**: Whenever a recurring failure is fixed, add a check to `tool/validate.sh`, `tool/check_architecture.sh`, or `tests/`.
6. **Verify before committing**: Run `./tool/validate.sh` and `npm test` after every change.
