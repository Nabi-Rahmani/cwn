---
name: cwn-grill
description: "Adversarially grill a feature idea, change request, or architecture proposal to surface hidden assumptions, failure modes, security/offline/desktop edge cases, and record a traceable Decision Ledger before specification."
---

# CWN Grill Requirements

Challenge assumptions rigorously **before** writing a Spec or code. Composes ahead of ACT `act-interview` / `act-create-spec` (or standalone `templates/specification.md` for non-Flutter projects).

## When to Use
- Before implementing any Tier 2 (Standard) or Tier 3 (High-Risk) feature, refactor, or architecture change.
- Skip for Tier 1 trivial edits (`standards/definition-of-done.md`).

## Procedure
1. **Verify Repo Facts First:** Inspect `AGENTS.md`, `docs/project-context.md`, lockfiles, and touched modules so you never ask questions the codebase already answers.
2. **Classify Risk Tier:** State Tier 1 / Tier 2 / Tier 3 and flag any `standards/approval-gates.md` triggers early (migrations, auth/RLS, releases, destructive ops, new dependencies).
3. **Interrogate Across Six Adversarial Lenses** (ask focused batches — one decision dependency at a time when answers branch):
   - **Intent & Non-Goals:** What is explicitly *out of scope*? What does failure look like to the user?
   - **State & Concurrency:** Loading, empty, partial failure, double-submit, mid-flight cancellation, stale response, offline/reconnect behavior.
   - **Data & Persistence:** Local vs. remote ownership, schema migration path for existing installs, WAL/backup/restore impact, transaction boundaries, conflict policy.
   - **Security & Abuse:** Trust boundaries, authorization matrix (anon / wrong-role / cross-tenant), credential/token storage (never queue raw passwords), replay/clock-skew/licensing impact.
   - **Platform & UX Parity:** Mobile vs. desktop viewports, keyboard/focus/hover, RTL/locale stability, accessibility, hardware/printer or OS permission boundaries.
   - **Test Seams & Verification:** Exact fakes, disposable DBs, pgTAP/local-stack contracts, or runtime driver/screenshot proof required.
4. **Record Traceable Decision Ledger:** Assign durable IDs (`L1`, `L2`, ...) to every resolved decision, separating **Blocking Questions** (must resolve now) from **Open Questions** (safe to defer).
5. **Handoff:**
   - For Flutter/ACT repos: feed the Decision Ledger directly into `act-create-spec-flutter` (or `act-interview-flutter` if ACT glossary alignment is needed).
   - For Python/FastAPI/Rust/AI repos: populate `templates/specification.md` and `templates/work-item.md`.

## Exit Criteria
- Zero unresolved Blocking Questions remain.
- Every major assumption has a recorded Decision Ledger entry (`L1..Ln`).
- Risk tier, Test Seams, and required Approval Gates are explicitly stated.
