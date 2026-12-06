# Flutter, Riverpod, Drift & PostgreSQL Performance Benchmarking Reference

> Load on demand when instrumenting apps for `cwn-perf` (`tool/run_perf_bench.sh`).
> Canonical integrity rules live in `standards/performance-benchmarking.md`.

## 1. Profile-Mode Integration Driver (`test_driver/perf_driver.dart`)

Use Flutter's official `integration_test` driver with `FLUTTER_TEST_OUTPUTS_DIR` so `flutter drive --profile` writes structured `TimelineSummary` and custom metrics directly to disk without debug-mode distortion:

```dart
// test_driver/perf_driver.dart
import 'package:integration_test/integration_test_driver.dart' as driver;

Future<void> main() {
  return driver.integrationDriver(
    responseDataCallback: (Map<String, dynamic>? data) async {
      if (data != null) {
        await driver.writeResponseData(
          data,
          testOutputFilename: 'integration_response_data',
        );
      }
    },
  );
}
```

## 2. Capturing Frame Timings, CPU Spans & Post-GC Memory in `--profile`

```dart
import 'dart:developer' as dev;
import 'dart:io';
import 'package:flutter/scheduler.dart';
import 'package:integration_test/integration_test.dart';

Future<Map<String, dynamic>> measureScrollPerformance(
  IntegrationTestWidgetsFlutterBinding binding,
  Future<void> Function() workload,
) async {
  final frameBuildMicros = <int>[];
  final frameRasterMicros = <int>[];
  void onTimings(List<FrameTiming> timings) {
    for (final t in timings) {
      frameBuildMicros.add(t.buildDuration.inMicroseconds);
      frameRasterMicros.add(t.rasterDuration.inMicroseconds);
    }
  }

  final rssBefore = ProcessInfo.currentRss;
  SchedulerBinding.instance.addTimingsCallback(onTimings);
  try {
    await binding.watchPerformance(() async {
      dev.Timeline.startSync('cwn_perf_workload');
      try {
        await workload();
      } finally {
        dev.Timeline.finishSync();
      }
    }, reportKey: 'scroll_summary');
  } finally {
    SchedulerBinding.instance.removeTimingsCallback(onTimings);
  }
  final rssAfter = ProcessInfo.currentRss;

  return {
    'frameBuildMs': frameBuildMicros.map((us) => us / 1000.0).toList(),
    'frameRasterMs': frameRasterMicros.map((us) => us / 1000.0).toList(),
    'rssBeforeBytes': rssBefore,
    'rssAfterBytes': rssAfter,
    'rssDeltaBytes': rssAfter - rssBefore,
  };
}
```

## 3. Deterministic Riverpod 3 Rebuild & Provider Lifecycle Observer

Zero timing noise — runs identically in widget tests and `--profile` benchmarks:

```dart
import 'package:flutter_riverpod/flutter_riverpod.dart';

final class CwnPerfProviderObserver extends ProviderObserver {
  int added = 0;
  int updated = 0;
  int disposed = 0;
  final Map<String, int> updatesByProvider = {};

  @override
  void didAddProvider(ProviderObserverContext context, Object? value) {
    added += 1;
  }

  @override
  void didUpdateProvider(
    ProviderObserverContext context,
    Object? previousValue,
    Object? newValue,
  ) {
    updated += 1;
    final key = context.provider.name ?? context.provider.runtimeType.toString();
    updatesByProvider[key] = (updatesByProvider[key] ?? 0) + 1;
  }

  @override
  void didDisposeProvider(ProviderObserverContext context) {
    disposed += 1;
  }

  Map<String, dynamic> toJson() => {
    'providersAdded': added,
    'providerUpdates': updated,
    'providersDisposed': disposed,
    'undisposedDelta': added - disposed,
    'updatesByProvider': updatesByProvider,
  };
}
```

## 4. Deterministic Object Leak Verification (`leak_tracker_flutter_testing`)

