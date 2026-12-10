import { randomUUID } from 'node:crypto';
import { getMonitorStats, parseKeyRing } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import { MAX_BODY_BYTES, type ProbeDeps } from '@watchdog/probe';
import { StatsQuery } from '@watchdog/shared';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { HostRateLimiter } from './host-rate';
import { RedirectBudget } from './redirect-budget';
import { HostLimiter, Limiter } from './limiter';
import { runOnce } from './scheduler';
import { ALWAYS_HEALTHY, newStats, type EngineDeps } from './types';

// Section M10 step 3 with the real maintenance hook: windows are rows, and the engine asks the database.

let testDb: TestDatabase;
let db: Db;
let target: MockTarget;

const probe: ProbeDeps = {
  resolver: { resolve4: () => Promise.reject(new Error('no dns')), resolve6: () => Promise.resolve([]) },
  policy: { allowPrivateTargets: true, allowAnyPort: true, blockedHosts: new Set() },
  userAgent: 'WatchdogBot/test',
  maxBodyBytes: MAX_BODY_BYTES,
};

const engine = (): EngineDeps => ({
  db,
  keys: parseKeyRing(`t:${Buffer.alloc(32, 1).toString('base64')}`, 't'),
  probe,
  limiter: new Limiter(20),
  hostLimiter: new HostLimiter(2),
  hostRate: new HostRateLimiter(1000, { burst: 1000 }),
  redirectRate: new RedirectBudget(1000, { burst: 1000 }),
  logger: pino({ level: 'silent' }),
  region: 'test',
  stats: newStats(),
  health: ALWAYS_HEALTHY,
  // No isInMaintenance override: core's real one runs.
});

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
  target = await startMockTarget({ httpsPorts: false });
});
afterAll(async () => {
  await target.close();
  await db.destroy();
  await testDb.drop();
});

async function newUser(): Promise<string> {
  const id = randomUUID();
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${id}, 'M', ${`${id}@test.example`}, true)`.execute(
    db,
  );
  await db.insertInto('profiles').values({ user_id: id }).execute();
  return id;
}

/** A monitor on its own fake site, created two hours ago, with one verified email channel. */
async function downSite(userId: string): Promise<string> {
  const name = `shop-${randomUUID().slice(0, 8)}`;
  const res = await fetch(target.url(`/control/site/${name}`), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ up: false }),
  });
  expect(res.ok).toBe(true);
  const id = randomUUID();
  await db
    .insertInto('monitors')
    .values({
      id,
      user_id: userId,
      name: 'Shop homepage',
      type: 'http',
      url: target.url(`/site/${name}`),
      target_host: '127.0.0.1',
      config: JSON.stringify({}),
      interval_seconds: 300,
      next_check_at: sql<Date>`now() + interval '1 day'`,
      created_at: sql<Date>`now() - interval '2 hours'`,
    })
    .execute();
  const channel = await db
    .insertInto('alert_channels')
    .values({
      user_id: userId,
      type: 'email',
      label: 'Inbox',
      config_encrypted: 'sealed',
      display: 'a…@test.example',
      verified_at: sql<Date>`now()`,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db.insertInto('monitor_channels').values({ monitor_id: id, channel_id: channel.id }).execute();
  return id;
}

async function window(userId: string, monitorId: string | null) {
  await db
    .insertInto('maintenance_windows')
    .values({
      user_id: userId,
      monitor_id: monitorId,
      starts_at: sql<Date>`now() - interval '10 minutes'`,
      ends_at: sql<Date>`now() + interval '1 hour'`,
    })
    .execute();
}

/** Three failed checks: enough to confirm DOWN with the default threshold. */
async function confirmDown(deps: EngineDeps, id: string): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await db
      .updateTable('monitors')
      .set({ next_check_at: sql`now()` })
      .where('id', '=', id)
      .execute();
    expect(await runOnce(deps)).toBe(1);
  }
  expect((await db.selectFrom('monitors').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status).toBe(
    'down',
  );
}

const incidentOf = (id: string) =>
  db.selectFrom('incidents').selectAll().where('monitor_id', '=', id).executeTakeFirstOrThrow();
const eventsOf = (id: string) => db.selectFrom('alert_events').select('kind').where('monitor_id', '=', id).execute();

describe('maintenance windows', () => {
  it('a DOWN confirmed during a window sends no alert and does not reduce uptime', async () => {
    const user = await newUser();
    const id = await downSite(user);
    await window(user, id);
    await confirmDown(engine(), id);

    expect(await incidentOf(id)).toMatchObject({ in_maintenance: true, resolved_at: null });
    expect(await eventsOf(id)).toEqual([]);
    const stats = await getMonitorStats(db, user, id, StatsQuery.parse({ range: '24h' }), new Date());
    expect(stats.downtimeMs).toBe(0);
    expect(stats.uptime).toBe(1);
  });

  it('a window for all of the user’s monitors silences this one too', async () => {
    const user = await newUser();
    const id = await downSite(user);
    await window(user, null);
    await confirmDown(engine(), id);
    expect(await incidentOf(id)).toMatchObject({ in_maintenance: true });
    expect(await eventsOf(id)).toEqual([]);
  });

  it('a window on another monitor does not apply: the alert goes out and the downtime counts', async () => {
    const user = await newUser();
    const id = await downSite(user);
    const other = await downSite(user);
    await window(user, other);
    await confirmDown(engine(), id);

    expect(await incidentOf(id)).toMatchObject({ in_maintenance: false });
    expect(await eventsOf(id)).toEqual([{ kind: 'down' }]);
    const stats = await getMonitorStats(db, user, id, StatsQuery.parse({ range: '24h' }), new Date());
    expect(stats.downtimeMs).toBeGreaterThan(0);
  });

  it('another user’s window for "all monitors" does not apply', async () => {
    const user = await newUser();
    const id = await downSite(user);
    await window(await newUser(), null);
    await confirmDown(engine(), id);
    expect(await eventsOf(id)).toEqual([{ kind: 'down' }]);
  });

  it('the database refuses a window that ends before it starts', async () => {
    const user = await newUser();
    await expect(
      db
        .insertInto('maintenance_windows')
        .values({
          user_id: user,
          monitor_id: null,
          starts_at: new Date('2026-12-10T10:00:00Z'),
          ends_at: new Date('2026-12-10T09:00:00Z'),
        })
        .execute(),
    ).rejects.toThrow(/check constraint/);
  });
});
