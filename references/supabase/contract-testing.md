# Supabase Real-Postgres & Multi-Tenant Contract Testing Reference

> Load on demand when adding or modifying PostgreSQL migrations, RLS policies, or Supabase Edge Functions.
> Canonical rules live in `agents/supabase-flutter.md` and `standards/security.md`.

## 1. Seven-Stage Local Contract Verification Pattern

Run all backend/DB verification against an isolated local Supabase stack (`supabase start`) with zero production URLs, credentials, or user data:

1. **Fresh Migration Proof:** `supabase db reset` applies every numbered migration from scratch plus bootstrap seed cleanly.
2. **Auth Boundary Proof:** Verify disabled public signup / invite-only policies return `4xx` when required by the product model.
3. **Edge Function Static & Unit Proof:**
   ```bash
   deno test --no-lock functions
   deno check --no-lock functions/*/index.ts
   ```
4. **pgTAP SQL & RLS Isolation Suite (`supabase test db`):**
   - Seed at least **two distinct tenants/companies** (`tenant_a`, `tenant_b`) and **multiple roles** (`admin`, `operator`, `viewer`, `unauthenticated`).
   - Assert every table has RLS enabled.
   - Assert **positive** access (own tenant + permitted role succeeds) AND **negative** access (`anon`, lower role, and **cross-tenant IDOR** return zero rows or fail with RLS violation on `SELECT`, `INSERT`, `UPDATE`, `DELETE`).
5. **Live Edge Function Matrix:** Call each Edge Function with valid caller, wrong-role caller, and cross-tenant caller; verify expected HTTP status and zero cross-tenant side effects.
6. **Concurrency & Idempotency Tests:**
   - Verify atomic claiming / state transitions under concurrent callers (only one claimant wins via `UPDATE ... WHERE status = 'queued'` or `SELECT ... FOR UPDATE SKIP LOCKED`).
   - Verify duplicate webhook deliveries or retried mutation requests with the same idempotency key produce no duplicate records or double-charges.
7. **Client Contract Integration:** Exercise the dev-flavor client against the local stack via `--dart-define` (never hardcoded production URLs).

## 2. Concurrency & Idempotency SQL Patterns

```sql
-- Atomic single-winner job claim (eliminates read-then-write race)
CREATE OR REPLACE FUNCTION public.claim_next_job(p_worker_id uuid)
RETURNS SETOF public.jobs
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.jobs
  SET status = 'claimed',
      claimed_by = p_worker_id,
      claimed_at = now()
  WHERE id = (
    SELECT id
    FROM public.jobs
    WHERE status = 'queued'
      AND expires_at > now()
    ORDER BY created_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 1
  )
  RETURNING *;
$$;
```

```sql
-- Webhook deduplication guard
CREATE TABLE IF NOT EXISTS public.processed_webhook_events (
  provider text NOT NULL,
  event_id text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_id)
);
```

## 3. Migration & Rollback Hygiene

Every numbered migration PR must document:
- Classification: **Additive**, **Backfill**, or **Destructive** (prefer expand-and-contract over destructive drops).
- Exact RLS `USING` and `WITH CHECK` policies added/modified.
- Rollback strategy if deployment aborts mid-release.
- Approval Gate confirmation (`standards/approval-gates.md`).
