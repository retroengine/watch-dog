import { enqueueAlert, listCheckPartitions, runRetention, WATERMARKS } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { seedChecks } from '@watchdog/seed';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { runExclusiveSession } from './cron';
import { setWatermark, userWithMonitor } from './test-helpers';

let testDb: TestDatabase;
let db: Db;

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
});
afterAll(async () => {
  await db.destroy();
  await testDb.drop();
});

/** Retention takes "now" as an argument, so every age below is relative to this fixed instant. */
const NOW = new Date('2026-12-09T12:00:00.000Z');
const DAY = 24 * 3600_000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
const dayString = (n: number) => daysAgo(n).toISOString().slice(0, 10);
const emptyHist = () => new Array<number>(14).fill(0);
const rollup = {
  total: 1,
  failed: 0,
  slow: 0,
  sum_ms: 100,
  min_ms: 100,
  max_ms: 100,
  apdex_satisfied: 1,
  apdex_tolerating: 0,
};

const partitionNames = async () => (await listCheckPartitions(db)).map((p) => p.name);

describe('retention', () => {
  it('drops a raw partition older than 30 days only after the hourly watermark has passed its end', async () => {
    const { monitorId } = await userWithMonitor(db);
    const old = { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-10-01T01:00:00Z') };
    const recent = { from: new Date('2026-11-20T00:00:00Z'), to: new Date('2026-11-20T01:00:00Z') };
    await seedChecks(db, { monitorId, ...old, intervalSeconds: 60 });
    await seedChecks(db, { monitorId, ...recent, intervalSeconds: 60 });

    await setWatermark(db, WATERMARKS.hourly, '2026-10-01T12:00:00.000Z'); // 1 October isn't fully rolled up
    expect((await runRetention(db, NOW)).droppedPartitions).toEqual([]);
    expect(await partitionNames()).toContain('checks_20261001');

    await setWatermark(db, WATERMARKS.hourly, NOW.toISOString());
    expect((await runRetention(db, NOW)).droppedPartitions).toContain('checks_20261001');
    const left = await partitionNames();
    expect(left).not.toContain('checks_20261001');
    expect(left).toContain('checks_20261120'); // 19 days old: kept
  });

  it('deletes old test runs, alert events and audit rows in batches until none are left, keeping recent ones', async () => {
    const { userId, monitorId } = await userWithMonitor(db);
    const testRun = (createdAt: Date) =>
      db
        .insertInto('test_runs')
        .values({ user_id: userId, kind: 'channel', input: JSON.stringify({}), created_at: createdAt })
        .execute();
    for (let i = 0; i < 7; i++) await testRun(daysAgo(2));
    await testRun(new Date(NOW.getTime() - 3600_000));

    for (let i = 0; i < 7; i++) {
      await enqueueAlert(db, {
        kind: 'down',
        userId,
        monitorId,
        incidentId: null,
        payload: { monitor: { id: monitorId, name: 'Shop homepage', url: 'https://shop.example.in/' } },
      });
    }
    await db
      .updateTable('alert_events')
      .set({ created_at: daysAgo(100) })
      .where('user_id', '=', userId)
      .execute();

    const audit = (createdAt: Date) =>
      db
        .insertInto('audit_log')
        .values({ action: 'test', target_type: 'user', target_id: userId, created_at: createdAt })
        .execute();
    for (let i = 0; i < 5; i++) await audit(daysAgo(400));
    await audit(daysAgo(10));

    const result = await runRetention(db, NOW, 3); // batches of 3: several rounds each
    expect(result.testRuns).toBeGreaterThanOrEqual(7);
    expect(result.alertEvents).toBeGreaterThanOrEqual(7);
    expect(result.auditRows).toBeGreaterThanOrEqual(5);

    const count = async (table: 'test_runs' | 'alert_events') =>
      (await db.selectFrom(table).select('id').where('user_id', '=', userId).execute()).length;
    expect(await count('test_runs')).toBe(1);
    expect(await count('alert_events')).toBe(0);
    const auditLeft = await db.selectFrom('audit_log').select('id').where('target_id', '=', userId).execute();
    expect(auditLeft).toHaveLength(1);
  });

  it('keeps hourly rollups past 90 days until the daily rollup has summed their day', async () => {
    const { monitorId } = await userWithMonitor(db);
    const hour = (d: Date) => new Date(Math.floor(d.getTime() / 3600_000) * 3600_000);
    await db
      .insertInto('check_rollups_hourly')
      .values([
        { monitor_id: monitorId, hour: hour(daysAgo(100)), latency_hist: emptyHist(), ...rollup },
        { monitor_id: monitorId, hour: hour(daysAgo(10)), latency_hist: emptyHist(), ...rollup },
      ])
      .execute();
    const hours = async () =>
      (await db.selectFrom('check_rollups_hourly').select('hour').where('monitor_id', '=', monitorId).execute()).length;

    await setWatermark(db, WATERMARKS.daily, null);
    await runRetention(db, NOW);
    expect(await hours()).toBe(2);

    await setWatermark(db, WATERMARKS.daily, dayString(1));
    await runRetention(db, NOW);
    expect(await hours()).toBe(1);
  });

  it('deletes daily rollups older than the owner’s plan keeps them (365 days on Free)', async () => {
    const { monitorId } = await userWithMonitor(db);
    await db
      .insertInto('check_rollups_daily')
      .values([
        { monitor_id: monitorId, day: dayString(400), latency_hist: emptyHist(), ...rollup },
        { monitor_id: monitorId, day: dayString(100), latency_hist: emptyHist(), ...rollup },
      ])
      .execute();
    await runRetention(db, NOW);
    const days = await db.selectFrom('check_rollups_daily').select('day').where('monitor_id', '=', monitorId).execute();
    expect(days.map((d) => d.day)).toEqual([dayString(100)]);
  });

  it('clears incident snapshots after 30 days and keeps the incidents', async () => {
    const { userId, monitorId } = await userWithMonitor(db);
    const incident = (startedAt: Date) =>
      db
        .insertInto('incidents')
        .values({
          monitor_id: monitorId,
          user_id: userId,
          started_at: startedAt,
          confirmed_at: startedAt,
          resolved_at: new Date(startedAt.getTime() + 600_000),
          cause: 'timeout',
          snapshot: JSON.stringify({ statusCode: 503 }),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
    const old = await incident(daysAgo(40));
    const recent = await incident(daysAgo(5));
    await runRetention(db, NOW);
    const snapshot = async (id: string) =>
      (await db.selectFrom('incidents').select('snapshot').where('id', '=', id).executeTakeFirstOrThrow()).snapshot;
    expect(await snapshot(old.id)).toBeNull();
    expect(await snapshot(recent.id)).toEqual({ statusCode: 503 });
  });
});

describe('runExclusiveSession', () => {
  const advisoryLocks = async () => {
    const { rows } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM pg_locks
      WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
    `.execute(db);
    return rows[0]!.n;
  };

  it('runs one job at a time and releases the lock afterwards, even when the job throws', async () => {
    let release!: () => void;
    const blocker = new Promise<void>((resolve) => (release = resolve));
    let entered = false;
    const first = runExclusiveSession(db, 'retention', async () => {
      entered = true;
      await blocker;
    });
    while (!entered) await new Promise((resolve) => setTimeout(resolve, 5));

    expect(await runExclusiveSession(db, 'retention', async () => {})).toBe(false);
    release();
    expect(await first).toBe(true);

    await expect(
      runExclusiveSession(db, 'retention', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await advisoryLocks()).toBe(0);
  });
});
