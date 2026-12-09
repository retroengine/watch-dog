# 0011: Live updates with SSE fed by LISTEN/NOTIFY

- Date: 2026-12-09
- Status: accepted
- Milestone: M9

## Context

When a monitor goes down, the dashboard should say so within a second or two, without a reload. The data
only flows one way (server to browser), status changes are rare (a few per monitor per day), and the
engine already announces every committed change with `NOTIFY monitor_events` (M6). I wanted live updates
without adding Redis, a message broker or a second protocol to the stack, and the page must never show a
wrong status for long, even after a laptop sleeps or the API restarts.

## Options considered

1. **Polling every few seconds.** Pros: trivial, stateless, works through any proxy. Cons: N users × one
   request every few seconds, almost all answering "nothing changed"; still seconds behind.
2. **WebSockets.** Pros: two-way, widely used. Cons: we don't need browser-to-server messages; it needs
   its own server, auth handshake, heartbeats and reconnection code, and it bypasses plain HTTP middleware
   (sessions, origin checks, rate limits). The plan lists it among libraries to add only on a real trigger.
3. **Server-Sent Events fed by one LISTEN connection (chosen).** Pros: plain HTTP, so the existing session
   cookie and middleware apply; `EventSource` reconnects by itself; no new dependency. Cons: one open
   connection per tab; NOTIFY isn't stored, so anything sent while a listener is disconnected is lost.

## Decision

Option 3. The API holds a single `LISTEN monitor_events` connection (`listenForEvents`) and an in-memory
hub (`createEventsHub`) maps each user to their open streams. A notification is parsed with Zod, routed by
its `userId`, and sent on as `event: monitor` with only IDs and states: the `userId` is stripped, and the
browser refetches details through TanStack Query invalidation, so an event can never carry stale or secret
data. Limits: 5 streams per user (the sixth gets 429), a `: ping` comment every 25 s for proxies, and a
client more than 64 KB behind is dropped so it reconnects instead of growing memory.

Because NOTIFY is fire-and-forget, catching up is layered: after the API's LISTEN connection reconnects,
every stream gets `event: resync`; after `EventSource` reconnects, the browser refetches; and the monitor
list refetches every 60 s regardless. Rows in Postgres stay the truth; events only say "look again".

## Evidence

- `events.int.test.ts`: "delivers a NOTIFY for user A to A's stream and not to B's", "refuses a sixth open
  stream for one user with 429", "unsubscribes when the client closes the connection", "tells open
  streams to resync after the LISTEN connection is lost and comes back" (kills the backend with
  `pg_terminate_backend`), "ends open streams when the hub closes for shutdown". Broadcasting to every user
  on purpose made the first test fail, so it does catch a cross-tenant leak.
- `events-hub.test.ts`: malformed payloads are dropped; the forwarded data never contains the `userId`.
- `outage.e2e.ts`: a real browser shows Down, then Up, with no navigation in between.
- Time from NOTIFY to the browser: TBD: measure in M14.

## Consequences

- The hub is in one API process's memory. A second API instance needs shared fan-out (section 20's
  Redis trigger) or each instance keeps its own LISTEN, which works because every instance hears every
  NOTIFY; only the per-user stream limit becomes per instance.
- `/api/v1/events` must never be compressed or buffered (Caddy config in M12).
- Anything refetched after an event must not be answered from the browser's HTTP cache. I found this the
  hard way: `/stats/summary` first copied stats' `max-age=30` and showed 100% uptime after an outage, so it
  is now `no-cache`. Per-monitor stats keep the plan's `max-age=30`, so their cards can lag a status
  change by up to 30 s; the status badge itself comes from the uncached monitor endpoint.
