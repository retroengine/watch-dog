import { randomUUID } from 'node:crypto';
import { parseKeyRing, resetMonitorState, sealHeader } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import { MAX_BODY_BYTES, type ProbeDeps } from '@watchdog/probe';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ensurePartitions } from '../jobs/partitions';
import { runExclusive } from '../jobs/cron';
import { applyResult } from './apply-result';
import { claimDueMonitors } from './claim';
import { HostRateLimiter } from './host-rate';
import { RedirectBudget } from './redirect-budget';
import { HostLimiter, Limiter } from './limiter';
import { runHttpCheck } from './run-check';
import { runOnce, runScheduler } from './scheduler';
import { ALWAYS_HEALTHY, newStats, type EngineDeps } from './types';

let testDb: TestDatabase;
let db: Db;
let db2: Db;
let target: MockTarget;
let userId: string;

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
    hostRate: new HostRateLimiter(1000),
    redirectRate: new RedirectBudget(1000),
    logger: pino({ level: 'silent' }),
    region: 'test',
    stats: newStats(),
    health: ALWAYS_HEALTHY,
    ...over,
  };
}

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
  db2 = createDb(testDb.url).db;
  target = await startMockTarget({ httpsPorts: false });
  userId = randomUUID();
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${userId}, 'E', ${`${userId}@test.example`}, true)`.execute(
    db,
  );
});
afterAll(async () => {
  await target.close();
  await db.destroy();
  await db2.destroy();
  await testDb.drop();
});
// Each test owns the monitors it creates; start from none so batches don't mix.
beforeEach(async () => {
  await db.deleteFrom('monitors').execute();
});

async function insertMonitor(over: Record<string, unknown> = {}): Promise<{ id: string; dueAt: Date }> {
  const id = randomUUID();
  const dueAt = new Date(Date.now() - 1000);
  await db
    .insertInto('monitors')
    .values({
      id,
      user_id: userId,
      name: 'engine',
      type: 'http',
      url: target.url('/ok'),
      target_host: '127.0.0.1',
      config: JSON.stringify({}),
      interval_seconds: 300,
      next_check_at: dueAt,
      ...over,
    })
    .execute();
  return { id, dueAt };
}

/** runHttpCheck for tests where the host is never busy. */
async function check(deps: EngineDeps, m: Parameters<typeof runHttpCheck>[1]) {
  const outcome = await runHttpCheck(deps, m);
  if ('hostBusy' in outcome || 'redirectDeferMs' in outcome) throw new Error('check unexpectedly deferred');
  return outcome;
}

const checksOf = (id: string) => db.selectFrom('checks').selectAll().where('monitor_id', '=', id).execute();

describe('engine', () => {
  it('checks a due monitor once, records timings, and schedules due time plus interval', async () => {
    const { id, dueAt } = await insertMonitor();
    const deps = engine();
    expect(await runOnce(deps)).toBe(1);
    expect(await runOnce(deps)).toBe(0);

    const rows = await checksOf(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ok: true, status_code: 200, region: 'test', failure_reason: null });
    expect(rows[0]!.total_ms).toBeGreaterThanOrEqual(0);
    expect(rows[0]!.connect_ms).not.toBeNull();

    const m = await db.selectFrom('monitors').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    expect(m.next_check_at.getTime()).toBe(dueAt.getTime() + 300_000);
    expect(m.claim_id).toBeNull();
    expect(m.last_check_summary).toMatchObject({ ok: true, statusCode: 200 });
  });

  it('never gives the same monitor to two engines claiming in parallel, over 50 rounds', async () => {
    const ids = (await Promise.all(Array.from({ length: 60 }, () => insertMonitor()))).map((m) => m.id);
    for (let round = 0; round < 50; round++) {
      await db
        .updateTable('monitors')
        .set({ next_check_at: sql`now() - interval '1 second'`, claim_id: null })
        .execute();
      const [a, b] = await Promise.all([claimDueMonitors(db, 40), claimDueMonitors(db2, 40)]);
      const aIds = new Set(a.map((m) => m.id));
      expect(b.filter((m) => aIds.has(m.id))).toEqual([]);
      expect(new Set([...aIds, ...b.map((m) => m.id)]).size).toBe(ids.length);
    }
  });

  it('makes a claimed monitor due again after the lease, and discards the late result of the old claim', async () => {
    const { id } = await insertMonitor();
    const deps = engine();
    const [first] = await claimDueMonitors(db, 10, 1);
    expect(first?.id).toBe(id);
    expect(await claimDueMonitors(db, 10, 1)).toEqual([]); // leased

    let second: Awaited<ReturnType<typeof claimDueMonitors>> = [];
    const deadline = performance.now() + 5000;
    while (second.length === 0) {
      if (performance.now() > deadline) throw new Error('lease never expired');
      await new Promise((r) => setTimeout(r, 50));
      second = await claimDueMonitors(db, 10, 120);
    }
    expect(second[0]!.claim_id).not.toBe(first!.claim_id);

    const outcome = await check(deps, first!);
    expect(await applyResult(deps, first!, outcome)).toBe(false);
    expect(deps.stats.staleResults).toBe(1);
    expect(await checksOf(id)).toEqual([]);
  });

  it('discards the result when the monitor is edited between claim and apply', async () => {
    const { id } = await insertMonitor();
    const deps = engine();
    const [claimed] = await claimDueMonitors(db, 10);
    const outcome = await check(deps, claimed!);
    await resetMonitorState(db, id); // what PATCH does for a change to URL, rules, interval or timeout
    expect(await applyResult(deps, claimed!, outcome)).toBe(false);
    expect(await checksOf(id)).toEqual([]);
  });

  it('never claims paused or suspended monitors', async () => {
    await insertMonitor({ is_paused: true });
    await insertMonitor({ suspended_reason: 'admin' });
    const active = await insertMonitor();
    expect((await claimDueMonitors(db, 10)).map((m) => m.id)).toEqual([active.id]);
  });

  it('never has more than two requests in flight to one host, and postpones the rest instead of queuing', async () => {
    for (let i = 0; i < 5; i++) await insertMonitor({ url: target.url('/slow/1000'), timeout_ms: 10_000 });
    target.resetPeakInFlight();
    const deps = engine();
    expect(await runOnce(deps)).toBe(5);
    expect(target.peakInFlight()).toBe(2);
    expect(deps.stats.checks).toBe(2);
    expect(deps.stats.deferred).toBe(3);
  });

  it('keeps the event loop free when every slot is busy, and stops promptly', async () => {
    for (let i = 0; i < 3; i++) await insertMonitor({ url: target.url('/slow/1000'), target_host: `busy${i}.local` });
    const deps = engine({ limiter: new Limiter(1) });
    const abort = new AbortController();
    const loop = runScheduler(deps, abort.signal);
    // If the loop spun without awaiting, this timer could never fire.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const started = performance.now();
    abort.abort();
    await loop;
    expect(performance.now() - started).toBeLessThan(3000);
    expect(deps.stats.checks).toBeGreaterThanOrEqual(1);
  });

  // Section M12 definition of done: a deploy (SIGTERM, then up to stop_grace_period) loses no checks.
  it('finishes and records a check that is running when the worker is told to stop, and claims nothing new', async () => {
    const { id, dueAt } = await insertMonitor({ url: target.url('/slow/1500'), timeout_ms: 10_000 });
    target.resetPeakInFlight();
    const deps = engine();
    const abort = new AbortController();
    const loop = runScheduler(deps, abort.signal);
    const deadline = performance.now() + 5000;
    while (target.peakInFlight() === 0) {
      if (performance.now() > deadline) throw new Error('the check never reached the target');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    abort.abort();
    const late = await insertMonitor(); // due while the worker waits for the running check: never claimed
    await loop;

    expect(await checksOf(id)).toMatchObject([{ ok: true, status_code: 200 }]);
    const m = await db.selectFrom('monitors').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    expect(m.claim_id).toBeNull();
    expect(m.next_check_at.getTime()).toBe(dueAt.getTime() + 300_000);
    expect(await checksOf(late.id)).toEqual([]);
  });

  it('masks a secret header the target echoes into a failure message', async () => {
    const deps = engine();
    const id = randomUUID();
    const secret = 'Bearer scheduled-secret-777';
    const secrets = { Authorization: sealHeader(deps.keys, `monitor:${id}`, 'Authorization', secret) };
    await db
      .insertInto('monitors')
      .values({
        id,
        user_id: userId,
        name: 'echo',
        type: 'http',
        url: target.url('/headers'),
        target_host: '127.0.0.1',
        config: JSON.stringify({ jsonAssertions: [{ path: 'headers.authorization', op: 'eq', value: 'nope' }] }),
        secrets_encrypted: JSON.stringify(secrets),
        interval_seconds: 300,
        next_check_at: new Date(Date.now() - 1000),
      })
      .execute();
    await runOnce(deps);
    const [row] = await checksOf(id);
    expect(row).toMatchObject({ ok: false, failure_reason: 'json' });
    expect(row!.error_message).toContain('••••');
    expect(row!.error_message).not.toContain('scheduled-secret-777');
  });

  it('records a failed check, never a crash, for a deeply nested JSON body', async () => {
    const { id } = await insertMonitor({
      url: target.url('/deep-json?depth=200000'),
      config: JSON.stringify({ jsonAssertions: [{ path: '[0]', op: 'eq', value: 1 }] }),
    });
    await runOnce(engine());
    const [row] = await checksOf(id);
    expect(row).toMatchObject({ ok: false });
    expect(['json', 'unknown']).toContain(row!.failure_reason);
  });

  it('falls back from HEAD to GET on 405 and remembers it', async () => {
    const { id } = await insertMonitor({ url: target.url('/no-head'), config: JSON.stringify({ method: 'HEAD' }) });
    const before = target.requests().length;
    await runOnce(engine());
    expect(target.requests().slice(before)).toEqual(['HEAD /no-head', 'GET /no-head']);
    expect((await checksOf(id))[0]).toMatchObject({ ok: true, status_code: 200 });
    const m = await db.selectFrom('monitors').select('config').where('id', '=', id).executeTakeFirstOrThrow();
    expect(m.config).toMatchObject({ method: 'HEAD', headFallback: true });

    await db
      .updateTable('monitors')
      .set({ next_check_at: sql`now() - interval '1 second'` })
      .where('id', '=', id)
      .execute();
    const mid = target.requests().length;
    await runOnce(engine());
    expect(target.requests().slice(mid)).toEqual(['GET /no-head']);
  });

  it('postpones a check instead of sending it when the host has used up its rate', async () => {
    const first = await insertMonitor();
    const second = await insertMonitor();
    const deps = engine({ hostRate: new HostRateLimiter(1) }); // one request a minute to 127.0.0.1
    await runOnce(deps);
    const checked = [...(await checksOf(first.id)), ...(await checksOf(second.id))];
    expect(checked).toHaveLength(1);
    expect(deps.stats.deferred).toBe(1);
    const postponed = await db
      .selectFrom('monitors')
      .select(['next_check_at', 'claim_id'])
      .where('id', '=', checked[0]!.monitor_id === first.id ? second.id : first.id)
      .executeTakeFirstOrThrow();
    expect(postponed.claim_id).toBeNull();
    expect(postponed.next_check_at.getTime()).toBeGreaterThan(Date.now() + 30_000);
  });

  it('records a failing check with its reason and message', async () => {
    const { id } = await insertMonitor({ url: target.url('/status/503') });
    await runOnce(engine());
    expect((await checksOf(id))[0]).toMatchObject({
      ok: false,
      failure_reason: 'status',
      status_code: 503,
      error_message: 'Expected 2xx, got 503.',
    });
  });

  describe('redirects to another host (M11 abuse protection)', () => {
    // victim.test is the mock target too; only the name differs, which is what the per-host budget keys on.
    const withVictim = (over: Partial<EngineDeps>) =>
      engine({
        probe: {
          ...probe,
          resolver: {
            resolve4: (name) =>
              name === 'victim.test' ? Promise.resolve(['127.0.0.1']) : Promise.reject(new Error('no dns')),
            resolve6: () => Promise.resolve([]),
          },
        },
        ...over,
      });
    const redirectingMonitor = (over: Record<string, unknown> = {}) =>
      insertMonitor({
        url: target.url(`/redirect-to?url=${encodeURIComponent(`http://victim.test:${target.httpPort}/ok`)}`),
        ...over,
      });
    const drained = () => {
      const redirectRate = new RedirectBudget(1);
      expect(redirectRate.tryTake('another-account', 'victim.test').ok).toBe(true); // others used it up
      return redirectRate;
    };
    const monitorRow = (id: string) =>
      db.selectFrom('monitors').select(['next_check_at', 'claim_id']).where('id', '=', id).executeTakeFirstOrThrow();

    it("spends the redirect target's redirect budget, never the one its admitted monitors rely on", async () => {
      const { id } = await redirectingMonitor();
      const hostRate = new HostRateLimiter(1000);
      const redirectRate = new RedirectBudget(1);
      await runOnce(withVictim({ hostRate, redirectRate }));
      expect((await checksOf(id))[0]).toMatchObject({ ok: true, status_code: 200 });
      expect(redirectRate.tryTake('another-account', 'victim.test').ok).toBe(false);
      expect(hostRate.tryTake('victim.test').ok).toBe(true);
    });

    it('postpones the check by at least half an interval, without a result or a request to the victim', async () => {
      const { id } = await redirectingMonitor(); // every 300 s
      const deps = withVictim({ redirectRate: drained() });
      const mid = target.requests().length;
      const startedAt = Date.now();
      await runOnce(deps);
      expect(await checksOf(id)).toEqual([]);
      expect(deps.stats.deferred).toBe(1);
      expect(target.requests().slice(mid)).toEqual(['GET /redirect-to']); // never GET /ok on the victim
      const m = await monitorRow(id);
      expect(m.claim_id).toBeNull();
      // Not the bucket's 2 s refill: re-sending the first request that often would hammer the monitor's own host.
      expect(m.next_check_at.getTime()).toBeGreaterThanOrEqual(startedAt + 150_000 - 1000);
    });

    it("records the refusal after two intervals without a result, as a check that doesn't count as down", async () => {
      const { id } = await redirectingMonitor({ updated_at: new Date(Date.now() - 601_000), status: 'up' });
      const deps = withVictim({ redirectRate: drained() });
      const mid = target.requests().length;
      await runOnce(deps);
      expect(deps.stats.deferred).toBe(0);
      expect(await checksOf(id)).toEqual([
        expect.objectContaining({ ok: false, failure_reason: 'redirect_not_followed' }),
      ]);
      expect(target.requests().slice(mid)).toEqual(['GET /redirect-to']);
      // Other accounts drained the budget: that must never page this owner (ADR 0014).
      const m = await db
        .selectFrom('monitors')
        .select(['status', 'consecutive_failures', 'current_incident_id', 'last_checked_at'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      expect(m).toMatchObject({ status: 'up', consecutive_failures: 0, current_incident_id: null });
      expect(m.last_checked_at).not.toBeNull(); // the owner sees why it wasn't fully checked
    });

    it('refuses a redirect to an admin-blocked host and records that as the result at once', async () => {
      const { id } = await redirectingMonitor();
      const deps = withVictim({ blockedHosts: { isBlocked: (host) => host === 'victim.test' } });
      const mid = target.requests().length;
      await runOnce(deps);
      expect(deps.stats.deferred).toBe(0);
      expect(await checksOf(id)).toEqual([
        expect.objectContaining({
          ok: false,
          failure_reason: 'blocked_target',
          error_message: "The redirect to victim.test was not followed: that site can't be monitored on Watchdog.",
        }),
      ]);
      expect(target.requests().slice(mid)).toEqual(['GET /redirect-to']);
    });
  });
});

describe('partitions job', () => {
  const futurePartitions = () =>
    sql<{ n: number }>`
      SELECT count(*)::int AS n FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'checks'::regclass
        AND c.relname BETWEEN 'checks_' || to_char((now() AT TIME ZONE 'UTC')::date, 'YYYYMMDD')
                          AND 'checks_' || to_char((now() AT TIME ZONE 'UTC')::date + 7, 'YYYYMMDD')
    `.execute(db);

  it('creates today plus seven days and is safe to run twice', async () => {
    for (let d = 3; d <= 7; d++) {
      const name = `checks_${new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10).replaceAll('-', '')}`;
      await sql.raw(`DROP TABLE IF EXISTS ${name}`).execute(db);
    }
    expect((await futurePartitions()).rows[0]!.n).toBe(3);
    await ensurePartitions(db);
    await ensurePartitions(db);
    expect((await futurePartitions()).rows[0]!.n).toBe(8);
  });

  it('lets only one worker run a job: a second one skips while the first holds the lock', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    let entered: () => void = () => {};
    const inside = new Promise<void>((r) => {
      entered = r;
    });
    const first = runExclusive(db, 'partitions', async () => {
      entered();
      await held;
    });
    await inside;
    expect(await runExclusive(db2, 'partitions', async () => {})).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(await runExclusive(db2, 'partitions', async () => {})).toBe(true);
  });
});
