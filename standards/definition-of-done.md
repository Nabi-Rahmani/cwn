# Definition of Done & Risk-Based Lifecycle

Avoid unnecessary ceremony for trivial edits while enforcing rigorous independent proof for production-impacting changes.

## 1. Risk Tiers

| Tier | Typical Changes | Required Lifecycle Stages |
|---|---|---|
| **Tier 1 — Low Risk** | Copy/typo fixes, doc updates, isolated pure-helper bug fix, small UI styling tweak (no schema, auth, sync, or public contract change) | Inspect → Minimal Implement → Targeted Test + Local Fast CI → Self-Check Report |
| **Tier 2 — Standard Feature / Fix** | New feature slice, controller/provider changes, UI flows, non-breaking API/data changes, targeted refactor | Grill (`cwn-grill`, if ambiguous) → Specify & Plan (`templates/specification.md` or optional ACT) → Isolate (Worktree, if parallel) → Implement + Specialists → Test (Full CI + `cwn check`) → Independent Verify (`cwn-verify`) → PR Evidence (`cwn-evidence`) → Review (`cwn-review` / `cwn review`) → Human Approve |
| **Tier 3 — High Risk / Critical** | Auth/RLS/security, Drift/SQL migrations, backup/restore, licensing/payments, LAN/network protocol, concurrency/lifecycle defects, production release | **Full Tier 2** + Threat/Security Review (`security-engineer`) + Local DB/Migration/Restore Proof + Runtime E2E Evidence + Release Readiness (`cwn-release`) + Explicit Human Approval Gate + Retrospective/Guardrail update if fixing a defect (`cwn-retro` → `cwn-guardrails`) |

## 2. Universal Completion Bar

A task is **NOT done** until all applicable items are verified with real evidence:

1. **Scope & Diff Integrity:** Only approved files changed; no speculative edits or stray debug logs.
2. **Architecture Compliance:** Layer boundaries, domain purity, composition root, and project file line caps pass automated checks (`check_architecture.sh` / project CI).
3. **Static Quality:** Formatting, static analysis (`flutter analyze` / `ruff` / `cargo clippy`), and type checks exit `0` with zero new warnings.
4. **Executable Proof:** Relevant automated tests pass (`fast` during iteration; `full` before completion/PR). Bug fixes include red-green regression proof.
5. **Lifecycle & Resource Safety:** Async state updates guard `ref.mounted`; timers/streams/controllers dispose cleanly; transactions and migrations tested.
6. **Independent Verification (Tier 2/3):** Verified in a fresh context (`cwn-verify`) against explicit Acceptance Criteria — not self-attestation alone.
7. **Honest Evidence Report:** Exact commands run, exit statuses, artifact/screenshot paths (when UI/runtime changed), and explicit statement of **confirmed vs. untested** scope.
