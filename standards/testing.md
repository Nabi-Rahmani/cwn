# Canonical Testing Standard

Tests are executable proof of behavior, not checkbox theater.

## 1. Core Principles

- **Red-Green regression proof:** For every bug fix or behavior change, reproduce the failure with a focused test first (RED), implement the minimal fix (GREEN), and keep the regression test permanently.
- **Test public behavior over internals:** Assert state transitions, domain outputs, persistence integrity, and user-visible UI outcomes — not private method call sequences.
- **Deterministic isolation:**
  - **Zero `Future.delayed` sleeps** in unit or widget tests. Use `fakeAsync`, `FakeClock`, `Completer`, and `tester.pump`.
  - Use disposable in-memory or per-test temporary SQLite databases; never share mutable DB state across tests.
  - Inject controlled fakes via `ProviderContainer(overrides: [...])` or test app wrappers (`pumpApp(..., overrides: [...])`).
- **Never weaken tests or CI:** Never skip, comment out, loosen assertions, or disable analyzer checks to make a pipeline green.

## 2. Risk-Matched Test Pyramid

| Layer / Surface | Test Type | Minimum Expectations |
|---|---|---|
| Pure domain entities, policies, validators, failure mapping | Unit tests | 100% deterministic edge-case & boundary coverage |
| Riverpod controllers & providers | Provider / controller tests | Initial load, success, error, **unmounted-before-completion (`dispose` mid-flight)**, concurrent/double-submit handling |
| Local Drift SQLite persistence | Migration & DB integrity tests | Schema upgrade tests across versions, `PRAGMA foreign_key_check`, `PRAGMA integrity_check`, transaction rollback, WAL checkpoint + backup/restore round-trip |
| Supabase / PostgreSQL / Edge Functions | Real local DB contract tests | `supabase db reset`, pgTAP RLS positive & negative (cross-tenant / wrong-role / anon) assertions, Deno unit + typecheck, concurrency/idempotency tests |
| Screens & user journeys | Widget & robot journey tests | Loading/empty/error/data states, hit-test safe viewport bounds (mobile ~375px + RTL AND desktop e.g. 1440×900 + keyboard traversal where applicable), goldens updated only for verified visual changes |
| Running app flows | Runtime / E2E verification | Safe launch against dev/local fixtures using Flutter Driver MCP / integration tests + screenshot evidence for high-risk UI or hardware-adjacent flows |

## 3. Standalone Operation & Optional Upstream ACT Coexistence

- CWN testing standards work **100% standalone** using `cwn check`, `cwn runtime`, `cwn perf`, and `cwn review`.
- When upstream ACT is optionally installed, you may combine ACT's `act-flutter-tdd`, `act-flutter-robot-testing`, `act-flutter-driver-mcp`, and `act-flutter-screenshot` alongside CWN.
- Project CI scripts (such as `./tool/ci.sh fast|full` and `./tool/check_supabase_contract.sh`) remain authoritative where present.

## 4. Honest Reporting

Every test run report must state:
- Exact commands executed and exit codes.
- What was verified directly vs. what could not be run (e.g., physical hardware printer, iOS simulator absent, Docker stopped).
- Any flaky behavior observed (treat flakiness as a defect to fix immediately, never ignore).
