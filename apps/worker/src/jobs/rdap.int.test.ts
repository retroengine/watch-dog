import { randomUUID } from 'node:crypto';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import { MAX_BODY_BYTES, type ProbeDeps } from '@watchdog/probe';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDomainJob } from './domains';

let testDb: TestDatabase;
let db: Db;
let target: MockTarget;
let probe: ProbeDeps;
const DAY = 86_400_000;

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
  target = await startMockTarget();
  probe = {
    resolver: { resolve4: () => Promise.reject(new Error('no dns')), resolve6: () => Promise.resolve([]) },
    policy: { allowPrivateTargets: true, allowAnyPort: true, blockedHosts: new Set() },
    userAgent: 'WatchdogBot/test',
    maxBodyBytes: MAX_BODY_BYTES,
    extraCa: target.caPem ?? undefined,
  };
});
afterAll(async () => {
  await target.close();
  await db.destroy();
  await testDb.drop();
});

/** A job with a fake clock: sleeping moves the clock instead of waiting, and every wait is recorded. */
function job() {
  let now = 0;
  const waits: number[] = [];
  const run = createDomainJob({
    db,
    logger: pino({ level: 'silent' }),
    probe,
    // The fake bootstrap lists its own HTTPS origin as the RDAP server for .in, .com and .co.uk.
    bootstrapUrl: `https://127.0.0.1:${target.httpsPorts?.good}/fake/rdap/dns.json`,
    clock: () => now,
    sleep: async (ms) => {
      waits.push(ms);
      now += ms;
    },
  });
  return { run: () => run(db), waits, advance: (ms: number) => (now += ms) };
}

const unique = () => `shop-${randomUUID().slice(0, 8)}`;

async function newUser(): Promise<string> {
  const id = randomUUID();
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${id}, 'D', ${`${id}@test.example`}, true)`.execute(
    db,
  );
  return id;
}

async function monitorFor(userId: string, domain: string, createdAt = new Date()): Promise<string> {
  const id = randomUUID();
  await db
    .insertInto('monitors')
    .values({
      id,
      user_id: userId,
      name: `www.${domain}`,
      type: 'http',
      url: `https://www.${domain}/`,
      target_host: `www.${domain}`,
      registrable_domain: domain,
      config: JSON.stringify({}),
      interval_seconds: 300,
      next_check_at: sql<Date>`now() + interval '1 day'`,
      created_at: createdAt,
    })
    .execute();
  return id;
}

const statusOf = (domain: string) =>
  db.selectFrom('domain_status').selectAll().where('domain', '=', domain).executeTakeFirst();
const requestsFor = (domain: string) => target.rdapRequests().filter((r) => r.path === domain).length;
const domainAlerts = (domain: string) =>
  db
    .selectFrom('alert_events')
    .selectAll()
    .where('kind', '=', 'domain_expiring')
    .where(sql<boolean>`payload->'domain'->>'name' = ${domain}`)
    .orderBy('created_at')
    .execute();

/** Makes a domain due again, as if it was last looked up 25 hours ago. */
const makeDue = (domain: string) =>
  db
    .updateTable('domain_status')
    .set({ checked_at: new Date(Date.now() - 25 * 3600_000) })
    .where('domain', '=', domain)
    .execute();

