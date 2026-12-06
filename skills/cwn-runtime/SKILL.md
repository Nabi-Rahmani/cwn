---
name: cwn-runtime
description: "Execute isolated, deterministic Flutter runtime verification: launch real apps with disposable storage and fixtures, verify interactions and persistence, capture screenshots, continuous video or reels, run Maestro flows, and produce a structured verification report."
---

# CWN Runtime Verification

Verify actual running Flutter application behavior deterministically across AI providers via `tool/run_runtime_verify.sh`. Enforces `standards/runtime-verification.md` and composes with ACT `act-flutter-robot-testing`, `act-flutter-driver-mcp`, and `act-flutter-screenshot` without duplicating them.

## When to Use
- Mandatory for Tier 2 (Standard UI/Feature) and Tier 3 (High-Risk, bug reproduction, persistence/restart, release candidate) changes.
- Skip for Tier 1 trivial edits (`standards/definition-of-done.md`).

## Verify Target & Platform Capabilities First
Check available devices (`flutter devices`) and always target an explicit simulator UUID or `emulator-*` serial (never ambiguous `ios`/`android` or physical devices):
- **macOS Desktop (`macos`):** Uses `flutter test integration_test/... -d macos`, host disposable `CWN_DATA_DIR`, in-app `RepaintBoundary` PNG capture, Darwin `caffeinate -di`, and `--record-reel` (`screenshot_reel`). Never use Maestro on desktop.
- **iOS Simulator (`<simulator-uuid>`):** Uses `flutter test` or `--driver maestro --build-app`, host disposable `CWN_DATA_DIR`, native `--record-continuous` (`xcrun simctl io recordVideo`, auto-detecting `--display=primary` on multi-display simulators), and `ffprobe` validation.
- **Android Emulator (`emulator-<port>`):** Uses `app_sandbox` isolation (`--app-id <dev.package.id>` bridged via debuggable `adb exec-out run-as`), `flutter test` or `--driver maestro --build-app`, native `--record-continuous` (`adb screenrecord` + pull + `ffprobe`), and host `sqlite3` `PRAGMA` verification.
- **Windows Desktop (`windows`):** Must run on a Windows host/CI runner; explicitly report `UNVERIFIED` when not executed on Windows.

## Procedure
1. **Confirm Risk Tier & Acceptance Criteria:** Identify Spec/Work-Item AC IDs, target device ID, dev `--app-id`, fixture ID (e.g., `catalog-v1`), and whether restart-persistence, Maestro cold-restart, or fault-injection checks are required.
2. **Verify Isolation & Safety Contract:** Ensure the app enforces `!kReleaseMode` and a dev/test bundle-ID guard, writes `.cwn-app-confirmed.json`, and exposes stable `Semantics(identifier: ...)` selectors (`references/flutter/runtime-verification.md`).
3. **Run Deterministic Orchestrator:**
   ```bash
   # Flutter integration_test (macOS / iOS Simulator / Android Emulator)
   ~/codewithnabi-engineering-system/tool/run_runtime_verify.sh \
     --app-dir <flutter_app_root> \
     --target <macos|simulator-uuid|emulator-5554> \
     --app-id <dev.package.id> \
     --test integration_test/app_runtime_test.dart \
     --fixture <fixture_id> \
     --spec <spec_id> \
     --ac "AC1,AC2,AC3" \
     --record-continuous \
     --record-reel \
     --verify-sqlite

   # Complementary black-box Maestro flow (iOS Simulator / Android Emulator)
   ~/codewithnabi-engineering-system/tool/run_runtime_verify.sh \
     --app-dir <flutter_app_root> \
     --target <simulator-uuid|emulator-5554> \
     --driver maestro \
     --flow .maestro/mobile_smoke_flow.yaml \
     --app-id <dev.package.id> \
     --build-app \
     --fixture <fixture_id> \
     --record-continuous \
     --verify-sqlite
   ```
   - For interactive bug reproduction before encoding a permanent test, optionally use ACT `act-flutter-driver-mcp` (Dart MCP is optional — never a hard requirement).
4. **Inspect Captured Evidence & Failure Classification:** Review `run-meta.json` (`verdict`, `failureCode`, `failureCategory`: `application` vs `infrastructure` vs `safety`), `logs/command.stdout.log`, `logs/sqlite_verification.log`, captured step/failure PNGs, `continuousRecording` (`continuous_screen_recording`), and `recording` (`screenshot_reel`).
5. **Independent Review Handoff:** Hand the evidence directory and `runtime-report.md` to fresh-context `cwn-verify` to score every AC `PASS`, `FAIL`, or `UNVERIFIED`.

## Exit Criteria
- Runtime confirmation `.cwn-app-confirmed.json` verified (host disposable dir or Android `app_sandbox` bridge).
- Executable assertions (navigation, validation, Riverpod state, Drift persistence, restart durability, error recovery) passed with `exit 0` and SQLite `PRAGMA` checks clean.
- Required screenshots & continuous recording (when requested on mobile) validated, owned temp DB/sandbox/processes/locks/`caffeinate` cleaned up, and `runtime-report.md` generated with explicit `unverifiedPlatforms`.
