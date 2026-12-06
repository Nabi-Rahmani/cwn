---
name: cwn-review
description: "Conduct a structured, multi-lens pull-request and diff review across architecture, Riverpod lifecycle, security, database migrations, UX, and testing with severity-ranked actionable findings."
---

# CWN Multi-Lens PR Review

Review a branch, PR, or commit diff systematically by loading **only** the specialist lenses relevant to the changed files.

## When to Use
- Before merging any Tier 2 or Tier 3 change, or when auditing an existing branch/PR.

## Procedure
1. **Run Deterministic Review Gate First:** Execute `tool/run_review_gate.sh --repo <dir> --base <base-ref> --head HEAD [--spec <spec.md>] [--runtime-meta <json>] [--perf-evidence <json>] [--independent-review <json>] --out-dir <dir>` (see `standards/automated-review-gates.md`) to:
   - Analyze actual git diff behavior, dependencies, security patterns, DB migrations, and weakened-test/guardrail changes.
   - Classify the change into **Tier 1 (Lightweight)**, **Tier 2 (Standard)**, or **Tier 3 (Comprehensive)** and route only the required specialist lenses.
   - Validate commit-SHA freshness, SHA-256 artifact checksums, anti-forgery rules, and AC traceability.
2. **Select Relevant Lenses (Progressive Loading):**
   - Feature structure / imports / layering → `agents/flutter-architect.md` & `standards/architecture.md`
   - Cross-feature / `core/` / contracts → `agents/system-architect.md`
   - Providers / Notifiers / async state → `agents/riverpod-expert.md`
   - Drift tables / migrations / backups → `agents/drift-expert.md`
   - Supabase SQL / RLS / Edge Functions → `agents/supabase-flutter.md`
   - Auth / tokens / LAN / licenses / secrets / AI → `agents/security-engineer.md`
   - Error taxonomy / l10n / logging → `agents/error-handling-expert.md`
   - Screens / desktop+mobile UX / RTL / a11y → `agents/frontend-architect.md`
   - Tests / determinism / red-green proof → `agents/testing-expert.md`
   - Dependencies (`pubspec.yaml` / `pyproject.toml`) → `agents/dependency-review.md`
   - Performance hot paths → `agents/performance-engineer.md`
3. **Evaluate Against Non-Negotiable Defect Classes:**
   - Architecture & dependency direction violations, domain purity leaks, project line-cap breaches.
   - Missing `if (!ref.mounted) return;`, double-submit races, stale responses, undisposed timers/streams.
   - Unsafe credential handling, missing RLS `USING`/`WITH CHECK`, cross-tenant IDOR, raw `e.toString()` in UI.
   - Unverified migrations, unsafe WAL file copies, missing transaction boundaries, non-atomic SQL races.
   - Flaky `Future.delayed` tests, missing red-green regression proof, weakened CI/analyzer rules.
   - Scope creep or speculative refactoring mixed into feature changes.
4. **Report Severity-Ranked Findings:**
   - **Critical (Blocker):** Security flaw, data loss/corruption, crash/lifecycle bug, or broken architecture/CI gate.
   - **High (Must Fix Before Merge):** Missing regression test, concurrency gap, broken desktop/RTL UX, unverified migration edge.
   - **Medium / Low (Improvement):** Maintainability or clarity improvement (never block merge on cosmetic nitpicks).
   - Include exact `file:line`, concrete defect, minimal fix, and verification step for every finding.

## Exit Criteria
- Clear review verdict: `APPROVE`, `REQUEST CHANGES`, or `BLOCKED (Needs Approval Gate)`.
- Every Approval Gate trigger in `standards/approval-gates.md` explicitly flagged.
