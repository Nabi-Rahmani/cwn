---
name: cwn-perf
description: "Run reproducible, profile/release-mode Flutter, Riverpod, Drift, PostgreSQL, leak, and app-size benchmarks via tool/run_perf_bench.sh, compare against same-environment baselines, and emit PASS/FAIL/INCONCLUSIVE/UNVERIFIED evidence."
---

# CWN Performance Benchmarking

Measure application efficiency deterministically via `tool/run_perf_bench.sh` (reusing `tool/lib/runtime-runner.mjs` safety preflight, isolation, locking, and Darwin `caffeinate`). Enforces `standards/performance-benchmarking.md` and pairs with `agents/performance-engineer.md`.

## When to Use
- Before and after performance optimizations (proving measurable improvement, never guessing).
- Before releases or on high-risk catalog, rendering, state-management, or database query changes.
- Investigating startup latency, jank/dropped frames, memory leaks, excessive Riverpod rebuilds, slow Drift/PostgreSQL queries, or binary size growth.

## Platform & Mode Rules First
- **Never use debug mode for timing claims** (`--profile` or `--release` only).
- **macOS Desktop (`macos`):** Supports `--profile` startup, frame/CPU/memory profiling, and `--release --analyze-size`.
- **Android ARM64 Emulator (`emulator-*`):** Supports `--profile` for relative same-AVD regression comparison only (explicitly labeled `emulator_profile` — never equated to physical phones).
- **iOS Simulator (`<uuid>`):** Flutter supports `debug` only → timing suites return **`UNVERIFIED`**; run deterministic `leaks`, Riverpod rebuild counts, SQLite plan checks, and `ios --no-codesign --analyze-size` instead.
- **PostgreSQL (`--suite postgres`):** Uses unique disposable local Docker container (`127.0.0.1` only; refuses `*.supabase.co` and production DBs; removes container & volume in `finally`).

## Procedure
1. **Establish a Clean Baseline First:** Capture repeatable baseline measurements (`baseline.json`) on the clean commit before making changes (never set arbitrary thresholds without measured baselines).
   ```bash
   # Startup (cold & warm, prebuilt --profile binary, overhead excluded)
   ~/codewithnabi-engineering-system/tool/run_perf_bench.sh --suite startup --app-dir <app> --target macos --runs 5 --out baseline-startup.json

   # UI frame timings, scrolling, Riverpod rebuilds, CPU & post-GC memory (--profile)
   ~/codewithnabi-engineering-system/tool/run_perf_bench.sh --suite ui-profile --app-dir <app> --target macos --driver-script test_driver/perf_driver.dart --test integration_test/perf_benchmark_test.dart --out baseline-ui.json

   # Deterministic object leaks & Riverpod rebuild assertions (leak_tracker)
   ~/codewithnabi-engineering-system/tool/run_perf_bench.sh --suite leaks --app-dir <app> --test test/perf_leaks_and_rebuilds_test.dart --out baseline-leaks.json

   # Isolated Drift/SQLite AOT benchmark (EXPLAIN QUERY PLAN + warm-up + N>=20)
   ~/codewithnabi-engineering-system/tool/run_perf_bench.sh --suite sqlite --app-dir <app> --bench-source bin/drift_perf_bench.dart --out baseline-sqlite.json

   # Real disposable PostgreSQL Docker benchmark (EXPLAIN ANALYZE BUFFERS JSON)
   ~/codewithnabi-engineering-system/tool/run_perf_bench.sh --suite postgres --schema <seed.sql> --queries <queries.json> --runs 25 --out baseline-pg.json

   # Release binary size analysis (--release --analyze-size)
   ~/codewithnabi-engineering-system/tool/run_perf_bench.sh --suite size --app-dir <app> --target macos --out baseline-size.json
   ```
2. **Run Candidate & Compare Against Same-Environment Baseline:**
   ```bash
   ~/codewithnabi-engineering-system/tool/run_perf_bench.sh --suite compare \
     --baseline baseline-ui.json \
     --candidate candidate-ui.json \
     --budget perf-budget.json \
     --out comparison.json
   ```
3. **Inspect Raw Samples & Verdicts:** Check `verdict` (`PASS` / `FAIL` / `INCONCLUSIVE` / `UNVERIFIED`), `CV%`, sample count `n`, structural regressions (`leaks`, `rebuilds`, `SCAN TABLE`/`Seq Scan`, binary bytes), and timing deltas. Re-run clean if `INCONCLUSIVE` due to host noise.
4. **Embed Into Verification Report & Handoff to `cwn-verify`:** Include the performance comparison table and raw JSON paths in `runtime-report.md` for independent review.

## Exit Criteria
- Same-environment provenance verified (`hardware`, `os`, `deviceModel`, `buildMode`, `workloadId`, `datasetSize`).
- Zero structural regressions (`0` leaks, `0` unexpected full table scans, bounded rebuilds, within size budget).
- Timing metrics within project budget with acceptable variance (`CV%` reported) and disposable containers/temp DBs cleaned up.
