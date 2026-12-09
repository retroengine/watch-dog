import type { Db } from '@watchdog/db';
import { sql } from 'kysely';
import { normal, seededRandom } from './random';

export type Outage = { start: Date; end: Date | null };

export type SeedChecksOptions = {
  monitorId: string;
  from: Date;
  to: Date;
  intervalSeconds: number;
  /** Checks inside an outage fail with `timeout`; each outage also gets its incident. `end: null` is open. */
  outages?: Outage[];
  /** Median latency of successful checks; the tail is long, like a real site's. Default 250 ms. */
  medianMs?: number;
  /** Same seed, same rows. Default 1. */
  seed?: number;
};

export type SeededCheck = {
  checkedAt: Date;
  ok: boolean;
  slow: boolean;
  totalMs: number;
  failureReason: string | null;
};

const TIMEOUT_MS = 10_000;
const BATCH = 1000;

const inOutage = (ms: number, outages: readonly Outage[]) =>
  outages.some((o) => ms >= o.start.getTime() && (o.end === null || ms < o.end.getTime()));

/**
 * Writes synthetic check history for one monitor (section M8, for tests and "try it yourself"): one check per
 * interval in [from, to), log-normal latencies with 1% spikes, failures during outages, and an incident per
 * outage so uptime (from incidents) and the checks tell the same story. Creates the daily partitions it needs.
 * Returns what it wrote, so tests can compute the expected numbers themselves.
 */
export async function seedChecks(db: Db, options: SeedChecksOptions): Promise<SeededCheck[]> {
  const monitor = await db
    .selectFrom('monitors')
    .select(['user_id', 'slow_threshold_ms'])
    .where('id', '=', options.monitorId)
    .executeTakeFirstOrThrow();
  const random = seededRandom(options.seed ?? 1);
  const median = options.medianMs ?? 250;
  const outages = options.outages ?? [];

  await sql`
    SELECT ensure_checks_partition(d::date)
    FROM generate_series((${options.from}::timestamptz AT TIME ZONE 'UTC')::date,
                         (${options.to}::timestamptz AT TIME ZONE 'UTC')::date,
                         interval '1 day') AS d
  `.execute(db);

  const checks: SeededCheck[] = [];
  for (let t = options.from.getTime(); t < options.to.getTime(); t += options.intervalSeconds * 1000) {
    if (inOutage(t, outages)) {
      checks.push({ checkedAt: new Date(t), ok: false, slow: false, totalMs: TIMEOUT_MS, failureReason: 'timeout' });
      continue;
    }
    const spike = random() < 0.01 ? 5 : 1;
    const totalMs = Math.max(1, Math.round(median * Math.exp(0.45 * normal(random)) * spike));
    const slow = monitor.slow_threshold_ms !== null && totalMs > monitor.slow_threshold_ms;
    checks.push({ checkedAt: new Date(t), ok: true, slow, totalMs, failureReason: null });
  }

  for (let i = 0; i < checks.length; i += BATCH) {
    await db
      .insertInto('checks')
      .values(
        checks.slice(i, i + BATCH).map((c) => {
          // A plausible phase split: the server's wait is most of it, as on most sites.
          const dns = Math.round(c.totalMs * 0.05);
          const connect = Math.round(c.totalMs * 0.1);
          const tls = Math.round(c.totalMs * 0.15);
          const server = Math.round(c.totalMs * 0.55);
          return {
            monitor_id: options.monitorId,
            checked_at: c.checkedAt,
            ok: c.ok,
            slow: c.slow,
            failure_reason: c.failureReason,
            status_code: c.ok ? 200 : null,
            total_ms: c.totalMs,
            ...(c.ok && {
              dns_ms: dns,
              connect_ms: connect,
              tls_ms: tls,
              server_ms: server,
              download_ms: c.totalMs - dns - connect - tls - server,
            }),
            error_message: c.ok ? null : "The server didn't respond within 10 seconds.",
          };
        }),
      )
      .execute();
  }

  for (const o of outages) {
    await db
      .insertInto('incidents')
      .values({
        monitor_id: options.monitorId,
        user_id: monitor.user_id,
        started_at: o.start,
        confirmed_at: new Date(o.start.getTime() + 2 * options.intervalSeconds * 1000),
        resolved_at: o.end,
        cause: 'timeout',
      })
      .execute();
  }
  return checks;
}
