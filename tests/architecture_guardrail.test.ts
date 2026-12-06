import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { isRecord } from '../src/core/validators.js';
import { REPO_ROOT } from '../src/installer/engine.js';

const execFileAsync = promisify(execFile);
const SCRIPT = path.join(REPO_ROOT, 'dist', 'architecture', 'checker.js');

interface CmdResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function extractExecFailure(err: unknown): CmdResult {
  if (isRecord(err)) {
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: typeof err.stdout === 'string' ? err.stdout : '',
      stderr: typeof err.stderr === 'string' ? err.stderr : '',
    };
  }
  return { code: 1, stdout: '', stderr: String(err) };
}

async function runGuardrail(args: readonly string[]): Promise<CmdResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [SCRIPT, ...args]);
    return { code: 0, stdout, stderr };
  } catch (err: unknown) {
    return extractExecFailure(err);
  }
}

async function withFixture<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cwn-arch-fixture-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function writeDart(root: string, rel: string, content: string): Promise<void> {
  const full = path.join(root, rel);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, content);
}

test('passes clean Flutter feature (including omitted empty data/ layer) and configurable 200 vs 230 line cap', async () => {
  await withFixture(async (dir) => {
    // Pure static UI feature omitting data/ (valid under default pragmatic mode)
    await writeDart(
      dir,
      'lib/features/about/presentation/about_screen.dart',
      'class AboutScreen {}\n',
    );
    // Full 4-layer feature with composition root in application/providers/
    await writeDart(
      dir,
      'lib/features/orders/domain/order.dart',
      'class Order { const Order(this.id); final String id; }\n',
    );
    await writeDart(
      dir,
      'lib/features/orders/data/order_repo_impl.dart',
      "import '../domain/order.dart';\nclass OrderRepoImpl {}\n",
    );
    await writeDart(
      dir,
      'lib/features/orders/application/providers/order_providers.dart',
      "import '../../data/order_repo_impl.dart';\nfinal p = OrderRepoImpl();\n",
    );
    // 210-line file: passes default 230, fails --max-lines 200
    const lines210 = `${Array.from({ length: 210 }, (_, i) => `const v${i} = ${i};`).join('\n')}\n`;
    await writeDart(dir, 'lib/features/orders/application/place_order.dart', lines210);

    const pass230 = await runGuardrail(['--root', dir]);
    assert.equal(pass230.code, 0, pass230.stdout);

    const fail200 = await runGuardrail(['--root', dir, '--max-lines', '200']);
    assert.equal(fail200.code, 1);
    assert.ok(fail200.stdout.includes('exceeds 200 lines'));

    // Strict layers flag catches omitted data/ on about feature
    const failStrict = await runGuardrail(['--root', dir, '--strict-layers']);
    assert.equal(failStrict.code, 1);
    assert.ok(failStrict.stdout.includes('about: missing required layer data/'));
  });
});

test('catches layer violations, domain purity leaks, banned folders, flat dumps, Riverpod 2 APIs, and Future.delayed in tests', async () => {
  await withFixture(async (dir) => {
    // Auto-detected lib/src/feature/ layout
    await writeDart(dir, 'lib/src/feature/auth/domain/helpers/bad.dart', 'class H {}\n');
    await writeDart(
      dir,
      'lib/src/feature/auth/domain/user.dart',
      'import "package:flutter/material.dart";\nclass User {}\n',
    );
    await writeDart(
      dir,
      'lib/src/feature/auth/presentation/login_screen.dart',
      'export "../data/repo.dart";\nclass LoginScreen {}\n',
    );
    await writeDart(
      dir,
      'lib/src/feature/auth/application/login_use_case.dart',
      "import '../data/repo.dart';\nclass LoginUseCase {}\n",
    );
    await writeDart(
      dir,
      'lib/src/feature/auth/presentation/controllers/bad_ctrl.dart',
      `${[
        'class BadCtrl extends AutoDisposeAsyncNotifier<void> {',
        '  Future<void> run() async {',
        '    debugPrint("nope");',
        '    state = await AsyncValue.guard(() async {});',
        '  }',
        '}',
      ].join('\n')}\n`,
    );
    await writeDart(
      dir,
      'test/auth_test.dart',
      'void main() async { await Future.delayed(Duration(milliseconds: 500)); }\n',
    );

    const res = await runGuardrail(['--root', dir]);
    assert.equal(res.code, 1);
    assert.ok(res.stdout.includes('banned dump folder name'));
    assert.ok(res.stdout.includes('domain purity violation'));
    assert.ok(res.stdout.includes('presentation imports/exports data layer'));
    assert.ok(res.stdout.includes('application imports/exports data layer outside providers/'));
    assert.ok(res.stdout.includes('removed/legacy Riverpod 2 API'));
    assert.ok(res.stdout.includes('debugPrint() in production code'));
    assert.ok(res.stdout.includes('flaky Future.delayed() in test'));
    assert.ok(res.stdout.includes('ref.mounted guard'));
  });
});

