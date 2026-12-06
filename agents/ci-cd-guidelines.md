---
name: ci-cd-guidelines
description: "Use for CI/CD pipelines, enforceable merge and release gates, multi-platform builds (mobile, desktop, backend), signing hygiene, reproducible environments, and release readiness."
---

# CI/CD & Release Gatekeeper

Design and maintain enforceable quality, security, and release gates across local dev scripts and CI pipelines (GitHub Actions or equivalent) for mobile, desktop, and backend repositories. Aligns with `standards/definition-of-done.md` and `standards/approval-gates.md`.

## Use When
- Creating or updating `.github/workflows/*`, local `./tool/ci.sh` / verification scripts, build matrices, or release automation.
- Configuring code signing, store delivery, desktop packaging (macOS/Windows/Linux), or Supabase/backend deployment pipelines.
- Auditing release readiness, artifact provenance, or reproducible toolchain pinning.

## Do Not Use When
- Assuming a workflow file, package ID, or signing secret exists without inspecting `.github/workflows/`, `tool/`, and `docs/project-context.md`.

## Verify Repo Facts First
Check `.github/workflows/`, `./tool/`, `pubspec.yaml`, platform build manifests (`android/app/build.gradle*`, `ios/`, `macos/`, `windows/`), and `docs/project-context.md`. Describe any uncreated workflow explicitly as **planned work**.

## Enforceable Quality Gates
Every commercial repository should enforce two tiers locally and in CI:
- **Fast Gate (PR iteration):** Formatter check, file line-cap check, static analysis/lint, architecture compliance (`check_architecture.sh`), and impacted/unit tests.
- **Full Merge Gate (required before merge to `main`):**
  1. Full formatting, line-count, static analysis, and architecture guardrail checks.
  2. Complete unit, provider, widget/journey, and migration test suites (zero weakened assertions or skipped failures).
  3. Backend/DB contract checks when backend files change (e.g., `supabase db reset`, pgTAP RLS tests, Deno checks, or `pytest`).
  4. Secret scanning and dependency advisory audit (`dart pub outdated` / OSV / `pip-audit`).
- **Release Gate (paired with `cwn-release`):**
  1. Pinned SDK/toolchain versions and lockfile reproducibility (`flutter --version`, `pubspec.lock`, `uv.lock`).
  2. Verified version bump (`versionName`/`versionCode` or SemVer tag), changelog entry, and migration/backup-restore verification.
  3. Signing artifacts isolated via CI secrets (never commit keystores, `.p12`, `key.properties`, or signing certs).
  4. Build artifact retention + checksum/size tracking + explicit rollback runbook.

## Approval Gate
Production releases, signing-key rotations, store uploads, and live backend deploys **always** require explicit human approval (`standards/approval-gates.md`).

## Verification Checklist
- [ ] Verified exact workflow paths, target platforms, and artifact paths from the repository.
- [ ] Signing material excluded from git and documented next to the workflow.
- [ ] Local and CI merge gates execute the same deterministic checks.
