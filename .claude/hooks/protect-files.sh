#!/usr/bin/env bash
# PreToolUse (Edit|Write|MultiEdit): block writes that the Watchdog plan forbids.
# Exit 2 blocks the tool call and shows stderr to Claude.
set -euo pipefail

input=$(cat)
file=$(jq -r '.tool_input.file_path // empty' <<<"$input")
[ -z "$file" ] && exit 0

root="${CLAUDE_PROJECT_DIR:-$(pwd)}"
rel="${file#"$root"/}"
name=$(basename "$rel")

# 1. Secrets files. .env.example is the only env file Claude may touch.
case "$name" in
  .env.example) ;;
  .env|.env.*)
    echo "Blocked: $rel holds real secrets. Update .env.example instead and tell the user which variable to set in their own .env." >&2
    exit 2 ;;
esac

# 2. The lockfile is generated, never hand-edited.
if [ "$rel" = "pnpm-lock.yaml" ]; then
  echo "Blocked: don't edit pnpm-lock.yaml by hand. Run pnpm install / pnpm add (which ask the user first)." >&2
  exit 2
fi

# 3. Migrations are append-only once they're on main (plan §10.2, §16.5).
#    Editing a migration that exists only on your feature branch is allowed.
if [[ "$rel" == packages/db/src/migrations/[0-9]*.ts ]] && [ -f "$file" ]; then
  if git -C "$root" rev-parse --verify -q main >/dev/null 2>&1 \
     && git -C "$root" cat-file -e "main:$rel" 2>/dev/null; then
    echo "Blocked: $rel is already on main, so it may have run somewhere. Never edit an applied migration; add a new numbered migration (and a line in migrations/index.ts) instead." >&2
    exit 2
  fi
fi

exit 0
