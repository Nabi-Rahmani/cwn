# Canonical Coding Standard

## 1. Verify Repo Facts & Installed Versions First

Before writing or reviewing code, inspect the actual repository rather than relying on memory or older notes:
- Read project `AGENTS.md` and `docs/project-context.md` (if present).
- Verify installed SDK and dependency versions from lockfiles (`pubspec.yaml` / `pubspec.lock`, `pyproject.toml`, `Cargo.toml`, `package.json`).
- Verify real folder paths (`lib/features/` vs. `lib/src/feature/`, `tool/` vs. `tools/`, `.github/workflows/`).

## 2. File Size & Modularity

- Respect each project's configured line limit (documented in `AGENTS.md` / `docs/project-context.md` and enforced by CI):
  - **Default for new projects:** `230` lines per hand-written source file (excluding generated `*.g.dart`, `*.freezed.dart`).
  - **Project overrides:** Always obey stricter project caps (e.g., `200` lines where enforced by project CI).
- **No artificial splitting:** Split files along real responsibility boundaries (screen shell, state sections, reusable components, sub-policies). Never scatter tightly cohesive logic across meaningless fragments just to satisfy a counter.

## 3. Flutter & Dart Modernity Rules

- **Riverpod 3+:**
  - Use `Ref` (never deprecated generated `*Ref` subclasses).
  - Use `Notifier` / `AsyncNotifier` (never removed `AutoDisposeAsyncNotifier` or legacy `StateProvider` / `StateNotifierProvider`).
  - Use `.value` (never removed `.valueOrNull`).
  - Always check `if (!ref.mounted) return;` before mutating `state` after any `await`.
  - Release every timer, stream subscription, socket, or controller via `ref.onDispose`.
- **Freezed 3/4+:** Declare Freezed model classes as `abstract class` or `sealed class`.
- **Widget Composition:**
  - Never create `Widget _buildSection()` helper methods; extract `StatelessWidget` or `ConsumerWidget` classes instead (preserves rebuild boundaries and `const` optimization).
  - Private widget classes (`class _Section extends StatelessWidget`) are permitted when strictly screen-local and the file remains well within its line cap; extract public widgets into task folders when reused or growing.
- **Determinism:**
  - Inject a `Clock` abstraction into domain/application code instead of calling `DateTime.now()` directly when behavior depends on time.
  - Avoid global mutable singletons (`static late Instance`). Wire configuration through DI / providers.
- **Logging:**
  - Use structured logging (`dart:developer log()` in Dart/Flutter; structured logger in Python/Rust). Never leave `print()` or `debugPrint()` in production code.
- **Null Safety:** Avoid force-unwrap (`!`) on nullable async/model values; handle empty/null states explicitly.

## 4. Diff Hygiene & Progressive Context

- Keep diffs minimal and scoped to the approved task. Never combine speculative refactors with feature changes.
- Load only the standards, skills, specialist agents, and references relevant to the current task.
- Document public contracts and non-obvious invariants concisely; avoid redundant comments that restate syntax.
