# Riverpod 3 Patterns Reference (Lifecycle, Concurrency, Offline Safety & Testing)

> Load on demand when implementing complex Riverpod 3 providers, async mutations, or tests.
> Canonical rules live in `agents/riverpod-expert.md` and `standards/architecture.md`.

## 1. Async Mutation Lifecycle + Single-Flight Double-Submit Guard

Always guard `if (!ref.mounted) return;` after every `await` and handle overlapping invocations explicitly:

```dart
@riverpod
class SaveProductController extends _$SaveProductController {
  @override
  AsyncValue<Product?> build() => const AsyncData(null);

  Future<void> save(ProductDraft draft) async {
    if (state.isLoading) return; // Prevent double-submission

    final previous = state;
    state = const AsyncLoading<Product?>().copyWithPrevious(previous);

    final useCase = ref.read(saveProductUseCaseProvider);
    final result = await AsyncValue.guard(() => useCase.execute(draft));

    if (!ref.mounted) return;
    state = result;
  }
}
```

## 2. Stale-Response Protection (Latest-Wins Request Epoch)

For search, filtering, or rapid selection where a slower earlier request could overwrite a newer result:

```dart
@riverpod
class ProductSearchController extends _$ProductSearchController {
  var _requestSeq = 0;

  @override
  AsyncValue<List<Product>> build() => const AsyncData(const []);

  Future<void> search(String query) async {
    final token = ++_requestSeq;
    state = const AsyncLoading<List<Product>>().copyWithPrevious(state);

    final useCase = ref.read(searchProductsUseCaseProvider);
    final result = await AsyncValue.guard(() => useCase.execute(query));

    // Ignore if disposed OR superseded by a newer request
    if (!ref.mounted || token != _requestSeq) return;
    state = result;
  }
}
```

## 3. Safe Offline Auth Boundary (NEVER Queue Credentials)

Never place passwords, OTPs, or secret tokens into an offline sync queue:

```dart
// data/repositories/remote_auth_repository.dart
class RemoteAuthRepository implements AuthRepository {
  const RemoteAuthRepository({
    required AuthApiClient client,
    required ConnectivityMonitor connectivity,
  }) : _client = client,
       _connectivity = connectivity;

  final AuthApiClient _client;
  final ConnectivityMonitor _connectivity;

  @override
  Future<AuthSession> signIn({required String email, required String password}) async {
    if (!await _connectivity.isOnline()) {
      // Fail fast — NEVER queue raw credentials for offline retry.
      throw const AuthFailure(
        code: AuthFailureCode.offlineUnavailable,
        recoveryAction: ErrorRecoveryAction.retry,
      );
    }
    return _client.signInWithPassword(email: email, password: password);
  }
}
```

Existing authenticated offline sessions must be restored via an approved secure-storage session policy with explicit expiry and revocation checks.

## 4. Background Sync Lifecycle (Data Layer + Guaranteed Disposal)

Background sync timers live in `data/sync/` and are bound to Riverpod's `ref.onDispose` — never inside presentation controllers. Sync status crosses to presentation through a domain/application contract, not by importing `data/` into widgets.

```dart
// data/sync/sync_scheduler.dart
class SyncScheduler {
  SyncScheduler({
    required SyncRunner runner,
    required ConnectivityMonitor connectivity,
  }) : _runner = runner,
       _connectivity = connectivity;

  final SyncRunner _runner;
  final ConnectivityMonitor _connectivity;
  Timer? _timer;
  var _inFlight = false;

  void start(Duration interval) {
    stop();
    _timer = Timer.periodic(interval, (_) => triggerOnce());
  }

  Future<void> triggerOnce() async {
    if (_inFlight) return;
    if (!await _connectivity.isOnline()) return;
    _inFlight = true;
    try {
      await _runner.runCycle();
    } finally {
      _inFlight = false;
    }
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
  }
}
```

Wire disposal cleanly in the composition root (`application/providers/`):

```dart
@Riverpod(keepAlive: true)
SyncScheduler syncScheduler(Ref ref) {
  final scheduler = SyncScheduler(
    runner: ref.watch(syncRunnerProvider),
    connectivity: ref.watch(connectivityMonitorProvider),
  );
  ref.onDispose(scheduler.stop);
  return scheduler;
}
```

## 5. Testing Riverpod 3 Async Disposal (`ref.mounted`) & Overrides

```dart
test('ignores async completion when container is disposed mid-flight', () async {
  final completer = Completer<Product>();
  final container = ProviderContainer(
    overrides: [
      saveProductUseCaseProvider.overrideWithValue(
        FakeSaveProductUseCase(() => completer.future),
      ),
    ],
  );
  addTearDown(container.dispose);

  final future = container.read(saveProductControllerProvider.notifier).save(sampleDraft);
  expect(container.read(saveProductControllerProvider).isLoading, isTrue);

  // Dispose before async call finishes — must not throw UnmountedRefException
  container.dispose();
  completer.complete(sampleProduct);

  await expectLater(future, completes);
});
```
