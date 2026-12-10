import type { Db } from '@watchdog/db';
import { sql } from 'kysely';
import { deleteAlertEventsBefore } from '../alerts/retention';
import { listCheckPartitions } from '../checks/partitions';
import { clearIncidentSnapshotsBefore } from '../incidents/retention';
import { readWatermark, WATERMARKS } from '../stats/rollups';

/** How long each kind of data is kept (section 10.14). Raw checks and daily rollups follow the plans table. */
export const RETENTION = {
  hourlyRollupDays: 90,
  alertEventDays: 90,
  testRunHours: 24,
  auditDays: 365,
  snapshotDays: 30,
  heartbeatPingDays: 30,
  securityScanDays: 90,
} as const;

/** Rows per DELETE: each statement stays short, so it never holds locks or builds bloat for minutes. */
export const DELETE_BATCH = 5000;

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const ago = (now: Date, ms: number) => new Date(now.getTime() - ms);

/** Runs one batch at a time until a batch comes back short. Each batch commits on its own. */
async function inBatches(batch: number, step: (limit: number) => Promise<number>): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await step(batch);
    total += n;
    if (n < batch) return total;
  }
}

const affected = (r: { numAffectedRows?: bigint }) => Number(r.numAffectedRows ?? 0n);

/**
 * Drops raw-check partitions whose whole day is older than the longest raw retention of any plan, and only
 * once the hourly rollup watermark has passed the end of that day (section M8 step 6): dropping a day before
 * it is rolled up would lose it for good. Names come from the catalog, checked against `checks_YYYYMMDD`,
 * and go into the statement as a quoted identifier. `lock_timeout` stops the brief exclusive lock on `checks`
 * from queueing behind a long query, which would block every check insert queued behind the drop.
 */
export async function dropExpiredCheckPartitions(db: Db, now: Date): Promise<string[]> {
  const watermark = await readWatermark(db, WATERMARKS.hourly);
  if (watermark === null) return [];
  const plans = await db
    .selectFrom('plans')
    .select((eb) => eb.fn.max('raw_retention_days').as('days'))
    .executeTakeFirst();
  const keepDays = plans?.days ?? 30;
  const limit = Math.min(now.getTime() - keepDays * DAY, Date.parse(watermark));
  const dropped: string[] = [];
  for (const p of await listCheckPartitions(db)) {
    if (Date.parse(`${p.day}T00:00:00.000Z`) + DAY > limit) break; // oldest first: the rest are newer
    await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL lock_timeout = '5s'`.execute(trx);
      await sql`DROP TABLE ${sql.table(p.name)}`.execute(trx);
    });
    dropped.push(p.name);
  }
  return dropped;
}

export type RetentionResult = {
  droppedPartitions: string[];
  hourlyRollups: number;
  dailyRollups: number;
  alertEvents: number;
  testRuns: number;
  auditRows: number;
  snapshots: number;
  heartbeatPings: number;
  securityScans: number;
};

/** Test runs older than 24 hours, in batches. Hourly, separately from the daily run. */
export async function deleteOldTestRuns(db: Db, now: Date, batch = DELETE_BATCH): Promise<number> {
  const before = ago(now, RETENTION.testRunHours * HOUR);
  return inBatches(batch, async (limit) =>
    affected(
      await sql`
        DELETE FROM test_runs WHERE id IN (SELECT id FROM test_runs WHERE created_at < ${before} LIMIT ${limit})
      `.execute(db),
    ),
  );
}

/**
 * The daily retention pass (section M8 step 6), after the daily rollup. Call it on a connection that is
 * *not* inside a transaction: every batch must commit by itself, or nothing is freed until the very end.
 */
export async function runRetention(db: Db, now: Date, batch = DELETE_BATCH): Promise<RetentionResult> {
  const droppedPartitions = await dropExpiredCheckPartitions(db, now);

  // Hourly rows are kept until the daily rollup has summed their day, even past 90 days.
  const daily = await readWatermark(db, WATERMARKS.daily);
  const hourlyBefore = new Date(
    Math.min(ago(now, RETENTION.hourlyRollupDays * DAY).getTime(), daily ? Date.parse(`${daily}T00:00:00Z`) : 0),
  );
  const hourlyRollups = await inBatches(batch, async (limit) =>
    affected(
      await sql`
        DELETE FROM check_rollups_hourly
        WHERE (monitor_id, hour) IN (
          SELECT monitor_id, hour FROM check_rollups_hourly WHERE hour < ${hourlyBefore} LIMIT ${limit}
        )
      `.execute(db),
    ),
  );

  // Daily rows follow the owner's plan (365 days on Free).
  const today = now.toISOString().slice(0, 10);
  const dailyRollups = await inBatches(batch, async (limit) =>
    affected(
      await sql`
        DELETE FROM check_rollups_daily
        WHERE (monitor_id, day) IN (
          SELECT r.monitor_id, r.day
          FROM check_rollups_daily r
          JOIN monitors m ON m.id = r.monitor_id
          LEFT JOIN profiles p ON p.user_id = m.user_id
          LEFT JOIN plans pl ON pl.id = p.plan_id
          WHERE r.day < ${today}::date - coalesce(pl.rollup_retention_days, 365)
          LIMIT ${limit}
        )
      `.execute(db),
    ),
  );

  const alertEvents = await inBatches(batch, (limit) =>
    deleteAlertEventsBefore(db, ago(now, RETENTION.alertEventDays * DAY), limit),
  );
  const testRuns = await deleteOldTestRuns(db, now, batch);
  const auditBefore = ago(now, RETENTION.auditDays * DAY);
  const auditRows = await inBatches(batch, async (limit) =>
    affected(
      await sql`
        DELETE FROM audit_log WHERE id IN (SELECT id FROM audit_log WHERE created_at < ${auditBefore} LIMIT ${limit})
      `.execute(db),
    ),
  );
  const snapshots = await inBatches(batch, (limit) =>
    clearIncidentSnapshotsBefore(db, ago(now, RETENTION.snapshotDays * DAY), limit),
  );
  const pingsBefore = ago(now, RETENTION.heartbeatPingDays * DAY);
  const heartbeatPings = await inBatches(batch, async (limit) =>
    affected(
      await sql`
        DELETE FROM heartbeat_pings
        WHERE id IN (SELECT id FROM heartbeat_pings WHERE received_at < ${pingsBefore} LIMIT ${limit})
      `.execute(db),
    ),
  );
  const scansBefore = ago(now, RETENTION.securityScanDays * DAY);
  const securityScans = await inBatches(batch, async (limit) =>
    affected(
      await sql`
        DELETE FROM security_scans
        WHERE (monitor_id, scanned_at) IN (
          SELECT monitor_id, scanned_at FROM security_scans WHERE scanned_at < ${scansBefore} LIMIT ${limit}
        )
      `.execute(db),
    ),
  );
  return {
    droppedPartitions,
    hourlyRollups,
    dailyRollups,
    alertEvents,
    testRuns,
    auditRows,
    snapshots,
    heartbeatPings,
    securityScans,
  };
}
