# Canonical Architecture Standard

> **Single Source of Truth.** Specialist agents reference this contract instead of duplicating layer rules.

## 1. Instruction Precedence

When rules from multiple sources overlap, apply this exact order:

1. **Project Context** (`AGENTS.md` and `docs/project-context.md` in the active repository — repo facts, line caps, composition root overrides, local CI scripts).
2. **CodeWithNabi Standards** (`standards/*.md`) — **explicitly overrides** upstream ACT `folder-structure.md` where ACT recommends 3-layer or hybrid type-first layouts.
3. **Upstream ACT v1.1.0 (`act-*`) & Official SDK Skills** — workflow mechanics, TDD, robot testing, worktrees, and SDK breaking changes.

## 2. Four-Layer Feature-First Clean Architecture

Every feature follows four logical layers (`domain`, `data`, `application`, `presentation`), supported by truly cross-feature infrastructure in `core/`.

```text
Widget
  → Controller (thin UI bridge + AsyncValue / view state; ref.mounted safe)
    → Application Use Case / Cohesive Workflow (WHAT happens)
      → Domain Port (pure abstract contract)
        → Data Implementation (HOW: DB, API, sync, native/OS adapters)
```

### Layer Dependency Matrix (Non-Negotiable)

| Layer | Owns | May Depend On | Must NOT Depend On |
|---|---|---|---|
| `domain/` | Entities, value objects, enums, policies, failure codes, abstract ports (`*Repository`, `*Gateway`, `*Port`) | Pure standard library, immutable annotation metadata, other `domain/` types | UI framework (`package:flutter`, `dart:ui`), state container, DB/ORM, remote SDKs, localization widgets, `data/`, `application/`, `presentation/` |
| `data/` | Repository/port implementations, local & remote data sources, DTOs/mappers, offline queues, sync orchestration (`data/sync/`), native/OS bridges | `domain/`, `core/`, persistence/network/platform packages | `presentation/`, business-rule decisions ("should user be allowed X?") |
| `application/` | Use cases, cohesive workflows, validation, multi-step business orchestration, composition root providers | `domain/` ports & models, `core/` contracts | Concrete `data/` classes (except inside the composition root), `presentation/` |
| `presentation/` | Screens, widgets, view-state models, thin bridge controllers | `application/`, `domain/` models/enums/failure codes for display, `core/` UI/theme/l10n | Feature `data/` directly, raw SDK/DB clients, business rules, sync timers |
| `core/` | Cross-feature shared infrastructure (database bootstrap, theme, routing shell, monitoring bridge, clock, shared widgets) | Standard/framework libraries and domain contracts | Feature-specific business rules or concrete feature internals |

## 3. Resolved Architectural Decisions

### Use Cases vs. Cohesive Workflows
- Controllers call **application use cases or cohesive workflows** — never repositories, data sources, or god services that mix unrelated domains.
- Prefer one focused use case per distinct business intent when orchestration is non-trivial.
- Allow a cohesive workflow class to group 2–5 tightly related intents for one aggregate rather than creating trivial single-line pass-through classes and providers.

### Composition Root Policy
- **Default for new Flutter projects:** `application/providers/` (or `application/providers/<feature>_providers.dart`) is the sole composition root allowed to import concrete `data/` implementations and bind them to `domain/` ports.
- **Mature repositories:** Preserve explicitly documented project-specific composition roots (recorded in `docs/project-context.md`). Do **not** relocate hundreds of working providers merely for folder symmetry.

### Domain Purity vs. Localization
- Domain failures are framework-independent (e.g., `sealed class DomainFailure` or `enum FailureCode` + `ErrorRecoveryAction`).
- **Presentation** maps domain failures to localized user copy (`slang` or `AppLocalizations`).
- Never import generated localization classes into `domain/` and never render raw `e.toString()` or developer `message` strings to end users.

### Folderization & Empty Layers
- Physical directories are **not** mandatory when a layer is genuinely unused (e.g., omit `data/` on a purely static UI feature).
- **4-file rule:** When a folder reaches **4+ hand-written source files** (excluding `*.g.dart` / `*.freezed.dart`), group them by job type (`entities/`, `repositories/`, `controllers/`, `components/`, `local/`, `remote/`, `sync/`) or task name (`checkout/`, `backup_restore/`).
- **Banned dump folder names:** `helpers/`, `utils/`, `misc/`, `stuff/`, `common/`, `shared/`, bare `widgets/`.

## 4. Multi-Stack Adaptation (Python / FastAPI / Rust / AI)

The same four logical boundaries apply outside Flutter:
- **Domain**: Pure models, domain invariants, typed error codes, abstract repository/provider protocols (`typing.Protocol` / Rust traits).
- **Application**: Use-case services, RAG/agent orchestration pipelines, policy checks.
- **Data / Infrastructure**: SQLAlchemy/Postgres/Supabase adapters, vector stores, LLM clients, external HTTP clients.
- **Interface / Presentation**: FastAPI routers, Pydantic request/response schemas, CLI commands, error-to-HTTP mappers.
