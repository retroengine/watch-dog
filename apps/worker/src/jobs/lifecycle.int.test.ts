import { listCheckPartitions, readWatermark, WATERMARKS } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { seedChecks } from '@watchdog/seed';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runExclusive, runExclusiveSession } from './cron';
import { retentionJob } from './retention';
import { dailyRollupJob, hourlyRollupJob } from './rollups';
import { dayOf, expectedBy, userWithMonitor } from './test-helpers';

// Its own database: this file starts with no watermarks, like a fresh installation.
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

const HOUR = 3600_000;
const START = Date.parse('2026-08-01T00:00:00Z');
const END = Date.parse('2026-09-05T00:00:00Z'); // 35 days

describe('rollups and retention over a simulated month', () => {
  it('rolls up every hour and day, and drops raw days only once they are rolled up and 30 days old', async () => {
    const { monitorId } = await userWithMonitor(db, { apdexTMs: 500, slowThresholdMs: 600 });
    const checks = await seedChecks(db, {
      monitorId,
      from: new Date(START),
      to: new Date(END),
      intervalSeconds: 300,
      outages: [{ start: new Date('2026-08-20T03:00:00Z'), end: new Date('2026-08-20T04:30:00Z') }],
      seed: 11,
    });

    // The cron, hour by hour: :05 hourly rollup; at midnight also 00:15 daily rollup and 00:30 retention.
    for (let hour = START + HOUR; hour <= END; hour += HOUR) {
      await runExclusive(db, 'rollup-hourly', (trx) => hourlyRollupJob(trx, deps(), new Date(hour + 5 * 60_000)));
      if (hour % (24 * HOUR) === 0) {
        await runExclusive(db, 'rollup-daily', (trx) => dailyRollupJob(trx, deps()));
        await runExclusiveSession(db, 'retention', (conn) => retentionJob(conn, deps(), new Date(hour + 30 * 60_000)));
      }
    }

    expect(await readWatermark(db, WATERMARKS.hourly)).toBe('2026-09-05T00:00:00.000Z');
    expect(await readWatermark(db, WATERMARKS.daily)).toBe('2026-09-05');

    const hourly = await db
      .selectFrom('check_rollups_hourly')
      .select('hour')
      .where('monitor_id', '=', monitorId)
      .execute();
    expect(hourly).toHaveLength(35 * 24);

    const daily = await db
      .selectFrom('check_rollups_daily')
      .selectAll()
      .where('monitor_id', '=', monitorId)
      .orderBy('day')
      .execute();
    const expected = expectedBy(checks, dayOf, 500);
    expect(daily).toHaveLength(35);
    expect(Object.fromEntries(daily.map(({ monitor_id: _m, day, ...rest }) => [day, rest]))).toEqual(
      Object.fromEntries(expected),
    );
    expect(daily.find((d) => d.day === '2026-08-20')).toMatchObject({ failed: 18 }); // the 90-minute outage

    // On 5 September, 30 days back is 6 August: earlier days are gone, the rest are kept.
    const days = (await listCheckPartitions(db)).map((p) => p.day).filter((d) => d < '2026-10-01');
    expect(days[0]).toBe('2026-08-06');
    expect(days.at(-1)).toBe('2026-09-05');
  });
});
