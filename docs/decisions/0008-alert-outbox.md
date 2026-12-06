# 0008: Alerts through a transactional outbox

- Date: 2026-12-06
- Status: accepted
- Milestone: M6

## Context

When a monitor goes DOWN, the status change, the incident row and the alerts to send must agree. If the
engine sent a Telegram message directly and then crashed before committing, the user would be told about
an outage the database never recorded; if it committed and crashed before sending, the alert would be
lost. Retries and re-claims must never send the same "down" twice.

## Options considered

1. **Send from the engine after commit.** Pros: simple, fast. Cons: a crash between commit and send loses
   the alert; a slow provider holds up checks.
2. **A message broker (Redis, RabbitMQ).** Pros: delivery semantics built in. Cons: the broker and the
   database can't commit together, so the original problem returns, plus a service to run.
3. **A transactional outbox (chosen).** The engine writes `alert_events` and one `alert_deliveries` row per
   verified, enabled channel in the same transaction as the state change. A separate notifier (M7) sends
   pending deliveries and records the outcome.

## Decision

Option 3. `enqueueAlert` in `packages/core/src/alerts` is the only code that writes alert rows. After
writing, the transaction runs `pg_notify('alerts')`, which PostgreSQL delivers only on commit; NOTIFY is a
wake-up call, and the notifier also polls, because the rows are the truth. Delivery is at-least-once;
deduplication comes from unique indexes: one open incident per monitor, one `down` and one `recovered`
event per incident, one delivery per event and channel. A logic bug becomes a failed transaction, never a
duplicate alert. "Recovered" is written only if that incident's "down" was, so incidents opened during
maintenance recover silently. Reminders are written by a once-a-minute job that locks incidents with
`SKIP LOCKED`.

## Evidence

- `alerting.int.test.ts`: the worked example writes exactly one `down` and one `recovered` event with two
  deliveries each and none for the unverified channel; ten more failures while DOWN add no events; a
  second open incident inserted by SQL is refused; a stale claim at the threshold opens nothing; in
  maintenance, nothing is sent, not even "recovered"; when opening the incident fails, the whole
  transaction rolls back (no check row, no alert, no NOTIFY); `monitor_events` carries exactly one message
  per status change and `alerts` one per alert.
- `reminders.int.test.ts`: one reminder per interval, none after acknowledge or while paused, and two
  simultaneous job runs write one.
- Queue-to-send latency: TBD: measure in M7 and M14.

## Consequences

- Easier: a status change and its alerts can never disagree; a crashed notifier loses nothing.
- Harder: alerts are asynchronous, so the notifier must lock, retry and give up deliberately (M7).
- Watch: the age of the oldest pending delivery (M11 metrics); outbox rows need a retention job (M8).
