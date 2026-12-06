#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "==> [1/4] Type checking & building TypeScript..."
(cd "$REPO_ROOT" && npm run typecheck && npm run build)

echo "==> [2/4] Validating canonical manifest, frontmatter, denylist, references & adapters..."
node "$REPO_ROOT/dist/core/validate.js"

echo "==> [3/4] Checking shell script syntax..."
for sh_file in "$SCRIPT_DIR"/*.sh; do
  bash -n "$sh_file"
done
echo "OK: all shell scripts passed bash -n."

echo "==> [4/4] Checking executable permissions..."
for exec_file in "$REPO_ROOT/dist/bin/cwn.js" "$SCRIPT_DIR"/*.sh; do
  if [ ! -x "$exec_file" ]; then
    echo "FAIL: file is not executable: $exec_file" >&2
    exit 1
  fi
done
echo "OK: dist/bin/cwn.js and all tool/*.sh scripts are executable."
echo "ALL VALIDATION CHECKS PASSED ($REPO_ROOT)."
