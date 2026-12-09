# 0010: Histograms and time-based uptime

- Date: 2026-12-09
- Status: accepted
- Milestone: M8

## Context

Users quote uptime and p95 to their clients, so the numbers have to be right, and they have to stay
cheap for a year of history. But raw checks only live 30 days (one daily partition each), and two
shortcuts give wrong answers. Averaging hourly p95s doesn't give the p95 of the day. Counting checks
("288 of 290 passed") also misleads: retries add extra failures, and a long outage still produces only one
failed check per interval.

## Options considered

1. **Keep raw checks for a year and compute everything with `percentile_cont`.** Pros: exact, simple.
   Cons: about 3 GB a month at 100 users (section 10.14); a 1-year query scans millions of rows.
2. **Store one p50/p95/p99 per hour and average them.** Pros: tiny. Cons: mathematically wrong, and
   worst exactly when it matters: one slow hour gets diluted by quiet ones.
3. **Store a 14-bucket latency histogram per hour and per day, and add them up (chosen).**
   Pros: histograms add up correctly; a year is at most 365 daily rows. Cons: the percentile is an
   estimate, accurate only to its bucket.

For uptime, I compared counting checks with measuring time inside incidents, and chose time.

## Decision

- **Uptime** is time-based: observed time (from the monitor's creation, minus pauses) minus the parts of
  incidents inside it. Daily bars use the viewer's days (IST starts at 18:30 UTC; DST days are 23 or 25 h).
- **Rollups.** At :05, the hourly job recomputes whole UTC hours from raw and upserts them, from a
  `job_state` watermark to the last hour that ended at least 5 minutes ago. At 00:15, the daily job adds
  up hourly rows, but only for days the hourly watermark has fully passed. Rows and watermark commit
  together, so a rerun or a crash halfway gives the same rows. The bucket list is defined once in
  TypeScript and passed to `width_bucket`.
- **Stats source by range:**
  - 24 h, 7 d and 30 d: exact percentiles, phases and failure reasons from raw checks.
  - 90 d and 1 y: summed histograms. Daily rollups are read up to their watermark, then hourly rollups,
    then raw checks, so the newest day is never missing.
  - Below 100 samples p95 is `null`, and below 1,000 p99 is.
- **Retention.** A raw partition is dropped only when it is past 30 days **and** the hourly watermark
  has passed its end; the drop runs with `lock_timeout`, so it can't queue behind a long query and stall
  inserts. Hourly rows are kept until the daily watermark passes them. Deletes go in 5,000-row batches,
  on one connection holding a session advisory lock, so each batch commits by itself.

## Evidence

- Unit: section 4.4's example gives 99.22%, section 8.5's gives 400 ms, section 8.6's gives 0.93;
  `bucketIndex` matches `width_bucket`; viewer's days handle IST and New York DST.
- `rollups.int.test.ts`: hourly and daily rows equal sums computed in TypeScript from the seeded checks;
  a rerun gives identical rows; an hour waits 5 minutes; histogram p95 is within a bucket of the exact one.
- `retention.int.test.ts`: partitions go only after the watermark; batches of 3 delete all old rows;
  the session lock is released even when the job throws. `lifecycle.int.test.ts` runs the real jobs hour
  by hour for 35 simulated days: daily rows match the raw checks, and raw days past 30 are dropped.
- `stats-api.int.test.ts`: uptime, MTTR and MTBF match the seeded outages; 90-day totals equal every
  seeded check across the three tiers; no data gives `null`; another user's monitor gives 404.
- Mutations caught: dropping without the watermark, failed checks in the histogram, skipping the tail.
- Measured (WSL2, Testcontainers Postgres, 40 days of 5-minute checks, through HTTP): median 17 to 45 ms
  per range, worst 108 ms (1 y), against a 300 ms target. At production scale: TBD, measure in M14.

## Consequences

- Easier: a year of stats is a few hundred rows; storage stays flat; no percentile is ever averaged.
- Harder: long-range percentiles are bucket-accurate estimates; changing the buckets needs a migration
  (a CHECK enforces 14 counts); old rollups keep the Apdex T they were made with; a check written over 5
  minutes after its hour, once the watermark has passed, stays out of the rollups.
- Watch: rollup duration and watermark lag (M11); maintenance windows join the excluded time in M10.
