import type { Db } from '@watchdog/db';
import {
  AppError,
  type FailureReason,
  type MonitorStatsDto,
  type PhaseBreakdownDto,
  type StatsPointDto,
  type StatsQuery,
  type StatsRange,
} from '@watchdog/shared';
import { sql } from 'kysely';
import { isUuid } from '../monitors/types';
import { apdex, apdexRating } from './apdex';
import {
  HISTOGRAM_SIZE,
  MIN_SAMPLES,
  percentileFromHistogram,
  percentilesFromHistogram,
  sumHistograms,
} from './histogram';
import type { Interval } from './intervals';
import { mtbf, mttr } from './reliability';
import { rawHourlySummary, readWatermark, WATERMARKS, type RollupRow } from './rollups';
import { computeUptime, errorBudget } from './uptime';
import { zonedDays } from './zoned-days';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
export const RANGE_MS: Record<StatsRange, number> = {
  '24h': DAY,
  '7d': 7 * DAY,
  '30d': 30 * DAY,
  '90d': 90 * DAY,
  '1y': 365 * DAY,
};
const RESOLUTION: Record<StatsRange, MonitorStatsDto['resolution']> = {
  '24h': '5m',
  '7d': '1h',
  '30d': '1h',
  '90d': '1d',
  '1y': '1d',
};

/** A rollup row in one shape, whichever table (or raw query) it came from. */
type Bucket = {
  at: number;
  total: number;
  failed: number;
  slow: number;
  sumMs: number;
  hist: number[];
  satisfied: number;
  tolerating: number;
};

/** BIGINT columns are typed as strings by codegen; createDb parses them to numbers, and Number() covers both. */
const toBucket = (at: number, r: Omit<RollupRow, 'sum_ms'> & { sum_ms: number | string }): Bucket => ({
  at,
  total: r.total,
  failed: r.failed,
  slow: r.slow,
  sumMs: Number(r.sum_ms),
  hist: r.latency_hist,
  satisfied: r.apdex_satisfied,
  tolerating: r.apdex_tolerating,
});

/** Adds buckets that share a key: counts summed, histograms added element by element. */
function mergeBuckets(list: readonly Bucket[], key: (at: number) => number): Bucket[] {
  const out = new Map<number, Bucket>();
  for (const b of list) {
    const k = key(b.at);
    const m = out.get(k);
    if (!m) {
      out.set(k, { ...b, at: k, hist: [...b.hist] });
      continue;
    }
    m.total += b.total;
    m.failed += b.failed;
    m.slow += b.slow;
    m.sumMs += b.sumMs;
    m.hist = sumHistograms([m.hist, b.hist]);
    m.satisfied += b.satisfied;
    m.tolerating += b.tolerating;
  }
  return [...out.values()].sort((a, b) => a.at - b.at);
}

const floorHour = (ms: number) => Math.floor(ms / HOUR) * HOUR;
const floorDay = (ms: number) => Math.floor(ms / DAY) * DAY;
const dayString = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const round = (v: number | null | undefined) => (v === null || v === undefined ? null : Math.round(v));

/** Hourly buckets for [from, to): rolled-up hours before the watermark, raw checks after it. */
async function hourlyBuckets(db: Db, monitorId: string, from: number, to: number): Promise<Bucket[]> {
  const start = floorHour(from);
  const watermark = await readWatermark(db, WATERMARKS.hourly);
  const split = clamp(watermark === null ? start : Date.parse(watermark), start, to);
  const rolled =
    split > start
      ? await db
          .selectFrom('check_rollups_hourly')
          .selectAll()
          .where('monitor_id', '=', monitorId)
          .where('hour', '>=', new Date(start))
          .where('hour', '<', new Date(split))
          .execute()
      : [];
  const raw =
    split < to ? (await rawHourlySummary({ from: new Date(split), to: new Date(to), monitorId }).execute(db)).rows : [];
  return [
    ...rolled.map((r) => toBucket(new Date(r.hour).getTime(), r)),
    ...raw.map((r) => toBucket(new Date(r.hour).getTime(), r)),
  ];
}

/**
 * Daily buckets for [from, to): daily rollups before their watermark, then hourly buckets (rollups, then raw)
 * for the days the daily job hasn't summed yet, so the newest day is never missing.
 */
async function dailyBuckets(db: Db, monitorId: string, from: number, to: number): Promise<Bucket[]> {
  const start = floorDay(from);
  const watermark = await readWatermark(db, WATERMARKS.daily);
  const split = clamp(watermark === null ? start : Date.parse(`${watermark}T00:00:00.000Z`), start, to);
  const rolled =
    split > start
      ? await db
          .selectFrom('check_rollups_daily')
          .selectAll()
          .where('monitor_id', '=', monitorId)
          .where('day', '>=', dayString(start))
          .where('day', '<', dayString(split))
          .execute()
      : [];
  const recent = split < to ? await hourlyBuckets(db, monitorId, split, to) : [];
  return mergeBuckets([...rolled.map((r) => toBucket(Date.parse(`${r.day}T00:00:00.000Z`), r)), ...recent], floorDay);
}

