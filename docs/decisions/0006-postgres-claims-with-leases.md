# 0006: PostgreSQL claims with leases

- Date: 2026-11-29
- Status: accepted
- Milestone: M5

## Context

Every monitor must be checked on time, exactly once per due time, by whichever engine is free, and a
crashed engine must not lose or freeze the monitors it was checking. Results must never be applied to a
configuration the user has since changed. One VPS today; more engines later.

## Options considered

1. **A row lock for the whole check** (`SELECT … FOR UPDATE`, probe, update, commit). Pros: simple.
   Cons: a transaction and a pooled connection held open for up to 30 s per check; the pool runs dry at
   modest concurrency, and a network call inside a transaction breaks guarantee 4 (section 9.5).
2. **A separate queue** (BullMQ on Redis, or pg-boss). Pros: ready-made retries. Cons: an extra service
   or an extra write per check, and the queue and the monitor row can disagree after a crash.
3. **The monitor row as the queue entry, claimed with a lease (chosen).** One statement selects due rows
   `FOR UPDATE SKIP LOCKED`, pushes `next_check_at` forward by the lease and stamps a fresh `claim_id`.
   The probe runs with no transaction open. A short transaction then applies the result only if
   `claim_id` still matches.

## Decision

Option 3, with a 2-minute lease (longer than the 30 s maximum timeout plus host-queue waiting). The next
check is anchored to the due time so the cadence never drifts, with up to 60 s of jitter when catching
up. Concurrency is capped globally and at two in flight per host; a token bucket per host also caps the
rate at 30 requests a minute from a worker, so edits, resumes and test runs can't burst a target.
Scheduled jobs take a transaction-level advisory lock, so each runs on one worker at a time.

## Evidence

- `engine.int.test.ts`: two engines claiming in parallel for 50 rounds never share a monitor; an unapplied
  claim is due again after the lease and its late result is discarded; an edit between claim and apply
  discards the result; paused and suspended monitors are never claimed; five slow checks on one host
  never exceed two in flight; a used-up host rate postpones the check instead of sending it.
- `next-check-at.test.ts`: ten checks each 2 s late stay on the 5-minute grid; an hour behind schedules
  within 60 s.
- Soak (20 minutes, 20 monitors at 30 s, one `SIGKILL` of the worker mid-check): TBD: results being
  measured; they replace this line. An hour-long run: TBD: measure in M14.
- Engine throughput and schedule lag at scale: TBD: measure in M14.

## Consequences

- Easier: one system holds the schedule, the queue and the results; a crash costs at most one lease.
- Harder: every engine polls the `monitors_due_idx` index each second; the claim query is the hot path.
- Watch: the stale-results counter (re-claims mean the lease is too short) and schedule lag (M11 metrics).
  The host rate bucket is per worker: with several workers, the per-host rate multiplies by their number.
