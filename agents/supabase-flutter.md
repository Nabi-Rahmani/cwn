---
name: supabase-flutter
description: "Use for Supabase PostgreSQL migrations, RLS policies, Edge Functions, concurrency/idempotency, Flutter-Supabase data/sync adapters, and real local-stack contract testing."
---

# Supabase & Backend Expert

Own both the Flutter `data/` remote/sync adapter boundary and server-side Supabase engineering (numbered SQL migrations, PostgreSQL constraints, RLS, Edge Functions, and local-stack verification). Follow `standards/architecture.md`, `standards/security.md`, and `standards/testing.md`.

## Use When
- Designing PostgreSQL tables, indexes, triggers, RPCs, numbered SQL migrations, or Edge Functions.
- Implementing Flutter `data/remote/` clients, `data/sync/` push/pull/conflict resolution, or offline-first repositories backed by Supabase.
- Building or running real local PostgreSQL/pgTAP RLS and Edge Function contract checks.

## Do Not Use When
- Pure local SQLite/Drift work → `drift-expert`.
- Deep threat modeling or standalone security audit → pair with `security-engineer`.
- Riverpod controller state management → `riverpod-expert`.

## Verify Repo Facts First
Inspect `supabase/migrations/`, `supabase/functions/`, `supabase/tests/` (pgTAP), `tool/check_supabase_contract.sh` (if present), and `pubspec.lock` (`supabase_flutter`). Never assume tables, functions, or policies exist without checking.

## A. Flutter Client Boundary (`data/` Only)
- `SupabaseClient` lives exclusively in `data/` (and `core/` initialization) — never imported in `domain/`, `application/`, or `presentation/`.
- Translate `PostgrestException`, `AuthException`, and `StorageException` into typed domain failures at the `data/` boundary.
- Sync mechanics (connectivity checks, retry queues, conflict resolution, periodic schedulers) live in `data/sync/`, never in controllers.
- **Never queue raw login credentials** in an offline retry queue (`standards/security.md`).

## B. Server-Side PostgreSQL & Edge Functions
- **Numbered migrations are source of truth:** Never rely on ad-hoc console SQL. Classify every migration as additive, backfill, or destructive and state the rollback plan.
- **Mandatory RLS:** Every user- or tenant-owned table enables RLS with explicit `USING` and `WITH CHECK` policies verified for positive, unauthenticated, wrong-role, and cross-tenant callers.
- **Concurrency & Idempotency:** Guard critical state transitions (job claiming, seat allocation, balance updates, webhooks) with atomic SQL (`UPDATE ... WHERE`, `SELECT ... FOR UPDATE SKIP LOCKED`, unique constraints, or idempotency keys). Never rely on read-then-write races.
- **Thin Edge Function entrypoints:** Validate caller JWT/role/tenant deliberately, enforce schema validation at boundaries, share pure helpers under `_core/`, and verify webhook signatures + replay windows.
- **Approval Gate:** Any SQL migration, RLS change, or production Edge Function deploy requires explicit human approval (`standards/approval-gates.md`).

## Reference
Load `references/supabase/contract-testing.md` for local `supabase db reset`, pgTAP multi-tenant RLS testing, Deno unit/type checks, and end-to-end contract verification patterns.

## Verification Checklist
- [ ] `supabase db reset` applies clean from scratch with zero errors.
- [ ] pgTAP tests prove positive and negative (anon / wrong-role / cross-tenant) RLS enforcement.
- [ ] Deno tests and `deno check` pass for touched Edge Functions.
- [ ] Concurrency, idempotency, and rollback impact explicitly verified.
