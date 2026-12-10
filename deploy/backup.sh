#!/usr/bin/env bash
# Section M12 step 9: the nightly backup, from the deploy user's crontab on the server:
#   15 2 * * * BACKUP_REMOTE=b2:watchdog-backups BACKUP_AGE_RECIPIENT=age1… /srv/watchdog/backup.sh >> /srv/watchdog/backup.log 2>&1
# pg_dump (custom format) → age, encrypted to a public key whose private half is NOT on this server, so
# a stolen server or bucket can't read old backups → rclone to object storage at another provider.
# Keeps 7 daily and 4 weekly copies. BACKUP_PING_URL (optional) is pinged after a good run, so an outside
# check alerts you when backups stop.
set -euo pipefail
: "${BACKUP_REMOTE:?set BACKUP_REMOTE to an rclone remote and path, e.g. b2:watchdog-backups}"
: "${BACKUP_AGE_RECIPIENT:?set BACKUP_AGE_RECIPIENT to the age public key}"
cd "$(dirname "$0")"
export TAG=${TAG:-unused} # compose.prod.yaml requires it; exec only uses the running postgres

umask 077
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
name="watchdog-$(date -u +%Y-%m-%dT%H%M%SZ).dump.age"

# The dump is written in full before anything is uploaded, so a failed dump never replaces a good copy.
docker compose -f compose.prod.yaml --env-file .env.production exec -T postgres \
  sh -c 'pg_dump --format=custom --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"' |
  age --encrypt --recipient "$BACKUP_AGE_RECIPIENT" >"$tmp/$name"

rclone copyto "$tmp/$name" "$BACKUP_REMOTE/daily/$name"
if [ "$(date -u +%u)" = 7 ]; then rclone copyto "$tmp/$name" "$BACKUP_REMOTE/weekly/$name"; fi

# Retention: names sort by time, so everything but the newest N goes. Listing a folder that doesn't exist
# yet (weekly/ before the first Sunday) fails on some backends; the upload above already proved access.
prune() {
  { rclone lsf --files-only "$BACKUP_REMOTE/$1" 2>/dev/null || true; } | sort | head -n "-$2" | while read -r old; do
    rclone deletefile "$BACKUP_REMOTE/$1/$old"
  done
}
prune daily 7
prune weekly 4

echo "$(date -u +%FT%TZ) backed up $name ($(du -h "$tmp/$name" | cut -f1))"
if [ -n "${BACKUP_PING_URL:-}" ]; then curl -fsS -m 10 --retry 3 "$BACKUP_PING_URL" >/dev/null; fi
