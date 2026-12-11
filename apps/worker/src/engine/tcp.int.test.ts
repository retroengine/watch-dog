import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { parseKeyRing } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import { MAX_BODY_BYTES, type ProbeDeps } from '@watchdog/probe';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { HostRateLimiter } from './host-rate';
import { HostLimiter, Limiter } from './limiter';
import { RedirectBudget } from './redirect-budget';
import { runOnce } from './scheduler';
import { ALWAYS_HEALTHY, newStats, type EngineDeps } from './types';

let testDb: TestDatabase;
let db: Db;
let target: MockTarget;

const probeDeps = (allowPrivateTargets: boolean): ProbeDeps => ({
  resolver: { resolve4: () => Promise.reject(new Error('no dns')), resolve6: () => Promise.resolve([]) },
  policy: { allowPrivateTargets, allowAnyPort: true, blockedHosts: new Set() },
  userAgent: 'WatchdogBot/test',
  maxBodyBytes: MAX_BODY_BYTES,
});

function engine(probe: ProbeDeps): EngineDeps {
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
  target = await startMockTarget({ httpsPorts: false });
});
afterAll(async () => {
  await target.close();
  await db.destroy();
  await testDb.drop();
});

/** A port nothing listens on: bound, then released. */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** A due TCP monitor (thresholds of 1, so one check decides) on 127.0.0.1. */
async function dueTcpMonitor(port: number): Promise<string> {
  const userId = randomUUID();
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${userId}, 'T', ${`${userId}@test.example`}, true)`.execute(
    db,
  );
  const id = randomUUID();
  await db
    .insertInto('monitors')
    .values({
      id,
      user_id: userId,
      name: 'Database port',
      type: 'tcp',
      target_host: '127.0.0.1',
      config: JSON.stringify({ port }),
      interval_seconds: 60,
      failure_threshold: 1,
      recovery_threshold: 1,
      next_check_at: sql<Date>`now() - interval '1 second'`,
    })
    .execute();
  return id;
}

const checkOf = (id: string) =>
  db.selectFrom('checks').selectAll().where('monitor_id', '=', id).executeTakeFirstOrThrow();
const statusOf = async (id: string) =>
  (await db.selectFrom('monitors').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status;

describe('TCP checks', () => {
  it('marks an open port up, with a connect time and the address it reached', async () => {
    const id = await dueTcpMonitor(target.httpPort);
    expect(await runOnce(engine(probeDeps(true)))).toBe(1);
    const check = await checkOf(id);
    expect(check).toMatchObject({ ok: true, failure_reason: null, status_code: null, resolved_ip: '127.0.0.1' });
    expect(check.connect_ms).toBeGreaterThanOrEqual(0);
    expect(check.total_ms).toBeGreaterThanOrEqual(check.connect_ms ?? 0);
    expect(await statusOf(id)).toBe('up');
  });

  it('marks a closed port down with the reason "refused"', async () => {
    const id = await dueTcpMonitor(await closedPort());
    expect(await runOnce(engine(probeDeps(true)))).toBe(1);
    expect(await checkOf(id)).toMatchObject({ ok: false, failure_reason: 'refused' });
    expect(await statusOf(id)).toBe('down');
  });

  it('never connects to a private address when private targets are not allowed', async () => {
    const id = await dueTcpMonitor(target.httpPort);
    const before = target.connectionCount();
    expect(await runOnce(engine(probeDeps(false)))).toBe(1);
    expect(await checkOf(id)).toMatchObject({ ok: false, failure_reason: 'blocked_target' });
    expect(target.connectionCount()).toBe(before);
  });
});
