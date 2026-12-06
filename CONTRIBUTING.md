# Contributing to CWN CLI

Thank you for contributing to **CWN CLI** (`@codewithnabi/cwn`)!

## Development Prerequisites

- Node.js `>= 20.0.0` (zero runtime npm dependencies)
- Git
- Optional (only for Flutter/database pilots): Flutter SDK `3.47+`, Dart `3.13+`, Docker, `sqlite3`, `ffmpeg`

## Repository Structure

- `src/bin/cwn.ts` — Unified prototype-safe CLI dispatcher (compiled to `dist/bin/cwn.js`)
- `src/{core,adapters,installer,architecture,runtime,perf,review}/` — Strictly typed TypeScript modules (zero `any`, zero `@ts-ignore`, zero circular dependencies, zero runtime dependencies)
- `standards/` — Single source of truth for canonical engineering rules (never duplicated across agents)
- `agents/`, `skills/`, `references/`, `templates/`, `adapters/` — Provider-independent assets rendered for Claude Code, Codex, OpenCode, and Gemini
- `tests/` — Strictly typed TypeScript `node:test` verification suite (`*.test.ts`, including contract/validator, defect regression, and clean-room `npm pack` smoke tests)

## Required Local Checks Before Opening a Pull Request

```bash
npm ci
npm run typecheck
npm run build
npm run validate
npm test
npm pack --dry-run
```

## Contribution Rules

1. **Single Source of Truth:** Put canonical rules in `standards/` and link them from `agents/` or `skills/`; keep specialist agents concise and provider-independent (no hardcoded model names).
2. **Original & Open-Source Safe:** Never commit private project names, personal absolute paths, real secrets, or third-party proprietary code/prompts. Keep private denylist terms in gitignored `config/denylist.local.txt`.
3. **Cross-Platform CLI Portability & Strict Type Safety:** All CLI modules under `src/` must compile cleanly under strict `tsconfig.json` (zero `any`, zero `@ts-ignore`, zero unsafe bypass assertions, zero runtime npm dependencies) and work natively on macOS, Linux, and Windows without assuming `bash` or POSIX-only binaries.
4. **Honest Verification & Red-Green Proof:** Bug fixes and new guardrails must include deterministic red-green regression tests in `tests/`.
