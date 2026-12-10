# Watchdog runbook

What to do when something goes wrong (section M11 step 6). Every situation has the same four parts:
**Notice** (what tells you), **Check** (commands to confirm and narrow it down), **Fix**, **Afterwards**.

Two rules hold everywhere:

- **Never hand-delete incidents or checks.** Uptime is computed from incidents (section 8). Deleting one rewrites history users have already seen. Where this runbook edits rows by hand, it says exactly which ones and why.
- **Prefer letting the engine or a job do the work again.** Jobs are idempotent and catch up on their own: partitions, rollups, retention and the doctor. A claim that was lost comes back when its lease runs out (120 s).

Shorthand used below:

```bash
psql() { docker exec -i watchdog-postgres psql -U watchdog -d watchdog -c "$1"; }   # local
# Production, on the server in /srv/watchdog (no database port is ever published):
dc() { TAG=$(tail -n 1 deploys.log | cut -d' ' -f2) docker compose -f compose.prod.yaml --env-file .env.production "$@"; }
psql() { dc exec -T postgres psql -U watchdog -d watchdog -c "$1"; }
curl -s localhost:9465/metrics | grep '^watchdog_'    # worker metrics (internal port, never public)
curl -s localhost:9464/metrics | grep '^http_request' # API metrics
```

Logs: the `pnpm dev` terminal locally; in production `dc logs --since 30m worker` (or `api`, `caddy`). Server setup and deploys: [deploy.md](deploy.md).
Admin pages: `/admin/system` (doctor report, job states, outbox, counts), `/admin/hosts` (blocked hosts, top targets), `/admin` (users), `/admin/audit`.

## Alerts you can receive

