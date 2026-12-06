# Project Technical Context — <Project Name>

> Last verified: `<YYYY-MM-DD>` — always re-verify mutable facts against live files and lockfiles before acting.

## 1. Product & Platforms
- **Product summary:** <1–2 sentence domain description>
- **Target platforms:** <iOS / Android / macOS / Windows / Linux / Web / Backend API>
- **Stack:** <Flutter + Riverpod 3 + Drift + Supabase | Python + FastAPI + Postgres + ...>

## 2. Structural & Coding Overrides
- **Feature root path:** `<lib/features/ | lib/src/feature/ | src/>`
- **Test mirror path:** `<test/ | tests/>`
- **Hand-written file line cap:** `<200 | 230>` lines (`<script path>`)
- **Composition root convention:** `<application/providers/ | existing documented root — do not relocate existing providers>`
- **Localization system:** `<slang | flutter gen-l10n | N/A>`, supported locales: `<en, tr, ...>`, RTL locales: `<ar, fa, ... | none>`
- **Empty layer folders:** `<omit when unused | strict 4 folders>`

## 3. Persistence, Backend & Security Facts (Verify Live)
- **Local DB entrypoint:** `<path>` (check live `schemaVersion` in source; do not trust stale numbers)
- **Remote backend / migrations:** `<supabase/migrations/ | alembic/ | N/A>`
- **Local contract test script:** `<./tool/check_supabase_contract.sh | N/A>`
- **Special hardware / security seams:** <e.g., thermal printer protocol, LAN HTTP/WS auth, offline signed licensing, store subscriptions>

## 4. Verification Commands
- **Fast check:** `<command>`
- **Full merge gate:** `<command>`
- **Architecture compliance:** `<command>`
- **Runtime / E2E smoke:** `<command>`

## 5. Known Interim Migrations or Constraints
- <Record any intentional temporary repo constraint — e.g., legacy modules excluded from strict refactor until Phase X — with verify commands>
