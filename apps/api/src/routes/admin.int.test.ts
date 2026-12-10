import type { AdminUserDetail, BlockedHostDto, MonitorDto, TopTargetDto } from '@watchdog/shared';
import { sql } from 'kysely';
import request, { type Agent } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent, fakeClientIp, TEST_PASSWORD } from '../test/sign-in';
import { APP_URL, createTestApp, type TestApp } from '../test/test-app';

let t: TestApp;
let admin: Agent;
let adminId: string;

beforeAll(async () => {
  t = await createTestApp();
  const a = await createSignedInAgent(t);
  await a.agent.get('/api/v1/me'); // the profile row is created on the first signed-in request
  await t.db.updateTable('profiles').set({ role: 'admin' }).where('user_id', '=', a.userId).execute();
  admin = a.agent;
  adminId = a.userId;
  // Small plans, so quota changes are cheap to test.
  await sql`
    INSERT INTO plans (id, name, max_monitors, min_interval_seconds, max_status_pages, channel_types,
                       raw_retention_days, rollup_retention_days)
    VALUES ('tiny', 'Tiny', 2, 300, 1, ARRAY['email'], 30, 365), ('big', 'Big', 50, 60, 5, ARRAY['email'], 30, 365)
  `.execute(t.db);
});
afterAll(() => t.close());

const post = (agent: Agent, path: string, body: Record<string, unknown> = {}) =>
  agent.post(path).set('origin', APP_URL).send(body);

async function userWithMonitors(urls: string[]) {
  const user = await createSignedInAgent(t);
  const ids: string[] = [];
  for (const [i, url] of urls.entries()) {
    const res = await post(user.agent, '/api/v1/monitors', { name: `Monitor ${i + 1}`, type: 'http', url });
    expect(res.status).toBe(201);
    ids.push(res.body.id as string);
  }
  return { ...user, monitorIds: ids };
}

const monitorRows = (ids: string[]) =>
  t.db
    .selectFrom('monitors')
    .select(['id', 'suspended_reason', 'claim_id', 'name'])
    .where('id', 'in', ids)
    .orderBy('created_at')
    .execute();

const auditOf = (action: string, targetId: string) =>
  t.db.selectFrom('audit_log').selectAll().where('action', '=', action).where('target_id', '=', targetId).execute();

