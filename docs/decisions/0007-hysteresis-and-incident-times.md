# 0007: Hysteresis and incident times

- Date: 2026-12-06
- Status: accepted
- Milestone: M6

## Context

A single failed check is weak evidence: a dropped packet, a deploy restarting a server, a slow DNS answer.
Alerting on it floods users with false alarms; waiting too long misses real outages. Separately, an
incident's start and end times decide uptime and every "how long was it down" answer, and the moment we
are sure of a failure is not the moment it began. Finally, when Watchdog's own network fails, every
monitor fails at once, and none of those failures is the user's fault.

## Options considered

1. **Alert on every failed check.** Pros: fastest detection. Cons: noise; users mute the product.
2. **Status from a rolling window** (for example 3 of the last 5 checks failed). Pros: tolerates flapping.
   Cons: harder to explain, and the start of the outage is ambiguous.
3. **Hysteresis with quick retries (chosen).** DOWN after `failure_threshold` failures in a row, UP after
   `recovery_threshold` successes in a row. While a streak is unconfirmed the next check is a quick retry
   (`retry_delay_seconds`) instead of a full interval, so confirmation costs seconds, not minutes.

## Decision

Option 3, as a pure function `transition(state, outcome, settings)` with no database or clock, so every
rule is a table-driven unit test. Incidents start at the **first** failure of the streak and end at the
**first** success of the recovery streak, not at confirmation; worst-case detection time is then the
formula of section 8.3 and is shown on the monitor form.

A health gate covers our own outages: canary URLs are fetched once a minute, and while at least half of
the last two rounds failed, network-level failures (`dns`, `refused`, `unreachable`, `connect_timeout`,
`timeout`, `reset`) don't count toward thresholds. An HTTP 500 or a missing keyword still counts, since
an answer proves the network works.

Certificate warnings alert once per threshold crossed (30, 14, 7, 3, 1 days, capped by the monitor's
setting); crossing several at once sends one alert, and a renewal resets them. Three slow successes in a
row mark a monitor degraded; only a fast success clears it.

## Evidence

- `transition.test.ts`: F F F opens at the first F; F S F F doesn't open; while DOWN, S S resolves at the
  first S and S F S doesn't; threshold 1 opens at once; `counts: false` changes nothing and retries; the
  worked example of section 4.4 gives 11 min 10 s from 10:05:00 to 10:16:10.
- `certificates.test.ts`, `slow.test.ts`, `network.test.ts`: thresholds, resets and the gated reasons.
- `alerting.int.test.ts`: the worked example end to end against the mock target, with start, confirmation
  and end matching the stored checks; with the gate unhealthy, timeouts leave the counters at 0 while a
  500 counts.
- `canary.int.test.ts`: the gate closes when most canaries fail and reopens when they answer.
- False-alarm rate and detection time in production: TBD: measure in M14.

## Consequences

- Easier: one function to reason about; uptime is honest because incidents carry true start times.
- Harder: detection is slower than alerting on the first failure by `(threshold - 1) × (retry + timeout)`.
- Watch: canary URLs are third-party servers chosen at deployment (`CANARY_URLS`, empty by default, which
  turns the gate off); with none configured, an outage of our own network would page everyone.
