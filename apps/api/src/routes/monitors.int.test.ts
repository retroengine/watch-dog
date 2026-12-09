import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent } from '../test/sign-in';
import { APP_URL, createTestApp, OWN_DOMAIN, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

type Agent = Awaited<ReturnType<typeof createSignedInAgent>>['agent'];
const host = () => `site-${randomUUID().slice(0, 8)}.example`;
const create = (agent: Agent, body: Record<string, unknown>) =>
  agent.post('/api/v1/monitors').set('origin', APP_URL).send(body);
const minimal = (url = `https://${host()}/`) => ({ name: 'Shop', type: 'http', url });

/** Puts the user on a plan with a short interval and a big quota, for per-host cap tests. */
async function useFastPlan(userId: string) {
  await sql`INSERT INTO plans (id, name, max_monitors, min_interval_seconds, max_status_pages, channel_types, raw_retention_days, rollup_retention_days)
            VALUES ('test-fast', 'Fast', 100, 30, 1, ARRAY['email'], 30, 365) ON CONFLICT (id) DO NOTHING`.execute(
    t.db,
  );
  await t.db.updateTable('profiles').set({ plan_id: 'test-fast' }).where('user_id', '=', userId).execute();
}

describe('creating monitors', () => {
  it('fills every default from just name, type and url, and returns worstCaseDetectSeconds 390', async () => {
    const { agent } = await createSignedInAgent(t);
    const res = await create(agent, minimal('https://shop.example/'));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: 'Shop',
      type: 'http',
      url: 'https://shop.example/',
      intervalSeconds: 300,
      timeoutMs: 10_000,
      failureThreshold: 3,
      recoveryThreshold: 2,
      retryDelaySeconds: 30,
      worstCaseDetectSeconds: 390,
      status: 'pending',
      isPaused: false,
      secretHeaders: [],
      config: { method: 'GET', expectedStatus: ['2xx'], followRedirects: true, maxRedirects: 5 },
    });
    expect(res.body.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('returns field errors for invalid input', async () => {
    const { agent } = await createSignedInAgent(t);
    const res = await create(agent, { name: '', type: 'http', url: 'not a url', timeoutMs: 5 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(Object.keys(res.body.error.fields)).toEqual(expect.arrayContaining(['name', 'url', 'timeoutMs']));
  });

  it('refuses the 21st monitor on the free plan with QUOTA_EXCEEDED', async () => {
    const { agent } = await createSignedInAgent(t);
    for (let i = 0; i < 20; i++) expect((await create(agent, minimal())).status).toBe(201);
    const res = await create(agent, minimal());
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('QUOTA_EXCEEDED');
  });

  it('holds the quota under parallel requests: with 15 monitors, 10 parallel creates make exactly 5', async () => {
    const { agent, userId } = await createSignedInAgent(t);
    for (let i = 0; i < 15; i++) expect((await create(agent, minimal())).status).toBe(201);
    const results = await Promise.all(Array.from({ length: 10 }, () => create(agent, minimal())));
    expect(results.filter((r) => r.status === 201)).toHaveLength(5);
    expect(results.filter((r) => r.body.error?.code === 'QUOTA_EXCEEDED')).toHaveLength(5);
    const { count } = await t.db
      .selectFrom('monitors')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('user_id', '=', userId)
      .executeTakeFirstOrThrow();
    expect(count).toBe(20);
  });

  it('refuses an interval of 60 s on the free plan with INTERVAL_TOO_SHORT', async () => {
    const { agent } = await createSignedInAgent(t);
    const res = await create(agent, { ...minimal(), intervalSeconds: 60 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INTERVAL_TOO_SHORT');
  });

  it.each([
    'http://127.0.0.1/',
    'http://localhost/',
    'ftp://x.example/',
    'http://example.com:22/',
    'http://169.254.169.254/latest/meta-data/',
    `https://${OWN_DOMAIN}/`,
    `https://api.${OWN_DOMAIN}/health`,
  ])('refuses %s with TARGET_NOT_ALLOWED', async (url) => {
    const { agent } = await createSignedInAgent(t);
    const res = await create(agent, minimal(url));
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('TARGET_NOT_ALLOWED');
  });

  it('enforces the per-target cap across users with TARGET_RATE_LIMIT', async () => {
    const shared = host();
    const a = await createSignedInAgent(t);
    const b = await createSignedInAgent(t);
    await a.agent.get('/api/v1/me');
    await b.agent.get('/api/v1/me');
    await useFastPlan(a.userId);
    await useFastPlan(b.userId);
    // 14 monitors at 30 s = 28 checks per minute on one host; the cap is 30.
    for (let i = 0; i < 7; i++) {
      expect((await create(a.agent, { ...minimal(`https://${shared}/${i}`), intervalSeconds: 30 })).status).toBe(201);
      expect((await create(b.agent, { ...minimal(`https://${shared}/b${i}`), intervalSeconds: 30 })).status).toBe(201);
    }
    expect((await create(a.agent, { ...minimal(`https://${shared}/x`), intervalSeconds: 30 })).status).toBe(201); // 30
    const res = await create(b.agent, { ...minimal(`https://${shared}/y`), intervalSeconds: 300 }); // 30.2
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('TARGET_RATE_LIMIT');
    expect((await create(b.agent, { ...minimal(`https://${host()}/`), intervalSeconds: 30 })).status).toBe(201);
  });

  it('attaches the account email channel by default, and refuses channel ids that are not the caller’s', async () => {
    const { agent } = await createSignedInAgent(t);
    const created = await create(agent, minimal());
    const channels = await agent.get('/api/v1/channels');
    expect(created.body.channelIds).toEqual([channels.body.items[0].id]);
    const res = await create(agent, { ...minimal(), channelIds: [randomUUID()] });
    expect(res.status).toBe(404);
  });
});

describe('secret headers', () => {
  const secret = 'Bearer sk_live_9f8e7d6c5b4a3f2a';

  it('are never stored in plain text and come back masked', async () => {
    const { agent } = await createSignedInAgent(t);
    const res = await create(agent, {
      ...minimal(),
      config: { headers: [{ name: 'Accept', value: 'application/json' }] },
      secretHeaders: [
        { name: 'Authorization', value: secret },
        { name: 'X-Pin', value: '1234' },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.secretHeaders).toEqual([
      { name: 'Authorization', value: '••••3f2a' },
      { name: 'X-Pin', value: '••••' },
    ]);
    expect(JSON.stringify(res.body)).not.toContain('sk_live');

    const raw = await sql<{ row: string }>`SELECT m::text AS row FROM monitors m WHERE id = ${res.body.id}`.execute(
      t.db,
    );
    const stored = raw.rows[0]!.row;
    expect(stored).not.toContain('sk_live_9f8e7d6c5b4a');
    expect(stored).not.toContain(secret);
    expect(stored).not.toContain('1234');
    expect(stored).toContain('secretHeaderNames');

    const got = await agent.get(`/api/v1/monitors/${res.body.id}`);
    expect(got.body.secretHeaders).toEqual(res.body.secretHeaders);
    const list = await agent.get('/api/v1/monitors');
    expect(JSON.stringify(list.body)).not.toContain('sk_live');
  });

  it('keep a value sent as null, replace one sent as a string, and drop one left out', async () => {
    const { agent } = await createSignedInAgent(t);
    const { body } = await create(agent, {
      ...minimal(),
      secretHeaders: [
        { name: 'Authorization', value: secret },
        { name: 'X-Api-Key', value: 'old-key-value-1111' },
        { name: 'X-Gone', value: 'remove-me-please' },
      ],
    });
    const res = await agent
      .patch(`/api/v1/monitors/${body.id}`)
      .set('origin', APP_URL)
      .send({
        secretHeaders: [
          { name: 'Authorization', value: null },
          { name: 'X-Api-Key', value: 'new-key-value-2222' },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.secretHeaders).toEqual([
      { name: 'Authorization', value: '••••3f2a' },
      { name: 'X-Api-Key', value: '••••2222' },
    ]);
  });
});

describe('ownership', () => {
  it('answers 404 to another user for GET, PATCH, DELETE, pause and resume', async () => {
    const owner = await createSignedInAgent(t);
    const other = await createSignedInAgent(t);
    const { body } = await create(owner.agent, minimal());
    const path = `/api/v1/monitors/${body.id}`;

    expect((await other.agent.get(path)).status).toBe(404);
    expect((await other.agent.patch(path).set('origin', APP_URL).send({ name: 'Mine now' })).status).toBe(404);
    expect((await other.agent.delete(path).set('origin', APP_URL)).status).toBe(404);
    expect((await other.agent.post(`${path}/pause`).set('origin', APP_URL)).status).toBe(404);
    expect((await other.agent.post(`${path}/resume`).set('origin', APP_URL)).status).toBe(404);
    expect((await other.agent.get('/api/v1/monitors')).body.items).toEqual([]);
    expect((await owner.agent.get(path)).body.name).toBe('Shop');
  });

  it('answers 404 for a malformed id, like a missing one', async () => {
    const { agent } = await createSignedInAgent(t);
    expect((await agent.get('/api/v1/monitors/not-a-uuid')).status).toBe(404);
    expect((await agent.get(`/api/v1/monitors/${randomUUID()}`)).status).toBe(404);
  });

  it('lets the owner delete, and counts usage in /me', async () => {
    const { agent } = await createSignedInAgent(t);
    const { body } = await create(agent, minimal());
    expect((await agent.get('/api/v1/me')).body.usage.monitors).toEqual({ used: 1, allowed: 20 });
    expect((await agent.delete(`/api/v1/monitors/${body.id}`).set('origin', APP_URL)).status).toBe(204);
    expect((await agent.get(`/api/v1/monitors/${body.id}`)).status).toBe(404);
    expect((await agent.get('/api/v1/me')).body.usage.monitors.used).toBe(0);
  });
});

describe('updates and state', () => {
  async function withDirtyState(agent: Agent) {
    const { body } = await create(agent, minimal());
    await t.db
      .updateTable('monitors')
      .set({
        consecutive_failures: 2,
        consecutive_successes: 1,
        first_failure_at: new Date(),
        claim_id: randomUUID(),
        next_check_at: new Date(Date.now() + 3_600_000),
      })
      .where('id', '=', body.id)
      .execute();
    return body.id as string;
  }
  const state = (id: string) =>
    t.db
      .selectFrom('monitors')
      .select(['consecutive_failures', 'consecutive_successes', 'first_failure_at', 'claim_id', 'next_check_at'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

  it('resets counters and clears claim_id when the URL changes', async () => {
    const { agent } = await createSignedInAgent(t);
    const id = await withDirtyState(agent);
    const res = await agent
      .patch(`/api/v1/monitors/${id}`)
      .set('origin', APP_URL)
      .send({ url: `https://${host()}/new` });
    expect(res.status).toBe(200);
    const s = await state(id);
    expect(s).toMatchObject({
      consecutive_failures: 0,
      consecutive_successes: 0,
      first_failure_at: null,
      claim_id: null,
    });
    expect(s.next_check_at.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('keeps state when only the name changes', async () => {
    const { agent } = await createSignedInAgent(t);
    const id = await withDirtyState(agent);
    const res = await agent.patch(`/api/v1/monitors/${id}`).set('origin', APP_URL).send({ name: 'Renamed' });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Renamed');
    const s = await state(id);
    expect(s.consecutive_failures).toBe(2);
    expect(s.claim_id).not.toBeNull();
  });

  it('validates the merged result: a too-short interval or a private URL is refused on update', async () => {
    const { agent } = await createSignedInAgent(t);
    const { body } = await create(agent, minimal());
    const path = `/api/v1/monitors/${body.id}`;
    expect((await agent.patch(path).set('origin', APP_URL).send({ intervalSeconds: 60 })).body.error.code).toBe(
      'INTERVAL_TOO_SHORT',
    );
    expect((await agent.patch(path).set('origin', APP_URL).send({ url: 'http://10.0.0.1/' })).body.error.code).toBe(
      'TARGET_NOT_ALLOWED',
    );
    expect(
      (
        await agent
          .patch(path)
          .set('origin', APP_URL)
          .send({ config: { maxRedirects: 99 } })
      ).status,
    ).toBe(400);
  });

  it('changes only the fields sent: a rename keeps a custom interval, thresholds, headers and state', async () => {
    const { agent } = await createSignedInAgent(t);
    const { body } = await create(agent, {
      ...minimal(),
      intervalSeconds: 600,
      failureThreshold: 5,
      timeoutMs: 15_000,
      config: { headers: [{ name: 'Accept', value: 'application/json' }], expectedStatus: ['200'] },
    });
    await t.db.updateTable('monitors').set({ consecutive_failures: 2 }).where('id', '=', body.id).execute();
    const res = await agent.patch(`/api/v1/monitors/${body.id}`).set('origin', APP_URL).send({ name: 'Renamed' });
    expect(res.body).toMatchObject({
      name: 'Renamed',
      intervalSeconds: 600,
      failureThreshold: 5,
      timeoutMs: 15_000,
      config: { headers: [{ name: 'Accept', value: 'application/json' }], expectedStatus: ['200'] },
    });
    expect((await state(body.id)).consecutive_failures).toBe(2);
  });

  it('changes one config field without wiping the others', async () => {
    const { agent } = await createSignedInAgent(t);
    const { body } = await create(agent, {
      ...minimal(),
      config: { headers: [{ name: 'Accept', value: 'text/html' }], keyword: { text: 'Shop', mode: 'present' } },
    });
    const res = await agent
      .patch(`/api/v1/monitors/${body.id}`)
      .set('origin', APP_URL)
      .send({ config: { followRedirects: false } });
    expect(res.body.config).toMatchObject({
      followRedirects: false,
      headers: [{ name: 'Accept', value: 'text/html' }],
      keyword: { text: 'Shop', mode: 'present' },
    });
  });

  it('answers 400 with field errors, not 500, for duplicate headers in an update', async () => {
    const { agent } = await createSignedInAgent(t);
    const { body } = await create(agent, minimal());
    const path = `/api/v1/monitors/${body.id}`;
    const dupSecrets = await agent
      .patch(path)
      .set('origin', APP_URL)
      .send({
        secretHeaders: [
          { name: 'X-Key', value: 'aaaaaaaaaaaa' },
          { name: 'x-key', value: 'bbbbbbbbbbbb' },
        ],
      });
    expect(dupSecrets.status).toBe(400);
    const dupPlain = await agent
      .patch(path)
      .set('origin', APP_URL)
      .send({
        config: { headers: [{ name: 'Accept', value: 'a' }], expectedStatus: ['2xx'] },
        secretHeaders: [{ name: 'accept', value: 'secret-value-123' }],
      });
    expect(dupPlain.status).toBe(400);
    expect(dupPlain.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('pause then resume leaves one closed monitor_pauses row, and both are idempotent', async () => {
    const { agent } = await createSignedInAgent(t);
    const { body } = await create(agent, minimal());
    const path = `/api/v1/monitors/${body.id}`;
    for (let i = 0; i < 2; i++) {
      const res = await agent.post(`${path}/pause`).set('origin', APP_URL);
      expect(res.status).toBe(200);
      expect(res.body.isPaused).toBe(true);
    }
    for (let i = 0; i < 2; i++) {
      const res = await agent.post(`${path}/resume`).set('origin', APP_URL);
      expect(res.status).toBe(200);
      expect(res.body.isPaused).toBe(false);
    }
    const pauses = await t.db.selectFrom('monitor_pauses').selectAll().where('monitor_id', '=', body.id).execute();
    expect(pauses).toHaveLength(1);
    expect(pauses[0]!.resumed_at).not.toBeNull();
  });
});

describe('the last check in list views', () => {
  it('shows the latest check and certificate as stored, and null before the first check or for an unreadable one', async () => {
    const { agent } = await createSignedInAgent(t);
    const first = (await create(agent, minimal())).body.id as string;
    const second = (await create(agent, minimal())).body.id as string;
    const third = (await create(agent, minimal())).body.id as string;
    const summary = {
      ok: false,
      slow: false,
      reason: 'status',
      statusCode: 503,
      totalMs: 412,
      checkedAt: '2026-12-09T10:00:00.000Z',
    };
    const certificate = {
      protocol: 'TLSv1.3',
      validFrom: '2026-10-01T00:00:00.000Z',
      validTo: '2026-12-30T00:00:00.000Z',
      issuer: "Let's Encrypt R11",
      subjectAltName: 'DNS:shop.example',
    };
    await t.db
      .updateTable('monitors')
      .set({
        last_check_summary: JSON.stringify(summary),
        ssl_info: JSON.stringify({ ...certificate, fingerprint256: 'AB:CD' }),
      })
      .where('id', '=', first)
      .execute();
    await t.db
      .updateTable('monitors')
      .set({ last_check_summary: JSON.stringify({ ok: 'maybe' }) })
      .where('id', '=', third)
      .execute();

    const list = (await agent.get('/api/v1/monitors')).body.items as { id: string; lastCheck: unknown }[];
    const byId = new Map(list.map((m) => [m.id, m.lastCheck]));
    expect(byId.get(first)).toEqual(summary);
    expect(byId.get(second)).toBeNull();
    expect(byId.get(third)).toBeNull();
    const one = (await agent.get(`/api/v1/monitors/${first}`)).body;
    expect(one.lastCheck).toEqual(summary);
    expect(one.certificate).toEqual(certificate); // only the listed fields leave the server
    expect(list.find((m) => m.id === second)).toMatchObject({ certificate: null });
  });
});
