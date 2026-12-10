import { randomUUID } from 'node:crypto';
import { getTestRun, parseKeyRing, queueTestRun, SAFE_TARGET_POLICY, type TargetPolicy } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import { MAX_BODY_BYTES, type ProbeDeps, type Resolver } from '@watchdog/probe';
import { CreateHttpMonitor, type MonitorTestRunInput } from '@watchdog/shared';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { HostRateLimiter } from './host-rate';
import { createTestRunner } from './test-runner';
import type { BlockedHostList } from './types';

let testDb: TestDatabase;
let db: Db;
let target: MockTarget;
const keys = parseKeyRing(`t:${Buffer.alloc(32, 3).toString('base64')}`, 't');
const logger = pino({ level: 'silent' });

const relaxed: TargetPolicy = { allowPrivateTargets: true, allowAnyPort: true, blockedHosts: new Set() };
const noDns: Resolver = {
  resolve4: () => Promise.reject(new Error('no dns in this test')),
  resolve6: () => Promise.resolve([]),
};
const probeDeps = (policy: TargetPolicy, resolver: Resolver = noDns): ProbeDeps => ({
  resolver,
  policy,
  userAgent: 'WatchdogBot/test',
  maxBodyBytes: MAX_BODY_BYTES,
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

const runner = (
  probe: ProbeDeps,
  over: { hostRate?: HostRateLimiter; concurrency?: number; blockedHosts?: BlockedHostList } = {},
) =>
  createTestRunner({
    db,
    keys,
    probe,
    logger,
    hostRate: over.hostRate ?? new HostRateLimiter(1000),
    concurrency: over.concurrency,
    blockedHosts: over.blockedHosts,
  });

/** A monitor test run's DTO, narrowed so its result has the probe's fields. */
async function monitorRun(userId: string, id: string) {
  const run = await getTestRun(db, userId, id);
  if (run.kind !== 'monitor') throw new Error(`expected a monitor test run, got ${run.kind}`);
  return run;
}

async function newUser(): Promise<string> {
  const id = randomUUID();
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${id}, 'W', ${`${id}@test.example`}, true)`.execute(
    db,
  );
  return id;
}

function request(url: string, extra: Partial<MonitorTestRunInput['monitor']> = {}): MonitorTestRunInput {
  return { kind: 'monitor', monitor: CreateHttpMonitor.parse({ name: 't', type: 'http', url, ...extra }) };
}

describe('test runner', () => {
  it('takes a queued run to done with timings, sending the decrypted secret header', async () => {
    const userId = await newUser();
    const { id } = await queueTestRun({ db, keys, targetPolicy: relaxed }, userId, {
      ...request(target.url('/headers')),
      monitor: CreateHttpMonitor.parse({
        name: 't',
        type: 'http',
        url: target.url('/headers'),
        secretHeaders: [{ name: 'X-Api-Key', value: 'runner-secret-555' }],
      }),
    });
    expect((await getTestRun(db, userId, id)).status).toBe('queued');

    const r = runner(probeDeps(relaxed));
    expect(await r.runOnce()).toBe(1);

    const run = await monitorRun(userId, id);
    expect(run.status).toBe('done');
    expect(run.finishedAt).not.toBeNull();
    if (!run.result?.ok) throw new Error(`expected ok, got ${JSON.stringify(run.result)}`);
    expect(run.result.statusCode).toBe(200);
    expect(run.result.timings.totalMs).toBeGreaterThan(0);
    expect(run.result.timings.connectMs).toBeGreaterThan(0);
    // The target echoed the header: it was sent, but the stored and returned result shows it masked.
    expect(JSON.parse(run.result.bodyPreview ?? '{}').headers['x-api-key']).toBe('••••');
    const raw = await sql<{ row: string }>`SELECT t::text AS row FROM test_runs t WHERE id = ${id}`.execute(db);
    expect(raw.rows[0]!.row).not.toContain('runner-secret-555');
    // A finished run no longer keeps even the sealed secret.
    const row = await db.selectFrom('test_runs').select('input').where('id', '=', id).executeTakeFirstOrThrow();
    expect(row.input).not.toHaveProperty('secretHeaders');
    expect(await r.runOnce()).toBe(0);
  });

  it('finishes with blocked_target under the production policy when a name resolves to a private address', async () => {
    const userId = await newUser();
    // The API accepts the name: it never resolves DNS. The worker resolves it, sees 127.0.0.1, refuses.
    const { id } = await queueTestRun(
      { db, keys, targetPolicy: SAFE_TARGET_POLICY },
      userId,
      request('http://internal.test/ok'),
    );
    const resolver: Resolver = { resolve4: async () => ['127.0.0.1'], resolve6: async () => [] };
    const before = target.connectionCount();

    await runner(probeDeps(SAFE_TARGET_POLICY, resolver)).runOnce();

    const run = await monitorRun(userId, id);
    expect(run.status).toBe('done');
    expect(run.result).toMatchObject({ ok: false, reason: 'blocked_target' });
    expect(target.connectionCount() - before).toBe(0);
  });

  it('applies the monitor rules and lists the assertions', async () => {
    const userId = await newUser();
    const { id } = await queueTestRun({ db, keys, targetPolicy: relaxed }, userId, {
      kind: 'monitor',
      monitor: CreateHttpMonitor.parse({
        name: 't',
        type: 'http',
        url: target.url('/json/degraded'),
        config: { jsonAssertions: [{ path: 'status', op: 'eq', value: 'ok' }] },
      }),
    });
    await runner(probeDeps(relaxed)).runOnce();
    const run = await monitorRun(userId, id);
    expect(run.result).toMatchObject({
      ok: false,
      reason: 'json',
      message: 'status was "degraded", expected "ok".',
      statusCode: 200,
      assertions: [
        { name: 'status', ok: true },
        { name: 'json:status', ok: false },
      ],
    });
  });

  it('caps the body preview at 2 KB', async () => {
    const userId = await newUser();
    const { id } = await queueTestRun({ db, keys, targetPolicy: relaxed }, userId, request(target.url('/big/1')));
    await runner(probeDeps(relaxed)).runOnce();
    const run = await monitorRun(userId, id);
    if (!run.result?.ok) throw new Error('expected ok');
    expect(Buffer.byteLength(run.result.bodyPreview ?? '')).toBe(2048);
    expect(run.result.truncated).toBe(true);
  });

  it('sweeps runs stuck in running into error and deletes runs older than a day', async () => {
    const userId = await newUser();
    const stuck = randomUUID();
    const old = randomUUID();
    await sql`INSERT INTO test_runs (id, user_id, kind, input, status, started_at)
              VALUES (${stuck}, ${userId}, 'monitor', '{}', 'running', now() - interval '3 minutes')`.execute(db);
    await sql`INSERT INTO test_runs (id, user_id, kind, input, status, created_at)
              VALUES (${old}, ${userId}, 'monitor', '{}', 'done', now() - interval '25 hours')`.execute(db);

    await runner(probeDeps(relaxed)).sweep();

    expect((await getTestRun(db, userId, stuck)).status).toBe('error');
    await expect(getTestRun(db, userId, old)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('wakes on NOTIFY without waiting for its poll', async () => {
    const userId = await newUser();
    const started = runner(probeDeps(relaxed)).start(testDb.url, { pollMs: 60_000, sweepMs: 60_000 });
    try {
      // Queue only once the listener is connected, so the NOTIFY (not the 60 s poll) is what wakes it.
      await started.ready;
      const { id } = await queueTestRun({ db, keys, targetPolicy: relaxed }, userId, request(target.url('/ok')));
      const deadline = performance.now() + 5000;
      while ((await getTestRun(db, userId, id)).status !== 'done') {
        if (performance.now() > deadline) throw new Error('run was not processed');
        await new Promise((r) => setTimeout(r, 20));
      }
    } finally {
      await started.stop();
    }
  });

  it('never claims channel test runs, which belong to the notifier', async () => {
    const userId = await newUser();
    const id = randomUUID();
    await sql`INSERT INTO test_runs (id, user_id, kind, input) VALUES (${id}, ${userId}, 'channel', '{}')`.execute(db);
    await runner(probeDeps(relaxed)).runOnce();
    expect((await getTestRun(db, userId, id)).status).toBe('queued');
    await db.deleteFrom('test_runs').where('id', '=', id).execute();
  });

  it('expires runs that waited more than two minutes in the queue', async () => {
    const userId = await newUser();
    const id = randomUUID();
    await sql`INSERT INTO test_runs (id, user_id, kind, input, created_at)
              VALUES (${id}, ${userId}, 'monitor', '{}', now() - interval '3 minutes')`.execute(db);
    await runner(probeDeps(relaxed)).sweep();
    const run = await monitorRun(userId, id);
    expect(run.status).toBe('error');
    expect(run.result?.message).toContain('waited too long');
  });

  it("doesn't let a slow run hold up another user's run", async () => {
    const slowUser = await newUser();
    const fastUser = await newUser();
    const r = runner(probeDeps(relaxed), { concurrency: 2 });
    const started = r.start(testDb.url, { pollMs: 60_000, sweepMs: 60_000 });
    try {
      await started.ready;
      const slow = await queueTestRun(
        { db, keys, targetPolicy: relaxed },
        slowUser,
        request(target.url('/hang'), { timeoutMs: 5000 }),
      );
      const fast = await queueTestRun({ db, keys, targetPolicy: relaxed }, fastUser, request(target.url('/ok')));
      const deadline = performance.now() + 3000;
      while ((await getTestRun(db, fastUser, fast.id)).status !== 'done') {
        if (performance.now() > deadline) throw new Error('fast run was held up');
        await new Promise((res) => setTimeout(res, 20));
      }
      expect((await getTestRun(db, slowUser, slow.id)).status).toBe('running');
    } finally {
      await started.stop();
    }
  });

  it('ends a run with a clear message when the host has used up its rate', async () => {
    const userId = await newUser();
    const hostRate = new HostRateLimiter(1, { burst: 1 });
    const a = await queueTestRun({ db, keys, targetPolicy: relaxed }, userId, request(target.url('/ok')));
    const b = await queueTestRun({ db, keys, targetPolicy: relaxed }, userId, request(target.url('/ok')));
    await runner(probeDeps(relaxed), { hostRate }).runOnce();
    const statuses = [(await getTestRun(db, userId, a.id)).status, (await getTestRun(db, userId, b.id)).status].sort();
    expect(statuses).toEqual(['done', 'error']);
  });

  describe('redirects to another host (M11 abuse protection)', () => {
    const victimResolver: Resolver = {
      resolve4: (name) =>
        name === 'victim.test' ? Promise.resolve(['127.0.0.1']) : Promise.reject(new Error('no dns')),
      resolve6: () => Promise.resolve([]),
    };
    const redirectToVictim = () =>
      request(target.url(`/redirect-to?url=${encodeURIComponent(`http://victim.test:${target.httpPort}/ok`)}`));

    it("charges the redirect target's test-run budget, and refuses the hop without a request when it is used up", async () => {
      const userId = await newUser();
      const hostRate = new HostRateLimiter(1, { burst: 1 }); // no refill within the test
      expect(hostRate.tryTake('victim.test').ok).toBe(true); // other accounts' test runs used it up
      const { id } = await queueTestRun({ db, keys, targetPolicy: relaxed }, userId, redirectToVictim());
      const mid = target.requests().length;
      await runner(probeDeps(relaxed, victimResolver), { hostRate }).runOnce();
      const run = await monitorRun(userId, id);
      expect(run.status).toBe('done');
      expect(run.result).toMatchObject({ ok: false, reason: 'redirect_not_followed' });
      expect(run.result?.message).toContain('victim.test was not followed');
      expect(target.requests().slice(mid)).toEqual(['GET /redirect-to']); // never GET /ok on the victim
    });

    it('refuses a redirect to an admin-blocked host', async () => {
      const userId = await newUser();
      const { id } = await queueTestRun({ db, keys, targetPolicy: relaxed }, userId, redirectToVictim());
      await runner(probeDeps(relaxed, victimResolver), {
        blockedHosts: { isBlocked: (host) => host === 'victim.test' },
      }).runOnce();
      expect((await monitorRun(userId, id)).result).toMatchObject({
        ok: false,
        reason: 'blocked_target',
        message: "The redirect to victim.test was not followed: that site can't be monitored on Watchdog.",
      });
    });
  });

  it('masks a secret that crosses the 2 KB preview cut', async () => {
    const userId = await newUser();
    const secret = 'edge-secret-0123456789abcdef';
    const { id } = await queueTestRun({ db, keys, targetPolicy: relaxed }, userId, {
      kind: 'monitor',
      monitor: CreateHttpMonitor.parse({
        name: 't',
        type: 'http',
        url: target.url('/echo-header?name=x-api-key&pad=2030'),
        secretHeaders: [{ name: 'X-Api-Key', value: secret }],
      }),
    });
    await runner(probeDeps(relaxed)).runOnce();
    const run = await monitorRun(userId, id);
    expect(run.result?.bodyPreview).not.toContain(secret.slice(0, 12));
    expect(run.result?.bodyPreview?.endsWith('•') || run.result?.bodyPreview?.includes('••••')).toBe(true);
  });

  it('uses the same rate bucket for "site.test." as for "site.test"', async () => {
    const userId = await newUser();
    const resolver: Resolver = { resolve4: async () => ['127.0.0.1'], resolve6: async () => [] };
    const hostRate = new HostRateLimiter(1, { burst: 1 });
    const a = await queueTestRun(
      { db, keys, targetPolicy: relaxed },
      userId,
      request(`http://site.test:${target.httpPort}/ok`),
    );
    const b = await queueTestRun(
      { db, keys, targetPolicy: relaxed },
      userId,
      request(`http://site.test.:${target.httpPort}/ok`),
    );
    await runner(probeDeps(relaxed, resolver), { hostRate }).runOnce();
    const statuses = [(await getTestRun(db, userId, a.id)).status, (await getTestRun(db, userId, b.id)).status].sort();
    expect(statuses).toEqual(['done', 'error']);
  });

  it('marks a run whose secrets cannot be opened as error and keeps going', async () => {
    const userId = await newUser();
    const otherKeys = parseKeyRing(`t:${Buffer.alloc(32, 9).toString('base64')}`, 't');
    const bad = await queueTestRun({ db, keys: otherKeys, targetPolicy: relaxed }, userId, {
      ...request(target.url('/ok')),
      monitor: CreateHttpMonitor.parse({
        name: 't',
        type: 'http',
        url: target.url('/ok'),
        secretHeaders: [{ name: 'X-Api-Key', value: 'sealed-with-another-key' }],
      }),
    });
    const good = await queueTestRun({ db, keys, targetPolicy: relaxed }, userId, request(target.url('/ok')));

    await runner(probeDeps(relaxed)).runOnce();

    expect((await getTestRun(db, userId, bad.id)).status).toBe('error');
    expect((await getTestRun(db, userId, good.id)).status).toBe('done');
  });
});
