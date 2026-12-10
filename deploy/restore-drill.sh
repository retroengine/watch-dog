#!/usr/bin/env bash
# Section M12 step 9: the monthly restore drill ("untested backups aren't backups"). Run it on your own
# machine, where the age private key lives, with Docker, rclone and age installed:
#   BACKUP_REMOTE=b2:watchdog-backups AGE_IDENTITY=~/keys/watchdog-backup.txt TAG=<deployed sha> \
#     deploy/restore-drill.sh [backup file name]
# Restores the newest daily backup (or the one named) into a scratch PostgreSQL, applies the migrations of
# release TAG, runs the doctor as of the backup's time, prints how long it all took, then cleans up.
# Write the time in docs/runbook.md's drill log.
set -euo pipefail
: "${BACKUP_REMOTE:?set BACKUP_REMOTE, e.g. b2:watchdog-backups}"
: "${AGE_IDENTITY:?set AGE_IDENTITY to the age private key file}"
: "${TAG:?set TAG to the release whose migrations and doctor to run}"
prefix=${IMAGE_PREFIX:-ghcr.io/retroengine/watchdog}
started=$SECONDS

umask 077
tmp=$(mktemp -d)
container=watchdog-restore-drill-$$
cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

name=${1:-$(rclone lsf --files-only "$BACKUP_REMOTE/daily" | sort | tail -n 1)}
[ -n "$name" ] || { echo "no backups in $BACKUP_REMOTE/daily" >&2; exit 1; }
# watchdog-2026-12-10T021500Z.dump.age → 2026-12-10T02:15:00Z
stamp=$(sed -E 's/^watchdog-([0-9-]+)T([0-9]{2})([0-9]{2})([0-9]{2})Z\.dump\.age$/\1T\2:\3:\4Z/' <<<"$name")
echo "restoring $name (taken $stamp)"

rclone copyto "$BACKUP_REMOTE/daily/$name" "$tmp/$name" 2>/dev/null ||
  rclone copyto "$BACKUP_REMOTE/weekly/$name" "$tmp/$name"
age --decrypt --identity "$AGE_IDENTITY" --output "$tmp/backup.dump" "$tmp/$name"

docker run -d --name "$container" -e POSTGRES_PASSWORD=drill -e POSTGRES_DB=watchdog postgres:17 >/dev/null
# Over TCP: while the image initialises, a temporary server answers on the socket only, then restarts.
until docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d watchdog >/dev/null 2>&1; do sleep 1; done
# Ownership and grants belong to the production roles, which the scratch server doesn't have.
docker exec -i "$container" pg_restore --username=postgres --dbname=watchdog --no-owner --no-privileges \
  --exit-on-error <"$tmp/backup.dump"
echo "restored in $((SECONDS - started)) s"
# An empty database passes the doctor too: show that real data came back.
docker exec "$container" psql -U postgres -d watchdog -Atc "SELECT format('restored %s users, %s monitors, %s checks',
  (SELECT count(*) FROM \"user\"), (SELECT count(*) FROM monitors), (SELECT count(*) FROM checks))"

url=postgres://postgres:drill@127.0.0.1:5432/watchdog
run() { docker run --rm --network "container:$container" -e DATABASE_URL="$url" "$@"; }
run "$prefix-api:$TAG" node apps/api/dist/migrate.js
run "$prefix-worker:$TAG" node apps/worker/dist/doctor.js --at "$stamp"
echo "restore drill passed in $((SECONDS - started)) s"
