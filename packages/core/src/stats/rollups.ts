import type { Db } from '@watchdog/db';
import { sql } from 'kysely';
import { listCheckPartitions } from '../checks/partitions';
import { HISTOGRAM_SIZE, LATENCY_BUCKETS_MS } from './histogram';

/** `job_state` rows: everything before `until` has been rolled up (an ISO instant, or a 'YYYY-MM-DD' day). */
export const WATERMARKS = { hourly: 'rollup_hourly', daily: 'rollup_daily' } as const;

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** A check that started at 10:59:58 can be written at 11:00:20; wait this long after an hour ends. */
export const HOURLY_ROLLUP_DELAY_MS = 5 * 60_000;
/** One statement covers at most a day of raw checks, so catching up after downtime never runs for minutes. */
const CHUNK_MS = DAY;

/** The columns of both rollup tables, in order. */
export type RollupRow = {
  monitor_id: string;
  total: number;
  failed: number;
  slow: number;
  sum_ms: number;
  min_ms: number | null;
  max_ms: number | null;
  latency_hist: number[];
  apdex_satisfied: number;
  apdex_tolerating: number;
};

/**
 * Raw checks in [from, to) summarised per monitor and UTC hour (section M8 step 4): the rows of
 * check_rollups_hourly. The bucket bounds arrive as a parameter, so the list is defined once, in TypeScript.
 * Latency, its histogram and Apdex's "satisfied" and "tolerating" count successful checks only.
 */
export function rawHourlySummary(range: { from: Date; to: Date; monitorId?: string }) {
  return sql<RollupRow & { hour: Date }>`
    WITH b AS (
      SELECT c.monitor_id,
             date_trunc('hour', c.checked_at, 'UTC') AS hour,
             c.ok, c.slow, c.total_ms,
             width_bucket(c.total_ms, ${[...LATENCY_BUCKETS_MS]}::int[]) AS bucket,
             m.apdex_t_ms
      FROM checks c
      JOIN monitors m ON m.id = c.monitor_id
      WHERE c.checked_at >= ${range.from} AND c.checked_at < ${range.to}
        ${range.monitorId === undefined ? sql`` : sql`AND c.monitor_id = ${range.monitorId}`}
    ),
    hist AS (
      SELECT monitor_id, hour, bucket, count(*)::int AS n
      FROM b WHERE ok GROUP BY 1, 2, 3
    ),
    hist_arrays AS (
      SELECT k.monitor_id, k.hour, array_agg(coalesce(h.n, 0) ORDER BY g.i) AS latency_hist
      FROM (SELECT DISTINCT monitor_id, hour FROM b) k
      CROSS JOIN generate_series(0, ${HISTOGRAM_SIZE - 1}::int) AS g(i)
      LEFT JOIN hist h ON h.monitor_id = k.monitor_id AND h.hour = k.hour AND h.bucket = g.i
      GROUP BY k.monitor_id, k.hour
    ),
    totals AS (
      SELECT monitor_id, hour,
             count(*)::int AS total,
             count(*) FILTER (WHERE NOT ok)::int AS failed,
             count(*) FILTER (WHERE slow)::int AS slow,
             coalesce(sum(total_ms) FILTER (WHERE ok), 0)::bigint AS sum_ms,
             min(total_ms) FILTER (WHERE ok) AS min_ms,
             max(total_ms) FILTER (WHERE ok) AS max_ms,
             count(*) FILTER (WHERE ok AND total_ms <= apdex_t_ms)::int AS apdex_satisfied,
             count(*) FILTER (WHERE ok AND total_ms > apdex_t_ms AND total_ms <= 4 * apdex_t_ms)::int AS apdex_tolerating
      FROM b GROUP BY 1, 2
    )
    SELECT t.monitor_id, t.hour, t.total, t.failed, t.slow, t.sum_ms, t.min_ms, t.max_ms, h.latency_hist,
           t.apdex_satisfied, t.apdex_tolerating
    FROM totals t JOIN hist_arrays h USING (monitor_id, hour)
  `;
}

/** Recomputes the hours in [from, to) from raw checks and upserts them: running it twice changes nothing. */
export async function rollupHours(db: Db, from: Date, to: Date): Promise<void> {
  await sql`
    INSERT INTO check_rollups_hourly
      (monitor_id, hour, total, failed, slow, sum_ms, min_ms, max_ms, latency_hist, apdex_satisfied, apdex_tolerating)
    ${rawHourlySummary({ from, to })}
    ON CONFLICT (monitor_id, hour) DO UPDATE SET
      total = EXCLUDED.total, failed = EXCLUDED.failed, slow = EXCLUDED.slow, sum_ms = EXCLUDED.sum_ms,
      min_ms = EXCLUDED.min_ms, max_ms = EXCLUDED.max_ms, latency_hist = EXCLUDED.latency_hist,
      apdex_satisfied = EXCLUDED.apdex_satisfied, apdex_tolerating = EXCLUDED.apdex_tolerating
  `.execute(db);
}

/**
 * Hourly rollups in [from, to) added up per monitor and UTC day (section M8 step 5): counts summed,
 * histograms added element by element (never percentiles averaged), the smallest min and the largest max.
 */
