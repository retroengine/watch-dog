# 0016: Heartbeats as deadlines in the engine's own queue

- Date: 2026-12-10
- Status: accepted
- Milestone: M13

(The plan calls this record `0015-heartbeats-as-deadlines.md`; 0015 was already used by M12's deploy record.)

## Context

A cron job has no URL to check. It has to tell us it ran, and we have to notice when it doesn't. That means
two things: a ping endpoint, and something that fires when a ping is late. The "late" part is the hard one:
it has to survive restarts, work with several workers, and go through the same state machine, incidents
and outbox as every other check, or heartbeats would grow their own alerting bugs.

## Options considered

1. **A separate timer per heartbeat in the worker (setTimeout, or a cron job that scans for late ones).**
   Pros: easy to picture. Cons: timers die with the process; a scanning job is a second scheduler with its
   own locking, and its "missed" verdict would race the ping that arrives at the same moment.
2. **Store the deadline in `next_check_at` and let the engine claim it (chosen).** A heartbeat's
   `next_check_at` is the next expected ping plus grace. The claim query already picks due rows with
   SKIP LOCKED and leases (ADR 0006); for a heartbeat, being claimed _means_ "no ping arrived in time", so
   the check is a `heartbeat_missed` failure with no network call. Pros: no new scheduler, restarts and
   multiple workers already handled, and the verdict goes through `transition()` and `enqueueAlert()`.
   Cons: the API now writes monitor state for pings, which until now only the engine did.
3. **Pings only enqueue a row and the engine applies them.** Pros: keeps "only the engine writes state".
   Cons: a ping's effect waits for the next engine round, and the race between a queued ping and a claimed
   miss still has to be solved.

## Decision

Option 2. A ping (`/hb/:token`, `/start`, `/fail`) runs one short transaction in the API: lock the monitor
by token, insert the ping, apply a success or a `heartbeat_failed` failure through the same `transition()`
and `applyTransitionEffects()` the engine uses, move `next_check_at` to the next deadline, and clear
`claim_id`. Clearing the claim is what settles the race: if the engine claimed the monitor a moment before,
its "missed" result no longer matches the claim and is discarded as stale (guarantee 5). After a miss, the
next deadline is a full schedule step later, so a stopped job isn't re-checked every second. Cron schedules
use croner with the job's own time zone; five fields only, so runs are at least a minute apart. Pings are
limited to 60 a minute per token and per IP, and tokens are redacted from access logs.

## Evidence

- `apps/worker/src/engine/heartbeats.int.test.ts`: "records a missed deadline without any network request,
  opens an incident and alerts"; "discards a miss the engine was recording when a ping arrived first";
  "moves the next deadline a full period on after a miss".
- `apps/api/src/routes/heartbeats.int.test.ts`: a ping moves the deadline; `/fail` opens an incident at
  once; `/start` then success records the duration; 02:00 in Asia/Kolkata is expected at 20:30 UTC;
  unknown tokens get a plain 404; the 61st ping in a minute gets 429; the token never reaches the access log.
- `packages/core/src/heartbeats/schedule.test.ts`: deadlines, daylight saving, five-field validation.
- Ping latency and the cost of the ping transaction under load: TBD: measure in M14.

## Consequences

- The rule "only applyResult writes monitor state" now has one documented exception, sharing its code.
- 60 pings a minute per IP caps one server at roughly 60 per-minute jobs (30 with `/start`). Fine for now;
  a busy server would need a higher limit per verified token.
- Heartbeats show up in the doctor's overdue check like any monitor, because the deadline is `next_check_at`.
