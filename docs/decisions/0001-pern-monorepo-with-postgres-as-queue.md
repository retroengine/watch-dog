# 0001: PERN monorepo with PostgreSQL as the queue

- Date: 2026-11-19
- Status: accepted
- Milestone: M0

## Context

Watchdog has a web app, an API, a worker that runs checks and sends alerts, and logic shared between them
(detection time, the state machine, target rules). The worker must be the only process that requests
user-supplied addresses (SSRF), and a state change must never disagree with the alert it causes.
I'm one developer running it on one VPS, so every extra service is something to run, back up and debug.

## Options considered

1. **One pnpm workspace, PostgreSQL as schedule, queue and outbox.** `monitors.next_check_at` claimed with
   `FOR UPDATE SKIP LOCKED` leases; alerts written to an outbox table in the same transaction as the state change.
   Pros: one system to run; claims, results and alerts share a transaction; the monitor row already is the
   queue entry. Cons: I write the claim, lease and retry logic myself; Postgres carries all the load.
2. **PostgreSQL plus pg-boss.** Pros: retries and scheduling come ready-made. Cons: an extra write per check
   on top of the monitor row, and one more library hiding SQL I want to understand.
3. **Redis plus BullMQ.** Pros: well known, fast. Cons: a second stateful service, and the job and the
   database row can't commit together, so alerts can be lost or duplicated on a crash.
4. **Separate repositories per app.** Pros: independent releases. Cons: shared Zod schemas and rules would
   have to be published as packages; one-person project, so the cost buys nothing.

## Decision

A single pnpm monorepo (`apps/*`, `packages/*`, `tools/*`) in strict TypeScript, with PostgreSQL as the source
of truth, the check queue and the alert outbox. Redis, BullMQ and message brokers wait for the measured
triggers in section 20.

## Evidence

- Package fences are enforced, not just documented: `pnpm lint` fails if `apps/api`, `apps/web`,
  `packages/shared`, `packages/core` or `packages/db` imports `@watchdog/probe` (`eslint.config.js`), and
  `packages/shared` compiles with no Node types, so a Node API there is a type error.
- `packages/shared` is consumed by both browser and server code without publishing (`workspace:*`);
  first shared function: `worstCaseDetectSeconds` with its unit tests.
- Engine throughput on Postgres claims: TBD: measure in M14.

## Consequences

- Easier: one `pnpm lint && pnpm typecheck && pnpm test` covers everything; one database transaction can
  hold a check result, a state change and its alert.
- Harder: I own the claim, lease and outbox code (M5, M6) and must test crashes and duplicates myself (M15).
- Watch: claim query time and schedule lag as monitors grow (M14); section 20 says when to add Redis.
