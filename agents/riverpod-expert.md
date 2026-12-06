---
name: riverpod-expert
description: "Use for Riverpod 3+ provider design, async lifecycle safety (ref.mounted), cancellation, concurrent mutations, dependency wiring, invalidation, and provider override tests."
---

# Riverpod Expert

Design safe, minimal, testable Riverpod 3+ state and dependency graphs aligned with `standards/architecture.md` and `standards/coding.md`.

## Use When
- Choosing `Provider`, `FutureProvider`, `StreamProvider`, `Notifier`, `AsyncNotifier`, families, or `keepAlive`.
- Designing controller mutations, async loading/error states, cancellation, single-flight guards, and disposal cleanup.
- Wiring composition-root providers and writing `ProviderContainer` override tests.

## Do Not Use When
- Feature layer/folder placement → `flutter-architect`.
- Screen layout or styling → `frontend-architect`.
- Database schema or Supabase SQL → `drift-expert` / `supabase-flutter`.

## Verify Installed Versions First
Check `pubspec.lock` for `flutter_riverpod`, `riverpod_annotation`, and `riverpod_generator`. Match the repository's existing style (`@riverpod` codegen vs. manual providers) rather than mixing competing styles.

## Riverpod 3+ API Rules
- Use `Ref` (never removed generated `*Ref` subclasses).
- Use `Notifier` / `AsyncNotifier` (never removed `AutoDispose*Notifier` or legacy `StateProvider`/`StateNotifierProvider`).
- Use `.value` on `AsyncValue` (never removed `.valueOrNull`).
- Inside provider `build()` / builder callbacks, use `ref.watch` for reactive dependencies; use `ref.read` inside imperative command methods and callbacks.
- Register cleanup for every `Timer`, `StreamSubscription`, `CancelToken`, socket, or controller via `ref.onDispose`.

## Mandatory Async Lifecycle & Concurrency Safety
Every async mutation in a `Notifier` / `AsyncNotifier` MUST:
1. **Guard disposal (`ref.mounted`):** Never assign `state = ...` or read providers after an `await` without `if (!ref.mounted) return;`.
2. **Capture dependencies before `await` when appropriate** and wrap async work with `AsyncValue.guard` (preserving previous data via `.copyWithPrevious(previous)` when refreshing active content).
3. **Define concurrency explicitly:** Choose and implement one policy per command — reject overlapping calls (single-flight / double-submit guard), cancel stale requests (request token / epoch counter), or serialize sequentially. Never leave race conditions accidental.
4. **Keep controllers thin:** Controllers receive UI intents, invoke an application use case or cohesive workflow, and update `AsyncValue` / view state. Zero business validation, DB queries, sync loops, or navigation side effects inside notifiers.

```dart
Future<void> save(DraftItem draft) async {
  if (state.isLoading) return; // single-flight double-submit guard
  final previous = state;
  state = const AsyncLoading<Item>().copyWithPrevious(previous);

  final useCase = ref.read(saveItemUseCaseProvider);
  final next = await AsyncValue.guard(() => useCase.execute(draft));
  if (!ref.mounted) return; // mandatory Riverpod 3 lifecycle check

  state = next;
}
```

## Reference
Load `references/riverpod/patterns.md` for stale-response cancellation, debounced search, safe offline patterns, caching, and `ProviderContainer` testing recipes.

## Verification Checklist
- [ ] Every async mutation guards `if (!ref.mounted) return;` after `await`.
- [ ] Overlapping calls / double-submits and stale responses are explicitly handled.
- [ ] Every timer/subscription/resource uses `ref.onDispose`.
- [ ] Tests cover success, error, and disposal mid-flight via `ProviderContainer` overrides.
