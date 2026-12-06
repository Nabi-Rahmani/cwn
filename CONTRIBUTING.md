# Contributing to CWN CLI

Thank you for contributing to **CWN CLI** (`@codewithnabi/cwn`)!

## Development Prerequisites

- Node.js `>= 20.0.0` (zero runtime npm dependencies)
- Git
- Optional (only for Flutter/database pilots): Flutter SDK `3.47+`, Dart `3.13+`, Docker, `sqlite3`, `ffmpeg`

## Repository Structure

- `bin/cwn.mjs` — Unified cross-platform CLI entrypoint
- `tool/lib/` — Installer, receipt/snapshot manager, validator, architecture guardrail, runtime verifier, performance analyzer/runner, and automated review gate
- `standards/` — Single source of truth for canonical engineering rules (never duplicated across agents)
- `agents/`, `skills/`, `references/`, `templates/`, `adapters/` — Provider-independent assets rendered for Claude Code, Codex, OpenCode, and Gemini
- `tests/` — Automated `node:test` verification suite (including clean-room `npm pack` smoke tests)

## Required Local Checks Before Opening a Pull Request

```bash
npm run validate
npm test
npm pack --dry-run
```

## Contribution Rules

1. **Single Source of Truth:** Put canonical rules in `standards/` and link them from `agents/` or `skills/`; keep specialist agents concise and provider-independent (no hardcoded model names).
2. **Original & Open-Source Safe:** Never commit private project names, personal absolute paths, real secrets, or third-party proprietary code/prompts. Keep private denylist terms in gitignored `config/denylist.local.txt`.
3. **Cross-Platform CLI Portability:** All CLI commands in `bin/` and `tool/lib/` must work natively on macOS, Linux, and Windows without assuming `bash` or POSIX-only binaries.
4. **Honest Verification & Red-Green Proof:** Bug fixes and new guardrails must include deterministic red-green regression tests in `tests/`.
