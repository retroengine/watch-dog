#!/usr/bin/env bash
# PreToolUse (Bash): a second line of defence behind the deny rules, which
# only match command prefixes. Exit 2 blocks the command and tells Claude why.
set -euo pipefail

input=$(cat)
cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
[ -z "$cmd" ] && exit 0

block() { echo "Blocked: $1" >&2; exit 2; }

# Force pushes anywhere in a compound command.
if grep -Eq 'git[[:space:]]+push([^|;&]*)[[:space:]](--force|-f)([[:space:]]|$|=)' <<<"$cmd"; then
  block "force push. Ask the user to do this themselves if it's really needed."
fi

# Recursive deletes of home, root or parent directories.
if grep -Eq 'rm[[:space:]]+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)[a-zA-Z]*[[:space:]]+(/|~|\$HOME|\.\.)([[:space:]/]|$)' <<<"$cmd"; then
  block "recursive delete outside the project."
fi

# Production stack is deployed by the user through CI, never from here (plan M12).
if grep -q 'compose.prod.yaml' <<<"$cmd" && ! grep -Eq 'config([[:space:]]|$)' <<<"$cmd"; then
  block "production compose commands. Only 'docker compose -f compose.prod.yaml config' (validation) is allowed from a dev session."
fi

# Turning off the SSRF guard outside development/test (plan §12.6).
if grep -q 'ALLOW_PRIVATE_TARGETS=true' <<<"$cmd" && grep -q 'NODE_ENV=production' <<<"$cmd"; then
  block "ALLOW_PRIVATE_TARGETS must never be true with NODE_ENV=production."
fi

# Load tests only against the local stack and the mock target (plan §16.12).
if grep -Eq '(^|[[:space:];&|])k6[[:space:]]+run' <<<"$cmd"; then
  base=$(grep -Eo 'BASE_URL=[^[:space:]]+' <<<"$cmd" | head -n1 | cut -d= -f2- || true)
  if [ -n "$base" ] && ! grep -Eq '^https?://(localhost|127\.0\.0\.1|mock-target|api|caddy)(:[0-9]+)?(/|$)' <<<"$base"; then
    block "k6 BASE_URL '$base' isn't local. Never load-test real sites."
  fi
fi

exit 0
