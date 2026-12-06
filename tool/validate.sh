#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "==> [1/4] Validating canonical manifest, frontmatter, denylist, references & adapters..."
node "$SCRIPT_DIR/lib/validate.mjs"

echo "==> [2/4] Checking JavaScript module syntax..."
for mjs_file in "$REPO_ROOT"/bin/*.mjs "$SCRIPT_DIR"/lib/*.mjs "$REPO_ROOT"/adapters/*.mjs "$REPO_ROOT"/tests/*.mjs; do
  node --check "$mjs_file"
done
echo "OK: all JavaScript modules passed node --check."

echo "==> [3/4] Checking shell script syntax..."
for sh_file in "$SCRIPT_DIR"/*.sh; do
  bash -n "$sh_file"
done
echo "OK: all shell scripts passed bash -n."

echo "==> [4/4] Checking executable permissions..."
for exec_file in "$REPO_ROOT"/bin/*.mjs "$SCRIPT_DIR"/*.sh; do
  if [ ! -x "$exec_file" ]; then
    echo "FAIL: file is not executable: $exec_file" >&2
    exit 1
  fi
done
echo "OK: all bin/*.mjs and tool/*.sh scripts are executable."
echo "ALL VALIDATION CHECKS PASSED ($REPO_ROOT)."
