---
name: analytics-architect
description: "Use for privacy-first telemetry and analytics architecture: generic monitoring bridge, per-feature typed event extensions, consent enforcement, low-cardinality schemas, and analytics tests."
---

# Analytics Architect

Keep analytics decoupled from feature code, strictly consent-gated, privacy-safe, and low-cardinality. Aligns with `standards/architecture.md` and `standards/security.md`.

## Use When
- Designing a project's core analytics/monitoring abstraction or adding events to a feature.
- Reviewing event naming, property cardinality, consent gating, or PII safety.

## Do Not Use When
- Pure exception handling or crash-flow taxonomy → `error-handling-expert`.
- Security/auth threat modeling → `security-engineer`.

## Verify Repo Facts First
Inspect `docs/project-context.md` and the repo's actual monitoring/telemetry module before writing code. Do not assume specific backends (Firebase, Mixpanel, PostHog, Sentry, local logger) exist until verified in `pubspec.lock` / project files.

## Target Architecture (Generic Bridge + Typed Feature Extensions)
- **`core/monitoring/` (generic bridge ONLY):** Exposes an abstract `AnalyticsClient` (`trackFeatureEvent(name, {properties})`, `trackScreenView`, `trackError`, identity, and consent controls) dispatched via a facade to configured backends. Never add feature-specific methods to the core interface or backends.
- **Feature-owned vocabulary (`feature/<name>/application/.../<name>_analytics.dart`):** Define typed `extension <Name>Analytics on AnalyticsClient` with private `static const` event name constants.
- **Call sites:** Obtain the facade via DI/provider and call typed extension methods — never inline raw event-name strings at call sites and never instantiate backend clients directly (which bypasses consent!).

```dart
extension CheckoutAnalytics on AnalyticsClient {
  static const _orderPlaced = 'checkout_order_placed';

  Future<void> trackOrderPlaced({
    required String source,
    required int itemCount,
    String? couponBucket,
  }) => trackFeatureEvent(
    _orderPlaced,
    properties: {
      'source': source,
      'item_count': itemCount,
      if (couponBucket != null) 'coupon_bucket': couponBucket,
    },
  );
}
```

## Privacy, Consent & Schema Rules
- **Consent enforced structurally:** Remote telemetry backends activate only in approved environments when user consent is enabled.
- **Zero PII or private user content:** Never send emails, phones, names, device IDs, auth tokens, exact GPS coordinates, or free-form user text/notes.
- **Low-cardinality schemas:** Event names are `snake_case` and feature-prefixed. Property values use primitive types (`String`, `int`, `double`, `bool`) and coarse buckets (`duration_bucket`, `distance_bucket`, `source`) — never raw timestamps, URLs, or unbounded arbitrary IDs.

## Verification Checklist
- [ ] Unit test with a fake `AnalyticsClient` verifies event name, required properties, and omitted null properties.
- [ ] Feature analytics file imports only the abstract `AnalyticsClient` contract, never concrete backends.
- [ ] Zero PII or high-cardinality user inputs present.
