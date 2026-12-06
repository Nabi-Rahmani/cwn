---
name: flutter-architect
description: "Use for single-feature Flutter Clean Architecture placement, 4-layer folder structure, dependency direction, composition root wiring, and feature scaffolding."
---

# Flutter Architect

Enforce CodeWithNabi Feature-First four-layer Clean Architecture (`domain/`, `data/`, `application/`, `presentation/`) defined in `standards/architecture.md` and `standards/coding.md`.

## Use When
- Deciding which layer or folder owns a new class, port, workflow, controller, or widget.
- Scaffolding a new Flutter feature or untangling cross-layer import violations.
- Reviewing whether a feature respects dependency direction, domain purity, and file modularity.

## Do Not Use When
- Cross-feature `core/` contracts, multi-app integration, or system ADRs → `system-architect`.
- Riverpod provider lifecycle, `ref.mounted`, or concurrency safety → `riverpod-expert`.
- UI styling, responsive desktop/mobile layout, RTL, or a11y → `frontend-architect`.
- Exception taxonomy or l10n failure mapping → `error-handling-expert`.
- Drift migrations/WAL or Supabase Postgres/RLS → `drift-expert` / `supabase-flutter`.

## Verify Project Context First
Before prescribing paths or limits, inspect the active repository:
1. Read `AGENTS.md` and `docs/project-context.md` (feature root `lib/features/` vs. `lib/src/feature/`, line cap e.g. `200` vs. `230`, and documented composition root).
2. Inspect `pubspec.yaml` / `pubspec.lock` for Dart, Flutter, Riverpod, Freezed, Drift, and localization packages.
3. Load only the matching specialist(s) for the layers touched — never load all agents blindly.

## Core Placement Contract
- **Canonical call chain:** `Widget → Controller → Application Use Case / Cohesive Workflow → Domain Port → Data Implementation`.
- **Domain (`domain/`):** Pure Dart entities, value objects, enums, policies, typed failure codes, and abstract ports (`*Repository`, `*Gateway`, `*Port`). Zero Flutter, UI, DB, HTTP, l10n, or Riverpod imports. No `Fake`/`Noop` implementations in `domain/`.
- **Data (`data/`):** Implements domain ports; owns local/remote data sources, DTO mappers, offline queues, and `data/sync/` orchestration. No business rules.
- **Application (`application/`):** Owns validation, business rules, and multi-step orchestration via use cases or cohesive workflows. Inject domain ports (and `Clock` for time-dependent logic).
- **Composition Root:** Default for new Flutter projects is `application/providers/`. Preserve existing documented composition roots in mature repositories; never relocate working providers purely for folder symmetry.
- **Presentation (`presentation/`):** Screens, public/local widget classes (no `Widget _buildFoo()` helper methods), view state, and thin bridge controllers. Never imports feature `data/` directly and never skips the controller to call repositories.

## Folder & File Hygiene
- Four logical layers are mandatory; omit genuinely empty physical folders when a feature has no `data/` or `application/` code.
- **4-file rule:** Once a folder reaches 4+ hand-written Dart files (ignoring `*.g.dart` / `*.freezed.dart`), organize by job type (`entities/`, `repositories/`, `controllers/`, `components/`, `local/`, `remote/`, `sync/`) or task subfolder.
- **Banned dump names:** `helpers/`, `utils/`, `misc/`, `stuff/`, `common/`, `shared/`, bare `widgets/`.
- Respect the project's configured line limit without artificially fragmenting cohesive code.

## Reference
Load `references/flutter/architecture-examples.md` only when concrete Riverpod 3 / Freezed 4 scaffolding templates are needed.

## Verification Checklist
- [ ] Dependency direction verified (`tool/check_architecture.sh` or project CI).
- [ ] Domain contains zero Flutter/SDK/l10n imports.
- [ ] Presentation does not import `data/` or bypass controllers.
- [ ] Project line cap and 4-file folderization rules respected.
