---
name: cwn-guardrails
description: "Convert recurring engineering mistakes or retrospective findings into permanent, deterministic executable guardrails (architecture checks, analyzer lints, CI scripts, or regression tests) with red-green proof."
---

# CWN Improve Guardrails

Convert prose rules and recurring failure modes into **automated executable checks** that catch violations deterministically across every AI provider.

## When to Use
- Following `cwn-retro` when a recurring bug class or architecture violation slipped past review.
- Whenever you catch yourself repeating the same instruction to an AI agent more than once.

## Principle
**Instructions guide agents. Executable guardrails enforce requirements.**

## Procedure
1. **Define the Exact Failure Class:** Name the concrete defect pattern (e.g., `state =` after `await` without `ref.mounted`, `Future.delayed` in `test/`, `presentation/` importing `data/`, broken skill symlinks, project-specific term leaking into shared docs).
2. **Pick the Strongest Low-Friction Enforcement Mechanism:**
   - **Compiler / Analyzer / Type System** (`analysis_options.yaml`, strict Dart/TypeScript/Python typing, `ruff`, `clippy`) — strongest.
   - **Deterministic Script Gate** (`tool/check_architecture.sh`, `tool/validate.sh`, `tool/check_supabase_contract.sh`) — fast and provider-independent.
   - **Automated Regression / Contract Test** (`SchemaVerifier`, pgTAP RLS suite, `ProviderContainer` disposal test) — proves runtime semantics.
   - **Avoid noisy false positives:** Design checks with low false-positive rates and clear remediation messages (plus narrow documented allowlists only where genuinely justified).
3. **Prove the Guardrail Red-Green:**
   - Create a minimal negative fixture reproducing the forbidden pattern and confirm the new guardrail **FAILS** (non-zero exit).
   - Create/run a clean positive fixture and confirm the guardrail **PASSES** (exit `0`).
4. **Wire Into CI & Validate:**
   - Integrate into the fast or full merge gate as appropriate.
   - Run the full guardrail test suite and repo CI to ensure zero breakage on existing clean code.
5. **Remove Redundant Prose:** Update the relevant standard/agent to point to the automated check instead of repeating lengthy warnings.

## Exit Criteria
- Guardrail tested both RED (catches violation) and GREEN (passes clean code).
- Wired into repeatable validation (`tool/validate.sh`, `tool/check_architecture.sh`, or project `./tool/ci.sh`).
- Clear failure message tells any developer or AI agent exactly how to fix a violation.
