# Flutter Runtime Verification Reference (Isolation, Screenshots, Restart & Failure Evidence)

> Load on demand when wiring an app or integration suite for `cwn-runtime`.
> Canonical safety rules live in `standards/runtime-verification.md`.

## 1. Runtime Isolation Config & App-Side Confirmation Proof

Never trust `--dart-define` alone — validate inside the app and emit `.cwn-app-confirmed.json` so `run_runtime_verify.sh` verifies real isolation:

```dart
// lib/core/runtime/runtime_test_config.dart
import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart' show kReleaseMode;

class RuntimeTestConfig {
  const RuntimeTestConfig({
    required this.runId,
    required this.isolationMode,
    required this.appId,
    required this.dataDir,
    required this.evidenceDir,
    required this.fixtureId,
    required this.virtualHardware,
    required this.faultInject,
  });

  factory RuntimeTestConfig.fromEnvironment() {
    if (kReleaseMode) {
      return const RuntimeTestConfig(
        runId: '',
        isolationMode: 'host',
        appId: '',
        dataDir: '',
        evidenceDir: '',
        fixtureId: '',
        virtualHardware: false,
        faultInject: '',
      );
    }
    return const RuntimeTestConfig(
      runId: String.fromEnvironment('CWN_RUN_ID'),
      isolationMode: String.fromEnvironment('CWN_ISOLATION_MODE', defaultValue: 'host'),
      appId: String.fromEnvironment('CWN_APP_ID'),
      dataDir: String.fromEnvironment('CWN_DATA_DIR'),
      evidenceDir: String.fromEnvironment('CWN_EVIDENCE_DIR'),
      fixtureId: String.fromEnvironment('CWN_FIXTURE', defaultValue: 'default'),
      virtualHardware: bool.fromEnvironment('CWN_VIRTUAL_HARDWARE', defaultValue: true),
      faultInject: String.fromEnvironment('CWN_FAULT_INJECT'),
    );
  }

  final String runId;
  final String isolationMode;
  final String appId;
  final String dataDir;
  final String evidenceDir;
  final String fixtureId;
  final bool virtualHardware;
  final String faultInject;

  bool get isAppSandbox => isolationMode == 'app_sandbox';
  bool get isRuntimeTest => !kReleaseMode && runId.isNotEmpty && (isAppSandbox || dataDir.isNotEmpty);

  /// Fail closed if a production bundle/package ID is ever passed to runtime verification.
  void assertAllowedDevBundleId() {
    if (kReleaseMode) {
      throw StateError('Runtime verification config is disabled in release builds.');
    }
    if (appId.isEmpty) return;
    final lower = appId.toLowerCase();
    final allowed =
        lower.startsWith('dev.') ||
        lower.contains('.pilot.') ||
        lower.endsWith('.debug') ||
        lower.endsWith('.dev') ||
        lower.endsWith('.test');
    if (!allowed) {
      throw StateError('Refusing runtime verification on non-dev bundle/package ID: $appId');
    }
  }

  Future<Directory> resolveValidatedDataDir() async {
    assertAllowedDevBundleId();
    if (isAppSandbox) {
      // Android app-sandbox disposable cache: /data/user/0/<appId>/cache/cwn-runtime/<runId>/data
      final root = Directory('${Directory.systemTemp.path}/cwn-runtime/$runId/data');
      await root.create(recursive: true);
      final canonical = await root.resolveSymbolicLinks();
      await File('$canonical/.cwn-disposable-runtime').writeAsString(
        const JsonEncoder.withIndent('  ').convert({
          'runId': runId,
          'isolationMode': 'app_sandbox',
          'bundleId': appId,
          'disposable': true,
        }),
      );
      return Directory(canonical);
    }
    final dir = Directory(dataDir);
    if (!await dir.exists()) {
      throw StateError('CWN_DATA_DIR does not exist: $dataDir');
    }
    final canonical = await dir.resolveSymbolicLinks();
    final marker = File('$canonical/.cwn-disposable-runtime');
    if (!await marker.exists()) {
      throw StateError('Refusing non-disposable directory (missing marker): $canonical');
    }
    return Directory(canonical);
  }

  Future<String> resolveEvidenceDir() async {
    if (isAppSandbox) {
      final dir = Directory('${Directory.systemTemp.path}/cwn-runtime/$runId/evidence');
      await dir.create(recursive: true);
      return dir.resolveSymbolicLinks();
    }
    return evidenceDir;
  }

  Future<void> writeIsolationConfirmation({required String dbPath}) async {
    final dir = await resolveValidatedDataDir();
    final confirmation = File('${dir.path}/.cwn-app-confirmed.json');
    await confirmation.writeAsString(
      const JsonEncoder.withIndent('  ').convert({
        'runId': runId,
        'isolationMode': isolationMode,
        'bundleId': appId,
        'resolvedDataDir': dir.path,
        'dbPath': dbPath,
        'fixtureId': fixtureId,
        'virtualHardware': virtualHardware,
        'pid': pid,
        'confirmedAtUtc': DateTime.now().toUtc().toIso8601String(),
      }),
    );
  }
}
```

