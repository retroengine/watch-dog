import { randomBytes, randomUUID } from 'node:crypto';
import { parseKeyRing, recordHeartbeatPing } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { MAX_BODY_BYTES, type ProbeDeps } from '@watchdog/probe';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { applyResult } from './apply-result';
import { claimDueMonitors } from './claim';
import { HostRateLimiter } from './host-rate';
import { HostLimiter, Limiter } from './limiter';
import { RedirectBudget } from './redirect-budget';
import { heartbeatMissed } from './run-check';
import { runOnce } from './scheduler';
import { ALWAYS_HEALTHY, newStats, type EngineDeps } from './types';

let testDb: TestDatabase;
let db: Db;
const lookups: string[] = [];

// Any DNS lookup would be a network call: a heartbeat miss must make none.
const probe: ProbeDeps = {
  resolver: {
    resolve4: (host) => (lookups.push(host), Promise.reject(new Error('no dns'))),
    resolve6: (host) => (lookups.push(host), Promise.reject(new Error('no dns'))),
  },
  policy: { allowPrivateTargets: true, allowAnyPort: true, blockedHosts: new Set() },
  userAgent: 'WatchdogBot/test',
  maxBodyBytes: MAX_BODY_BYTES,
};

function engine(): EngineDeps {
  return {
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
  };
}

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
});
afterAll(async () => {
  await db.destroy();
  await testDb.drop();
});

/** A heartbeat (hourly, 5 minutes' grace, thresholds of 1) whose deadline has just passed, with a verified channel. */
async function overdueHeartbeat(): Promise<{ id: string; token: string; channelId: string }> {
  const userId = randomUUID();
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${userId}, 'H', ${`${userId}@test.example`}, true)`.execute(
    db,
  );
  const id = randomUUID();
  const token = randomBytes(32).toString('base64url');
  await db
    .insertInto('monitors')
    .values({
      id,
      user_id: userId,
      name: 'Nightly backup',
      type: 'heartbeat',
      config: JSON.stringify({}),
      interval_seconds: 3600,
      heartbeat_token: token,
      heartbeat_period_seconds: 3600,
      heartbeat_grace_seconds: 300,
      failure_threshold: 1,
      recovery_threshold: 1,
      status: 'up',
      next_check_at: sql<Date>`now() - interval '1 second'`,
    })
    .execute();
  const channel = await db
    .insertInto('alert_channels')
    .values({
      user_id: userId,
      type: 'email',
      label: 'Inbox',
      config_encrypted: 'sealed',
      display: 'o…@test.example',
      verified_at: sql<Date>`now()`,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db.insertInto('monitor_channels').values({ monitor_id: id, channel_id: channel.id }).execute();
  return { id, token, channelId: channel.id };
}

const monitorRow = (id: string) => db.selectFrom('monitors').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const eventKinds = async (id: string) =>
  (await db.selectFrom('alert_events').select('kind').where('monitor_id', '=', id).orderBy('created_at').execute()).map(
    (e) => e.kind,
  );

describe('heartbeat deadlines in the engine', () => {
  it('records a missed deadline without any network request, opens an incident and alerts', async () => {
    const { id, channelId } = await overdueHeartbeat();
    const before = lookups.length;
    expect(await runOnce(engine())).toBe(1);
    expect(lookups.length).toBe(before);

    const m = await monitorRow(id);
    expect(m.status).toBe('down');
    const check = await db.selectFrom('checks').selectAll().where('monitor_id', '=', id).executeTakeFirstOrThrow();
    expect(check).toMatchObject({ ok: false, failure_reason: 'heartbeat_missed', total_ms: null, status_code: null });
    const incident = await db
      .selectFrom('incidents')
      .selectAll()
      .where('monitor_id', '=', id)
      .executeTakeFirstOrThrow();
    expect(incident.cause).toBe('heartbeat_missed');
    expect(await eventKinds(id)).toEqual(['down']);
    const event = await db
      .selectFrom('alert_events')
      .selectAll()
      .where('monitor_id', '=', id)
      .executeTakeFirstOrThrow();
    expect(event.payload).toMatchObject({ monitor: { id, name: 'Nightly backup', url: null } });
    const deliveries = await db
      .selectFrom('alert_deliveries')
      .select('channel_id')
      .where('event_id', '=', event.id)
      .execute();
    expect(deliveries).toEqual([{ channel_id: channelId }]);
  });

  it('moves the next deadline a full period on after a miss, so a stopped job is not re-checked every second', async () => {
    const { id } = await overdueHeartbeat();
    await runOnce(engine());
    const m = await monitorRow(id);
    expect(m.next_check_at.getTime()).toBeGreaterThan(Date.now() + 3600_000);
    expect(m.claim_id).toBeNull();
  });

  it('resolves the incident on the next ping, with a recovered alert', async () => {
    const { id, token } = await overdueHeartbeat();
    await runOnce(engine());
    expect(await recordHeartbeatPing(db, { token, kind: 'success', body: null, sourceIp: '203.0.113.9' })).toBe(true);

    const m = await monitorRow(id);
    expect(m).toMatchObject({ status: 'up', current_incident_id: null });
    const incident = await db
      .selectFrom('incidents')
      .selectAll()
      .where('monitor_id', '=', id)
      .executeTakeFirstOrThrow();
    expect(incident.resolved_at).not.toBeNull();
    expect(await eventKinds(id)).toEqual(['down', 'recovered']);
  });

  it('discards a miss the engine was recording when a ping arrived first', async () => {
    const { id, token } = await overdueHeartbeat();
    const deps = engine();
    const [claimed] = await claimDueMonitors(db, 10);
    expect(claimed?.id).toBe(id);
    // The job pings while the engine holds its claim.
    expect(await recordHeartbeatPing(db, { token, kind: 'success', body: null, sourceIp: null })).toBe(true);
    expect(await applyResult(deps, claimed!, heartbeatMissed())).toBe(false);

    const m = await monitorRow(id);
    expect(m.status).toBe('up');
    expect(await db.selectFrom('incidents').select('id').where('monitor_id', '=', id).execute()).toEqual([]);
    expect(deps.stats.staleResults).toBe(1);
  });
});
