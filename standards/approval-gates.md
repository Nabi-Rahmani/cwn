# Explicit Approval Gates

Autonomous execution stops at high-blast-radius boundaries. Before performing any gated action below, present an **Approval Brief** and wait for explicit user confirmation.

## Mandatory Approval Triggers

1. **Destructive Operations**
   - `git reset --hard`, `git push --force`, deleting branches/worktrees with unmerged commits, discarding dirty working-tree changes.
   - Dropping database tables/columns, truncating persistent user data, or deleting legacy user/global tool configurations.
2. **Database & Schema Migrations**
   - Any Drift schema version bump or historical migration change.
   - Any Supabase/PostgreSQL SQL migration altering schemas, constraints, triggers, or RLS policies.
3. **Production Deployment, Signing & Releases**
   - Store uploads, desktop/mobile release builds, Edge Function production deploys, secret/key rotation, or tagging production releases (must pass `cwn-release` first).
4. **Merges & External Publication**
   - Merging into `main` or release branches, opening/updating public PRs, or publishing packages (`npm`, `pub.dev`, `PyPI`).
5. **Major Architectural or Dependency Changes**
   - Adding new runtime dependencies (must pass `dependency-review` first).
   - Modifying `core/` contracts, layer rules, composition-root conventions, or cross-feature boundaries.
6. **Global Tooling & Project Config Migration**
   - Installing into global CLI directories (`~/.claude`, `~/.codex`, `~/.gemini`, `~/.config/opencode`) or migrating existing repositories' local agent/skill setups.

## Approval Brief Format

```markdown
### Approval Request: <Action>
- **Exact action / commands:** <what will run>
- **Scope & blast radius:** <files, branches, databases, or configs touched>
- **Verification already completed:** <tests, dry-runs, validation outputs>
- **Rollback plan:** <exact steps to undo safely>
- **Open risks / untested items:** <honest limitations>
```
