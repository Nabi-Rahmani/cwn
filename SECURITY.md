# Security Policy

## Supported Versions

Only the latest published minor release of **CWN CLI** (`@codewithnabi/cwn`) receives security fixes.

## Built-In Safety Boundaries

CWN CLI is designed around fail-closed operational safety:

- **Zero `postinstall` execution:** Installing the npm package never writes to user home directories, AI provider configs, or project folders until you explicitly run `cwn install` or `cwn init`.
- **Ownership & rollback protection:** `cwn install` / `cwn update` track every managed file with SHA-256 receipts, detect untracked or user-modified conflicts before writing, create backup snapshots, and never overwrite unrelated user files or third-party toolkits.
- **Zero autonomous publication or deployment:** `cwn review` generates local reports, PR descriptions, and approval briefs only. It never executes `git push`, `git merge`, pull-request publication, or production deploys.
- **Disposable isolation for runtime & database checks:** `cwn runtime` and `cwn perf` refuse production flavors, remote production Supabase URLs (`*.supabase.co`), non-localhost PostgreSQL hosts, and unauthorized physical hardware.

## Reporting a Vulnerability

Please report suspected security vulnerabilities responsibly via GitHub Security Advisories on `https://github.com/Nabi-Rahmani/cwn/security/advisories/new` (do not open public issues with exploit details or sensitive credentials).

Include:
- Affected CWN CLI version (`cwn --version`) and OS/Node.js version.
- Minimal reproduction steps and expected vs. observed behavior.
- Any suggested fix or mitigation.

## Verifying Release Integrity

Each GitHub release publishes a `SHA256SUMS.txt` file for the versioned `.tgz` tarball. Verify checksums before installation:

```bash
shasum -a 256 -c SHA256SUMS.txt
```