Bundled with `flutter_test` — catches undisposed `ChangeNotifier`, `TextEditingController`, `AnimationController`, `FocusNode`, and `ScrollController` instances deterministically:

```dart
import 'package:flutter_test/flutter_test.dart';
import 'package:leak_tracker_flutter_testing/leak_tracker_flutter_testing.dart';

void main() {
  testWidgets(
    'editor open/close cycle leaks zero tracked Flutter objects',
    (tester) async {
      // Mount screen, open editor, close editor, unmount
    },
    experimentalLeakTesting: LeakTesting.settings.withTrackedAll(),
  );
}
```

## 5. Drift / SQLite AOT Benchmark & `EXPLAIN QUERY PLAN` Gate

Compile once upfront with `dart build cli -t <bench.dart> -o <bundle_dir>` (Dart 3.10+ native build hooks such as `sqlite3` require `dart build cli` instead of `dart compile exe`, excluding compile time from timings), discard warm-up runs, and check query plans so accidental full table scans fail deterministically:

```dart
final planRows = await db.customSelect('EXPLAIN QUERY PLAN $sql').get();
final planLines = planRows.map((r) => r.data.values.join(' | ')).toList();
final hasFullTableScan = planLines.any(
  (line) => line.contains('SCAN ') && !line.contains('USING INDEX') && !line.contains('USING COVERING INDEX'),
);
```

## 6. Local Disposable PostgreSQL `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)`

- Always run against a unique disposable Docker container on `127.0.0.1` (`tool/run_perf_bench.sh --suite postgres`).
- Never run `EXPLAIN ANALYZE` against production databases — it executes the SQL statement!
- Wrap any mutating DML benchmark (`INSERT`/`UPDATE`/`DELETE`) in `BEGIN; EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ...; ROLLBACK;` so repeated iterations measure identical table state without mutating rows.

## 7. Startup Overhead Separation & Binary Size Diffing

- **Startup:** Build once (`flutter build macos --profile` or `flutter build apk --profile`), then launch repeatedly via `--use-application-binary` + `--trace-startup` with `FLUTTER_TEST_OUTPUTS_DIR` to read `start_up_info.json` (`timeToFrameworkInitMicros`, `timeToFirstFrameMicros`, `timeToFirstFrameRasterizedMicros`).
- **App Size:** Run `flutter build <target> --release --analyze-size` (`--target-platform android-arm64` on Android; `--no-codesign` on iOS) and diff `*-code-size-analysis_*.json` plus total bundle bytes against the project baseline.

## 8. Empirical Flutter 3.47+ / Dart 3.13+ Profiling Pitfalls

- **Do not combine `--trace-to-file` with `binding.traceAction`:** Passing `--trace-to-file` activates the `Perfettofile` timeline recorder, which rejects VM Service `getVMTimeline` calls (`error 114`). Omit `--trace-to-file` when capturing `TimelineSummary` via `binding.traceAction`, or enable `--trace-to-file` only in standalone Perfetto trace runs.
- **Always pass `--no-dds` to `flutter drive --profile`:** On Android emulators and devices, DDS intercepts the VM Service socket so `IntegrationTestWidgetsFlutterBinding.traceAction` fails with `SocketException: Connection refused` unless `--no-dds` is passed.
- **Native Assets AOT benchmarks (`sqlite3`, `objective_c`):** On Dart 3.10+, `dart compile exe` rejects packages with native build hooks (`hook/build.dart`). Use `dart build cli -t <bench.dart> -o <bundle_dir>` to compile standalone AOT benchmark binaries with bundled native libraries.
- **Supabase Postgres Docker images:** `public.ecr.aws/supabase/postgres:*` runs internal migration scripts expecting the default `POSTGRES_USER=supabase_admin` and `POSTGRES_DB=postgres`; pass only `POSTGRES_PASSWORD` and wait for TCP `SELECT 1` readiness.
