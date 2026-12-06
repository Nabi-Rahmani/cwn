---
name: cwn-verify
description: "Independently verify an implemented feature or fix in a fresh context against Acceptance Criteria, git diff, architecture guardrails, automated tests, and runtime proof."
---

# CWN Independent Verification

Verify completed work **independently** — never rely on the implementer's self-attestation. Run this skill in a fresh subagent or fresh session context whenever available.

## When to Use
- Mandatory for Tier 2 (Standard) and Tier 3 (High-Risk) tasks after implementation and local tests pass.
- Run before `cwn-review` and human merge approval.

## Procedure
1. **Establish Fresh Context:** Read only:
   - The source Spec / Work Item / Acceptance Criteria (including Decision Ledger IDs `L1..Ln`).
   - Project `AGENTS.md`, `docs/project-context.md`, and `standards/definition-of-done.md`.
   - The actual git diff (`git status`, `git diff`, committed branch diff).
2. **Trace Every Acceptance Criterion:** Build an explicit AC-by-AC verification table. Mark each AC `PASS`, `FAIL`, `UNVERIFIED`, or `NOT_APPLICABLE` (with explicit justification) backed by concrete code references and executed command output.
3. **Execute Verification Gates Directly:**
   - Run the project's full merge gate (e.g., `./tool/ci.sh full` or language equivalent).
   - Run `check_architecture.sh` (or project architecture guardrail) to verify 4-layer boundaries, domain purity, line caps, and banned patterns.
   - If persistence/migrations changed: run migration, FK/integrity, and WAL/restore tests.
   - If Supabase/backend changed: run local contract checks (`./tool/check_supabase_contract.sh` or `supabase db reset` + `supabase test db` + Deno checks).
   - If UI/runtime flows changed (Tier 2/3): verify widget/robot tests and, where runtime tooling is available, live verification via ACT `act-flutter-driver-mcp` / `act-flutter-screenshot`.
4. **Audit Silent Defect Classes:**
   - Async `state =` after `await` without `if (!ref.mounted) return;`.
   - Uncancelled timers/streams/controllers lacking `ref.onDispose`.
   - Flaky `Future.delayed` sleeps or weakened test assertions.
   - Raw `e.toString()` shown in UI or sensitive data logged.
   - Speculative edits outside the Work Item scope.
5. **Write Verification Report & Machine-Readable Attestation:** Output using `templates/verification-report.md` and emit `independent-review.json` bound to the exact `candidateCommitSha` (including `reviewerContext`, `implementerContext`, `acResults`, `findings`, `executedCommands`, and `reReviewedCommitSha` if re-verifying fixes) for ingestion by `tool/run_review_gate.sh`. Explicitly separate **Confirmed Verified** from **Untested / Blocked** items.

## Verdict Rules
- **PASS:** Every AC passed with real command/runtime evidence and zero Critical/High defects on the exact `candidateCommitSha`.
- **FAIL:** Any AC failed, any gate failed, or any Critical/High defect found — return exact reproduction steps to the implementer and require re-review on the final fix commit.
- **INCONCLUSIVE / UNVERIFIED:** Verification could not run a required check or observed excessive measurement variance — escalate transparently for human decision; never treat missing evidence as `PASS`.
- **No Self-Approval:** Implementer agents may never emit an independent review attestation for their own Tier 3 (high-risk) changes. Independent AI verification supplements — never replaces — human approval.