describe('domain expiry through RDAP', () => {
  it('stores the expiry from the "expiration" event and the registrar’s name', async () => {
    const domain = `${unique()}.in`;
    target.setRdapDomain(domain, { mode: 'ok', expiresInDays: 200, registrar: 'Example Registrar Pvt Ltd' });
    await monitorFor(await newUser(), domain);
    const result = await job().run();
    expect(result.ok).toBeGreaterThanOrEqual(1);
    const status = await statusOf(domain);
    expect(status).toMatchObject({ status: 'ok', registrar: 'Example Registrar Pvt Ltd' });
    expect(Math.abs(status!.expires_at!.getTime() - (Date.now() + 200 * DAY))).toBeLessThan(60_000);
    expect(status!.rdap_server).toMatch(/\/fake\/rdap\/$/);
  });

  it('marks a TLD without an RDAP server unsupported, without asking anyone', async () => {
    const domain = `${unique()}.org`;
    await monitorFor(await newUser(), domain);
    await job().run();
    expect(await statusOf(domain)).toMatchObject({ status: 'unsupported', expires_at: null });
    expect(requestsFor(domain)).toBe(0);
  });

  it('records an error when the registry has no expiry, and keeps the last known one when it fails later', async () => {
    const domain = `${unique()}.com`;
    target.setRdapDomain(domain, { mode: 'ok', expiresInDays: 300 });
    await monitorFor(await newUser(), domain);
    await job().run();
    const known = (await statusOf(domain))!.expires_at;
    expect(known).not.toBeNull();

    target.setRdapDomain(domain, { mode: '404' });
    await makeDue(domain);
    await job().run();
    expect(await statusOf(domain)).toMatchObject({ status: 'error', expires_at: known });
  });

  it('waits a second between requests to the same server', async () => {
    const user = await newUser();
    const domains = [`${unique()}.in`, `${unique()}.in`, `${unique()}.in`];
    for (const d of domains) await monitorFor(user, d);
    const j = job();
    await j.run();
    for (const d of domains) expect(requestsFor(d)).toBe(1);
    expect(j.waits.length).toBeGreaterThanOrEqual(2);
    expect(j.waits.every((ms) => ms <= 1000 && ms > 990)).toBe(true);
  });

  it('backs off a server that answers 429, leaving its domains due until Retry-After has passed', async () => {
    const user = await newUser();
    const limited = `${unique()}.in`;
    target.setRdapDomain(limited, { mode: '429', retryAfter: 120 });
    await monitorFor(user, limited);
    const j = job();

    const first = await j.run();
    expect(first.rateLimited).toBeGreaterThanOrEqual(1);
    expect(await statusOf(limited)).toBeUndefined(); // not stored: still due
    expect(requestsFor(limited)).toBe(1);

    j.advance(60_000); // within Retry-After: the server isn't asked at all
    await j.run();
    expect(requestsFor(limited)).toBe(1);

    target.setRdapDomain(limited, { mode: 'ok', expiresInDays: 400 });
    j.advance(61_000);
    await j.run();
    expect(requestsFor(limited)).toBe(2);
    expect((await statusOf(limited))?.status).toBe('ok');
  });

  it('alerts once per threshold (30, 14, 7 days), per user, through their oldest monitor on the domain', async () => {
    const domain = `${unique()}.co.uk`;
    target.setRdapDomain(domain, { mode: 'ok', expiresInDays: 25 });
    const alice = await newUser();
    const oldest = await monitorFor(alice, domain, new Date(Date.now() - 10 * DAY));
    const newer = await monitorFor(alice, domain);
    const bob = await newUser();
    const bobs = await monitorFor(bob, domain);

    await job().run();
    let alerts = await domainAlerts(domain);
    // One each for Alice (on her oldest monitor, not the newer one) and Bob.
    expect(alerts.map((a) => a.monitor_id).sort()).toEqual([oldest, bobs].sort());
    for (const a of alerts) {
      expect(a.payload).toMatchObject({ domain: { name: domain, threshold: 30, registrar: 'Fake Registrar Ltd' } });
    }
    const alerted = await db
      .selectFrom('monitors')
      .select(['id', 'domain_alerted_days'])
      .where('id', 'in', [oldest, newer, bobs])
      .execute();
    expect(alerted.every((m) => m.domain_alerted_days === 30)).toBe(true);

    // The next day, still 24 days left: quiet.
    await makeDue(domain);
    await job().run();
    expect(await domainAlerts(domain)).toHaveLength(2);

    // 10 days left: the 14-day threshold, once per user.
    target.setRdapDomain(domain, { mode: 'ok', expiresInDays: 10 });
    await makeDue(domain);
    await job().run();
    alerts = await domainAlerts(domain);
    expect(alerts).toHaveLength(4);
    expect(alerts.slice(2).map((a) => (a.payload as { domain: { threshold: number } }).domain.threshold)).toEqual([
      14, 14,
    ]);

    // Renewed: the memory clears, so the next expiry warns again from 30.
    target.setRdapDomain(domain, { mode: 'ok', expiresInDays: 365 });
    await makeDue(domain);
    await job().run();
    const cleared = await db
      .selectFrom('monitors')
      .select('domain_alerted_days')
      .where('id', '=', oldest)
      .executeTakeFirstOrThrow();
    expect(cleared.domain_alerted_days).toBeNull();
  });
});