const pointOf = (b: Bucket): StatsPointDto => ({
  at: new Date(b.at).toISOString(),
  checks: b.total,
  failed: b.failed,
  avgMs: b.total > b.failed ? Math.round(b.sumMs / (b.total - b.failed)) : null,
  p95Ms: round(percentileFromHistogram(b.hist, 0.95)),
});

type RawSummary = {
  total: number;
  failed: number;
  slow: number;
  samples: number;
  pcts: number[] | null;
  satisfied: number;
  tolerating: number;
  dns_ms: number | null;
  connect_ms: number | null;
  tls_ms: number | null;
  server_ms: number | null;
  download_ms: number | null;
};

/** Exact numbers from raw checks (up to 30 days): percentile_cont over successful checks only (section 8.5). */
async function rawSummary(db: Db, monitorId: string, window: Interval, apdexT: number): Promise<RawSummary> {
  const { rows } = await sql<RawSummary>`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE NOT ok)::int AS failed,
           count(*) FILTER (WHERE slow)::int AS slow,
           count(total_ms) FILTER (WHERE ok)::int AS samples,
           percentile_cont(ARRAY[0.5, 0.95, 0.99]::float8[]) WITHIN GROUP (ORDER BY total_ms) FILTER (WHERE ok) AS pcts,
           count(*) FILTER (WHERE ok AND total_ms <= ${apdexT}::int)::int AS satisfied,
           count(*) FILTER (WHERE ok AND total_ms > ${apdexT}::int AND total_ms <= 4 * ${apdexT}::int)::int AS tolerating,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY dns_ms) FILTER (WHERE ok) AS dns_ms,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY connect_ms) FILTER (WHERE ok) AS connect_ms,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY tls_ms) FILTER (WHERE ok) AS tls_ms,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY server_ms) FILTER (WHERE ok) AS server_ms,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY download_ms) FILTER (WHERE ok) AS download_ms
    FROM checks
    WHERE monitor_id = ${monitorId} AND checked_at >= ${new Date(window.start)} AND checked_at < ${new Date(window.end)}
  `.execute(db);
  return rows[0]!;
}

/** The last 24 hours in 5-minute bins, straight from raw checks. */
async function rawSeries(db: Db, monitorId: string, window: Interval): Promise<StatsPointDto[]> {
  const { rows } = await sql<{
    at: Date;
    checks: number;
    failed: number;
    avg_ms: number | null;
    p95_ms: number | null;
  }>`
    SELECT date_bin('5 minutes', checked_at, TIMESTAMPTZ '2000-01-01 00:00:00+00') AS at,
           count(*)::int AS checks,
           count(*) FILTER (WHERE NOT ok)::int AS failed,
           (avg(total_ms) FILTER (WHERE ok))::float8 AS avg_ms,
           percentile_cont(0.95) WITHIN GROUP (ORDER BY total_ms) FILTER (WHERE ok) AS p95_ms
    FROM checks
    WHERE monitor_id = ${monitorId} AND checked_at >= ${new Date(window.start)} AND checked_at < ${new Date(window.end)}
    GROUP BY 1 ORDER BY 1
  `.execute(db);
  return rows.map((r) => ({
    at: new Date(r.at).toISOString(),
    checks: r.checks,
    failed: r.failed,
    avgMs: round(r.avg_ms),
    p95Ms: round(r.p95_ms),
  }));
}

async function failureReasons(db: Db, monitorId: string, window: Interval) {
  const { rows } = await sql<{ reason: FailureReason; count: number }>`
    SELECT coalesce(failure_reason, 'unknown') AS reason, count(*)::int AS count
    FROM checks
    WHERE monitor_id = ${monitorId} AND NOT ok
      AND checked_at >= ${new Date(window.start)} AND checked_at < ${new Date(window.end)}
    GROUP BY 1 ORDER BY 2 DESC, 1
  `.execute(db);
  return rows;
}

const gate = (value: number | undefined, samples: number, min: number) =>
  samples >= min && value !== undefined ? Math.round(value) : null;

/**
 * Stats for one of the owner's monitors over a range ending at `now` (section M8 step 7). Another user's
 * monitor is 404. Uptime and the daily bars come from incidents and pauses, never from counting checks.
 */
