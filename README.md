# CWN CLI (`@codewithnabi/cwn`)

**AI-assisted engineering infrastructure for professional Flutter, Dart, Riverpod, Drift, and Supabase development.**

CWN CLI complements **Claude Code**, **Codex CLI**, **Gemini / Antigravity**, and **OpenCode** with canonical engineering standards, 17 specialist agents, 9 lifecycle skills, executable 4-layer Clean Architecture guardrails, isolated Flutter runtime verification, profile/release performance benchmarking, and risk-based automated review gates — authored in strict TypeScript and shipped as a compiled, zero-runtime-dependency Node.js (`>= 20`) CLI.

> **Standalone & Optional Coexistence:** CWN CLI works **100% standalone** with zero third-party toolkit dependencies. If you separately own and use the upstream Agentic Coding Toolkit (ACT), CWN detects it read-only and never overwrites ACT paths. CWN never redistributes third-party proprietary skills or toolkits.

---

## Quick Start

### 1. Install the CLI *(writes zero AI configs during npm install)*

```bash
# Option 1 — From a verified GitHub Release tarball:
curl -fsSLO https://github.com/Nabi-Rahmani/cwn/releases/download/v1.6.0/codewithnabi-cwn-1.6.0.tgz
curl -fsSLO https://github.com/Nabi-Rahmani/cwn/releases/download/v1.6.0/SHA256SUMS.txt
shasum -a 256 -c SHA256SUMS.txt   # Linux: sha256sum -c SHA256SUMS.txt
npm install -g ./codewithnabi-cwn-1.6.0.tgz

# Option 2 — Directly from the tagged GitHub repository (pre-compiled dist/, zero compiler required):
npm install -g github:Nabi-Rahmani/cwn#v1.6.0

# Option 3 — From npm (once published under @codewithnabi/cwn):
npm install -g @codewithnabi/cwn
```

Verify the installed executable:

```bash
cwn --version
cwn --help
```

### 2. Explicitly Install Agents, Skills & Standards

CWN separates package installation from configuration changes — nothing is written to `~/.claude`, `~/.codex`, `~/.gemini`, or `~/.config/opencode` until you run `cwn install`:

```bash
# Preview changes without writing
cwn install --tool all --scope global --dry-run

# Install globally across Claude Code, Codex, OpenCode, and Gemini
cwn install --tool all --scope global

# Verify SHA-256 integrity, drift, and broken symlinks
cwn doctor --scope global
```

### 3. Use Inside Any Flutter / Dart Project

```bash
# Scaffold AGENTS.md, docs/project-context.md, and .cwn/config.json safely
cwn init --root .

# Enforce 4-layer Clean Architecture, domain purity, line caps & Riverpod 3 ref.mounted safety
cwn check --root . --max-lines 200 --strict-warnings

# Run isolated Flutter/Maestro runtime verification with screenshots, video & SQLite PRAGMA checks
cwn runtime --app-dir . --target macos --test integration_test/app_runtime_test.dart --record-reel --verify-sqlite --json

# Run profile/release performance benchmarks & regression comparisons (never debug timings)
cwn perf --suite startup --app-dir . --target macos --runs 5 --warmup 1 --out baseline-startup.json
cwn perf --suite compare --baseline baseline-startup.json --candidate candidate-startup.json --out compare.json

# Run risk-based automated review & evidence-based quality gates (local reports only; never pushes/merges)
cwn review --repo . --base main --head HEAD --analyze-cmd "flutter analyze" --test-cmd "flutter test" --out-dir .tmp/review-gate
```

### 4. Safe Updates, Rollback & Uninstall

```bash
# After upgrading the npm package, explicitly update managed agent/skill files (creates backup snapshot first)
cwn update --tool all --scope global --dry-run
cwn update --tool all --scope global

# Roll back latest (or named --snapshot <id>) backup snapshot
cwn rollback --scope global

# Safely remove unchanged CWN-managed files only (preserves unrelated user & ACT files)
cwn uninstall --tool all --scope global
```

---

## Complete Command Reference

| Command | Purpose |
|---|---|
| `cwn --help` / `cwn help [cmd]` | Display top-level or per-command usage |
| `cwn --version` | Display installed CWN CLI version |
| `cwn install` | Install canonical agents, skills, standards, references & templates (`project` or `global` scope) |
| `cwn update` | Update managed files with automatic pre-update backup snapshot |
| `cwn doctor` | Verify SHA-256 receipt integrity, version drift, broken symlinks & optional ACT coexistence |
| `cwn init` | Safely scaffold `AGENTS.md`, `docs/project-context.md`, and `.cwn/config.json` (never overwrites without `--force`) |
| `cwn check` | Run deterministic 4-layer Clean Architecture & Riverpod 3 static guardrails |
| `cwn runtime` | Run isolated Flutter `integration_test` / Maestro runtime verification with visual & SQLite evidence |
| `cwn perf` | Run `--profile`/`--release` startup, UI scroll, `leak_tracker`, Dart AOT SQLite, PostgreSQL Docker, binary size & `compare` suites |
| `cwn review` | Run behavior-based Tier 1–3 risk classification, commit-SHA evidence freshness, anti-forgery, AC traceability & local PR/approval briefs |
| `cwn rollback` | Restore latest or named backup snapshot atomically |
| `cwn uninstall` | Safely uninstall unchanged managed files only |

*(Legacy `./tool/*.sh` wrapper scripts remain preserved in the repository for backward compatibility.)*

---

## Repository Layout

