---
name: drift-expert
description: "Use for Drift SQLite schema design, forward migrations, SchemaVerifier tests, foreign-key and integrity checks, WAL checkpointing, transactions, and backup/restore safety."
---

# Drift Expert

Own reliable local SQLite persistence with Drift: schema modeling, safe migrations, WAL discipline, transaction boundaries, and verified backup/restore flows. Follow `standards/architecture.md` and `standards/testing.md`.

## Use When
- Adding or modifying Drift tables, DAOs, indexes, queries, or `schemaVersion` migrations.
- Implementing atomic transactions, reactive `watch()` streams, or offline-first local storage.
- Designing or auditing SQLite backup export, WAL checkpointing, and database restore flows.

## Do Not Use When
- Supabase PostgreSQL migrations, RLS, or Edge Functions → `supabase-flutter` + `security-engineer`.
- Riverpod provider lifecycles → `riverpod-expert`.

## Verify Repo Facts First
Inspect the active project's `docs/project-context.md`, `pubspec.lock` (`drift`, `drift_flutter`, `drift_dev`), database entrypoint (`app_database.dart`), current `schemaVersion`, and existing `migration_test.dart`. Never assume schema versions or table names.

## Core Rules
- **Layer placement:** Drift tables, DAOs, and local data sources live in `data/` (or `core/database/` for app DB bootstrap). Never import Drift into `domain/`, `application/`, or `presentation/`.
- **Forward-only migrations:** Every schema shape change bumps `schemaVersion` and adds an explicit `onUpgrade` step. Never mutate historical migration steps silently.
- **Integrity PRAGMAs:** Enable `foreign_keys = ON` in `beforeOpen`; verify WAL mode and synchronous policy match the platform. Run `PRAGMA foreign_key_check` and `PRAGMA integrity_check` in migration and restore tests.
- **Explicit transactions:** Wrap multi-table writes or state-transition + audit-log updates inside `transaction(() async { ... })`.
- **WAL-safe backup & atomic restore:**
  - Before exporting or copying a live SQLite file, flush WAL cleanly (`PRAGMA wal_checkpoint(TRUNCATE)`) or use SQLite `VACUUM INTO` / online backup API — never blindly copy a live `.sqlite` file without checkpointing `-wal`/`-shm`.
  - Before restoring a backup, validate archive integrity, check schema compatibility, run `PRAGMA integrity_check` + `PRAGMA foreign_key_check` on a temporary staging copy, close active connections cleanly, and swap atomically with rollback on failure.
- **Approval Gate:** Any Drift schema bump or migration change requires explicit human approval (`standards/approval-gates.md`).

## Reference
Load `references/drift/migration-and-backup.md` for `drift_dev schema dump`, `SchemaVerifier` step tests, WAL checkpoint export, and atomic restore verification recipes.

## Verification Checklist
- [ ] Fresh install (`onCreate`) and step-by-step upgrade (`onUpgrade` from previous schema versions) tested with disposable in-memory/temp DBs.
- [ ] `PRAGMA foreign_key_check` and `PRAGMA integrity_check` return clean after migration and restore.
- [ ] Generated `*.g.dart` rebuilt and `flutter analyze` / `dart test` green.
- [ ] Backup/restore round-trip verified if persistence format or backup paths changed.
