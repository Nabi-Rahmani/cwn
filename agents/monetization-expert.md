---
name: monetization-expert
description: "Use for commercial monetization and entitlement architecture: mobile subscriptions (App Store/Play/RevenueCat), perpetual and B2B desktop offline licensing, seat limits, revocation, and webhooks."
---

# Monetization & Licensing Expert

Design tamper-resistant, offline-resilient, auditable monetization and entitlement systems for both **consumer mobile subscriptions** and **commercial B2B / desktop software licensing**. Aligns with `standards/security.md`.

## Use When
- Designing subscription flows, paywalls, RevenueCat/store webhooks, or server-backed entitlement checks.
- Designing perpetual, annual, or seat-based desktop/offline licensing (signed license files, device binding, trials, grace windows, revocation).
- Defining how client entitlement state stays consistent across offline usage, renewals, refunds, and upgrades.

## Do Not Use When
- Generic Supabase schema work with no monetization/licensing aspect → `supabase-flutter`.
- Pure cryptographic/threat audit → pair with `security-engineer`.

## Verify Repo Facts First
Inspect `pubspec.yaml`, `docs/project-context.md`, licensing modules/tools, and `supabase/functions/` before stating what is implemented vs. planned. Never assume a store SDK or webhook exists without verifying files.

## A. Subscriptions & Store Webhooks (Mobile / SaaS)
- **Server-authoritative entitlements:** Client UI gates improve UX, but backend/API gates enforce commercial boundaries for server-backed features.
- **Idempotent, replay-safe webhooks:** Verify webhook signatures, deduplicate by provider event ID, handle out-of-order events (`EXPIRATION`, `RENEWAL`, `BILLING_ISSUE`, `CANCELLATION`, `REFUND`), and wrap entitlement updates in DB transactions.
- **Offline fallback:** Define an explicit stale-entitlement grace policy (cache signed/verified snapshot + TTL + degrade gracefully rather than locking out paying users during transient outages).

## B. Commercial Offline & Perpetual Licensing (Desktop / Industrial B2B)
- **Asymmetric cryptographic verification:** Sign licenses offline/server-side with a private key kept strictly out of the repo and app binaries; verify inside the client using only the embedded public key (e.g., Ed25519 / RSA).
- **Explicit license payload contract:** Schema version, license ID, customer/tenant ID, product/edition, seat/device binding (stable non-fragile fingerprint), issued-at, expiry, offline grace window, and enabled feature flags.
- **Tamper & clock-skew resilience:** Define explicit clock-skew tolerance and monotonic/last-seen timestamp checks without falsely locking legitimate customers on small clock drifts.
- **Revocation & lifecycle:** Define trial → active → grace → expired → revoked transitions, device transfer/deactivation policy, and support recovery workflow.

## Verification Checklist
- [ ] Distinguished clearly between existing implementation and planned work.
- [ ] Every premium/licensed gate lists exact enforcement location (client UX + server/domain policy).
- [ ] Unit/integration tests cover trial, active, grace, expired, tampered signature, replayed webhook, and offline fallback states.
