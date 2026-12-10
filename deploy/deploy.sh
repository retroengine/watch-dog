#!/usr/bin/env bash
# Section M12 step 10: one deploy. The CI deploy job copies this file and compose.prod.yaml to the server
# and runs it there; you can run it by hand the same way (rolling back is deploying an older SHA):
#   cd /srv/watchdog && TAG=<commit sha> ./deploy.sh
set -euo pipefail
: "${TAG:?set TAG to the commit SHA to deploy}"
cd "$(dirname "$0")"
export TAG

# COMPOSE_FILE, READY_URL and CURL_OPTS are only overridden to rehearse a deploy on your own machine.
export COMPOSE_FILE=${COMPOSE_FILE:-compose.prod.yaml}
compose() { docker compose --env-file .env.production "$@"; }
site_domain=$(sed -n 's/^SITE_DOMAIN=//p' .env.production | tail -n 1)
: "${site_domain:?set SITE_DOMAIN in .env.production}"
ready_url=${READY_URL:-https://$site_domain/api/ready}

echo "deploying $TAG"
compose pull --quiet
compose up -d --wait postgres

# Migrations run once, as their own step, before any new container starts; never on app start. The old
# containers keep serving meanwhile, so every migration must keep the previous release working.
compose run --rm --no-deps api node apps/api/dist/migrate.js

# Recreates what changed. The old worker gets SIGTERM and up to 40 s to finish its running checks; checks
# due in that gap wait for the new worker (their leases make sure none is lost).
compose up -d --remove-orphans --wait --wait-timeout 120

# Ready from outside too: DNS, Caddy, the certificate and the API together.
# shellcheck disable=SC2086 # CURL_OPTS is a list of options
curl -fsS ${CURL_OPTS:-} --retry 10 --retry-delay 3 --retry-all-errors "$ready_url"
echo
echo "$(date -u +%FT%TZ) $TAG" >> deploys.log
echo "deployed $TAG"
