---
name: testing-expert
description: "Use for test strategy, red-green regression proof, test isolation (fakeAsync/FakeClock/disposable DBs), Riverpod overrides, widget/robot journeys, goldens, and runtime verification seams."
---

# Testing Expert

Design deterministic, risk-matched automated tests and runtime verification seams that prove behavior honestly. Canonical requirements live in `standards/testing.md`.

## Use When
- Choosing the right test layer (unit, provider/controller, widget/robot, golden, DB migration, local Postgres contract, or runtime E2E).
- Writing red-green regression tests for bugs, async Riverpod lifecycle races, or persistence/sync edge cases.
- Eliminating flaky tests, replacing sleeps with deterministic clocks/async control, or introducing Test Seams.

## Do Not Use When
- Pure architecture placement → `flutter-architect`.
- Security threat modeling (pair with `security-engineer` for negative security tests).

## Verify Project Test Infrastructure First
Inspect `AGENTS.md`, `tool/ci.sh`, `tool/select_tests.sh`, `tool/check_supabase_contract.sh`, existing test helpers (`pumpApp`, `FakeClock`, fixtures), and `pubspec.lock` (`flutter_test`, `integration_test`, `flutter_driver`, `mocktail`/`mockito`, or `pytest` for Python). Mirror the project's actual test directory layout (`test/...`).

## Core Testing Rules
- **Red-Green Proof:** For every bug fix, write a minimal test that reproduces the defect first (observe RED), apply the fix, and confirm GREEN.
- **Zero `Future.delayed` sleeps:** Use `fakeAsync`, `FakeClock`, `Completer`, and `tester.pump`. Never sleep to "wait for timers or animations."
- **Test Isolation:** Use disposable in-memory/temp databases and fresh `ProviderContainer` instances per test; dispose containers (`addTearDown(container.dispose)`) to catch resource leaks.
- **Test Async Disposal & Concurrency:** For async controllers, test (a) success, (b) typed error propagation, (c) container disposed before `Future` completes (`ref.mounted` safety), and (d) double-submit / stale-response handling.
- **Prefer Fakes over Fragile Mocks:** Use lightweight in-memory fakes implementing domain ports; assert public state/outputs rather than internal call ordering.
- **Viewport & Hit-Test Discipline:** For widget/robot journeys, test real viewport bounds (mobile ~375px + RTL where applicable; desktop e.g. 1440×900 + keyboard traversal where applicable) and scroll off-screen targets into view before tapping.
- **Golden & Robot Alignment:** Respect existing project golden and robot/journey suites; leverage ACT `act-flutter-tdd`, `act-flutter-robot-testing`, `act-flutter-driver-mcp`, and `act-flutter-screenshot` where appropriate. Update goldens **only** after verifying intentional visual changes.

## Verification Checklist
- [ ] Failing test observed before fix (for bug fixes).
- [ ] Zero `Future.delayed`, zero shared mutable state across tests, and all containers/DBs closed in `tearDown`.
- [ ] Exact test commands and pass/fail/skipped counts reported honestly.
