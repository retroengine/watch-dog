#!/usr/bin/env bash
# Section M12 "Tests you must write": the smoke test after a deploy, from outside the server.
#   deploy/smoke.sh https://watchdog.example.in
# SMOKE_EMAIL=you+smoke@example.in also signs that address up; check its inbox for the verification email
# (MAILPIT_URL=http://127.0.0.1:18025 checks it for you on the local stack). CURL_OPTS=-k accepts the
# local stack's own certificate authority.
set -euo pipefail
base=${1:?usage: smoke.sh https://<site>}
base=${base%/}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail() {
  echo "FAIL: $*" >&2
  exit 1
}
# shellcheck disable=SC2086 # CURL_OPTS is a list of options
get() { curl -sS ${CURL_OPTS:-} "$@"; }
status() { get -o /dev/null -w '%{http_code}' "$@"; }

# 1. The API answers through Caddy, and it can reach the database.
code=$(status "$base/api/ready")
[ "$code" = 200 ] || fail "/api/ready returned $code"
echo "ok   /api/ready returns 200"

# 2. / is the pre-rendered page (real content, not the empty app shell), with every security header.
headers=$(get -D - -o "$tmp/index.html" "$base/")
grep -q '<h1' "$tmp/index.html" || fail "/ is not the pre-rendered page"
for h in strict-transport-security content-security-policy x-content-type-options x-frame-options \
  referrer-policy permissions-policy; do
  grep -qi "^$h:" <<<"$headers" || fail "/ has no $h header"
done
if grep -qi '^server:' <<<"$headers"; then fail "/ names the server software"; fi
echo "ok   / is pre-rendered HTML with the security headers"

# 3. App routes get the app shell; a missing asset is a 404, not HTML that breaks the page.
code=$(status "$base/dashboard")
[ "$code" = 200 ] || fail "/dashboard returned $code"
code=$(status "$base/assets/does-not-exist.js")
[ "$code" = 404 ] || fail "a missing asset returned $code"
echo "ok   app routes return the app shell; missing assets return 404"

# 4. Optional: a sign-up sends its verification email.
if [ -n "${SMOKE_EMAIL:-}" ]; then
  password=$(openssl rand -base64 24)
  code=$(get -o "$tmp/signup.json" -w '%{http_code}' -H "Origin: $base" -H 'Content-Type: application/json' \
    --data "{\"email\":\"$SMOKE_EMAIL\",\"password\":\"$password\",\"name\":\"Smoke test\"}" \
    "$base/api/auth/sign-up/email")
  [ "$code" = 200 ] || fail "sign-up returned $code: $(cat "$tmp/signup.json")"
  if [ -n "${MAILPIT_URL:-}" ]; then
    for _ in $(seq 1 30); do
      found=$(curl -sS --get --data-urlencode "query=to:\"$SMOKE_EMAIL\"" "$MAILPIT_URL/api/v1/search")
      if grep -q '"ID"' <<<"$found"; then
        echo "ok   the sign-up email arrived"
        exit 0
      fi
      sleep 1
    done
    fail "no sign-up email for $SMOKE_EMAIL after 30 s"
  fi
  echo "ok   signed up $SMOKE_EMAIL: check that inbox for the verification email"
fi
