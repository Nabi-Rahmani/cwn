---
name: cwn-retro
description: "Run a structured post-defect or post-milestone retrospective to identify root causes, why existing guardrails missed an issue, and prioritize permanent systemic fixes."
---

# CWN Retrospective

Turn production defects, recurring AI mistakes (such as async lifecycle bugs, layer violations, or flaky tests), and milestone friction into durable systemic improvements. Fills the post-work learning loop alongside ACT v1.1.0.

## When to Use
- After resolving any P0/P1/High-Risk defect or production incident.
- After completing a major milestone or noticing the same mistake repeated twice across sessions or AI providers.

## Procedure
1. **Gather Objective Facts:** Inspect the triggering defect, PR/commit diff, failing logs, and which standards/agents/skills were active (or skipped).
2. **Perform 5-Whys Root Cause Analysis:** Separate the *immediate code bug* from the *systemic gap*:
   - Was a canonical rule missing, ambiguous, or contradicted by another doc?
   - Was the rule prose-only instead of an executable guardrail?
   - Did progressive context loading miss the right specialist or reference?
   - Did verification rely on self-attestation instead of fresh-context `cwn-verify` or runtime proof?
3. **Prioritize Permanent Fixes (Highest Leverage First):**
   1. **Executable Guardrail** (CI script, `check_architecture.sh`, analyzer lint, pgTAP/migration test) → hand off to `cwn-guardrails`.
   2. **Test Seam / Regression Suite** (prevents the entire bug class, not just one symptom).
   3. **Skill / Template Fix** (closes a workflow blind spot).
   4. **Canonical Standard / Specialist Clarification** (last resort — prose alone is weakest).
4. **Write Retrospective Artifact:** Record concisely using `templates/retrospective.md` with clear owners and concrete follow-up actions (cap at 1–3 high-leverage improvements so solo-developer maintenance stays lean).

## Exit Criteria
- Root cause and guardrail gap documented factually.
- Top 1–3 concrete guardrail/test actions queued (and immediately implemented via `cwn-guardrails` when small and approved).
