import {
  bucketIndex,
  percentileFromHistogram,
  rollupDays,
  rollupHours,
  runDailyRollup,
  WATERMARKS,
} from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { seedChecks } from '@watchdog/seed';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runExclusive } from './cron';
import { hourlyRollupJob } from './rollups';
import { dayOf, expectedBy, hourOf, setWatermark, userWithMonitor } from './test-helpers';

let testDb: TestDatabase;
let db: Db;
const deps = () => ({ db, logger: pino({ level: 'silent' }) });

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
});
afterAll(async () => {
  await db.destroy();
  await testDb.drop();
});

const APDEX_T = 300;
const at = (s: string) => new Date(s);

async function hourlyRows(monitorId: string) {
  const rows = await db
    .selectFrom('check_rollups_hourly')
    .selectAll()
    .where('monitor_id', '=', monitorId)
    .orderBy('hour')
    .execute();
  return new Map(rows.map(({ monitor_id: _m, hour, ...rest }) => [new Date(hour).toISOString(), rest]));
}

async function dailyRows(monitorId: string) {
  const rows = await db
    .selectFrom('check_rollups_daily')
    .selectAll()
    .where('monitor_id', '=', monitorId)
    .orderBy('day')
    .execute();
  return new Map(rows.map(({ monitor_id: _m, day, ...rest }) => [day, rest]));
}

/** Two days of one-minute checks with a 40-minute outage, slow checks and a long tail. */
async function seededMonitor() {
  const { monitorId } = await userWithMonitor(db, { slowThresholdMs: 400, apdexTMs: APDEX_T });
  const checks = await seedChecks(db, {
    monitorId,
    from: at('2026-11-01T00:00:00Z'),
    to: at('2026-11-03T00:00:00Z'),
    intervalSeconds: 60,
    outages: [{ start: at('2026-11-01T10:20:00Z'), end: at('2026-11-01T11:00:00Z') }],
    seed: 7,
  });
  return { monitorId, checks };
}

describe('hourly rollup', () => {
  it('matches the raw checks hour by hour: totals, failures, slow, sums, min, max, histogram and Apdex', async () => {
    const { monitorId, checks } = await seededMonitor();
    await rollupHours(db, at('2026-11-01T00:00:00Z'), at('2026-11-03T00:00:00Z'));

    const rows = await hourlyRows(monitorId);
    const expected = expectedBy(checks, hourOf, APDEX_T);
    expect(rows.size).toBe(48);
    expect(Object.fromEntries(rows)).toEqual(Object.fromEntries(expected));
    expect(rows.get('2026-11-01T10:00:00.000Z')).toMatchObject({ total: 60, failed: 40 }); // the outage
  });

  it('gives identical rows when run twice', async () => {
    const { monitorId } = await seededMonitor();
    const range = [at('2026-11-01T00:00:00Z'), at('2026-11-03T00:00:00Z')] as const;
    await rollupHours(db, ...range);
    const first = await hourlyRows(monitorId);
    await rollupHours(db, ...range);
    expect(await hourlyRows(monitorId)).toEqual(first);
  });

  it('rolls up only hours that ended five minutes ago, and moves the watermark', async () => {
    const { monitorId } = await userWithMonitor(db, { apdexTMs: APDEX_T });
    await seedChecks(db, {
      monitorId,
      from: at('2026-11-05T00:00:00Z'),
      to: at('2026-11-05T02:30:00Z'),
      intervalSeconds: 60,
    });
    await setWatermark(db, WATERMARKS.hourly, '2026-11-05T00:00:00.000Z');
    const job = (now: string) => runExclusive(db, 'rollup-hourly', (trx) => hourlyRollupJob(trx, deps(), at(now)));

    await job('2026-11-05T02:04:00Z'); // 01:00–02:00 ended only four minutes ago
    expect([...(await hourlyRows(monitorId)).keys()]).toEqual(['2026-11-05T00:00:00.000Z']);
    await job('2026-11-05T02:05:00Z');
    expect([...(await hourlyRows(monitorId)).keys()]).toEqual(['2026-11-05T00:00:00.000Z', '2026-11-05T01:00:00.000Z']);
    const state = await db
      .selectFrom('job_state')
      .select('value')
      .where('name', '=', WATERMARKS.hourly)
      .executeTakeFirst();
    expect(state?.value).toEqual({ until: '2026-11-05T02:00:00.000Z' });
  });
});

describe('daily rollup', () => {
  it('equals rolling up the same UTC day straight from the raw checks', async () => {
    const { monitorId, checks } = await seededMonitor();
    await rollupHours(db, at('2026-11-01T00:00:00Z'), at('2026-11-03T00:00:00Z'));
    await rollupDays(db, '2026-11-01', '2026-11-03');

    const rows = await dailyRows(monitorId);
    expect(Object.fromEntries(rows)).toEqual(Object.fromEntries(expectedBy(checks, dayOf, APDEX_T)));
  });

  it('sums only days the hourly watermark has passed completely', async () => {
    const { monitorId } = await seededMonitor();
    await rollupHours(db, at('2026-11-01T00:00:00Z'), at('2026-11-03T00:00:00Z'));
    await setWatermark(db, WATERMARKS.hourly, '2026-11-02T05:00:00.000Z'); // 2 November is still partial
    await setWatermark(db, WATERMARKS.daily, '2026-11-01');

    expect(await runDailyRollup(db)).toEqual({ fromDay: '2026-11-01', toDay: '2026-11-02' });
    expect([...(await dailyRows(monitorId)).keys()]).toEqual(['2026-11-01']);
    expect(await runDailyRollup(db)).toBeNull(); // nothing new until the hourly watermark moves
  });

  it('reads p95 from the summed histograms within one bucket of the exact p95', async () => {
    const { monitorId } = await seededMonitor();
    await rollupHours(db, at('2026-11-01T00:00:00Z'), at('2026-11-03T00:00:00Z'));
    await rollupDays(db, '2026-11-01', '2026-11-03');

    for (const [day, row] of await dailyRows(monitorId)) {
      const { rows } = await sql<{ p95: number }>`
        SELECT percentile_cont(0.95) WITHIN GROUP (ORDER BY total_ms) AS p95
        FROM checks
        WHERE monitor_id = ${monitorId} AND ok
          AND checked_at >= ${at(`${day}T00:00:00Z`)} AND checked_at < ${at(`${day}T00:00:00Z`)}::timestamptz + interval '1 day'
      `.execute(db);
      const exact = rows[0]!.p95;
      const estimate = percentileFromHistogram(row.latency_hist, 0.95)!;
      expect(
        Math.abs(bucketIndex(estimate) - bucketIndex(exact)),
        `${day}: ${estimate} vs ${exact}`,
      ).toBeLessThanOrEqual(1);
    }
  });
});
