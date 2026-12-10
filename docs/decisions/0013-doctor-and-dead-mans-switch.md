# 0013: The doctor and the dead man's switch

- Date: 2026-12-09
- Status: accepted
- Milestone: M11

## Context

A monitoring service that fails silently is the worst version of this product. Two kinds of failure can't
report themselves. First, logic bugs that quietly break a guarantee from §9.5: a monitor shown as down with no
incident, an incident with no "down" alert, a monitor nobody checks any more. Tests catch these before a
deploy, but not when they appear in production. Second, the whole worker dying, stalling or losing the
internet: then nothing inside the system is left to send an alert. I wanted both found within minutes,
without anyone watching a dashboard.

## Options considered

1. **Alerting rules in Prometheus/Alertmanager only.** Pros: standard tooling, no code. Cons: Prometheus
   runs on the same server, so it dies with it; it sees counters, not facts like "this incident has no
   `down` event"; Alertmanager would be one more service to run and secure on a small box.
2. **A doctor job that checks the data, plus an outside dead man's switch (chosen).** Pros: the doctor
   queries the rows that are the truth, so a broken rule is found whatever bug caused it; the switch
   is watched by a different provider on different machines. Cons: the doctor's queries are code I have
   to keep in step with the schema (when M13 adds check types, `overdue_monitors` must learn them), and
   the outside service is a dependency.
3. **The worker emails me when it notices it is unhealthy.** Cons: a dead or frozen worker can't send that
   email, and that is exactly the case that matters most.

## Decision

- **Doctor** (`packages/core/src/ops/doctor.ts`, job in `apps/worker/src/jobs/doctor.ts`): every 10 minutes,
  on one worker (a session-level advisory lock on one pinned connection, concept 22, because the job runs
  without a transaction), it runs eight read-only queries. Each one
  looks for rows that break one rule, and finds zero when the rule holds. The report goes into
  `job_state`; the admin system page and `watchdog_doctor_failures` both read it. While anything fails,
  every admin gets an email, at most once an hour: a `job_state` upsert only succeeds once the last email
  is an hour old. The claim is taken before sending, so two workers can never both send, and it is given
  back if sending fails. The job runs without a transaction, so the email is never sent while one is open.
- `overdue_monitors` also counts monitors with no result for 3 intervals plus 10 minutes, because a check
  that keeps being postponed moves `next_check_at` forward and never looks late.
- `stuck_deliveries` means _overdue_ by an hour, not _created_ an hour ago, because the retry backoff
  (30 s to 1 h) legitimately keeps a delivery pending for about 1 h 40 min.
- **Dead man's switch** (`apps/worker/src/engine/dead-mans-switch.ts`): once a minute, the engine pings
  `EXTERNAL_HEARTBEAT_URL`, but only if the loop claimed from the database in the last 65 s (longer than
  the slowest check, so a full engine still counts as alive; a loop waiting on full slots doesn't refresh
  it) and the p95 schedule lag over the last minute is at most 30 s. The outside service alerts when the pings stop, so a dead,
  stuck, lagging or offline worker is reported by someone else's machines.
- External uptime checks on `/` and `/api/ready` come from a second provider; `docs/runbook.md` explains how
  to set them up.

## Evidence

- `doctor.int.test.ts`: "passes every check on healthy data". Then one test per check inserts that
  inconsistency with SQL inside a rolled-back transaction and asserts that _only_ that check fails
  (`expectOnlyFailing`). It also checks that maintenance incidents are not flagged, and that the job
  "emails the admins at most once an hour" and "tries the email again at the next run when sending failed".
- `dead-mans-switch.test.ts`: "pings only while the loop is healthy, and survives a failed ping", plus the
  `decidePing` cases (never ran, stalled, lagging, stale samples ignored).
- `metrics.int.test.ts` (API and worker): `/metrics` contains every metric name and no UUIDs, hosts or URLs.
- Time to notice a stopped worker: the switch stops within one minute; the rest depends on the outside
  service's period and grace (runbook). Measured end-to-end time: TBD: measure in M14.

## Consequences

- The doctor's queries have to change whenever a guarantee or the schema does, and it should pass on
  real data after a week of running (part of M11's definition of done, checked after M12's deploy).
- One more outside account (the heartbeat service) to keep paid and pointed at the right URL. The URL
  contains a secret token, so it is never logged.
- The doctor finds problems; it never repairs them. Fixes are in the runbook and done on purpose, because
  an automatic "fix" of a logic bug would hide the bug.