| Directory | Contents |
|---|---|
| `src/bin/` | Unified prototype-safe CLI dispatcher (`src/bin/cwn.ts`) compiled to `dist/bin/cwn.js` |
| `src/core/` | Strict domain contracts (`contracts.ts`), structured errors (`errors.ts`), runtime schema validators (`validators.ts`), FS/git helpers (`fs-utils.ts`), and canonical repository validator (`validate.ts`) |
| `src/adapters/`, `src/installer/`, `src/architecture/`, `src/runtime/`, `src/perf/`, `src/review/` | Strictly typed TypeScript modules compiled to `dist/` with `.d.ts` declarations and clean relative `.js.map` source maps (zero runtime dependencies) |
| `standards/` | 9 canonical rules (architecture, coding, security, testing, runtime verification, performance benchmarking, automated review gates, definition of done, approval gates) |
| `agents/` | 17 concise, provider-independent specialist agents (no hardcoded models) |
| `skills/` | 9 reusable lifecycle skills (`cwn-grill`, `cwn-runtime`, `cwn-perf`, `cwn-verify`, `cwn-evidence`, `cwn-review`, `cwn-release`, `cwn-retro`, `cwn-guardrails`) |
| `references/` | 7 progressive-loaded technical references (Flutter, Riverpod 3, runtime verification, performance benchmarking, Drift migrations/WAL/backup, Supabase pgTAP contracts) |
| `templates/` | 9 standardized templates (project `AGENTS.md`, project context, spec, work item, verification reports, PR evidence, ADR, retrospective) |
| `adapters/` | Multi-provider format specs (Claude Code, Codex TOML, OpenCode, Gemini/Antigravity) |
| `tests/` | Strictly typed TypeScript test suite (`*.test.ts`) covering unit, validation, contract/validator boundaries, defect regressions, guardrail, runtime, performance, review-gate, installer, rollback & clean-room `npm pack` smoke tests |

---

## Compatibility Matrices (CLI OS vs. Flutter Runtime Platforms)

### 1. CWN CLI Operating System Compatibility (Node.js `>= 20`)

| OS / Shell | CLI Commands (`init`, `install`, `update`, `doctor`, `check`, `review`, `rollback`, `uninstall`) | Verification Status |
|---|---|---|
| **macOS** (`zsh` / `bash`) | Supported | **Verified locally for `v1.6.0`** (clean-room `npm pack`, tagged Git install, spaces & Unicode paths, non-admin install); remote `macos-latest` CI `PENDING_REMOTE_PUSH` (`v1.5.1` verified 2/2) |
| **Linux** (`bash` / `sh`) | Supported | `v1.6.0` remote `ubuntu-latest` CI `PENDING_REMOTE_PUSH` (`v1.5.1` verified 2/2 on Node `20` & `22`) |
| **Windows** (PowerShell / CMD) | Supported (`shell: true`, `where`, POSIX receipt paths, zero `bash` requirement) | `v1.6.0` remote `windows-latest` CI `PENDING_REMOTE_PUSH` (`v1.5.1` verified 2/2 on Node `20` & `22`) |

> **CLI vs. Flutter Runtime Scope:** Passing all 6 GitHub Actions CI jobs verifies **CWN CLI portability** on macOS, Linux, and Windows. Native **Windows Desktop Flutter application runtime automation** still requires separate Windows Flutter host verification (see matrix below).

### 2. Flutter Runtime & Performance Verification Platform Matrix

| Platform | Functional Runtime (`cwn runtime`) | Performance Verification (`cwn perf`) | Scope & Honesty Caveat |
|---|---|---|---|
| **macOS Desktop** | **Verified** (`host` isolation, PNG screenshots, `ffmpeg` reel) | **Verified** (`--profile` startup/UI/CPU/RSS, `leak_tracker`, Dart AOT SQLite, `--release --analyze-size`) | Desktop timings do not extrapolate to mobile |
| **Android ARM64 Emulator** | **Verified** (`app_sandbox`, Maestro, continuous video) | **Verified** (`--profile` startup/UI, `--release --analyze-size`) | **Same-AVD relative regression tracking only** — NOT physical customer phone performance |
| **iOS Simulator** | **Verified** (`host`, Maestro, continuous video) | **Deterministic only** (`leaks`, `--release --no-codesign --analyze-size`); timings **`UNVERIFIED`** | Flutter iOS Simulator supports `debug` mode only (`UNSUPPORTED_PROFILE_TARGET`) |
| **Disposable PostgreSQL (Docker)** | N/A | **Verified** (`127.0.0.1` ephemeral container, `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`, `BEGIN ... ROLLBACK`) | Never targets production Supabase or customer databases |
| **Windows Desktop** | **`UNVERIFIED`** | **`UNVERIFIED`** | Requires native Windows Flutter host pilot |
| **Physical iPhone / Android / Printers** | **`UNVERIFIED`** | **`UNVERIFIED`** | Requires physical device/hardware testing |

---

## Local Verification (Contributors)

```bash
npm ci
npm run typecheck
npm run build
npm run validate
npm test
npm pack --dry-run
```

> **Distribution Strategy (Option B):** `dist/` is built reproducibly from `src/` via `npm run build` (using dev-only `typescript` and `@types/node` — zero runtime dependencies, zero `prepare`/`postinstall` scripts). Compiled `dist/` artifacts (`.js`, `.d.ts`, and relative `.js.map` source maps without `sourcesContent`) are shipped in release tarballs and tagged public GitHub exports so end-user installation never requires a TypeScript compiler.

See [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md), [CHANGELOG.md](CHANGELOG.md), and [LICENSE](LICENSE).