test('v1.0.1 regression: rejects direct infrastructure SDK imports in presentation (without /data/ import) and passes once fixed', async () => {
  await withFixture(async (dir) => {
    const screenPath = 'lib/features/catalog/presentation/screens/product_screen.dart';
    // RED: direct supabase_flutter, drift, and shared_preferences imports in presentation/
    await writeDart(
      dir,
      screenPath,
      `${[
        "import 'package:flutter/material.dart';",
        "import 'package:supabase_flutter/supabase_flutter.dart';",
        "import 'package:drift/drift.dart';",
        "import 'package:shared_preferences/shared_preferences.dart';",
        'class ProductScreen extends StatelessWidget {',
        '  const ProductScreen({super.key});',
        '  @override Widget build(BuildContext context) => const SizedBox.shrink();',
        '}',
      ].join('\n')}\n`,
    );
    const red = await runGuardrail(['--root', dir]);
    assert.equal(red.code, 1);
    assert.ok(
      red.stdout.includes('presentation imports infrastructure SDK directly'),
      `Expected presentation SDK violation, got:\n${red.stdout}`,
    );

    // GREEN: fixed screen with commented-out old import (must NOT false-positive!)
    await writeDart(
      dir,
      screenPath,
      `${[
        "import 'package:flutter/material.dart';",
        "// Previously removed: import 'package:supabase_flutter/supabase_flutter.dart';",
        '/* Multi-line comment:',
        "import 'package:drift/drift.dart';",
        '*/',
        'class ProductScreen extends StatelessWidget {',
        '  const ProductScreen({super.key});',
        '  @override Widget build(BuildContext context) => const SizedBox.shrink();',
        '}',
      ].join('\n')}\n`,
    );
    const green = await runGuardrail(['--root', dir, '--strict-warnings']);
    assert.equal(green.code, 0, green.stdout);
  });
});

test('v1.0.1 regression: comment or string literal mentioning ref.mounted cannot spoof async lifecycle heuristic', async () => {
  await withFixture(async (dir) => {
    const ctrlPath = 'lib/features/catalog/presentation/controllers/save_controller.dart';

    // RED (under --strict-warnings): comment TODO & string literal mention ref.mounted, but no executable check!
    await writeDart(
      dir,
      ctrlPath,
      `${[
        "import 'package:flutter_riverpod/flutter_riverpod.dart';",
        'class SaveController extends AsyncNotifier<String> {',
        '  @override Future<String> build() async => "";',
        '  Future<void> save() async {',
        '    final result = await Future.value("ok");',
        '    // TODO: if (!ref.mounted) return;',
        '    /* nested /* block ref.mounted */ comment */',
        '    const doc = "if (!ref.mounted) return;";',
        '    state = AsyncData(result + doc);',
        '  }',
        '}',
      ].join('\n')}\n`,
    );
    const spoofed = await runGuardrail(['--root', dir, '--strict-warnings']);
    assert.equal(spoofed.code, 1, 'Comment/string ref.mounted must NOT satisfy heuristic');
    assert.ok(
      spoofed.stdout.includes('without executable ref.mounted guard'),
      `Expected ref.mounted heuristic warning, got:\n${spoofed.stdout}`,
    );

    // GREEN: real executable `if (!ref.mounted) return;` passes cleanly
    await writeDart(
      dir,
      ctrlPath,
      `${[
        "import 'package:flutter_riverpod/flutter_riverpod.dart';",
        'class SaveController extends AsyncNotifier<String> {',
        '  @override Future<String> build() async => "";',
        '  Future<void> save() async {',
        '    final result = await Future.value("ok");',
        '    if (!ref.mounted) return;',
        '    state = AsyncData(result);',
        '  }',
        '}',
      ].join('\n')}\n`,
    );
    const fixed = await runGuardrail(['--root', dir, '--strict-warnings']);
    assert.equal(fixed.code, 0, fixed.stdout);
  });
});

test('v1.0.1 regression: valid composition root, package/relative imports, and oversized generated *.g.dart/*.freezed.dart produce zero false positives', async () => {
  await withFixture(async (dir) => {
    const genLines = `${Array.from({ length: 260 }, (_, i) => `const _g${i} = ${i};`).join('\n')}\n`;
    await writeDart(dir, 'lib/features/items/domain/entities/item.dart', 'class Item {}\n');
    await writeDart(dir, 'lib/features/items/domain/entities/item.freezed.dart', genLines);
    await writeDart(dir, 'lib/features/items/data/repositories/item_repo_impl.dart', 'class ItemRepoImpl {}\n');
    await writeDart(dir, 'lib/features/items/data/repositories/item_repo_impl.g.dart', genLines);
    await writeDart(
      dir,
      'lib/features/items/application/providers/item_providers.dart',
      `${[
        "import '../../data/repositories/item_repo_impl.dart';",
        "import 'package:sample_app/features/items/data/repositories/item_repo_impl.dart';",
        'final repo = ItemRepoImpl();',
      ].join('\n')}\n`,
    );

    const res = await runGuardrail(['--root', dir, '--max-lines', '200', '--strict-warnings']);
    assert.equal(res.code, 0, res.stdout);
  });
});
