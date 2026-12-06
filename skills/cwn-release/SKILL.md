---
name: cwn-release
description: "Execute the pre-release readiness gate verifying full CI, migrations, backup/restore integrity, security/signing hygiene, dependency advisories, rollback plan, and human release approval."
---

# CWN Release Readiness Gate

Verify that a release candidate is safe to ship across mobile, desktop, and/or backend targets before requesting mandatory human deployment approval (`standards/approval-gates.md`).

## When to Use
- Before tagging a release, uploading to App Store / Play Store, packaging commercial desktop installers, or deploying production database migrations / Edge Functions.

## Procedure
1. **Verify Release Metadata & Clean Tree:**
   - Confirm clean git working tree on the intended release branch/commit.
   - Confirm version bump (`pubspec.yaml` version+build, `VERSION`, platform manifests) and `CHANGELOG.md` entry.
2. **Run Full Verification Gate:**
   - Full repository CI (`./tool/ci.sh full` or equivalent) + `check_architecture.sh` — zero errors, zero skipped failures.
   - Verify reproducible lockfiles (`pubspec.lock`, `uv.lock`, `package-lock.json`) and pinned toolchain versions.
3. **Verify Persistence & Migration Safety (if touched):**
   - Drift step-by-step upgrades from previous shipped schema versions + `PRAGMA foreign_key_check` + `PRAGMA integrity_check`.
   - Backup export (WAL checkpoint / `VACUUM INTO`) and atomic restore round-trip verified.
   - Supabase `supabase db reset` + pgTAP RLS suite + Deno Edge Function tests/checks passing.
4. **Verify Security, Licensing & Signing Hygiene:**
   - Zero secrets, keystores, `.p12`, `key.properties`, or dev admin tokens in tracked files or release bundles.
   - Dependency advisory scan clean or accepted risks documented.
   - Commercial license/subscription gates verified for offline grace, expiry, and revocation.
5. **Verify Runtime Smoke & Rollback Runbook:**
   - Release/profile build succeeds for every target platform; smoke test critical user path.
   - Document exact rollback procedure (store halt/rollback, desktop previous-installer fallback, DB migration rollback/forward-fix plan).
6. **Emit Approval Brief:** Present the completed release checklist and `standards/approval-gates.md` Approval Request. **Stop and wait for explicit human approval** before executing any deployment, publish, or store upload command.
