# Runtime Verification Report

- **Run ID:** `<CWN_RUN_ID>`
- **Timestamp (UTC):** `<ISO-8601>`
- **Git Commit SHA:** `<sha>` (`<branch>`, dirty files: `<N>`)
- **Spec / Work Item:** `<spec_id>`
- **Acceptance Criteria Covered:** `<AC1, AC2, ...>`
- **Verdict:** `PASS | FAIL | UNVERIFIED` *(Failure Category if FAIL: `application | infrastructure | safety`)*

## 1. Runtime Environment & Isolation Proof

| Field | Value |
|---|---|
| Canonical Platform & Device ID | `<macos | windows | ios-simulator | android-emulator>` (`<deviceId>`, `<model>`, `<osVersion>`) |
| Driver & Isolation Mode | `<flutter-test | maestro>` · `<host | app_sandbox>` |
| OS & Flutter / Dart / Maestro SDK | `<versions>` |
| Fixture / Seed ID | `<fixture_id>` |
| Virtual Hardware Enforced | `true` (physical printers/hardware disabled) |
| App Isolation Confirmed | `PASS / FAIL` (`.cwn-app-confirmed.json` verified) |
| SQLite PRAGMA Verification | `PASS / FAIL / not_run` (`integrity_check`, `foreign_key_check`, row counts) |
| Post-Run Cleanup | Owned processes & `caffeinate` stopped, disposable DB/sandbox removed, target lock released |

## 2. Exact Commands Executed

| Step | Command | Exit Code | Duration |
|---|---|---|---|
| Build / Install *(if Maestro)* | `<exact build/install command or N/A>` | `<code>` | `<seconds>` |
| Runtime Test / Flow | `<exact command>` | `<code>` | `<seconds>` |
| Continuous Recording *(if enabled)* | `<simctl recordVideo / adb screenrecord or N/A>` | `<code>` | `<duration / frames>` |
| Screenshot Reel *(if enabled)* | `<ffmpeg command or N/A>` | `<code>` | `<slides>` |

## 3. Acceptance Criteria Matrix

| AC ID | Requirement | Status (`PASS`/`FAIL`/`UNVERIFIED`) | Executable Assertion & Evidence Ref |
|---|---|---|---|
| AC1 | | | |

## 4. Captured Visual & Log Artifacts

- **Screenshots (`screenshots/`):**
  - `<list PNG paths & byte sizes>`
- **Continuous Screen Recording (`recordings/continuous.mp4`):**
  - **Type:** `continuous_screen_recording` | `none`
  - **Stream Proof (`ffprobe`):** `<codec, WxH, duration, frameCount, bytes or N/A>`
- **Screenshot Reel (`recordings/walkthrough.mp4` & `.gif`):**
  - **Type:** `screenshot_reel (stitched from step PNGs — NOT continuous video)` | `none`
- **Logs (`logs/`):**
  - `<command.stdout.log, command.stderr.log, sqlite_verification.log, failure_*.log>`

## 5. Performance Benchmark & Regression Summary *(when `cwn-perf` executed)*

| Metric / Check | Category (`structural` / `timing`) | Baseline | Candidate | Delta | Stat & Uncertainty (`stat`, `CV%`, `n`) | Verdict |
|---|---|---|---|---|---|---|
| `<metric or N/A>` | | | | | | |

- **Build Mode & Provenance:** `<profile | release | N/A>` · `<CPU, RAM, OS, device, workloadId, datasetSize>`
- **Raw Measurements:** `<perf-metrics.json / perf-comparison.json or N/A>`

## 6. Known Limitations & Manual Verification Required

- Screenshots confirm visual layout at capture instants only; functional & persistence correctness rely on the paired executable assertions above.
- Virtual hardware/printer adapters do **not** prove physical printer alignment, DPI calibration, or OS spooler hardware compatibility.
- **Untested Platforms (Explicitly `UNVERIFIED`):** `<e.g., windows, physical devices/printers>`
