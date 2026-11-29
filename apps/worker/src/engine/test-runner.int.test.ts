import { randomUUID } from 'node:crypto';
import { getTestRun, parseKeyRing, queueTestRun, SAFE_TARGET_POLICY, type TargetPolicy } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import { MAX_BODY_BYTES, type ProbeDeps, type Resolver } from '@watchdog/probe';
import { CreateMonitor, type TestRunRequestInput } from '@watchdog/shared';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTestRunner } from './test-runner';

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

async function newUser(): Promise<string> {
  const id = randomUUID();
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${id}, 'W', ${`${id}@test.example`}, true)`.execute(
    db,
  );
  return id;
}

function request(url: string, extra: Partial<TestRunRequestInput['monitor']> = {}): TestRunRequestInput {
  return { kind: 'monitor', monitor: CreateMonitor.parse({ name: 't', type: 'http', url, ...extra }) };
}

describe('test runner', () => {
  it('takes a queued run to done with timings, sending the decrypted secret header', async () => {
    const userId = await newUser();
    const { id } = await queueTestRun({ db, keys, targetPolicy: relaxed }, userId, {
      ...request(target.url('/headers')),
      monitor: CreateMonitor.parse({
        name: 't',
        type: 'http',
        url: target.url('/headers'),
        secretHeaders: [{ name: 'X-Api-Key', value: 'runner-secret-555' }],
      }),
    });
    expect((await getTestRun(db, userId, id)).status).toBe('queued');

    const runner = createTestRunner({ db, keys, probe: probeDeps(relaxed), logger });
    expect(await runner.runOnce()).toBe(1);

    const run = await getTestRun(db, userId, id);
    expect(run.status).toBe('done');
    expect(run.finishedAt).not.toBeNull();
    if (!run.result?.ok) throw new Error(`expected ok, got ${JSON.stringify(run.result)}`);
    expect(run.result.statusCode).toBe(200);
    expect(run.result.timings.totalMs).toBeGreaterThan(0);
    expect(run.result.timings.connectMs).toBeGreaterThan(0);
    expect(JSON.parse(run.result.bodyPreview ?? '{}').headers['x-api-key']).toBe('runner-secret-555');
    expect(await runner.runOnce()).toBe(0);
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

    await createTestRunner({ db, keys, probe: probeDeps(SAFE_TARGET_POLICY, resolver), logger }).runOnce();

    const run = await getTestRun(db, userId, id);
    expect(run.status).toBe('done');
    expect(run.result).toMatchObject({ ok: false, reason: 'blocked_target' });
    expect(target.connectionCount() - before).toBe(0);
  });

  it('applies the monitor rules and lists the assertions', async () => {
    const userId = await newUser();
    const { id } = await queueTestRun({ db, keys, targetPolicy: relaxed }, userId, {
      kind: 'monitor',
      monitor: CreateMonitor.parse({
        name: 't',
        type: 'http',
        url: target.url('/json/degraded'),
        config: { jsonAssertions: [{ path: 'status', op: 'eq', value: 'ok' }] },
      }),
    });
    await createTestRunner({ db, keys, probe: probeDeps(relaxed), logger }).runOnce();
    const run = await getTestRun(db, userId, id);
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
    await createTestRunner({ db, keys, probe: probeDeps(relaxed), logger }).runOnce();
    const run = await getTestRun(db, userId, id);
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

    await createTestRunner({ db, keys, probe: probeDeps(relaxed), logger }).sweep();

    expect((await getTestRun(db, userId, stuck)).status).toBe('error');
    await expect(getTestRun(db, userId, old)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('wakes on NOTIFY without waiting for its poll', async () => {
    const userId = await newUser();
    const runner = createTestRunner({ db, keys, probe: probeDeps(relaxed), logger });
    const started = runner.start(testDb.url, { pollMs: 60_000, sweepMs: 60_000 });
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

  it('marks a run whose secrets cannot be opened as error and keeps going', async () => {
    const userId = await newUser();
    const otherKeys = parseKeyRing(`t:${Buffer.alloc(32, 9).toString('base64')}`, 't');
    const bad = await queueTestRun({ db, keys: otherKeys, targetPolicy: relaxed }, userId, {
      ...request(target.url('/ok')),
      monitor: CreateMonitor.parse({
        name: 't',
        type: 'http',
        url: target.url('/ok'),
        secretHeaders: [{ name: 'X-Api-Key', value: 'sealed-with-another-key' }],
      }),
    });
    const good = await queueTestRun({ db, keys, targetPolicy: relaxed }, userId, request(target.url('/ok')));

    await createTestRunner({ db, keys, probe: probeDeps(relaxed), logger }).runOnce();

    expect((await getTestRun(db, userId, bad.id)).status).toBe('error');
    expect((await getTestRun(db, userId, good.id)).status).toBe('done');
  });
});
