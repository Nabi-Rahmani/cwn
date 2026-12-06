# Pull Request Evidence Report

## Summary
- **What changed & why:** <concise problem/solution summary>
- **Spec / Work Item / Ledger refs:** `<refs>`
- **Base Commit → Candidate Commit:** `<baseSha> → <candidateSha>` · **Working Tree Clean:** `<true | false>`
- **Risk Tier:** `Tier 1 (Lightweight) | Tier 2 (Standard) | Tier 3 (Comprehensive)` — **Reasons:** `<behavior/impact triggers>`
- **Automated Gate Verdict:** `PASS | FAIL | INCONCLUSIVE | UNVERIFIED`
- **Human Approval Status:** `PENDING_HUMAN_APPROVAL` *(automated checks never replace human merge approval)*

## Acceptance Criteria Traceability
| AC | Requirement | Verdict (`PASS`/`FAIL`/`UNVERIFIED`/`NOT_APPLICABLE`) | Evidence (File / Command / Output) |
|---|---|---|---|
| AC1 | | | |

## Verification Gate Matrix
| Gate Check | Verdict (`PASS`/`FAIL`/`INCONCLUSIVE`/`UNVERIFIED`/`NOT_APPLICABLE`) | Exact Command / Artifact & SHA-256 | Justification / Notes |
|---|---|---|---|
| Format & Static Analysis | | | |
| Architecture Guardrail | | | |
| Security & Dependency Diff | | | |
| Weakened-Test & Guardrail Audit | | | |
| Automated Tests | | | |
| Database / Migration Integrity | | | |
| Runtime Verification | | | |
| Performance Regression Gate | | | |
| Independent Fresh-Context Review | | | |

## Visual / Runtime & Performance Evidence (If Applicable)
- Runtime bundle (`run-meta.json`, screenshots, video): `<paths + sha256 or NOT_APPLICABLE (reason)>`
- Performance bundle (`perf-metrics.json`, `perf-compare.json`): `<paths + sha256 or NOT_APPLICABLE (reason)>`

## Approval Gates & Rollback Plan
- **Approval gates triggered:** `<None | Migrations | Auth/RLS | Licensing | Payments | Printing | Dependencies | Destructive | Release>`
- **Rollback strategy:** `<exact revert/rollback steps>`

## Known Limitations & Untested Paths
- <Explicitly state anything not verified in this environment>
