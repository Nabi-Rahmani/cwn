# Canonical Performance Benchmarking Standard

Automated performance engineering proves how efficiently an application runs — catching rendering jank, startup regressions, memory leaks, unnecessary Riverpod rebuilds, slow SQLite/PostgreSQL queries, CPU hotspots, and binary bloat through reproducible measurements.

## 1. Measurement Integrity Rules

1. **Profile or Release Mode Only for Timings:** Never measure or report runtime latency, frame timings, CPU hotspots, or memory growth in `debug` mode (JIT compilation and debug checks invalidate timings). Refusing `debug` timing claims is mandatory (`DEBUG_MODE_REFUSED`).
2. **Explicit Platform Capability Validation:** Verify that the target supports `--profile`/`--release` before timing:
   - **macOS Desktop:** Supports `--profile` and `--release` natively (desktop timings never extrapolate to mobile).
   - **Android ARM64 Emulator:** Supports `--profile` and `--release` for **relative same-AVD regression tracking only** — never treat emulator timings as physical customer phone performance.
   - **iOS Simulator:** Supports `debug` mode only in Flutter — timing benchmarks MUST fail closed as **`UNVERIFIED`** (`UNSUPPORTED_PROFILE_TARGET`). Deterministic structural checks (`leak_tracker`, Riverpod rebuild counts, SQLite query plans, `--release --no-codesign --analyze-size`) remain valid.
   - **Windows Desktop & Physical Devices:** Mark **`UNVERIFIED`** unless actually executed on that target.
3. **Separate App Performance From Tool Overhead:** Pre-build binaries (`flutter build --profile` / `dart build cli`) before measuring startup or query benchmarks so Gradle/Xcode compilation, installation, and test-runner startup never pollute application timings.
4. **Warm-Up, Repetition & Raw Data Preservation:** Always run and discard warm-up iterations, collect repeated measured samples, and persist full machine-readable raw sample arrays (`perf-metrics.json`) alongside summary statistics.
   - Never claim a performance regression or improvement from a single execution (`n < 3` → **`INCONCLUSIVE`**).
   - Do not fabricate unreliable percentiles from tiny samples: report **`p95` only when `n >= 20`** and **`p99` only when `n >= 100`** (otherwise `null` with an explicit sample-size note).
5. **Strict Provenance Lock:** Every baseline and candidate must record CPU model, core count, RAM, OS version, Flutter/Dart SDK version, target platform, device model, build mode, git SHA, workload ID, and dataset size. Comparing across mismatched provenance fails closed (`INCOMPARABLE_BASELINE` → **`UNVERIFIED`**).
6. **Isolated Disposable Storage & Databases:**
   - Drift/SQLite benchmarks run strictly in disposable temp storage cleaned up in `finally`.
   - PostgreSQL/Supabase benchmarks run strictly against unique disposable local containers (`127.0.0.1` ephemeral port) — **never** production Supabase (`*.supabase.co`) or customer databases.
   - Because `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` executes the underlying statement, restrict execution to approved disposable workloads and wrap mutating DML benchmarks in `BEGIN; ...; ROLLBACK;`.

## 2. Structural vs. Timing Regressions & Verdicts

- **Separate Structural (0%-Noise) From Timing (Noisy) Signals:**
  - **Structural gates** (leaked objects via `leak_tracker`, Riverpod rebuild counts, SQLite `SCAN TABLE` / Postgres `Seq Scan` plan regressions, `--release --analyze-size` binary bloat) fail deterministically (`FAIL`) with zero timing flake.
  - **Timing gates** (cold/warm startup, frame build/raster ms, query latency, post-GC heap growth) require measured same-environment baselines and project-specific budgets (`--budget <json>`), avoiding rigid arbitrary universal thresholds.
- **Four-State Verdict Semantics:**
  - **`PASS`:** Valid `profile`/`release` provenance, acceptable variance (`CV% <= threshold`), all structural checks clean, and metrics within project budget/baseline delta.
  - **`FAIL`:** Deterministic structural regression OR statistically reliable timing regression (`CV% <= threshold`, exceeding both relative `%` and absolute floor delta).
  - **`INCONCLUSIVE`:** High measurement variance (`CV% > threshold`), insufficient sample count (`n < 3` timing runs or `< 60` UI frames), or host contention — never coerced into a false `PASS` or `FAIL`.
  - **`UNVERIFIED`:** Target lacks profile/release support, provenance is incompatible (`INCOMPARABLE_BASELINE`), or platform/device was not executed.