## 2. Deterministic Bounded Pumping (`pumpUntil` / `pumpUntilGone` — Safe With Timers)

Real apps with periodic timers, clocks, or heartbeats hang on `pumpAndSettle()`. Always use bounded `pumpUntil` and `pumpUntilGone` (especially after `Navigator.pop()` so finders do not accidentally match widgets still mounted on the departing screen):

```dart
Future<void> pumpUntil(
  WidgetTester tester,
  Finder finder, {
  Duration timeout = const Duration(seconds: 30),
}) async {
  final deadline = DateTime.now().add(timeout);
  while (finder.evaluate().isEmpty) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for $finder');
    }
    await tester.pump(const Duration(milliseconds: 100));
  }
  await tester.pump(const Duration(milliseconds: 150));
}

Future<void> pumpUntilGone(
  WidgetTester tester,
  Finder finder, {
  Duration timeout = const Duration(seconds: 30),
}) async {
  final deadline = DateTime.now().add(timeout);
  while (finder.evaluate().isNotEmpty) {
    if (DateTime.now().isAfter(deadline)) {
      fail('Timed out waiting for $finder to disappear');
    }
    await tester.pump(const Duration(milliseconds: 100));
  }
  await tester.pump(const Duration(milliseconds: 200));
}
```

## 3. Cross-Platform In-App PNG Screenshot Capture (Works on macOS Desktop)

Because `flutter screenshot` is unsupported on macOS Desktop (`"screenshot": false`) and `integration_test`'s platform channel screenshot varies by desktop embedder, wrap the root app in a `RepaintBoundary` keyed by `cwnScreenshotBoundaryKey` and render crisp PNGs directly from Flutter's rasterizer:

```dart
final cwnScreenshotBoundaryKey = GlobalKey();

Future<File> captureStepScreenshot(
  WidgetTester tester,
  String stepName, {
  required String evidenceDir,
  double pixelRatio = 1.5,
}) async {
  await tester.pump();
  final boundary =
      cwnScreenshotBoundaryKey.currentContext?.findRenderObject() as RenderRepaintBoundary?;
  if (boundary == null) {
    throw StateError('Screenshot RepaintBoundary is not mounted for step "$stepName"');
  }
  final image = await boundary.toImage(pixelRatio: pixelRatio);
  final byteData = await image.toByteData(format: ui.ImageByteFormat.png);
  image.dispose();
  if (byteData == null || byteData.lengthInBytes == 0) {
    throw StateError('Failed to encode PNG screenshot for step "$stepName"');
  }
  final outDir = Directory('$evidenceDir/screenshots');
  await outDir.create(recursive: true);
  final file = File('${outDir.path}/$stepName.png');
  await file.writeAsBytes(byteData.buffer.asUint8List(), flush: true);
  return file;
}
```

## 4. Automatic Failure Evidence Wrapper

Wrap runtime test scenarios so any unexpected failure captures a PNG screenshot and diagnostic log before rethrowing:

```dart
Future<void> runWithFailureEvidence(
  WidgetTester tester, {
  required String scenarioName,
  required String evidenceDir,
  required Future<void> Function() body,
}) async {
  try {
    await body();
  } catch (error, stackTrace) {
    try {
      await captureStepScreenshot(
        tester,
        'FAILURE_$scenarioName',
        evidenceDir: evidenceDir,
      );
    } catch (_) {}
    final logDir = Directory('$evidenceDir/logs');
    await logDir.create(recursive: true);
    await File('${logDir.path}/failure_$scenarioName.log').writeAsString(
      'Scenario: $scenarioName\nError: $error\n\n$stackTrace\n',
    );
    rethrow;
  }
}
```

## 5. Verifying Persistence Across Application Restart

Inside a real macOS/desktop runtime test, prove SQLite durability (not just in-memory Riverpod cache) by:
1. Creating and editing a record via the UI, asserting UI state.
2. Closing the active `AppDatabase` cleanly and unmounting the entire `ProviderScope` (`await tester.pumpWidget(const SizedBox.shrink())`).
3. Reopening a brand-new `AppDatabase` pointing at the exact same SQLite file inside `CWN_DATA_DIR`, remounting a fresh `ProviderScope` + app shell, and asserting the created/edited record loads from disk AND `PRAGMA integrity_check` + `PRAGMA foreign_key_check` pass.

## 6. Verified macOS Desktop Constraints (Flutter 3.47.5)

Empirically validated constraints when running `flutter test integration_test/... -d macos`:

