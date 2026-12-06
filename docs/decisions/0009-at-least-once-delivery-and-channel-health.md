# 0009: At-least-once delivery and channel health

- Date: 2026-12-06
- Status: accepted
- Milestone: M7

## Context

The outbox (0008) guarantees that every alert is written. Writing is not delivering: providers time out,
rate-limit, reject bad tokens and go down; a worker can crash mid-send. Users can't see any of this, so a
channel that silently stops working is worse than no channel. The notifier has to decide when to retry,
when to give up, how to tell the user, and what "sent once" can honestly mean over a network.

## Options considered

1. **Exactly-once delivery.** Pros: what users imagine. Cons: impossible across a network we don't
   control: if a provider accepts the message and we crash before recording it, we can't know it arrived.
2. **At-most-once: mark sent, then send.** Pros: never a duplicate. Cons: a crash or a timeout loses the
   alert, which is the one failure this product must not have.
3. **At-least-once with leases, fencing and idempotent receivers (chosen).**

## Decision

Option 3. The notifier claims due deliveries with `FOR UPDATE SKIP LOCKED`, marks them `sending` with a
60-second lease and `attempts + 1`, and commits. It sends with no transaction open, then records each
outcome in a new short transaction. A delivery whose sender died is claimed again when its lease expires,
so it may be sent twice; webhooks carry `X-Watchdog-Delivery` so receivers can ignore repeats. Records are
fenced by the claimed attempt number: a sender whose lease ran out can't overwrite the newer attempt.

Retries follow 30 s, 2 min, 10 min, 30 min, 1 h with ±20% jitter, never sooner than `Retry-After`, six
attempts in all. 2xx is sent; 408, 429 and 5xx are retried; every other 4xx, an SMTP 5xx and a webhook
pointing at a blocked address are final, because retrying them can get the bot or our IP blocked.

A final failure is one strike against the channel, however many deliveries the message carried. Three in a
row mark it `broken`, write an audit row, and email the account owner after the commit (guarantee 11);
when the broken channel is the owner's own address, the dashboard banner is the only signal. A successful
send or test clears the strikes.

Per channel, at most 30 messages an hour are sent; extra deliveries become `skipped` with the reason and
still show on the incident. A summary marks all its deliveries with one `sent_at`, so the limit counts
messages, not rows. Three or more `down` (or `recovered`) deliveries for a channel in one batch become one
summary for people's channels; webhooks always get every event, because programs want them.

One slow channel must not delay anyone else's alerts. A claim takes at most 20 deliveries per channel and
skips channels this notifier is already sending to; each channel runs in a pool of 20 slots, and the loop
claims again as soon as a slot frees, without waiting for the rest of the batch. The lease is renewed
before each send and anything no longer ours is dropped, so a delivery that waited in the queue can't be
sent by two notifiers. When a send fails, the rest of that channel's batch takes the same outcome without
being sent: a hanging endpoint costs one timeout per pass, not one per message. Channel tests run in their
own pool of 5 for the same reason.

A channel test sends a real message to an address the user typed, so it is capped per channel: 3
confirmation emails a day to an unconfirmed address, 5 tests an hour for anything else. The
confirmation email says why it came and that nothing more follows unless it is confirmed. Signed-link
endpoints are limited per IP, and URLs carrying `token=` are logged without their query string.

Every HTTP send, to providers and to users' webhooks alike, goes through the probe's `postJson()`, which
applies the SSRF guard and never follows redirects. Telegram's `getUpdates` runs on one leader chosen by a
session-level advisory lock, which PostgreSQL releases if the leader dies; the update offset is stored in
`job_state` so a new leader doesn't replay old `/start` messages.

## Evidence

- `notifier.int.test.ts` (fake providers on the mock target): one `down` reaches Telegram, Discord and a
  webhook exactly once each with `latency_ms`; the webhook signature verifies with section 11.7's example;
  500, 500, then 200 is sent on attempt 3; a 429 with `retry_after` 900 waits at least 900 s; three 404s
  fail at once, mark the channel broken, audit it and email the owner once; a delivery left in `sending`
  past its lease is sent again, one with a live lease is left alone; five monitors down at once send one
  summary; the 31st message in an hour is skipped; SMTP 451 retries and 550 fails.
- The same file, safety: a webhook whose name resolves to 127.0.0.1 fails at once with zero connections
  to the target, as does a channel test to it (the channel stays unverified); the bot token appears in no
  delivery error, channel error, test result or log line after a refused connection, a timeout and a 500;
  a Discord alert is sent while another user's webhook hangs.
- `channels-api.int.test.ts`: the 4th confirmation email in a day and the 6th test of a channel in an hour
  are `RATE_LIMITED`, other channels still test; a feedback token can't verify a channel and a verify
  link can't verify a non-email channel; the 4th signed-link request over a limit of 3 gets 429.
- Breaking the code on purpose (no summaries, no lease reclaim, no leader lock, waiting for each channel
  before claiming again) makes the matching tests fail.
- `telegram-link.int.test.ts`: valid, expired and reused codes; a second linker never polls (the fake
  Telegram saw no 409) and takes over when the first stops.
- `retry.test.ts`, `render.test.ts`, `signing.test.ts`: the schedule, escaping per format, token checks.
- Queue-to-send latency and delivery success rate per provider: TBD: measure in M14.

## Consequences

- Easier: no alert is lost to a crash or a provider outage, and a dead channel is visible within three
  alerts.
- Harder: receivers must deduplicate; a crash between "broken" being committed and the owner's email
  loses that email (the banner remains); the hourly limit is approximate when several notifiers send to
  the same channel at once.
- Watch: the oldest pending delivery and the share of `failed` and `skipped` per channel type (M11
  metrics); old outbox rows need the retention job (M8).
