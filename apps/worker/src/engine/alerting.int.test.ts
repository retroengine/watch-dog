import { randomUUID } from 'node:crypto';
import { enqueueAlert, parseKeyRing } from '@watchdog/core';
import { createDb, listen, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import { MAX_BODY_BYTES, type ProbeDeps } from '@watchdog/probe';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { applyResult } from './apply-result';
import { claimDueMonitors } from './claim';
import { HostRateLimiter } from './host-rate';
import { RedirectBudget } from './redirect-budget';
import { HostLimiter, Limiter } from './limiter';
import { runHttpCheck } from './run-check';
import { runOnce } from './scheduler';
import { ALWAYS_HEALTHY, newStats, type EngineDeps } from './types';

let testDb: TestDatabase;
let db: Db;
let target: MockTarget;
const silent = pino({ level: 'silent' });

const probe: ProbeDeps = {
  resolver: { resolve4: () => Promise.reject(new Error('no dns')), resolve6: () => Promise.resolve([]) },
  policy: { allowPrivateTargets: true, allowAnyPort: true, blockedHosts: new Set() },
  userAgent: 'WatchdogBot/test',
  maxBodyBytes: MAX_BODY_BYTES,
};

function engine(over: Partial<EngineDeps> = {}): EngineDeps {
  return {
    db,
    keys: parseKeyRing(`t:${Buffer.alloc(32, 1).toString('base64')}`, 't'),
    probe,
    limiter: new Limiter(20),
    hostLimiter: new HostLimiter(2),
    // Tests check one host many times in a row; the rate limit has its own tests.
    hostRate: new HostRateLimiter(1000, { burst: 1000 }),
    redirectRate: new RedirectBudget(1000, { burst: 1000 }),
    logger: silent,
    region: 'test',
    stats: newStats(),
    health: ALWAYS_HEALTHY,
    ...over,
  };
}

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
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${id}, 'A', ${`${id}@test.example`}, true)`.execute(
    db,
  );
  return id;
}

/** A fake website of its own (section 14.3), so tests never share state. */
async function newSite(): Promise<{ url: string; set: (up: boolean) => Promise<void> }> {
  const name = `shop-${randomUUID().slice(0, 8)}`;
  return {
    url: target.url(`/site/${name}`),
    set: async (up) => {
      const res = await fetch(target.url(`/control/site/${name}`), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ up }),
      });
      expect(res.ok).toBe(true);
    },
  };
}

async function insertMonitor(userId: string, url: string, over: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await db
    .insertInto('monitors')
    .values({
      id,
      user_id: userId,
      name: 'Shop homepage',
      type: 'http',
      url,
      target_host: '127.0.0.1',
      config: JSON.stringify({}),
      interval_seconds: 300,
      // Never due on its own: each test decides when a check happens.
      next_check_at: sql<Date>`now() + interval '1 day'`,
      ...over,
    })
    .execute();
  return id;
}

/** Two verified channels and one unverified, all linked to the monitor. */
async function addChannels(userId: string, monitorId: string): Promise<{ verified: string[]; unverified: string }> {
  const make = async (verified: boolean) => {
    const row = await db
      .insertInto('alert_channels')
      .values({
        user_id: userId,
        type: 'email',
        label: verified ? 'Inbox' : 'Not verified yet',
        config_encrypted: 'sealed',
        display: 'a…@test.example',
        verified_at: verified ? sql<Date>`now()` : null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.insertInto('monitor_channels').values({ monitor_id: monitorId, channel_id: row.id }).execute();
    return row.id;
  };
  return { verified: [await make(true), await make(true)], unverified: await make(false) };
}

/** Makes the monitor due now and runs one engine round. */
async function checkNow(deps: EngineDeps, id: string, times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    await db
      .updateTable('monitors')
      .set({ next_check_at: sql`now()` })
      .where('id', '=', id)
      .execute();
    const deferred = deps.stats.deferred;
    expect(await runOnce(deps)).toBe(1);
    expect(deps.stats.deferred).toBe(deferred); // the check really ran
  }
}

const monitorRow = (id: string) => db.selectFrom('monitors').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const incidentsOf = (id: string) =>
  db.selectFrom('incidents').selectAll().where('monitor_id', '=', id).orderBy('started_at').execute();
const checksOf = (id: string) =>
  db.selectFrom('checks').selectAll().where('monitor_id', '=', id).orderBy('checked_at').execute();
const eventsOf = (id: string) =>
  db.selectFrom('alert_events').selectAll().where('monitor_id', '=', id).orderBy('created_at').execute();
const deliveriesOf = (eventId: string) =>
  db.selectFrom('alert_deliveries').selectAll().where('event_id', '=', eventId).execute();

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('alerting', () => {
  it('reproduces the worked example of section 4.4: one incident, one down and one recovered alert per verified channel', async () => {
    const user = await newUser();
    const site = await newSite();
    const id = await insertMonitor(user, site.url);
    const channels = await addChannels(user, id);
    const deps = engine();

    await checkNow(deps, id); // 200 OK
    await site.set(false);
    await checkNow(deps, id, 3); // three failures: DOWN
    expect((await monitorRow(id)).status).toBe('down');
    await checkNow(deps, id); // still down
    await site.set(true);
    await checkNow(deps, id, 2); // two successes: UP

    const checks = await checksOf(id);
    expect(checks.map((c) => c.ok)).toEqual([true, false, false, false, false, true, true]);
    const [incident, ...others] = await incidentsOf(id);
    expect(others).toEqual([]);
    expect(incident).toMatchObject({
      started_at: checks[1]?.checked_at, // the first failure, not the confirmation
      confirmed_at: checks[3]?.checked_at,
      resolved_at: checks[5]?.checked_at, // the first good check of the recovery streak
      cause: 'status',
      in_maintenance: false,
    });
    expect(incident?.snapshot).toMatchObject({ statusCode: 503, reason: 'status' });
    expect((incident?.snapshot as { bodyPreview: string }).bodyPreview).toContain('is down');

    const events = await eventsOf(id);
    expect(events.map((e) => e.kind)).toEqual(['down', 'recovered']);
    for (const event of events) {
      expect(event.incident_id).toBe(incident?.id);
      const deliveries = await deliveriesOf(event.id);
      expect(deliveries.map((d) => d.channel_id).sort()).toEqual([...channels.verified].sort());
      expect(deliveries.every((d) => d.status === 'pending')).toBe(true);
    }
    expect(events[0]?.payload).toMatchObject({
      monitor: { id, name: 'Shop homepage' },
      incident: { id: incident?.id, cause: 'status' },
      check: { ok: false, statusCode: 503 },
    });

    const m = await monitorRow(id);
    expect(m).toMatchObject({ status: 'up', current_incident_id: null, consecutive_successes: 2 });
  });

  it('adds no events for ten more failures while DOWN', async () => {
    const user = await newUser();
    const site = await newSite();
    const id = await insertMonitor(user, site.url);
    await addChannels(user, id);
    const deps = engine();
    await site.set(false);
    await checkNow(deps, id, 13);
    expect((await eventsOf(id)).map((e) => e.kind)).toEqual(['down']);
    expect(await incidentsOf(id)).toHaveLength(1);
    expect((await monitorRow(id)).consecutive_failures).toBe(13);
  });

  it('refuses a second open incident for the same monitor, inserted directly with SQL', async () => {
    const user = await newUser();
    const site = await newSite();
    const id = await insertMonitor(user, site.url);
    await site.set(false);
    await checkNow(engine(), id, 3);
    await expect(
      db
        .insertInto('incidents')
        .values({ monitor_id: id, user_id: user, started_at: new Date(), confirmed_at: new Date(), cause: 'status' })
        .execute(),
    ).rejects.toThrow(/incidents_one_open_per_monitor_uq/);
  });

  it('refuses a second "down" event for an incident, and a second delivery to the same channel', async () => {
    const user = await newUser();
    const site = await newSite();
    const id = await insertMonitor(user, site.url);
    const channels = await addChannels(user, id);
    await site.set(false);
    await checkNow(engine(), id, 3);
    const [incident] = await incidentsOf(id);
    const [down] = await eventsOf(id);
    if (!incident || !down) throw new Error('expected an incident and its down event');
    await expect(
      enqueueAlert(db, {
        kind: 'down',
        userId: user,
        monitorId: id,
        incidentId: incident.id,
        payload: { monitor: { id, name: 'Shop homepage', url: null } },
      }),
    ).rejects.toThrow(/alert_events_once_per_incident_uq/);
    await expect(
      db
        .insertInto('alert_deliveries')
        .values({ event_id: down.id, channel_id: channels.verified[0] as string })
        .execute(),
    ).rejects.toThrow(/alert_deliveries_event_id_channel_id_key/);
  });

  it('opens nothing when a stale claim reaches the threshold', async () => {
    const user = await newUser();
    const site = await newSite();
    const id = await insertMonitor(user, site.url, {
      status: 'up',
      consecutive_failures: 2,
      first_failure_at: new Date(Date.now() - 60_000),
      next_check_at: new Date(Date.now() - 1000),
    });
    await site.set(false);
    const deps = engine();
    const [claim] = (await claimDueMonitors(db, 50)).filter((c) => c.id === id);
    if (!claim) throw new Error('not claimed');
    const outcome = await runHttpCheck(deps, claim);
    if ('hostBusy' in outcome || 'redirectDeferMs' in outcome) throw new Error('check unexpectedly deferred');
    // The user edits the monitor while the check is in flight: a new claim_id makes this result stale.
    await db.updateTable('monitors').set({ claim_id: randomUUID() }).where('id', '=', id).execute();

    expect(await applyResult(deps, claim, outcome)).toBe(false);
    expect(await incidentsOf(id)).toEqual([]);
    expect(await eventsOf(id)).toEqual([]);
    expect(await checksOf(id)).toEqual([]);
    expect((await monitorRow(id)).status).toBe('up');
  });

  it('in maintenance, records the incident with no alerts, and its recovery sends nothing', async () => {
    const user = await newUser();
    const site = await newSite();
    const id = await insertMonitor(user, site.url);
    await addChannels(user, id);
    const deps = engine({ isInMaintenance: async () => true });
    await site.set(false);
    await checkNow(deps, id, 3);
    const [incident] = await incidentsOf(id);
    expect(incident).toMatchObject({ in_maintenance: true, resolved_at: null });
    await site.set(true);
    await checkNow(deps, id, 2);
    expect((await incidentsOf(id))[0]?.resolved_at).not.toBeNull();
    expect(await eventsOf(id)).toEqual([]); // no "recovered" for a "down" nobody was told about
  });

  it('with the health gate unhealthy, timeouts do not change the counters, but a 500 does', async () => {
    const user = await newUser();
    const id = await insertMonitor(user, target.url('/slow/3000'), { timeout_ms: 1000 });
    const deps = engine({ health: { isHealthy: () => false, stop: () => {} } });
    await checkNow(deps, id, 2);
    expect((await checksOf(id)).map((c) => c.failure_reason)).toEqual(['timeout', 'timeout']);
    expect(await monitorRow(id)).toMatchObject({ status: 'pending', consecutive_failures: 0 });

    await db
      .updateTable('monitors')
      .set({ url: target.url('/status/500') })
      .where('id', '=', id)
      .execute();
    await checkNow(deps, id);
    expect(await monitorRow(id)).toMatchObject({ consecutive_failures: 1 });
  });

  it('rolls back everything when opening the incident fails: no check row, no alert, no notification', async () => {
    const user = await newUser();
    const site = await newSite();
    const id = await insertMonitor(user, site.url);
    await addChannels(user, id);
    const deps = engine();
    await site.set(false);
    await checkNow(deps, id, 2);
    // A conflicting open incident (a logic bug elsewhere): the third failure's transaction must fail whole.
    await db
      .insertInto('incidents')
      .values({ monitor_id: id, user_id: user, started_at: new Date(), confirmed_at: new Date(), cause: 'status' })
      .execute();
    const heard: string[] = [];
    let ready = false;
    const listener = listen(
      testDb.url,
      ['monitor_events', 'alerts'],
      (channel, payload) => {
        if (payload === 'ping') ready = true;
        else heard.push(channel);
      },
      silent,
    );
    await until(async () => {
      await sql`SELECT pg_notify('alerts', 'ping')`.execute(db);
      return ready;
    });

    await checkNow(deps, id);
    await sql`SELECT pg_notify('monitor_events', 'sentinel')`.execute(db);
    await until(() => heard.length > 0);
    await listener.stop();

    expect(heard).toEqual(['monitor_events']); // only the sentinel
    expect(await checksOf(id)).toHaveLength(2);
    expect(await eventsOf(id)).toEqual([]);
    expect(await monitorRow(id)).toMatchObject({ status: 'pending', consecutive_failures: 2 });
  });

  it('sends exactly one monitor_events message per status change, and wakes the notifier per alert', async () => {
    const user = await newUser();
    const site = await newSite();
    const id = await insertMonitor(user, site.url);
    await addChannels(user, id);
    const deps = engine();
    const events: { status: string; incidentId: string | null }[] = [];
    let alerts = 0;
    let ready = false;
    let sentinel = false;
    const listener = listen(
      testDb.url,
      ['monitor_events', 'alerts'],
      (channel, payload) => {
        if (channel === 'alerts') alerts++;
        else if (payload === 'sentinel') sentinel = true;
        else if (payload === 'ready') ready = true;
        else {
          const e = JSON.parse(payload) as { monitorId: string; status: string; incidentId: string | null };
          if (e.monitorId === id) events.push({ status: e.status, incidentId: e.incidentId });
        }
      },
      silent,
    );
    await until(async () => {
      await sql`SELECT pg_notify('monitor_events', 'ready')`.execute(db);
      return ready;
    });

    await checkNow(deps, id); // pending → up
    await site.set(false);
    await checkNow(deps, id, 4); // up → down, then still down
    await site.set(true);
    await checkNow(deps, id, 3); // down → up, then still up
    // Notifications arrive in commit order: once the sentinel is heard, every earlier one has been.
    await sql`SELECT pg_notify('monitor_events', 'sentinel')`.execute(db);
    await until(() => sentinel);
    await listener.stop();

    const [incident] = await incidentsOf(id);
    expect(events).toEqual([
      { status: 'up', incidentId: null },
      { status: 'down', incidentId: incident?.id },
      { status: 'up', incidentId: null },
    ]);
    expect(alerts).toBe(2); // down and recovered
  });
});
