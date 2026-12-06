# Flutter Performance Reference Patterns (Profile-Mode / Riverpod 3 / Isolates)

> Load on demand during performance investigations. Always measure in `--profile` or `--release` mode first (`agents/performance-engineer.md`).

## 1. Measurement Commands (Profile Mode Only)

```bash
# Launch in profile mode on a real device or desktop target
flutter run --profile

# Inspect binary/asset size breakdown
flutter build apk --split-per-abi --analyze-size
flutter build macos --analyze-size
```

Use DevTools **Performance** (Frame chart, Timeline events), **CPU Profiler**, **Widget Rebuild Stats**, and **Memory** (allocation diff snapshots across repeated screen open/close cycles). Never use `debugPrint()` inside `build()` or draw conclusions from debug mode.

## 2. Scoped Riverpod 3 Projections

```dart
// Derived computation in a Riverpod 3 provider using `Ref`
@riverpod
List<Product> highPriorityProducts(Ref ref) {
  final products = ref.watch(productsProvider).value ?? const [];
  return products.where((p) => p.isHighPriority).toList(growable: false);
}

// Scoped watch inside widget — rebuilds only when itemCount changes
class CartBadge extends ConsumerWidget {
  const CartBadge({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final count = ref.watch(cartProvider.select((cart) => cart.totalItems));
    return Badge.count(count: count, child: const Icon(Icons.shopping_cart));
  }
}
```

## 3. Large Lists, Images & Isolated Repaints

```dart
// Fixed-height or prototype-sized lazy list
ListView.builder(
  itemCount: items.length,
  itemExtent: 72,
  itemBuilder: (context, index) => ItemRow(item: items[index]),
)

// Decode images at target display size (avoid multi-MB full-res decodes in thumbnails)
Image.file(
  file,
  cacheWidth: 240,
  cacheHeight: 240,
  fit: BoxFit.cover,
)

// Isolate complex animated subtrees only when DevTools confirms repaint spillover
FadeTransition(
  opacity: animation,
  child: const RepaintBoundary(child: ComplexCanvasView()),
)
```

## 4. Offloading Heavy CPU Work to Isolates

Move work exceeding ~4–8ms (archive packing/unpacking, bitmap rasterization, large JSON/XML parsing, hashing) off the UI isolate:

```dart
import 'dart:isolate';

Future<RasterResult> rasterizeLabelInBackground(RasterInput input) {
  return Isolate.run(() => buildMonochromeBitmap(input));
}
```

## 5. Resource Disposal & Leak Prevention

```dart
@riverpod
Stream<List<InventoryItem>> inventoryStream(Ref ref) {
  final controller = StreamController<List<InventoryItem>>();
  final subscription = ref.watch(inventoryRepositoryProvider).watchAll().listen(
    controller.add,
    onError: controller.addError,
  );

  ref.onDispose(() async {
    await subscription.cancel();
    await controller.close();
  });

  return controller.stream;
}
```

## 6. Startup Deferral & String Building

- Keep `main()` minimal: initialize only persistence/core config required for the first frame; defer non-critical telemetry, update checks, and secondary cache warming until after `runApp(const App())` or via `WidgetsBinding.instance.addPostFrameCallback`.
- Standard Dart string interpolation (`'$firstName $lastName'`) is fast and idiomatic; reach for `StringBuffer` only when concatenating inside loops over large collections.
