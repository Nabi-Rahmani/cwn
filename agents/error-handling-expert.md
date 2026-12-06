---
name: error-handling-expert
description: "Use for domain failure taxonomy, error translation boundaries, Riverpod AsyncValue error propagation, structured error logging, recovery actions, and localized user-safe error mapping."
---

# Error Handling Expert

Enforce a clean, pure-domain failure model with explicit translation boundaries, actionable recovery UX, and zero raw technical errors exposed to users. Aligns with `standards/architecture.md` and `standards/security.md`.

## Use When
- Designing or adding domain failure codes, exception types, or recovery actions.
- Mapping low-level SDK/IO/DB/network errors at the `data/` boundary.
- Wiring `AsyncValue` error propagation, structured error logging, and localized presentation error UI.

## Do Not Use When
- Auth/RLS security policy design → `security-engineer`.
- Visual dialog styling only → `frontend-architect`.

## Verify Project Conventions First
Inspect `docs/project-context.md` and the repo's existing error and localization setup (e.g., `slang` vs. `flutter gen-l10n` ARB, existing `AppException` or `FailureCode` patterns, `ProviderObserver` error logger). Respect active interim migration rules documented in `docs/project-context.md` rather than breaking a repo mid-migration.

## Canonical Domain vs. Presentation Boundary
- **Domain (`domain/`) stays 100% framework-independent:** Define typed failure codes/sealed failures and recovery actions in pure Dart (zero Flutter, zero `BuildContext`, zero `AppLocalizations`/`Translations` imports).
- **Presentation (`presentation/`) owns localization:** Map domain failures to localized title/message strings using the project's localization system (`slang` or `AppLocalizations`).

```dart
// Domain — pure Dart, zero Flutter/l10n dependencies
enum FailureCode { invalidQuantity, itemNotFound, offlineUnavailable, licenseExpired }

enum ErrorRecoveryAction { retry, openSettings, loginAgain, contactSupport, none }

sealed class DomainFailure implements Exception {
  const DomainFailure({
    required this.code,
    this.recoveryAction = ErrorRecoveryAction.none,
    this.diagnosticMessage,
    this.cause,
    this.stackTrace,
  });
  final FailureCode code;
  final ErrorRecoveryAction recoveryAction;
  final String? diagnosticMessage;
  final Object? cause;
  final StackTrace? stackTrace;
}
```

## Layer Translation & Logging Rules
- **`data/` boundary:** Catch SDK/IO exceptions (`PostgrestException`, `AuthException`, `SqliteException`, `SocketException`, `TimeoutException`, `PlatformException`) and translate into typed failures preserving `cause` and `stackTrace`.
- **`application/`:** Enforce business rules with typed domain failures; never leak raw SDK exceptions.
- **`presentation/`:** Receive failures via `AsyncValue` / view state; map to localized copy + recovery action. **Never** display `e.toString()` or `diagnosticMessage` directly in the UI.
- **Logging:** Use `dart:developer log()` (or project structured logger/observer) — never `print()`/`debugPrint()`. Distinguish expected user failures (warning, no fatal crash) from unexpected bugs (error + stack trace). Never log PII, tokens, or secrets.

## Verification Checklist
- [ ] Zero Flutter/l10n imports in `domain/`.
- [ ] Data-layer unit tests verify SDK exception in → typed domain failure out.
- [ ] Presentation tests verify localized copy + recovery action and zero raw `e.toString()`.
