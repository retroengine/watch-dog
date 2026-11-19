#!/usr/bin/env bash
# PostToolUse (Edit|Write|MultiEdit): run Prettier on the file Claude just changed.
# Silent no-op until Prettier is installed (end of M0). Never fails the edit.
set -uo pipefail

input=$(cat)
file=$(jq -r '.tool_input.file_path // empty' <<<"$input")
{ [ -z "$file" ] || [ ! -f "$file" ]; } && exit 0

root="${CLAUDE_PROJECT_DIR:-$(pwd)}"
prettier="$root/node_modules/.bin/prettier"
[ -x "$prettier" ] || exit 0

case "$file" in
  *.ts|*.tsx|*.js|*.mjs|*.cjs|*.jsx|*.json|*.css|*.md|*.yaml|*.yml|*.html)
    "$prettier" --write --log-level=warn "$file" >/dev/null 2>&1 || true ;;
esac
exit 0
