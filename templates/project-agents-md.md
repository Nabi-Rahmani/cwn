# <Project Name> — AI Agent Engineering Rules

## 1. Instruction Precedence & Context

1. This `AGENTS.md` and `docs/project-context.md` (authoritative for this repo's paths, line cap, composition root, CI scripts, and domain constraints).
2. **CWN Engineering System** (`standards/architecture.md`, `coding.md`, `security.md`, `testing.md`, `definition-of-done.md`, `approval-gates.md`) — works standalone and overrides conflicting folder-structure guidance if optional third-party toolkits are installed.
3. **Optional External Skills** (e.g., upstream ACT `act-*` skills when installed, and official SDK skills).

> Symlink `CLAUDE.md -> AGENTS.md` (and `GEMINI.md -> AGENTS.md` if needed) so every AI CLI reads one canonical file.

## 2. Progressive Loading & Routing

Verify lockfiles (`pubspec.lock`, `pyproject.toml`, etc.) and `docs/project-context.md` before acting. Load **only** the specialists matching touched files:

| Task / Surface | Specialist / Skill |
|---|---|
| Ambiguous feature / assumptions | `cwn-grill` → `templates/specification.md` (or optional ACT `act-interview` / `act-create-spec`) |
| Feature 4-layer placement | `flutter-architect` |
| Cross-feature / `core/` / ADR | `system-architect` |
| Riverpod 3 providers / lifecycle | `riverpod-expert` |
| Drift SQLite / migrations / backup | `drift-expert` |
| Supabase Postgres / RLS / Edge Fns | `supabase-flutter` + `security-engineer` |
| Errors / l10n mapping | `error-handling-expert` |
| UI / desktop+mobile / RTL / a11y | `frontend-architect` |
| Tests / red-green / runtime seams | `testing-expert` |
| Independent verification & PR proof | `cwn-verify` → `cwn-evidence` → `cwn-review` |
| Pre-release / migration gate | `cwn-release` + human approval (`standards/approval-gates.md`) |

## 3. Repository Guardrails & CI

- **Architecture:** Feature-first 4-layer Clean Architecture (`domain/`, `data/`, `application/`, `presentation/`).
- **Line cap:** `<200 | 230>` lines per hand-written source file (see `docs/project-context.md`).
- **Composition root:** `<application/providers/ | documented project path>`.
- **Fast local gate:** `<./tool/ci.sh fast>`
- **Full merge gate:** `<./tool/ci.sh full>` (plus architecture and contract checks where configured).
- **Never** weaken CI, analyzer rules, or tests to pass a pipeline.

## 4. Mandatory Approval Gates

Stop and request explicit human approval before destructive git/DB actions, schema/RLS migrations, merges to `main`, adding runtime dependencies, major architectural shifts, or production releases.
