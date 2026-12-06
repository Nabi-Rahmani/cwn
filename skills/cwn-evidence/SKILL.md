---
name: cwn-evidence
description: "Collect deterministic pull-request and runtime evidence (git diff stats, SDK versions, CI/test logs, architecture checks, screenshots, migration proof, and explicit limitations)."
---

# CWN Collect Evidence

Assemble objective, reproducible evidence proving what changed and what was actually verified — eliminating vague "looks good / tests pass" summaries.

## When to Use
- Before opening or updating a pull request (Tier 2/3), requesting release approval, or finishing a milestone.

## Procedure
1. **Run Deterministic Gate & Evidence Collector:**
   - For PR quality gates, execute `tool/run_review_gate.sh` (per `standards/automated-review-gates.md`) to capture `baseCommitSha`, `candidateCommitSha`, dirty status, SHA-256 artifact checksums, exact commands/exit codes, risk tier, AC traceability, `pr-description.md`, and `approval-brief.md`.
   - For quick standalone snapshots, execute `tool/collect_evidence.sh` against the repository root to record branch, commit SHA, dirty status, toolchain versions, and `git diff --stat`.
2. **Attach Domain-Specific Proof (only for touched surfaces):**
   - **UI / Desktop / Mobile changes:** Capture before/after or verified-state screenshots and recordings via `cwn runtime` (`tool/run_runtime_verify.sh`, or optional ACT `act-flutter-screenshot` when installed), covering compact mobile/RTL or desktop viewport bounds where applicable.
   - **Database / Drift changes:** Attach migration test output (`SchemaVerifier`, `PRAGMA foreign_key_check`, `PRAGMA integrity_check`, WAL/restore proof).
   - **Supabase / Backend changes:** Attach `supabase db reset`, pgTAP assertion count, and Deno check/test output.
   - **Performance changes:** Attach profile-mode before/after DevTools/benchmark measurements.
3. **Document Explicit Limitations:** List every environment constraint or untested path honestly (e.g., physical thermal printer hardware not attached, iOS physical device untested, production webhook replay pending staging).
4. **Render Standardized Report:** Populate `templates/pull-request-evidence.md`.

## Rules
- Never fabricate command outputs, pass counts, or screenshot paths.
- Never include secrets, tokens, `.env` values, or customer PII in evidence artifacts.
