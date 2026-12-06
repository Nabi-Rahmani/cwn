# Canonical Runtime Verification Standard

Automated runtime verification proves real application behavior on an executable target — closing the gap between passing mocked unit tests and working software.

## 1. Non-Negotiable Runtime Safety Rules

1. **Unique Per-Run Disposable Storage (Host or Mobile App Sandbox):** Every runtime run must allocate a fresh ephemeral directory tagged with `.cwn-disposable-runtime`:
   - **Desktop / iOS Simulator (`host` mode):** `$TMPDIR/cwn-runtime/<runId>/data`.
   - **Android Emulator (`app_sandbox` mode):** App-private disposable cache `<appCache>/cwn-runtime/<runId>/data` (never production `app_flutter/` or `databases/`), pulled and verified by the runner via debuggable `adb exec-out run-as <appId>` and wiped on cleanup.
2. **Canonical Path Validation, Explicit Target Safety & Runtime Confirmation:** Environment variables and `--dart-define` flags alone do **not** prove isolation.
   - The runner normalizes targets to canonical platforms (`macos`, `windows`, `ios-simulator`, `android-emulator`), verifies target readiness before launch, and refuses ambiguous mobile aliases (`ios`/`android`) or physical devices unless explicitly approved (`PHYSICAL_DEVICE_REFUSED`).
   - The runner validates canonical paths and refuses production storage paths (`Application Support`, `Documents`, home root, repo root, or symlinks escaping tmp).
   - The launched application **must** enforce `!kReleaseMode` and a dev/test bundle-ID guard, honor the disposable data directory, and write `.cwn-app-confirmed.json` (`runId`, `isolationMode`, `bundleId`, canonical `resolvedDataDir`, `dbPath`, `virtualHardware`, `fixtureId`).
   - The runner verifies this confirmation file before cleanup; missing or mismatched confirmation fails the run (`ISOLATION_UNCONFIRMED` or `SANDBOX_BRIDGE_FAILED`).
3. **Zero Production Credentials or Customer Data:** Never target production flavors, production bundle IDs, real customer databases, or remote production Supabase/API URLs (`*.supabase.co` without local `127.0.0.1`/`localhost` isolation).
4. **Virtual Hardware by Default:** Always inject `CWN_VIRTUAL_HARDWARE=true` and `CWN_DISABLE_DESTRUCTIVE_OPS=true`. Physical printer or real hardware operations require explicit human approval (`standards/approval-gates.md`) and manual hardware checklists — never automated silently.
5. **Per-Target Concurrency Locking:** Single-display or shared-daemon targets (`macos`, `ios-simulator`, `android-emulator`, `local-supabase`) must acquire an atomic per-target lockfile (`runId` + live `pid`) so parallel agents never corrupt each other's runtime state. Stale locks from dead PIDs recover cleanly with an audit note; live locks fail fast (`LOCK_CONFLICT`).
6. **Bounded Timeouts & Owned-Resource Cleanup:** Every runtime invocation must enforce bounded startup, execution, and shutdown timeouts. Cleanup hooks (`finally`, `SIGINT`, `SIGTERM`) must terminate only owned child process groups, delete only disposable directories verified by the run's `.cwn-disposable-runtime` marker, release only owned lockfiles, and preserve the read-only `evidence/` output directory.

## 2. Honest Evidence Rules

- **Screenshots do NOT prove functional or database correctness:** Visual captures prove layout/rendering at a single moment. Functional claims require paired executable assertions (state transitions, SQLite persistence across restart, error mapping, exit code `0`).
- **Distinguish Video Recording Types Explicitly:**
  - `continuous_screen_recording`: Live frame capture from `xcrun simctl io recordVideo`, `adb screenrecord`, or native screen recorder, validated via `ffprobe` for valid video stream, frames, and non-zero duration.
  - `screenshot_reel`: MP4/GIF assembled from step PNG captures via `ffmpeg` — never describe it as a continuous screen recording.
- **Classify Failures Honestly (`application` vs `infrastructure` vs `safety`):** Separate real application defects (`RUNTIME_TEST_FAILED`, `MAESTRO_FLOW_FAILED`, `SQLITE_INTEGRITY_FAILED`) from harness/device failures (`DEVICE_NOT_READY`, `BUILD_FAILED`, `LOCK_CONFLICT`, `STARTUP_TIMEOUT`, `EXECUTION_TIMEOUT`, `RECORDING_FAILED`, `ISOLATION_UNCONFIRMED`) and safety refusals (`UNSAFE_FLAVOR`, `UNSAFE_PRODUCTION_URL`, `PHYSICAL_DEVICE_REFUSED`).
- **Deterministic Assertions First, Black-Box UI Second:** Keep Flutter `integration_test` as the primary source of functional, state, and database assertions; treat Maestro as complementary black-box UI and cold-restart verification using stable accessibility identifiers (zero fragile coordinates).
- **Automatic Failure Evidence:** Any runtime test failure must automatically capture a failure screenshot and application/test logs before failing so reviewers see the exact broken state.
- **Virtual Hardware Disclaimer:** Virtual printing/hardware tests prove command generation and app state transitions only — never physical printer alignment, DPI calibration, or hardware spooler compatibility.
- **No Assumed Cross-Platform Parity:** Mark every untested platform explicitly as `UNVERIFIED` until executed on that target.

## 3. Risk-Tiered Runtime Scope

- **Tier 1 (Low Risk):** Skip full app launch; run targeted unit/widget tests + architecture guardrail.
- **Tier 2 (Standard UI / Feature):** Widget/robot tests + real-app `integration_test` on an available local target with step screenshots and fresh-context `cwn-verify`.
- **Tier 3 (High Risk / Bug Repro / Release):** Full Tier 2 + restart persistence check + failure/error recovery check + disposable DB/backend checks + evidence reel/recording + optional Dart MCP live inspection (`act-flutter-driver-mcp`) + human approval gates.
