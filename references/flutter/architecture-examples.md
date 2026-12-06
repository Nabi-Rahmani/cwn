# Flutter 4-Layer Architecture Reference Examples (Dart 3.10+ / Freezed 3–4 / Riverpod 3)

> Load on demand when scaffolding a new Flutter feature or verifying modernized code patterns.
> Canonical rules live in `standards/architecture.md` and `standards/coding.md`.

## 1. Domain Layer (`domain/` — Pure Dart Only)

Zero imports of `package:flutter`, `dart:ui`, Riverpod, Drift, Supabase, or localization classes.

```dart
// domain/entities/order.dart
import 'package:freezed_annotation/freezed_annotation.dart';

part 'order.freezed.dart';

@freezed
abstract class Order with _$Order {
  const factory Order({
    required String id,
    required List<OrderItem> items,
    required DateTime createdAt,
  }) = _Order;
}
```

```dart
// domain/failures/order_failure.dart
enum OrderFailureCode { emptyOrder, dailyLimitExceeded, offlineUnavailable, unexpected }

enum ErrorRecoveryAction { retry, openSettings, loginAgain, contactSupport, none }

sealed class OrderFailure implements Exception {
  const OrderFailure({
    required this.code,
    this.recoveryAction = ErrorRecoveryAction.none,
    this.diagnosticMessage,
    this.cause,
    this.stackTrace,
  });

  final OrderFailureCode code;
  final ErrorRecoveryAction recoveryAction;
  final String? diagnosticMessage;
  final Object? cause;
  final StackTrace? stackTrace;
}

final class OrderValidationFailure extends OrderFailure {
  const OrderValidationFailure({required super.code, super.diagnosticMessage});
}

final class OrderStorageFailure extends OrderFailure {
  const OrderStorageFailure({
    required super.code,
    super.recoveryAction = ErrorRecoveryAction.retry,
    super.diagnosticMessage,
    super.cause,
    super.stackTrace,
  });
}
```

```dart
// domain/repositories/order_repository.dart
abstract interface class OrderRepository {
  Stream<List<Order>> watchOrders();
  Future<List<Order>> fetchOrdersForDay(DateTime dayUtc);
  Future<void> saveOrder(Order order);
}

// core/clock/clock.dart (shared pure Dart port)
abstract interface class Clock {
  DateTime nowUtc();
}
```

## 2. Application Layer (`application/` — Business Rules & Composition Root)

```dart
// application/place_order/place_order_use_case.dart
class PlaceOrderUseCase {
  const PlaceOrderUseCase({
    required OrderRepository repository,
    required Clock clock,
  }) : _repository = repository,
       _clock = clock;

  static const maxDailyOrders = 5;

  final OrderRepository _repository;
  final Clock _clock;

  Future<Order> execute({required String id, required List<OrderItem> items}) async {
    if (items.isEmpty) {
      throw const OrderValidationFailure(code: OrderFailureCode.emptyOrder);
    }

    final now = _clock.nowUtc();
    final todayOrders = await _repository.fetchOrdersForDay(now);
    if (todayOrders.length >= maxDailyOrders) {
      throw const OrderValidationFailure(code: OrderFailureCode.dailyLimitExceeded);
    }

    final order = Order(id: id, items: items, createdAt: now);
    await _repository.saveOrder(order);
    return order;
  }
}
```

```dart
// application/providers/order_providers.dart (default composition root)
import 'package:riverpod_annotation/riverpod_annotation.dart';

part 'order_providers.g.dart';

@riverpod
OrderRepository orderRepository(Ref ref) {
  return OrderRepositoryImpl(
    local: ref.watch(localOrderDataSourceProvider),
    remote: ref.watch(remoteOrderDataSourceProvider),
  );
}

@riverpod
PlaceOrderUseCase placeOrderUseCase(Ref ref) {
  return PlaceOrderUseCase(
    repository: ref.watch(orderRepositoryProvider),
    clock: ref.watch(clockProvider),
  );
}
```

## 3. Data Layer (`data/` — IO, Mapping & Error Translation)

```dart
// data/repositories/order_repository_impl.dart
class OrderRepositoryImpl implements OrderRepository {
  const OrderRepositoryImpl({
    required LocalOrderDataSource local,
    required RemoteOrderDataSource remote,
  }) : _local = local,
       _remote = remote;

  final LocalOrderDataSource _local;
  final RemoteOrderDataSource _remote;

  @override
  Stream<List<Order>> watchOrders() => _local.watchAll();

  @override
  Future<List<Order>> fetchOrdersForDay(DateTime dayUtc) =>
      _local.fetchByDate(dayUtc);

  @override
  Future<void> saveOrder(Order order) async {
    try {
      await _local.upsertPending(order);
      await _remote.pushOrder(order);
      await _local.markSynced(order.id);
    } on Exception catch (error, stackTrace) {
      throw OrderStorageFailure(
        code: OrderFailureCode.unexpected,
        diagnosticMessage: 'Failed to persist order ${order.id}',
        cause: error,
        stackTrace: stackTrace,
      );
    }
  }
}
```

## 4. Presentation Layer (`presentation/` — Thin Controller, Localized Failures, Composable Widgets)

```dart
// presentation/mappers/order_failure_l10n.dart
String localizeOrderFailure(Object error, AppTranslations l10n) {
  if (error is OrderFailure) {
    return switch (error.code) {
      OrderFailureCode.emptyOrder => l10n.orders.emptyError,
      OrderFailureCode.dailyLimitExceeded => l10n.orders.dailyLimitError,
      OrderFailureCode.offlineUnavailable => l10n.common.offlineError,
      OrderFailureCode.unexpected => l10n.common.unexpectedError,
    };
  }
  return l10n.common.unexpectedError;
}
```

```dart
// presentation/controllers/place_order_controller.dart
@riverpod
class PlaceOrderController extends _$PlaceOrderController {
  @override
  AsyncValue<Order?> build() => const AsyncData(null);

  Future<void> submit({required String id, required List<OrderItem> items}) async {
    if (state.isLoading) return;
    state = const AsyncLoading();

    final useCase = ref.read(placeOrderUseCaseProvider);
    final result = await AsyncValue.guard(() => useCase.execute(id: id, items: items));
    if (!ref.mounted) return;

    state = result;
  }
}
```

```dart
// presentation/components/order_async_view.dart (never renders raw e.toString())
class OrderAsyncView extends StatelessWidget {
  const OrderAsyncView({
    super.key,
    required this.value,
    required this.emptyText,
    required this.errorBuilder,
    required this.dataBuilder,
  });

  final AsyncValue<Order?> value;
  final String emptyText;
  final Widget Function(Object error) errorBuilder;
  final Widget Function(Order order) dataBuilder;

  @override
  Widget build(BuildContext context) {
    return switch (value) {
      AsyncData(:final value?) => dataBuilder(value),
      AsyncData(value: null) => Center(child: Text(emptyText)),
      AsyncError(:final error) => errorBuilder(error),
      AsyncLoading() => const Center(child: CircularProgressIndicator()),
    };
  }
}
```