| You receive                                                                           | From                                                            | Go to                                                 |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------- |
| "Check is down / late" from the heartbeat service                                     | Dead man's switch (`EXTERNAL_HEARTBEAT_URL`)                    | [Worker down or stuck](#worker-down-or-stuck)         |
| `/` or `/api/ready` failing                                                           | External uptime service                                         | [API down](#api-down)                                 |
| Email "Watchdog doctor: N checks are failing"                                         | Doctor job, to every admin, at most once an hour                | [Doctor failures](#doctor-failures)                   |
| Doctor's "ran at" on `/admin/system` older than about 20 min                          | You, looking                                                    | [Jobs role not running](#jobs-role-not-running)       |
| Dashboard: schedule lag p95 rising, in-flight pinned at concurrency                   | Grafana                                                         | [Worker down or stuck](#worker-down-or-stuck)         |
| Dashboard: `watchdog_outbox_pending` rising                                           | Grafana                                                         | [Outbox backlog growing](#outbox-backlog-growing)     |
| Dashboard: deliveries with `status="retry"` or `"failed"` rising for one channel type | Grafana                                                         | [A provider is failing](#a-provider-is-failing)       |
| Dashboard: `watchdog_canary_healthy` is 0; log "canaries failing"                     | Grafana, worker log                                             | [Canaries unhealthy](#canaries-unhealthy)             |
| Host disk usage high; database size growing                                           | Your server provider's disk alert (M12) or the size query below | [Database disk filling](#database-disk-filling)       |
| A site owner complains; top targets shows one host far ahead                          | Contact form (`CONTACT_INBOX`), `/admin/hosts`                  | [Abuse: one site hammered](#abuse-one-site-hammered)  |
| A secret was committed, pasted or logged                                              | You                                                             | [Rotating a leaked secret](#rotating-a-leaked-secret) |

There are no Prometheus alert rules yet: the metrics are watched on the dashboard. The two alerts that
must reach you without looking at anything come from outside: the heartbeat service and the external uptime check.

## Setting up the outside watchers

A monitor can't report its own total outage, so two checks live with another provider (section 16.11).

1. **Dead man's switch.** Create a check at a heartbeat service such as Healthchecks.io: period **1 minute**, grace **2 minutes**. Put its ping URL in `EXTERNAL_HEARTBEAT_URL` (https in production, the token in the path, never `user:password@`) for every worker process with the `engine` role. A dead worker stops pinging at once. A stuck one stops after at most 65 s, then a minute's period and the 2-minute grace pass, so the service alerts you within about 4 minutes, inside the 5-minute target in M11's Definition of done. A 3-minute grace would bring a stuck loop to about 5 minutes.
2. **External uptime checks** from a different provider than the one hosting Watchdog: `https://<domain>/` (Caddy and the pre-rendered site) and `https://<domain>/api/ready` (API plus database). Use a 1-minute interval and alert by email or phone.

Test both after setting them up: stop the worker, and you should hear from the heartbeat service within 5 minutes. Then stop the API.

### Running Prometheus and Grafana locally

```bash
docker compose --profile observability up -d   # Prometheus :9090, Grafana :3001 (dashboard "Watchdog")
METRICS_HOST=0.0.0.0 pnpm dev                   # so Prometheus in Docker can reach :9464 and :9465 on the host
```

Prometheus → Status → Targets should show `watchdog-api` and `watchdog-worker` as UP.

## Worker down or stuck

**Notice.** The heartbeat service alerts. A worker with the `engine` role pings `EXTERNAL_HEARTBEAT_URL` once a minute, but only while healthy: the loop must have claimed from the database within the last **65 s** (longer than the slowest check, a 30 s timeout retried once as GET, so an engine whose every slot holds a slow check still counts as alive), and the p95 schedule lag over the last minute must be at most **30 s**. Otherwise it withholds the ping, and the service alerts once its grace period runs out.

**Check.**

- Is the process alive? Locally: the `pnpm dev` terminal. Deployed: `docker compose ps worker`.
- Logs: `engine unhealthy: heartbeat withheld` with `reason`:
  - `loop_stalled`: the loop stopped claiming, usually because the database is unreachable (look for `claim failed; backing off`).
  - `lagging`: checks start too late.
  - `loop_never_ran`: the worker hasn't completed a claim since it started.
- `heartbeat ping failed` means the worker is healthy but can't reach the heartbeat service (outbound network or DNS).
- Metrics: `curl -s localhost:9465/metrics | grep -E 'watchdog_checks_in_flight|watchdog_engine_concurrency|eventloop_lag_p99'`. If in-flight equals concurrency for minutes, the engine is saturated.
- Database: `psql "SELECT count(*) FROM monitors WHERE NOT is_paused AND suspended_reason IS NULL AND next_check_at < now() - interval '2 minutes'"` counts monitors waiting.

**Fix.**

- Dead: restart it. On `SIGTERM` it stops claiming and lets running checks finish (up to 35 s). Monitors it had claimed come back to another worker when their 120 s lease runs out, even after `SIGKILL`.
- Database unreachable: fix the database first (see API down). The worker recovers by itself.
- Saturated: raise `ENGINE_CONCURRENCY` or start another process with `WORKER_ROLES=engine`. Claims use `SKIP LOCKED`, so engines never take the same monitor.
- Event-loop delay high: look for one huge response or a CPU-bound bug in the logs around the time it started.

**Afterwards.** The heartbeat service shows pings again. The schedule-lag panel drops back. The doctor's `overdue_monitors` is 0 at its next run.

## API down

**Notice.** The external check on `/` or `/api/ready` alerts.

**Check.**

- `curl -fsS https://<domain>/api/health` is liveness. It never touches the database, so it fails only if the API process or Caddy is down.
- `curl -fsS https://<domain>/api/ready` runs `SELECT 1`, so a database problem gives 503.
- Reading the two together:
  - both fail: process or proxy;
  - health OK, ready 503: database;
  - `/` fails, health OK: Caddy or the static site.
- Database: `docker exec watchdog-postgres pg_isready -U watchdog -d watchdog`, then [Database disk filling](#database-disk-filling) if it refuses writes.

**Fix.** Restart what failed. A full disk is the most common cause of a database that won't accept writes.

**Afterwards.** Both external checks are green. `http_request_duration_seconds` shows 2xx again on `/api/v1/*` routes.

## Database disk filling

**Notice.** The host's disk alert (M12), or the size growing faster than expected.

**Check.**

```bash
psql "SELECT pg_size_pretty(pg_database_size('watchdog'))"
psql "SELECT relname, pg_size_pretty(pg_total_relation_size(relid)) FROM pg_statio_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 15"
psql "SELECT count(*) FROM pg_inherits WHERE inhparent = 'checks'::regclass"   # raw-check partitions, one per day
```

Retention runs daily at 00:30 UTC:

- It drops raw-check partitions older than the longest `raw_retention_days` of any plan.
- It deletes hourly rollups and alert events after 90 days, the audit log after 365 days, incident snapshots after 30 days, and test runs after 24 hours.

The log line is `retention done`, and a failure is `job failed` with `job: retention`.

**Fix.**

- No `retention done` log line for days: the jobs role isn't running (see [below](#jobs-role-not-running)), or the job is failing. Read its error.
- A plan with a large `raw_retention_days` keeps every partition that long: `psql "SELECT id, raw_retention_days FROM plans"`.
- Emergency only: you may drop a `checks_YYYYMMDD` partition whose whole day is older than the longest raw retention. That is exactly what the job would do. Rollups keep the history, so uptime and charts survive.
- Then grow the disk. Expected growth per monitor: TBD: measure in M14.

**Afterwards.** The size query again. Tomorrow, `retention done` appears in the logs.

## Outbox backlog growing

**Notice.** `watchdog_outbox_pending` (pending plus sending deliveries) keeps rising on the dashboard, or the doctor reports `stuck_deliveries`.

**Check.**

```bash
psql "SELECT c.type, d.status, count(*), min(d.next_attempt_at) FROM alert_deliveries d JOIN alert_channels c ON c.id = d.channel_id WHERE d.status IN ('pending','sending') GROUP BY 1, 2 ORDER BY 3 DESC"
```

- All channel types growing: the notifier isn't running. Check `WORKER_ROLES` includes `notifier` in some process.
- One type growing: that provider is failing (next section).
- A large outage produces a burst. Three or more downs for one channel in a batch become one summary message, so a burst drains fast.

**Fix.** Start or restart a notifier. It also polls, so a missed `NOTIFY` never strands a row. Rows stuck in `sending` are re-claimed once their lease has passed. Delivery is at-least-once, so nothing needs re-inserting.

**Afterwards.** The backlog panel falls. The deliveries panel shows `sent`.

## A provider is failing

**Notice.** Deliveries with status `retry` or `failed` rise for one channel type: email (SMTP), Telegram, Discord, Slack or webhooks.

**Check.** `psql "SELECT type, health, count(*), max(last_error) FROM alert_channels GROUP BY 1, 2"`. For SMTP, also check whether account emails (sign-up verification, password reset) fail. They use the same server.

**What the system already does.**

- A failed send is retried after 30 s, 2 min, 10 min, 30 min and 1 h (±20 % jitter, never sooner than `Retry-After`). After that the delivery is `failed`.
- Three final failures in a row mark a channel `broken`, and its owner gets an email through another route.
- Any later successful send, or a channel test, sets it back to `ok`.
- Each channel sends at most 30 messages an hour; beyond that, deliveries are `skipped`.

**Fix.**

- Provider outage: wait. Retries cover about 1 h 40 min.
- Our side (expired `TELEGRAM_BOT_TOKEN`, SMTP credentials, IP blocked by the provider): fix the setting and restart the worker.
- After a long outage, owners of `broken` channels can press "Send test" on the channel page to prove the channel works again.

**Afterwards.** `retry`/`failed` rates drop. `health = 'broken'` counts stop growing.

## Doctor failures

**Notice.** The email "Watchdog doctor: N checks are failing" with example ids, sent to every admin at most once an hour (so at least one account must have `role = 'admin'`, and outgoing mail must work, or nobody gets it), or non-zero values on the "Doctor failures" panel. The doctor runs every 10 minutes on one worker and stores its report in `job_state` (`doctor`). The email bookkeeping is the `doctor_email` row; delete that row to get a fresh email at the next run.

**Check.** `/admin/system` shows each check's count and up to five example ids. Each check is one query in `packages/core/src/ops/doctor.ts`; run it by hand to see every row. Before fixing anything, look at the monitor's recent history:

```bash
psql "SELECT checked_at, ok, failure_reason, status_code FROM checks WHERE monitor_id = '<id>' ORDER BY checked_at DESC LIMIT 20"
psql "SELECT id, started_at, confirmed_at, resolved_at, in_maintenance FROM incidents WHERE monitor_id = '<id>' ORDER BY started_at DESC LIMIT 5"
psql "SELECT action, actor_id, created_at, details FROM audit_log WHERE target_id = '<id>' ORDER BY id DESC LIMIT 10"
```

Every doctor failure except the job ones means a bug or a hand edit. Write down the ids and what you saw before you change anything.

### down_without_incident

A monitor is `down` with no open incident, so the outage is not being recorded.

- If the site is up again, the engine sets the monitor `up` after the recovery threshold, and the check clears by itself.
- If the site is still down, the last resort is to put the monitor back to `pending` so the next failure opens a proper incident:
  `UPDATE monitors SET status = 'pending', consecutive_failures = 0, consecutive_successes = 0, first_failure_at = NULL, first_success_at = NULL, claim_id = NULL, next_check_at = now() WHERE id = '<id>'`.

### incident_on_healthy_monitor

An incident is still open on a monitor that is `up` or `pending`. Its downtime keeps growing in uptime.

- Find when the site came back: the first `ok` check after the incident's last failure.
- Close the incident at that time, and only that incident:
  `UPDATE incidents SET resolved_at = '<that check''s checked_at>' WHERE id = '<incident id>' AND resolved_at IS NULL`.
- Then clear the monitor's `current_incident_id` as in the next check.

### current_incident_mismatch

The monitor's `current_incident_id` isn't its open incident. A later recovery wouldn't close the right one. Point it at the open incident, or at NULL when there is none:
`UPDATE monitors m SET current_incident_id = (SELECT i.id FROM incidents i WHERE i.monitor_id = m.id AND i.resolved_at IS NULL) WHERE m.id = '<id>'`.

### down_alert_missing

An incident confirmed more than 5 minutes ago, outside maintenance, on a monitor with verified channels, has no `down` alert event. The outbox row is written in the same transaction as the incident, so this means the incident was created outside the engine or alerting has a bug. Don't insert alert events by hand: only `packages/core/src/alerts` writes them. Tell the owner directly, then find the cause.

### stuck_deliveries

A delivery is overdue by more than an hour: `pending` past its `next_attempt_at`, or `sending` past its lease. "Overdue", not "an hour old", because retries legitimately take about 1 h 40 min. See [Outbox backlog growing](#outbox-backlog-growing).

### overdue_monitors

Active HTTP monitors are more than 10 minutes past their `next_check_at`, so the engine isn't keeping up. See [Worker down or stuck](#worker-down-or-stuck). It also counts monitors with no recorded result for 3 intervals plus 10 minutes (`updated_at`), whose check keeps being postponed: `next_check_at` moves forward on every postponement, so lateness alone misses them. A monitor whose redirect host is out of budget records `redirect_not_followed` after 2 intervals, so look for one that doesn't: `psql "SELECT id, target_host, next_check_at, updated_at FROM monitors WHERE id = '<id>'"` and the worker log for that `monitorId`. Paused and suspended monitors are excluded on purpose.

### future_partitions

Fewer than 3 future daily partitions exist for `checks`. If today's partition is missing, every check insert fails. The partitions job runs hourly and at worker start. Find its `job failed` error, then create them the same way it does, which is safe to repeat:
`SELECT ensure_checks_partition(d::date) FROM generate_series((now() AT TIME ZONE 'UTC')::date, (now() AT TIME ZONE 'UTC')::date + 7, interval '1 day') AS d`.

### rollup_watermark_stale

The hourly rollup watermark (`job_state` row `rollup_hourly`, value `{"until": ...}`) is more than 3 hours behind. Normally it trails by about an hour, because the job runs at five past the hour. Fix the job's error (`job failed`, `job: rollup-hourly`). It then catches up a day per statement. Never move the watermark forward by hand: that skips hours for good. Moving it back is safe, because the rollups are recomputed with upserts. `rollup_daily` works the same way, once a day at 00:15 UTC.

### Jobs role not running

If the doctor's "ran at" time on `/admin/system` is old, no process with `WORKER_ROLES` including `jobs` is running. Then the doctor, partitions, rollups, retention and reminders have all stopped. The dead man's switch doesn't cover this, because it watches the engine. Start a jobs worker. Each job takes an advisory lock, so running two is safe.

## Canaries unhealthy

**Notice.** `watchdog_canary_healthy` is 0, and the log says `canaries failing: network failures no longer count toward thresholds`.

**Meaning.** At least half of the last two rounds of requests to `CANARY_URLS` failed. That points at Watchdog's own network, not users' sites. While the gate is closed, network-level failures don't count toward thresholds, so a real network outage at a user's site can go unalerted. Status-code, keyword and assertion failures still count.

**Check.** From the server, `curl` each URL in `CANARY_URLS`, and check DNS (`getent hosts <name>`) and outbound firewall rules.

**Fix.** Restore outbound connectivity. If one canary was retired by its owner, replace it in `CANARY_URLS` and restart the worker. In production an empty `CANARY_URLS` logs a warning: the gate is then off, and an outage on our side would look like every monitor failing.

**Afterwards.** The log says `canaries healthy again`, and the gauge is back to 1.

## Abuse: one site hammered

**Notice.** A site owner complains, or one host is far ahead under top targets on `/admin/hosts`.

**Check.**

- Top targets lists scheduled checks per minute, monitors and accounts per host.
- One host's active monitors are capped at 30 checks a minute across all users. Redirect hops to a host spend a separate budget of 30 a minute for that host, at most half of it per account, so a host receives at most about 60 requests a minute from one worker, however many monitors redirect to it (ADR 0014). A monitor whose redirect is refused for budget retries after at least half an interval. After two intervals with no result it records `redirect_not_followed` ("The redirect to … was not followed"), which never counts toward going down.
- Many `redirect_not_followed` checks pointing at one host mean its redirect budget is saturated: `psql "SELECT m.user_id, count(*) FROM checks c JOIN monitors m ON m.id = c.monitor_id WHERE c.failure_reason = 'redirect_not_followed' AND c.checked_at > now() - interval '1 hour' GROUP BY 1 ORDER BY 2 DESC"` lists the accounts whose monitors were refused. Victims and the abuser both appear; the abuser is the account whose monitors sit on many throwaway hosts that all redirect to the same site (look at its monitors on `/admin/users/<id>`), and disabling it frees the budget.
- Who is behind it: `psql "SELECT user_id, count(*) FROM monitors WHERE target_host = '<host>' GROUP BY 1 ORDER BY 2 DESC"`. Then `/admin/users/<id>` for usage and `/admin/audit`.

**Fix.**

- **Block the host** on `/admin/hosts`. It covers subdomains too.
  - Every monitor on it is suspended (`target_blocked`; the claim is dropped at once).
  - New monitors, "Test now" runs and webhook channels for it are refused.
  - Redirects to it from other hosts are refused within a minute (the engine reloads the list every minute) and recorded as `blocked_target` failures.
  - Alerts to existing webhook channels on it are skipped ("The webhook's site is blocked on Watchdog").
  - Owners see why on the monitor page.
  - Unblocking restores those monitors, unless another reason still applies (a disabled account, or being over quota). A restored monitor that no longer fits under its host's 30-a-minute cap comes back **paused**, the oldest first; the audit row counts them as `pausedAtHostCap`. The same applies to enabling an account and to a bigger plan.
  - For hosts that must never be monitored at all, also add them to `BLOCKED_TARGET_HOSTS` and restart.
- **Disable the account** on `/admin/users/<id>` when the user is the problem.
  - In one transaction, every session ends (their next request is 401), open live-update streams close, signing in again is refused, and their monitors are suspended (`account_disabled`).
  - Enabling reverses only that. A monitor on a host blocked meanwhile stays suspended.
  - Admin accounts can't be disabled from the panel.
- Every one of these actions is in the audit log with your id and the reason. Reply to the site owner.

**Afterwards.** Top targets shows the host's rate down. `/admin/hosts` shows the suspended count.

## Rolling back a bad deploy

**Notice.** Errors or failing smoke test right after a deploy. **Fix.** Deploy the previous SHA from `deploys.log`: `TAG=<previous sha> ./deploy.sh`. Migrations are written so the previous release still works after them (section M12 step 8); if the bad release's migration itself is the problem, fix forward with a new migration, never by editing or reverting an applied one. **Afterwards.** Find the cause before deploying the bad SHA again.

## Restoring from backup

Nightly encrypted backups go to object storage (`deploy/backup.sh`, [deploy.md](deploy.md#6-backups)). The age private key is on your machine, not the server.

**The monthly drill** (also after any change to the schema or the backup script). On your machine:

```bash
BACKUP_REMOTE=<remote>:watchdog-backups AGE_IDENTITY=~/keys/watchdog-backup.txt TAG=<deployed sha> deploy/restore-drill.sh
```

It restores the newest backup into a scratch PostgreSQL, applies the release's migrations, and runs the doctor as of the backup's time (exit 1 if a guarantee is broken). Write the time it printed below. That time is how long a real restore takes before anything else.

| Date | Backup | Restore + migrate + doctor    | Result |
| ---- | ------ | ----------------------------- | ------ |
|      |        | TBD: first drill after launch |        |

**A real restore** (the server is gone, or the data is damaged). Never restore over the live database first.

1. A server with the same setup ([deploy.md](deploy.md) sections 1 and 3), **the same `ENCRYPTION_KEYS`** from your password manager (without them stored secret headers and channel configs can't be decrypted), and the stack stopped: `dc stop api worker`.
2. Fetch and decrypt the backup on your machine (`rclone copyto …`, `age --decrypt --identity …`), copy the dump to the server, then:

```bash
dc exec -T postgres dropdb -U watchdog --if-exists watchdog_restore
dc exec -T postgres createdb -U watchdog watchdog_restore
dc exec -T postgres pg_restore -U watchdog -d watchdog_restore --no-owner --exit-on-error < backup.dump
```

3. Point `DATABASE_URL` at `watchdog_restore` (or rename the databases), run `./deploy.sh` with the current SHA (it migrates), and wait for the doctor's next report on `/admin/system`: every check should be 0.

**Afterwards.** Checks missed while down are gone (nothing measured them); incidents that were open resume. Tell users through the status page.

## Rotating a leaked secret

Restart the API and the worker after any change. Both read the same values.

- **`ENCRYPTION_KEYS` / `ENCRYPTION_KEY_CURRENT`** (AES-256-GCM key ring, `id:base64,id:base64`).
  - Add a new key (`openssl rand -base64 32`) as `v2`, set `ENCRYPTION_KEY_CURRENT=v2`, and restart. New and updated secrets use `v2`, and old values stay readable while `v1` remains in the ring.
  - There is no re-encryption command yet. Until there is, removing `v1` makes everything sealed with it unreadable: monitors fail with "A stored secret header could not be read; please re-enter it", and channels stop sending.
  - Count what still uses it:
    `psql "SELECT (SELECT count(*) FROM monitors WHERE secrets_encrypted LIKE '%\"v1.%') AS monitors, (SELECT count(*) FROM alert_channels WHERE config_encrypted LIKE 'v1.%') AS channels"`.
  - A leaked key alone doesn't expose anything without the database. Ask the affected owners to re-enter those secrets, and remove `v1` when the counts reach 0.
- **`SIGNING_SECRET`**: set a new value and restart both. Links already sent (alert feedback, channel verification) stop working, and new ones work.
- **`BETTER_AUTH_SECRET`**: set a new value, restart the API, and end every session with `psql 'DELETE FROM session'`. Everyone signs in again.
- **`TELEGRAM_BOT_TOKEN`**: revoke it with BotFather, set the new token, and restart the worker. It is the same bot, so linked chats keep working.
- **A webhook channel's signing secret**: rotation isn't built yet. The owner deletes the channel, creates it again (a new `whsec_` secret is shown once), and updates their receiver.
- **Database password**: `dc exec postgres psql -U watchdog -c "ALTER USER watchdog PASSWORD '<new>'"`, put the new value in `.env.postgres` and in `DATABASE_URL` in `.env.production`, then `dc up -d --force-recreate api worker`.
- **Deploy SSH key**: make a new key pair, replace the public half in `deploy`'s `authorized_keys` and the `DEPLOY_SSH_KEY` secret. Your own SSH key: the same, in your `authorized_keys`.
- **The backup key**: make a new one with `age-keygen`, change `BACKUP_AGE_RECIPIENT` in the crontab. Old backups still need the old private key until they age out (4 weeks).

Afterwards, search the logs and the git history for the old value. Pino redacts auth headers, cookies, tokens and channel configs, but a value pasted elsewhere won't be covered.
