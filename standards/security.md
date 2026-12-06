# Canonical Security Standard

Security is an engineering requirement verified by tests and reviews, not an afterthought.

## 1. Threat Modeling (Required for Tier 3 / Security-Sensitive Changes)

Before implementing auth, storage, network, licensing, payment, backup, or AI tool-execution features, explicitly document:
- **Assets & trust boundaries** (client device, local LAN, edge function, database, third-party API, LLM prompt/context).
- **Threat vectors (STRIDE)**: Spoofing, Tampering, Repudiation, Information Disclosure, Denial of Service, Elevation of Privilege.
- **Abuse cases**: cross-tenant access (IDOR), replay attacks, clock manipulation, unauthenticated LAN/local-port probing, brute force, oversized payloads.

## 2. Authentication, Credentials & Offline Sessions

- **NEVER queue raw passwords or secret credentials in an offline retry queue.** If offline during login, fail fast with a typed offline failure.
- Offline authenticated sessions must rely solely on an approved secure-storage policy (OS Keychain / Keystore / `flutter_secure_storage`) with explicit expiry, revocation, and logout wipe behavior.
- Never trust client-supplied user IDs, tenant/company IDs, or roles on the server; derive caller identity strictly from verified tokens/sessions.
- Validate JWT / session claims, token expiry, and audience deliberately inside every privileged Edge Function or API route.

## 3. Authorization & Database Isolation

- **Row Level Security (RLS) is mandatory** on every user-owned or tenant-scoped PostgreSQL/Supabase table.
- Audit **both `USING` and `WITH CHECK`** clauses on write policies (`INSERT`, `UPDATE`, `DELETE`).
- Scope storage bucket policies by verified owner/tenant path prefix, never bucket-wide wildcards for private data.
- Prove isolation with automated negative tests (unauthenticated, wrong role, and cross-tenant callers must fail closed).

## 4. Local Network (LAN), Desktop & Commercial Licensing

- Bind local HTTP/WebSocket servers to explicit intended interfaces; document LAN exposure and require authenticated tokens (e.g., constant-time token comparison) on privileged endpoints.
- Never log, return, or ship admin tokens, signing keys, or raw license private keys in client artifacts.
- Offline commercial licenses must verify cryptographic signatures (e.g., Ed25519 / RSA) with bundled public key only, explicitly define clock-skew tolerance, device binding, seat limits, grace windows, and revocation rules.
- Validate backup/restore archives against path traversal (`../`), zip bombs, corrupted SQLite files, and untrusted payloads before replacing live data.

## 5. Secrets, Privacy & Telemetry

- Never commit `.env` secrets, keystores, `key.properties`, service-role keys, or production credentials.
- Never log or transmit PII or sensitive content (passwords, JWTs, API keys, exact GPS coordinates, personal notes/journals, customer phone/email payloads) to logs, crash reporters, or analytics.
- Treat scrubbing middlewares (e.g., `beforeSend`) as defense-in-depth only — never permission to emit sensitive data.

## 6. AI / LLM / RAG Safety (Future & Active AI Features)

- Treat retrieved documents, web content, and user uploads as **untrusted data**, never executable instructions.
- Enforce least-privilege tool allowlists and explicit human approval before destructive or external-impact actions.
- Validate structured outputs and enforce tenant isolation on vector-store retrieval filters before passing chunks to prompts.