1. **Debug Sandbox Entitlement (`macos/Runner/DebugProfile.entitlements`):** Default `flutter create --platforms=macos` sets `com.apple.security.app-sandbox = true`, which blocks writing `.cwn-app-confirmed.json`, disposable SQLite databases under `$TMPDIR/cwn-runtime/`, and evidence PNGs outside the sandbox container. Set `com.apple.security.app-sandbox` to `false` in `DebugProfile.entitlements` (keep `Release.entitlements` hardened for distribution).
2. **Native Screenshot Limitations:** `flutter devices --machine` reports `"screenshot": false` on `macos`, and Flutter 3.47.5's `packages/integration_test/macos` has no native `captureScreenshot` implementation. Use the `RepaintBoundary` rasterizer helper in Section 3 so screenshots succeed deterministically without requiring OS Screen Recording permissions.
3. **Foreground Window & Awake Display Requirement:** macOS throttles/halts Flutter vsync frames when the display sleeps or locks (producing `Failed to foreground app; open returned 1` and causing `EXECUTION_TIMEOUT`). `tool/run_runtime_verify.sh` automatically manages Darwin `caffeinate -di -w <pid>` to prevent idle display sleep during runs.
4. **Re-editing Focused `TextField`s After Button Taps:** On desktop, tapping a `FilledButton` can unfocus the active `TextField` and close its `TextInputConnection` without clearing `TestWidgetsFlutterBinding._focusedEditable`, causing a subsequent `tester.enterText()` on the same field to silently drop input. Reset `tester.binding.focusedEditable = null`, tap, and pump before calling `tester.enterText()`.
5. **Recording Semantics:** `--record-reel` produces `recordingType: "screenshot_reel"` (`ffmpeg` PNG stitch), whereas `--record-continuous` on iOS Simulator (`xcrun simctl io recordVideo`) and Android Emulator (`adb screenrecord`) produces `recordingType: "continuous_screen_recording"` validated via `ffprobe`.

## 7. Mobile (iOS Simulator, Android Emulator) & Maestro Guidelines

1. **Always Target Explicit Simulator/Emulator IDs:** Never pass ambiguous `-d ios` or `-d android` when physical devices may be connected over USB/Wi-Fi. Pass the explicit iOS Simulator UUID or Android `emulator-<port>` serial; `run_runtime_verify.sh` refuses physical devices unless `--allow-physical-device` is explicitly authorized.
2. **Multi-Display iOS Simulators:** Foldable or multi-screen simulators expose more than one integrated display (`Cannot choose between 2 displays`). `run_runtime_verify.sh` enumerates displays and automatically passes `--display=primary` to `xcrun simctl io recordVideo`.
3. **Stable Accessibility Identifiers Over Coordinates:** Wrap key controls in Flutter `Semantics(identifier: 'new_product_button', button: true, child: ...)` so Maestro interacts via `id: "new_product_button"` across iOS (`accessibilityIdentifier`) and Android (`resource-id`) without brittle pixel coordinates.
4. **Flutter `ListTile` Multiline Accessibility Labels in Maestro:** Flutter merges `ListTile.title` and `subtitle` into a single newline-delimited label (`"Item Name\n$19.95"`). Match rows in Maestro with `(?s)` dotall regex (e.g., `assertVisible: "(?s).*Item Name.*\\$19\\.95.*"`) alongside stable `id:` checks.
5. **Maestro `hideKeyboard` vs. `TextInputAction.done`:** On iOS, Maestro's `hideKeyboard` can tap the keyboard's `Done` button, triggering `TextField.onSubmitted` and submitting the form before a subsequent `tapOn: id: "editor_save_button"`. Tap the visible Save button directly (or intentionally assert submit-on-done) rather than calling `hideKeyboard` on submit-bound fields.
6. **Android `app_sandbox` Isolation Bridge:** Because Android emulators do not share the macOS host filesystem, `run_runtime_verify.sh` automatically uses `--isolation-mode app_sandbox` on `android-emulator`. On Android, Flutter's `Directory.systemTemp` resolves inside the app's disposable `code_cache/` (or `cache/`) directory (`/data/user/0/<appId>/code_cache/cwn-runtime/<runId>/`). The runner passes `--no-uninstall` to `flutter test`, pulls and verifies `.cwn-app-confirmed.json`, `pilot_catalog.sqlite`, and PNGs via debuggable `adb exec-out run-as <appId>` (which naturally fails closed on release APKs), runs `sqlite3` `PRAGMA` checks, and then deletes the sandbox directory and uninstalls the APK in cleanup. Enable `svc power stayon true` on emulators to prevent screen-off frame throttling.
7. **Riverpod 3 Automatic Retry Is Feature-Specific (NOT a Global Rule):** Riverpod 3 retries failed async providers automatically by default. For local-storage screens that must surface an explicit `Retry` error state deterministically (such as local SQLite read failures), disable auto-retry on that specific provider (`retry: (retryCount, error) => null`). Do **not** disable automatic retry globally — transient network features may intentionally benefit from automatic retry.
