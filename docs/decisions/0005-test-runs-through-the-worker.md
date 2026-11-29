# 0005: Test runs through the worker

- Date: 2026-11-29
- Status: accepted
- Milestone: M4

## Context

"Test now" lets a user try a monitor before saving it. It is the one feature where the API is tempted to
fetch a user-supplied URL itself: the user is waiting, and the API already has the request. But the
probe is the riskiest code in the product (decision 0002), and a second place that fetches URLs is a
second place to secure, rate-limit and keep off internal networks.

## Options considered

1. **The API runs the probe inline.** Pros: simplest, one round trip. Cons: the API process would make
   outbound requests to arbitrary hosts from the same network as the database; a slow or hostile target
   ties up API workers; SSRF protection has to hold in two processes.
2. **Queue in Redis or BullMQ for the worker.** Pros: familiar job semantics. Cons: a new service for
   ten runs per user per minute; the row and the job can disagree after a crash.
3. **A `test_runs` table the worker claims (chosen).** The API validates syntax and policy only, inserts
   a `queued` row and sends `NOTIFY test_runs`. The worker claims rows with `FOR UPDATE SKIP LOCKED`,
   runs the same probe as scheduled checks, and saves the result; the browser polls the row.

## Decision

Option 3. The API never resolves DNS or connects to a target: ESLint forbids `@watchdog/probe` outside
the worker. NOTIFY only wakes the worker; a 2-second poll covers missed notifications, and a sweep marks
runs stuck in `running` for over 2 minutes as errors and deletes runs after 24 hours.

Secret header values are sealed per header with AES-256-GCM, bound to their row and header name
(`test_run:<id>:secret:<name>`, `monitor:<id>:secret:<name>`). Sealing each header separately means the
API never needs to decrypt: updating one header leaves the others' ciphertext untouched, and only the
worker opens them, in memory, while building the request.

## Evidence

- `test-runner.int.test.ts`: a run goes `queued` → `done` with timings and the decrypted secret header
  reaches the target; a name resolving to `127.0.0.1` under the production policy ends `blocked_target`
  with zero connections to the target; a NOTIFY alone (poll set to 60 s) wakes the runner; a run whose
  secrets can't be opened ends `error` while the next run still succeeds.
- `test-runs.int.test.ts`: 202 `queued`; disallowed targets refused before queuing; secret values absent
  from the stored row; the 11th run in a minute gets 429; another user's run is 404.
- `listen.int.test.ts`: the LISTEN connection comes back after `pg_terminate_backend`.
- Latency from queue to result under load: TBD: measure in M14.

## Consequences

- Easier: one probe, one place for SSRF rules, one network policy (the worker's egress) to lock down.
- Harder: "Test now" is asynchronous; the UI polls (M9). A worker outage means test runs wait, not fail.
- Watch: queue-to-start time when the engine is busy (M14); runs share the engine's concurrency (M5).

Hardening after the M4 security review: secret values echoed back by a target are masked in stored
results, and a finished run keeps no sealed secrets; a user may have at most 3 runs queued or running,
queued runs expire after 2 minutes, and the runner's pool refills as each run finishes, so a slow target
can't hold up other users; test runs share the per-host rate with scheduled checks (decision 0006).

Known limits, accepted for now: the per-host cap counts exact hostnames, so `a.victim.example` and
`b.victim.example` each get their own allowance, and the cap's error reveals roughly how often other users
check a host. Keying it on the resolved IP or registrable domain belongs in the engine later.