export function hourlyToDailySummary(range: { from: Date; to: Date; monitorId?: string }) {
  const where = sql`hour >= ${range.from} AND hour < ${range.to}
    ${range.monitorId === undefined ? sql`` : sql`AND monitor_id = ${range.monitorId}`}`;
  return sql<RollupRow & { day: string }>`
    WITH cells AS (
      SELECT monitor_id, (hour AT TIME ZONE 'UTC')::date AS day, u.i, sum(u.v)::int AS v
      FROM check_rollups_hourly, unnest(latency_hist) WITH ORDINALITY AS u(v, i)
      WHERE ${where}
      GROUP BY 1, 2, 3
    ),
    hists AS (
      SELECT monitor_id, day, array_agg(v ORDER BY i) AS latency_hist FROM cells GROUP BY 1, 2
    ),
    totals AS (
      SELECT monitor_id, (hour AT TIME ZONE 'UTC')::date AS day,
             sum(total)::int AS total, sum(failed)::int AS failed, sum(slow)::int AS slow,
             sum(sum_ms)::bigint AS sum_ms, min(min_ms) AS min_ms, max(max_ms) AS max_ms,
             sum(apdex_satisfied)::int AS apdex_satisfied, sum(apdex_tolerating)::int AS apdex_tolerating
      FROM check_rollups_hourly
      WHERE ${where}
      GROUP BY 1, 2
    )
    SELECT t.monitor_id, t.day, t.total, t.failed, t.slow, t.sum_ms, t.min_ms, t.max_ms, h.latency_hist,
           t.apdex_satisfied, t.apdex_tolerating
    FROM totals t JOIN hists h USING (monitor_id, day)
  `;
}

const dayStart = (day: string) => new Date(`${day}T00:00:00.000Z`);
const addDays = (day: string, n: number) => new Date(dayStart(day).getTime() + n * DAY).toISOString().slice(0, 10);

/** Recomputes the UTC days in [fromDay, toDay) from hourly rollups and upserts them. */
export async function rollupDays(db: Db, fromDay: string, toDay: string): Promise<void> {
  await sql`
    INSERT INTO check_rollups_daily
      (monitor_id, day, total, failed, slow, sum_ms, min_ms, max_ms, latency_hist, apdex_satisfied, apdex_tolerating)
    ${hourlyToDailySummary({ from: dayStart(fromDay), to: dayStart(toDay) })}
    ON CONFLICT (monitor_id, day) DO UPDATE SET
      total = EXCLUDED.total, failed = EXCLUDED.failed, slow = EXCLUDED.slow, sum_ms = EXCLUDED.sum_ms,
      min_ms = EXCLUDED.min_ms, max_ms = EXCLUDED.max_ms, latency_hist = EXCLUDED.latency_hist,
      apdex_satisfied = EXCLUDED.apdex_satisfied, apdex_tolerating = EXCLUDED.apdex_tolerating
  `.execute(db);
}

export async function readWatermark(db: Db, name: string): Promise<string | null> {
  const row = await db.selectFrom('job_state').select('value').where('name', '=', name).executeTakeFirst();
  const until = (row?.value as { until?: unknown } | undefined)?.until;
  return typeof until === 'string' ? until : null;
}

async function writeWatermark(db: Db, name: string, until: string): Promise<void> {
  await db
    .insertInto('job_state')
    .values({ name, value: JSON.stringify({ until }) })
    .onConflict((oc) => oc.column('name').doUpdateSet({ value: JSON.stringify({ until }), updated_at: sql`now()` }))
    .execute();
}

const floorHour = (ms: number) => Math.floor(ms / HOUR) * HOUR;

/**
 * Rolls up every complete hour from the watermark to the last hour that ended at least five minutes before
 * `now`, a day per statement, then moves the watermark (section M8 step 4). Call it inside the job's
 * transaction: the rows and the watermark commit together, so a crash halfway leaves the old watermark and
 * the next run simply recomputes. Without a watermark it starts at the oldest raw partition.
 */
export async function runHourlyRollup(db: Db, now: Date): Promise<{ from: Date; to: Date } | null> {
  const end = floorHour(now.getTime() - HOURLY_ROLLUP_DELAY_MS);
  const saved = await readWatermark(db, WATERMARKS.hourly);
  const oldest = saved === null ? (await listCheckPartitions(db))[0]?.day : undefined;
  const start = saved !== null ? Date.parse(saved) : oldest !== undefined ? dayStart(oldest).getTime() : end;
  if (start >= end) return null;
  for (let from = start; from < end; from += CHUNK_MS) {
    await rollupHours(db, new Date(from), new Date(Math.min(from + CHUNK_MS, end)));
  }
  await writeWatermark(db, WATERMARKS.hourly, new Date(end).toISOString());
  return { from: new Date(start), to: new Date(end) };
}

/**
 * Rolls up every UTC day the hourly watermark has passed completely (section M8 step 5), so a day is never
 * summed from a partial set of hours. Without a watermark it starts at the oldest hourly rollup.
 */
export async function runDailyRollup(db: Db): Promise<{ fromDay: string; toDay: string } | null> {
  const hourly = await readWatermark(db, WATERMARKS.hourly);
  if (hourly === null) return null;
  const toDay = hourly.slice(0, 10); // days before the one the hourly watermark is in are complete
  let fromDay = await readWatermark(db, WATERMARKS.daily);
  if (fromDay === null) {
    const oldest = await db
      .selectFrom('check_rollups_hourly')
      .select(sql<string>`(min(hour) AT TIME ZONE 'UTC')::date::text`.as('day'))
      .executeTakeFirst();
    fromDay = oldest?.day ?? toDay;
  }
  if (fromDay >= toDay) return null;
  for (let day = fromDay; day < toDay; day = addDays(day, 1)) await rollupDays(db, day, addDays(day, 1));
  await writeWatermark(db, WATERMARKS.daily, toDay);
  return { fromDay, toDay };
}
