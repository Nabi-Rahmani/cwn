#!/usr/bin/env bash
#
# tool/collect_evidence.sh — Deterministic PR & verification evidence collector.
#
# Usage:
#   collect_evidence.sh [--root <dir>] [--out <markdown-file>]

set -euo pipefail

TARGET_ROOT="."
OUT_FILE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --root) TARGET_ROOT="$2"; shift 2 ;;
    --out)  OUT_FILE="$2"; shift 2 ;;
    -h|--help)
      echo "Usage: collect_evidence.sh [--root <dir>] [--out <file>]"
      exit 0
      ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

cd "$TARGET_ROOT" || exit 2

emit() {
  cat <<EOF
# Collected Repository Evidence

- **Captured at (UTC):** $(date -u +"%Y-%m-%dT%H:%M:%SZ")
- **Repository:** $(pwd)
- **Git Branch:** $(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "not-a-git-repo")
- **Git Commit:** $(git rev-parse --short HEAD 2>/dev/null || echo "N/A")
- **Working Tree Dirty:** $(git status --porcelain 2>/dev/null | wc -l | tr -d ' ') file(s)

## Toolchain Versions

EOF
  for tool_cmd in "flutter --version" "dart --version" "node --version" "python3 --version" "supabase --version"; do
    bin="${tool_cmd%% *}"
    if command -v "$bin" >/dev/null 2>&1; then
      first_line=$($tool_cmd 2>&1 | head -n 1 || true)
      echo "- \`$bin\`: $first_line"
    fi
  done

  echo ""
  echo "## Changed Files Summary"
  echo ""
  echo '```text'
  if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git status --short
    echo "---"
    git diff --stat || true
  else
    echo "Not a git repository."
  fi
  echo '```'
}

if [ -n "$OUT_FILE" ]; then
  mkdir -p "$(dirname "$OUT_FILE")"
  emit > "$OUT_FILE"
  echo "Evidence written to $OUT_FILE"
else
  emit
fi