export async function getMonitorStats(
  db: Db,
  userId: string,
  monitorId: string,
  query: StatsQuery,
  now: Date,
): Promise<MonitorStatsDto> {
  if (!isUuid(monitorId)) throw new AppError('NOT_FOUND', 'Monitor not found');
  const monitor = await db
    .selectFrom('monitors as m')
    .leftJoin('profiles as p', 'p.user_id', 'm.user_id')
    .select(['m.id', 'm.created_at', 'm.apdex_t_ms', 'p.timezone'])
    .where('m.id', '=', monitorId)
    .where('m.user_id', '=', userId)
    .executeTakeFirst();
  if (!monitor) throw new AppError('NOT_FOUND', 'Monitor not found');

  const window: Interval = { start: now.getTime() - RANGE_MS[query.range], end: now.getTime() };
  const timeZone = monitor.timezone ?? 'UTC';
  const [incidentRows, pauseRows] = await Promise.all([
    db
      .selectFrom('incidents')
      .select(['started_at', 'resolved_at'])
      .where('monitor_id', '=', monitorId)
      .where('started_at', '<', now)
      .where((eb) => eb.or([eb('resolved_at', 'is', null), eb('resolved_at', '>', new Date(window.start))]))
      .execute(),
    db
      .selectFrom('monitor_pauses')
      .select(['paused_at', 'resumed_at'])
      .where('monitor_id', '=', monitorId)
      .where('paused_at', '<', now)
      .where((eb) => eb.or([eb('resumed_at', 'is', null), eb('resumed_at', '>', new Date(window.start))]))
      .execute(),
  ]);
  // Open incidents and pauses last until now.
  const incidents = incidentRows.map((i) => ({
    start: new Date(i.started_at).getTime(),
    end: i.resolved_at ? new Date(i.resolved_at).getTime() : window.end,
  }));
  const excluded = pauseRows.map((p) => ({
    start: new Date(p.paused_at).getTime(),
    end: p.resumed_at ? new Date(p.resumed_at).getTime() : window.end,
  }));
  const createdAt = new Date(monitor.created_at).getTime();
  const uptime = computeUptime({ window, createdAt, incidents, excluded });
  const resolved = incidentRows
    .filter((i) => i.resolved_at !== null)
    .map((i) => ({ start: new Date(i.started_at).getTime(), end: new Date(i.resolved_at!).getTime() }));
  const days = zonedDays(window, timeZone).map((d) => {
    const u = computeUptime({ window: d, createdAt, incidents, excluded });
    return { day: d.day, uptime: u.uptime, downtimeMs: u.downtimeMs };
  });

  const apdexT = monitor.apdex_t_ms;
  let checks: MonitorStatsDto['checks'];
  let latency: MonitorStatsDto['latency'];
  let apdexCounts: { satisfied: number; tolerating: number; total: number };
  let series: StatsPointDto[];
  let phases: PhaseBreakdownDto | null = null;
  let reasons: MonitorStatsDto['failureReasons'] = null;

  if (query.range === '24h' || query.range === '7d' || query.range === '30d') {
    const [raw, points, why] = await Promise.all([
      rawSummary(db, monitorId, window, apdexT),
      query.range === '24h'
        ? rawSeries(db, monitorId, window)
        : hourlyBuckets(db, monitorId, window.start, window.end).then((b) => mergeBuckets(b, floorHour).map(pointOf)),
      failureReasons(db, monitorId, window),
    ]);
    checks = { total: raw.total, failed: raw.failed, slow: raw.slow };
    latency = {
      p50Ms: gate(raw.pcts?.[0], raw.samples, MIN_SAMPLES.p50),
      p95Ms: gate(raw.pcts?.[1], raw.samples, MIN_SAMPLES.p95),
      p99Ms: gate(raw.pcts?.[2], raw.samples, MIN_SAMPLES.p99),
      samples: raw.samples,
      exact: true,
    };
    apdexCounts = { satisfied: raw.satisfied, tolerating: raw.tolerating, total: raw.total };
    series = points;
    phases =
      raw.samples === 0
        ? null
        : {
            dnsMs: round(raw.dns_ms),
            connectMs: round(raw.connect_ms),
            tlsMs: round(raw.tls_ms),
            serverMs: round(raw.server_ms),
            downloadMs: round(raw.download_ms),
          };
    reasons = why;
  } else {
    const buckets = await dailyBuckets(db, monitorId, window.start, window.end);
    const all = mergeBuckets(buckets, () => 0)[0];
    const hist = all?.hist ?? new Array<number>(HISTOGRAM_SIZE).fill(0);
    const samples = hist.reduce((a, b) => a + b, 0);
    const p = percentilesFromHistogram(hist);
    checks = { total: all?.total ?? 0, failed: all?.failed ?? 0, slow: all?.slow ?? 0 };
    latency = { p50Ms: round(p.p50), p95Ms: round(p.p95), p99Ms: round(p.p99), samples, exact: false };
    apdexCounts = { satisfied: all?.satisfied ?? 0, tolerating: all?.tolerating ?? 0, total: all?.total ?? 0 };
    series = buckets.map(pointOf);
  }

  const score = apdex(apdexCounts);
  return {
    range: query.range,
    from: new Date(window.start).toISOString(),
    to: new Date(window.end).toISOString(),
    timeZone,
    resolution: RESOLUTION[query.range],
    uptime: uptime.uptime,
    downtimeMs: uptime.downtimeMs,
    observedMs: uptime.observedMs,
    errorBudget: { target: query.target, ...errorBudget(query.target, uptime) },
    incidents: incidentRows.length,
    mttrMs: round(mttr(resolved)),
    mtbfMs: round(
      mtbf({ observedMs: uptime.observedMs, downtimeMs: uptime.downtimeMs, incidents: incidentRows.length }),
    ),
    checks,
    latency,
    apdex: score === null ? null : { score, rating: apdexRating(score), thresholdMs: apdexT },
    series,
    phases,
    failureReasons: reasons,
    days,
  };
}