describe('admin API', () => {
  it('answers 403 to non-admins on every admin route, even unknown ones', async () => {
    const { agent, userId } = await userWithMonitors([]);
    const routes: [string, string][] = [
      ['get', '/api/v1/admin/users'],
      ['get', `/api/v1/admin/users/${userId}`],
      ['post', `/api/v1/admin/users/${userId}/disable`],
      ['post', `/api/v1/admin/users/${userId}/enable`],
      ['post', `/api/v1/admin/users/${userId}/plan`],
      ['get', '/api/v1/admin/plans'],
      ['get', '/api/v1/admin/blocked-hosts'],
      ['post', '/api/v1/admin/blocked-hosts'],
      ['delete', '/api/v1/admin/blocked-hosts/example.com'],
      ['get', '/api/v1/admin/top-targets'],
      ['get', '/api/v1/admin/system'],
      ['get', '/api/v1/admin/feedback'],
      ['get', '/api/v1/admin/audit'],
      ['get', '/api/v1/admin/no-such-page'],
    ];
    for (const [method, path] of routes) {
      const res = await (method === 'get'
        ? agent.get(path)
        : method === 'post'
          ? post(agent, path, { reason: 'x', planId: 'big', host: 'example.com' })
          : agent.delete(path).set('origin', APP_URL));
      expect([path, res.status]).toEqual([path, 403]);
    }
    // Other spellings of the path never reach an admin route.
    expect((await agent.get('/api/v1/ADMIN/users')).status).toBe(403);
    expect((await agent.get('/api/v1/admin%2Fusers')).status).toBe(404);
  });

  it('disables a user: their session ends, their monitors are suspended, and it is audit-logged', async () => {
    const u = await userWithMonitors(['https://shop-a.example/', 'https://shop-b.example/']);
    const res = await post(admin, `/api/v1/admin/users/${u.userId}/disable`, { reason: 'Phishing pages' });
    expect(res.status).toBe(200);
    const detail = res.body as AdminUserDetail;
    expect(detail).toMatchObject({ disabledReason: 'Phishing pages', sessions: 0, activeMonitors: 0 });
    expect(detail.suspended.account_disabled).toBe(2);

    expect((await u.agent.get('/api/v1/monitors')).status).toBe(401);
    // Suspended and unclaimed: the engine's claim skips any monitor with a suspended_reason.
    for (const m of await monitorRows(u.monitorIds)) {
      expect(m).toMatchObject({ suspended_reason: 'account_disabled', claim_id: null });
    }
    const [entry] = await auditOf('admin.user.disable', u.userId);
    expect(entry).toMatchObject({ actor_id: adminId });
    expect(entry!.details).toMatchObject({ reason: 'Phishing pages', suspended: 2, sessionsEnded: 1 });

    // Signing in again is refused too, so /api/auth (email, password, sessions) is closed to them as well.
    const again = await request(t.app)
      .post('/api/auth/sign-in/email')
      .set('origin', APP_URL)
      .set('x-forwarded-for', fakeClientIp())
      .send({ email: u.email, password: TEST_PASSWORD });
    expect(again.status).toBe(403);
    expect(again.body).toMatchObject({ code: 'ACCOUNT_DISABLED' });
  });

  it('enables a user again, restoring only the monitors that disabling suspended', async () => {
    const u = await userWithMonitors(['https://kept.example/', 'https://abuse-target.example/']);
    await post(admin, `/api/v1/admin/users/${u.userId}/disable`, { reason: 'Investigating' });
    // While disabled, an admin blocks the host one of the monitors points at.
    await post(admin, '/api/v1/admin/blocked-hosts', { host: 'abuse-target.example', reason: 'Owner complained' });

    const res = await post(admin, `/api/v1/admin/users/${u.userId}/enable`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ disabledAt: null, activeMonitors: 1 });
    expect((await monitorRows(u.monitorIds)).map((m) => m.suspended_reason)).toEqual([null, 'target_blocked']);
    expect(await auditOf('admin.user.enable', u.userId)).toHaveLength(1);
  });

  it('blocks a host: monitors on it and its subdomains are suspended, and new ones are refused', async () => {
    const u = await userWithMonitors(['https://spam.example/a', 'https://www.spam.example/', 'https://fine.example/']);
    const res = await post(admin, '/api/v1/admin/blocked-hosts', { host: 'HTTPS://Spam.Example./x', reason: 'DDoS' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ host: 'spam.example', suspended: 2 });
    expect((await monitorRows(u.monitorIds)).map((m) => m.suspended_reason)).toEqual([
      'target_blocked',
      'target_blocked',
      null,
    ]);

    const own = (await u.agent.get(`/api/v1/monitors/${u.monitorIds[0]}`)).body as MonitorDto;
    expect(own.suspendedReason).toBe('target_blocked');

    const refused = await post(u.agent, '/api/v1/monitors', {
      name: 'Again',
      type: 'http',
      url: 'https://api.spam.example/',
    });
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('TARGET_NOT_ALLOWED');
    const test = await post(u.agent, '/api/v1/test-runs', {
      kind: 'monitor',
      monitor: { name: 'x', type: 'http', url: 'https://spam.example/' },
    });
    expect(test.status).toBe(422);

    const list = (await admin.get('/api/v1/admin/blocked-hosts')).body.items as BlockedHostDto[];
    expect(list.find((b) => b.host === 'spam.example')).toMatchObject({ reason: 'DDoS', suspendedMonitors: 2 });
    expect(await auditOf('admin.host.block', 'spam.example')).toHaveLength(1);
  });

  it('unblocks a host and brings its monitors back', async () => {
    const u = await userWithMonitors(['https://second-chance.example/']);
    await post(admin, '/api/v1/admin/blocked-hosts', { host: 'second-chance.example', reason: 'Mistake' });
    const res = await admin.delete('/api/v1/admin/blocked-hosts/second-chance.example').set('origin', APP_URL);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ host: 'second-chance.example', restored: 1 });
    expect((await monitorRows(u.monitorIds))[0]!.suspended_reason).toBeNull();
    expect(
      (await admin.delete('/api/v1/admin/blocked-hosts/second-chance.example').set('origin', APP_URL)).status,
    ).toBe(404);
  });

  it('suspends the newest monitors beyond a smaller plan, tells the owner, and a bigger plan restores them', async () => {
    const u = await userWithMonitors(['https://p1.example/', 'https://p2.example/', 'https://p3.example/']);
    const sentBefore = t.sent.length;
    const res = await post(admin, `/api/v1/admin/users/${u.userId}/plan`, { planId: 'tiny' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ planId: 'tiny', activeMonitors: 2 });
    expect((await monitorRows(u.monitorIds)).map((m) => m.suspended_reason)).toEqual([null, null, 'over_quota']);
    const mail = t.sent.slice(sentBefore).find((m) => m.to === u.email);
    expect(mail?.subject).toBe('1 of your monitors are suspended');
    expect(mail?.text).toContain('Monitor 3');

    await post(admin, `/api/v1/admin/users/${u.userId}/plan`, { planId: 'big' });
    expect((await monitorRows(u.monitorIds)).map((m) => m.suspended_reason)).toEqual([null, null, null]);
    expect((await post(admin, `/api/v1/admin/users/${u.userId}/plan`, { planId: 'nope' })).status).toBe(400);
  });

  it('brings back an over-quota monitor when the owner deletes another one', async () => {
    const u = await userWithMonitors(['https://q1.example/', 'https://q2.example/', 'https://q3.example/']);
    await post(admin, `/api/v1/admin/users/${u.userId}/plan`, { planId: 'tiny' });
    await u.agent.delete(`/api/v1/monitors/${u.monitorIds[0]}`).set('origin', APP_URL);
    expect((await monitorRows(u.monitorIds.slice(1))).map((m) => m.suspended_reason)).toEqual([null, null]);
  });

  it('records suspended time as a pause, so it never counts as downtime', async () => {
    const u = await userWithMonitors(['https://paused-too.example/']);
    const [id] = u.monitorIds;
    await post(u.agent, `/api/v1/monitors/${id}/pause`);
    await post(admin, '/api/v1/admin/blocked-hosts', { host: 'paused-too.example', reason: 'Test' });
    // Paused and suspended at once share one open pause; resuming keeps it open while the block lasts.
    await post(u.agent, `/api/v1/monitors/${id}/resume`);
    const open = () =>
      t.db
        .selectFrom('monitor_pauses')
        .select('id')
        .where('monitor_id', '=', id!)
        .where('resumed_at', 'is', null)
        .execute();
    expect(await open()).toHaveLength(1);
    await admin.delete('/api/v1/admin/blocked-hosts/paused-too.example').set('origin', APP_URL);
    expect(await open()).toHaveLength(0);
  });

  it('refuses a sign-in that races an admin disabling the account', async () => {
    const u = await createSignedInAgent(t);
    await u.agent.get('/api/v1/me');
    // A disable in progress: the profile row is updated and locked until this transaction commits.
    let commit: () => void = () => {};
    let updated: () => void = () => {};
    const isUpdated = new Promise<void>((resolve) => {
      updated = resolve;
    });
    const disabling = t.db.transaction().execute(async (trx) => {
      await trx
        .updateTable('profiles')
        .set({ disabled_at: sql<Date>`now()`, disabled_reason: 'Race' })
        .where('user_id', '=', u.userId)
        .execute();
      updated();
      await new Promise<void>((resolve) => {
        commit = resolve;
      });
    });
    await isUpdated;
    const signIn = request(t.app)
      .post('/api/auth/sign-in/email')
      .set('origin', APP_URL)
      .set('x-forwarded-for', fakeClientIp())
      .send({ email: u.email, password: TEST_PASSWORD })
      .then((res) => res);
    // The sign-in must wait on the row lock rather than read the old, enabled profile.
    try {
      const deadline = performance.now() + 5000;
      for (;;) {
        const { rows } = await sql<{ n: number }>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
        `.execute(t.db);
        if (rows[0]!.n > 0) break;
        if (performance.now() > deadline) throw new Error('the sign-in never waited for the disable');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    } finally {
      commit();
      await disabling;
    }
    const res = await signIn;
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'ACCOUNT_DISABLED' });
  });

  it('brings a monitor back paused when others filled its host up while it was suspended', async () => {
    const u = await userWithMonitors(['https://crowded.example/']);
    await post(admin, `/api/v1/admin/users/${u.userId}/disable`, { reason: 'Checking' });
    // Meanwhile other accounts' monitors take the host's whole budget (30 checks a minute).
    const other = await createSignedInAgent(t);
    await sql`
      INSERT INTO monitors (id, user_id, name, type, url, target_host, config, interval_seconds)
      SELECT gen_random_uuid(), ${other.userId}, 'Filler', 'http', 'https://crowded.example/', 'crowded.example', '{}', 60
      FROM generate_series(1, 30)
    `.execute(t.db);

    await post(admin, `/api/v1/admin/users/${u.userId}/enable`);
    const [m] = await t.db
      .selectFrom('monitors')
      .select(['suspended_reason', 'is_paused'])
      .where('id', '=', u.monitorIds[0]!)
      .execute();
    expect(m).toEqual({ suspended_reason: null, is_paused: true }); // the owner resumes it when there's room
    const [entry] = await auditOf('admin.user.enable', u.userId);
    expect(entry!.details).toMatchObject({ restored: 1, pausedAtHostCap: 1 });
    await t.db.deleteFrom('monitors').where('user_id', '=', other.userId).execute();
  });

  it('never leaves an active monitor on a host blocked while the monitor was being created', async () => {
    const u = await createSignedInAgent(t);
    await u.agent.get('/api/v1/me');
    const [created, blocked] = await Promise.all([
      post(u.agent, '/api/v1/monitors', { name: 'Racer', type: 'http', url: 'https://race.example/' }),
      post(admin, '/api/v1/admin/blocked-hosts', { host: 'race.example', reason: 'Race' }),
    ]);
    expect(blocked.status).toBe(201);
    // Either the create came first and the block suspended it, or the block came first and refused it.
    if (created.status === 201) {
      expect((await monitorRows([created.body.id as string]))[0]!.suspended_reason).toBe('target_blocked');
    } else {
      expect(created.body.error.code).toBe('TARGET_NOT_ALLOWED');
    }
  });

  it("refuses to disable the admin's own account or another admin", async () => {
    expect((await post(admin, `/api/v1/admin/users/${adminId}/disable`, { reason: 'x' })).status).toBe(403);
    const other = await createSignedInAgent(t);
    await other.agent.get('/api/v1/me');
    await t.db.updateTable('profiles').set({ role: 'admin' }).where('user_id', '=', other.userId).execute();
    expect((await post(admin, `/api/v1/admin/users/${other.userId}/disable`, { reason: 'x' })).status).toBe(403);
  });

  it('finds users by email, shows top targets, system health, feedback and the audit log', async () => {
    const u = await userWithMonitors(['https://popular.example/', 'https://popular.example/b']);
    const found = await admin.get('/api/v1/admin/users').query({ q: u.email.slice(0, 12) });
    expect(found.body.items.map((i: { id: string }) => i.id)).toContain(u.userId);
    expect((await admin.get('/api/v1/admin/users').query({ q: '%' })).body.items).toEqual([]);

    const targets = (await admin.get('/api/v1/admin/top-targets')).body.items as TopTargetDto[];
    expect(targets.find((x) => x.host === 'popular.example')).toMatchObject({ monitors: 2, accounts: 1 });

    const fb = await post(u.agent, '/api/v1/feedback', {
      kind: 'idea',
      message: 'Dark mode please',
      page: '/dashboard',
    });
    expect(fb.status).toBe(201);
    const feedback = (await admin.get('/api/v1/admin/feedback')).body.items;
    expect(feedback[0]).toMatchObject({ kind: 'idea', message: 'Dark mode please', userEmail: u.email });

    const system = await admin.get('/api/v1/admin/system');
    expect(system.status).toBe(200);
    expect(system.body).toMatchObject({ outboxPending: expect.any(Number), users: expect.any(Number) });

    const audit = await admin.get('/api/v1/admin/audit').query({ actorId: adminId });
    expect(audit.status).toBe(200);
    expect(audit.body.items.length).toBeGreaterThan(0);
    expect(audit.body.items.every((e: { actorId: string }) => e.actorId === adminId)).toBe(true);
  });
});
