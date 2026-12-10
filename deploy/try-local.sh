#!/usr/bin/env bash
# Section M12 "Try it yourself": the production images and compose.prod.yaml on this machine.
#   deploy/try-local.sh up     build the images, start https://localhost:8443, migrate, run the smoke test
#   deploy/try-local.sh down   stop everything and delete its database
# Throwaway secrets and certificates live in $TRY_LOCAL_DIR (default ~/.cache/watchdog-try-local), never in
# the repository. Email lands in Mailpit at http://127.0.0.1:18025.
set -euo pipefail
cd "$(dirname "$0")/.."
export TAG=local IMAGE_PREFIX=watchdog TRY_LOCAL_DIR=${TRY_LOCAL_DIR:-$HOME/.cache/watchdog-try-local}
export ENV_FILE=$TRY_LOCAL_DIR/app.env POSTGRES_ENV_FILE=$TRY_LOCAL_DIR/postgres.env
site=https://localhost:8443

compose() {
  docker compose -p watchdog-local -f compose.prod.yaml -f deploy/compose.local.yaml --env-file "$ENV_FILE" "$@"
}

# Once: fresh secrets, and a certificate authority that signs Mailpit's STARTTLS certificate.
setup() {
  [ -f "$ENV_FILE" ] && return
  mkdir -p "$TRY_LOCAL_DIR/certs"
  local certs=$TRY_LOCAL_DIR/certs pg
  pg=$(openssl rand -hex 16)
  printf 'POSTGRES_USER=watchdog\nPOSTGRES_PASSWORD=%s\nPOSTGRES_DB=watchdog\n' "$pg" >"$POSTGRES_ENV_FILE"
  cat >"$ENV_FILE" <<EOF
NODE_ENV=production
SITE_DOMAIN=localhost
ACME_EMAIL=nobody@localhost
APP_URL=$site
BETTER_AUTH_URL=$site
DATABASE_URL=postgres://watchdog:$pg@postgres:5432/watchdog
BETTER_AUTH_SECRET=$(openssl rand -base64 32)
ENCRYPTION_KEYS=local:$(openssl rand -base64 32)
ENCRYPTION_KEY_CURRENT=local
SIGNING_SECRET=$(openssl rand -base64 32)
SMTP_URL=smtp://mailpit:1025?requireTLS=true
EMAIL_FROM_ACCOUNT=Watchdog <account@localhost>
EMAIL_FROM_ALERTS=Watchdog Alerts <alerts@localhost>
ENGINE_REGION=local
LOG_LEVEL=info
EOF
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj '/CN=watchdog try-local CA' \
    -keyout "$certs/ca.key" -out "$certs/ca.crt" 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -subj '/CN=mailpit' -keyout "$certs/mailpit.key" \
    -out "$certs/mailpit.csr" 2>/dev/null
  openssl x509 -req -in "$certs/mailpit.csr" -CA "$certs/ca.crt" -CAkey "$certs/ca.key" -CAcreateserial \
    -days 30 -extfile <(printf 'subjectAltName=DNS:mailpit') -out "$certs/mailpit.crt" 2>/dev/null
  chmod 644 "$certs/mailpit.key" # read by the Mailpit container; a throwaway key
}

case "${1:-}" in
  up)
    setup
    for app in api worker web; do
      docker build -q -f "apps/$app/Dockerfile" -t "watchdog-$app:local" --build-arg "VITE_SITE_URL=$site" . >/dev/null
      echo "built watchdog-$app:local"
    done
    compose up -d --wait postgres mailpit
    compose run --rm --no-deps api node apps/api/dist/migrate.js
    compose up -d --wait --wait-timeout 120
    CURL_OPTS=-k SMOKE_EMAIL="smoke-$(date +%s)@example.com" MAILPIT_URL=http://127.0.0.1:18025 \
      deploy/smoke.sh "$site"
    echo "Open $site (accept the local certificate). Email: http://127.0.0.1:18025"
    ;;
  down)
    compose down --volumes --remove-orphans
    ;;
  *)
    echo "usage: deploy/try-local.sh up|down" >&2
    exit 2
    ;;
esac
