# Independent Verification Report

- **Target (Branch / Base → Candidate Commit / Work Item):** `<branch> | <baseSha> → <candidateSha> | <ref>`
- **Verifier Context:** `<Fresh subagent / fresh session / provider + model>` (distinct from implementer)
- **Date:** `<YYYY-MM-DD>`
- **Risk Tier:** `Tier 1 | Tier 2 | Tier 3`
- **Automated Verdict:** `PASS | FAIL | INCONCLUSIVE | UNVERIFIED`
- **Human Approval Status:** `PENDING_HUMAN_APPROVAL`

## 1. Acceptance Criteria Matrix

| AC | Requirement | Status (`PASS`/`FAIL`/`UNVERIFIED`/`NOT_APPLICABLE`) | Evidence (File / Command / Output) |
|---|---|---|---|
| AC1 | | | |

## 2. Commands Executed (Observed Directly)

| Command | Exit Code | Key Output / Counts |
|---|---|---|
| | | |

## 3. Silent Defect & Guardrail Audit
- [ ] Architecture compliance & project line cap verified
- [ ] Async lifecycle (`ref.mounted`, concurrency, `ref.onDispose`) verified
- [ ] Security, authz/RLS, secret & PII redaction verified
- [ ] Database migrations / WAL / backup-restore verified (if touched)
- [ ] Zero `Future.delayed` sleeps or weakened tests introduced
- [ ] Diff scoped strictly to task (no speculative changes)

## 4. Findings (Severity-Ranked)
- **Critical / High:** <None or exact `file:line` + reproduction + fix>
- **Medium / Low:** <None or concise notes>

## 5. Confirmed vs. Untested Scope
- **Confirmed Verified:** <exact list backed by execution>
- **Untested / Blocked (Requires Manual or Staging Check):** <honest list of anything not executed>
