# Canonical Automated Review & Evidence-Based Quality Gates Standard

Automated review gates unify existing architecture, security, functional testing, runtime verification, performance benchmarking, database integrity, and independent fresh-context review into a single commit-bound decision pipeline — without duplicating upstream ACT workflows or autonomously merging/deploying code.

## 1. Behavior- & Impact-Based Risk Classification

Risk is classified from **actual diff behavior, affected dependencies, sensitive operations, architectural impact, and data-integrity risk** — never from file count, filenames, or line count alone. A single-line licensing, auth, or SQL change escalates to **Tier 3 — Comprehensive**.

| Tier | Classification Criteria (Behavior & Impact) | Required Checks |
|---|---|---|
| **Tier 1 — Lightweight** | Documentation, comments, pure copy/localization strings, formatting, or isolated cosmetic tweaks with zero logic, schema, auth, dependency, or test-weakening diffs | Diff & scope audit, format/lint/static analysis, targeted unit tests (if code touched), weakened-test & secret diff scan. Heavy runtime, performance, and DB suites are **`NOT_APPLICABLE`** (with explicit justification). |
| **Tier 2 — Standard** | Feature slices, Riverpod controllers/providers, screens/navigation, repository/API edits, refactors, new dev dependencies, or non-high-risk behavior changes | All Tier 1 + `check_architecture.sh`, security & dependency diff audit, full automated test suite, spec/AC traceability, relevant runtime evidence (when UI/flow/persistence touched), relevant performance baseline check (when query/list/hot-path touched), and fresh-context independent review. |
| **Tier 3 — Comprehensive (High Risk)** | Any diff touching **licensing/entitlements**, **authentication/JWT/session/credentials**, **RLS/access control**, **payments/billing**, **database schemas/migrations/backup/restore/WAL**, **printing/hardware protocols**, **destructive operations** (`DROP`, `TRUNCATE`, `reset`, `uninstall`, mass delete), **new runtime dependencies**, **shared `core/` contracts**, or **CI/guardrail configuration** | All Tier 2 + mandatory security/threat review, mandatory DB migration/integrity proof (when persistence touched), mandatory runtime E2E evidence, mandatory performance regression proof (when query/startup/rendering/memory touched), **strictly independent fresh-context review** (`reviewerContext !== implementerContext`), and an explicit **Human Approval Brief** (`standards/approval-gates.md`). |

### Escalation & Controlled Downgrade Rules
- **Escalation:** Any agent or reviewer may escalate a change (`--escalate-tier <2|3>`) when uncertainty, indirect dependency fan-out, or subtle behavioral risk exists.
- **Downgrade Refusal:** Downgrading a computed high-risk tier fails closed (`DOWNGRADE_REFUSED`) unless **both** a documented technical justification (`--downgrade-reason`) **and** explicit human approver identity (`--downgrade-approved-by`) are supplied and recorded in the approval brief.

## 2. Commit-Bound Evidence Integrity & Anti-Forgery

Every quality-gate report (`review-gate.json`) and ingested evidence bundle must identify:
- `baseCommitSha` and `candidateCommitSha` (full & short SHA) and working-tree cleanliness (`dirtyCount === 0`).
- Parsed Acceptance Criteria (`AC1..ACn` / Decision Ledger `L1..Ln`) mapped 1-to-1 to evidence.
- Exact verification commands executed, exit codes, and durations.
- Runtime and performance configurations/provenance (platform, build mode, hardware/OS/SDK).
- Cryptographic `sha256` checksums and byte sizes of every ingested evidence artifact.
- Independent reviewer identity, findings, resolution status, and re-review commit SHA.

### Mandatory Invalidation & Rejection Rules
1. **Stale Evidence (`STALE_EVIDENCE`):** Any code commit or uncommitted working-tree change after verification invalidates prior evidence. Evidence bound to an older commit SHA (`evidenceCommitSha !== candidateCommitSha`) or dirty tree is rejected.
2. **Forged Assertions (`FORGED_EVIDENCE`):** A bare agent-authored `PASS` claim lacking supporting execution telemetry (commands/exit codes, raw samples/provenance, or cited AC verification evidence) is rejected (`FAIL`).
3. **Weakened Verification (`WEAKENED_VERIFICATION`):** Introducing `skip: true`, `.skip(`, `xit`/`xtest`, deleting tests/assertions without replacement, adding `// ignore:` lint suppressions, or loosening analyzer/architecture caps fails the gate.
4. **Incompatible Baselines (`INCOMPARABLE_BASELINE`):** Performance comparisons with mismatched hardware, OS, SDK, build mode, or workload return `UNVERIFIED` and never produce a valid `PASS`.

## 3. Five-State Verdict Model & Human Approval Separation

Every individual gate check and the overall review gate use five explicit states:

| State | Meaning |
|---|---|
| **`PASS`** | Executed against exact `candidateCommitSha`; all assertions, ACs, and integrity checks succeeded |
| **`FAIL`** | Concrete defect, failed test/architecture/security/perf check, weakened test, forged evidence, self-approval attempt, or failed AC |
| **`INCONCLUSIVE`** | Excessive statistical noise or insufficient samples (re-run required; cannot pass) |
| **`UNVERIFIED`** | Mandatory check missing, skipped, stale, dirty tree, or incompatible baseline (never treated as `PASS`) |
| **`NOT_APPLICABLE`** | Legitimately outside the computed Risk Tier / touched surface — **must include an explicit `justification`** |

- **Precedence:** `FAIL` > `INCONCLUSIVE` > `UNVERIFIED` > `PASS`.
- **Independent Review vs. Human Approval:**
  - Implementation agents are strictly prohibited from approving their own high-risk changes (`SELF_APPROVAL_REFUSED`).
  - When a reviewer flags Critical/High findings, fixes must be **re-reviewed against the final `candidateCommitSha`**.
  - Automated gate `PASS` (`automatedVerdict: "PASS"`) is strictly separated from `humanApprovalStatus: "PENDING_HUMAN_APPROVAL"`. Independent AI review is an additional quality control — never a replacement for human approval.
- **No Autonomous External Actions:** Automated review tooling generates local reports, PR descriptions, and approval briefs only. It **never** pushes, merges, publishes PRs, or deploys to production.
