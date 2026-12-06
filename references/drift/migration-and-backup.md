# Drift SQLite Migrations, Integrity & WAL-Safe Backup/Restore Reference

> Load on demand when modifying Drift schemas, migrations, or backup/restore flows.
> Canonical rules live in `agents/drift-expert.md` and `standards/testing.md`.

## 1. Database Bootstrap & Mandatory PRAGMAs

```dart
@override
MigrationStrategy get migration => MigrationStrategy(
  onCreate: (m) => m.createAll(),
  onUpgrade: stepByStep(
    from1To2: (m, schema) async {
      await m.addColumn(schema.items, schema.items.archivedAt);
    },
    from2To3: (m, schema) async {
      await m.createTable(schema.auditLogs);
    },
  ),
  beforeOpen: (details) async {
    await customStatement('PRAGMA foreign_keys = ON');
    await customStatement('PRAGMA busy_timeout = 5000');
  },
);
```

## 2. Historical Schema Snapshot & Step-by-Step Migration Tests

Generate versioned schema snapshots whenever `schemaVersion` bumps:

```bash
dart run drift_dev schema dump lib/core/database/app_database.dart drift_schemas/
dart run drift_dev schema steps drift_schemas/ lib/core/database/schema_versions.dart
dart run drift_dev schema generate drift_schemas/ test/core/database/generated_migrations/
```

Verify **every upgrade edge** and validate data preservation + SQLite integrity PRAGMAs:

```dart
test('migrates v1 -> current preserving rows and passing integrity checks', () async {
  final verifier = SchemaVerifier(GeneratedHelper());
  final connection = await verifier.startAt(1);
  final db = AppDatabase(connection);
  addTearDown(db.close);

  // Seed realistic v1 fixture rows before upgrading
  await verifier.migrateAndValidate(db, db.schemaVersion);

  final fkErrors = await db.customSelect('PRAGMA foreign_key_check').get();
  expect(fkErrors, isEmpty);

  final integrity = await db.customSelect('PRAGMA integrity_check').getSingle();
  expect(integrity.data.values.first, equals('ok'));
});
```

## 3. Transaction Atomicity & Rollback Verification

Wrap multi-table mutations inside `transaction(...)` and test partial-failure rollback:

```dart
Future<void> recordJobAndLog(JobCompanion job, AuditLogCompanion log) {
  return transaction(() async {
    await into(jobs).insert(job);
    await into(auditLogs).insert(log);
  });
}
```

Test that throwing inside the second statement leaves **zero** rows inserted in the first table.

## 4. WAL-Safe Hot Backup & Atomic Restore Checklist

Copying a live SQLite database while WAL (`-wal` / `-shm`) files hold uncheckpointed frames causes silent corruption or missing recent writes.

### Safe Export (Backup)
1. Prefer SQLite's built-in consistent snapshot:
   ```dart
   await db.customStatement("VACUUM INTO ?", [stagedBackupPath]);
   ```
   OR run inside an exclusive quiet window:
   ```dart
   await db.customStatement('PRAGMA wal_checkpoint(TRUNCATE)');
   ```
2. Validate the staged backup file independently (`PRAGMA integrity_check`, `PRAGMA foreign_key_check`, schema `user_version` check) before packaging into a backup archive with a SHA-256 manifest.

### Safe Import (Restore)
1. Validate archive entries against path traversal (`../`) and size limits before extraction.
2. Verify manifest checksums and inspect staged SQLite file (`PRAGMA integrity_check`, `PRAGMA foreign_key_check`, compatible `user_version <= currentSchemaVersion`).
3. Keep a rollback copy of the current live DB + `-wal`/`-shm` files.
4. Close the live Drift `AppDatabase` cleanly (releasing OS file locks, especially strict on Windows).
5. Remove stale `-wal`/`-shm` sidecars, move the verified staged DB atomically into place, reopen `AppDatabase` (running forward migrations if older version), and verify a smoke read before deleting the rollback backup.
6. On any error at step 5, restore the rollback copy immediately and report a typed failure.
