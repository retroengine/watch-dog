import type { PublicStatusDto, StatusPageDto } from '@watchdog/shared';
import { sql } from 'kysely';
import request, { type Agent } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent, fakeClientIp } from '../test/sign-in';
import { APP_URL, createTestApp, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

let slugCounter = 0;
const newSlug = () => `acme-${Date.now().toString(36)}-${(slugCounter += 1)}`;

async function monitorFor(agent: Agent, name: string, url: string): Promise<string> {
  const res = await agent.post('/api/v1/monitors').set('origin', APP_URL).send({ name, type: 'http', url });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

const createPage = (agent: Agent, body: Record<string, unknown>) =>
  agent.post('/api/v1/status-pages').set('origin', APP_URL).send(body);
const publicStatus = (slug: string) =>
  request(t.app).get(`/api/v1/public/status/${slug}`).set('x-forwarded-for', fakeClientIp());

describe('status pages', () => {
  it('reveals nothing the owner did not choose: no URL, error text, reason, internal name or ID', async () => {
    const { agent, userId } = await createSignedInAgent(t);
    const monitorId = await monitorFor(agent, 'prod-db-admin-panel', 'https://secret-internal.example/admin?token=abc');
    await t.db
      .updateTable('monitors')
      .set({
        status: 'down',
        created_at: sql<Date>`now() - interval '3 days'`,
        last_check_summary: JSON.stringify({
          ok: false,
          reason: 'connection_refused',
          message: 'connect ECONNREFUSED 10.0.0.5:443',
        }),
      })
      .where('id', '=', monitorId)
      .execute();
    const incident = await t.db
      .insertInto('incidents')
      .values({
        monitor_id: monitorId,
        user_id: userId,
        started_at: new Date(Date.now() - 3600_000),
        confirmed_at: new Date(Date.now() - 3500_000),
        cause: 'connection_refused',
        last_error: 'connect ECONNREFUSED 10.0.0.5:443',
        snapshot: JSON.stringify({ headers: { server: 'nginx/1.2.3' }, body: 'stack trace at /srv/app.js' }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await t.db
      .insertInto('maintenance_windows')
      .values({
        user_id: userId,
        monitor_id: monitorId,
        starts_at: new Date(Date.now() + 3600_000),
        ends_at: new Date(Date.now() + 7200_000),
        reason: 'patching 10.0.0.5',
      })
      .execute();
    const slug = newSlug();
    const page = await createPage(agent, {
      slug,
      title: 'Acme status',
      published: true,
      components: [{ monitorId, displayName: 'Website' }],
    });
    expect(page.status).toBe(201);

    const res = await publicStatus(slug);
    expect(res.status).toBe(200);
    const body = res.body as PublicStatusDto;
    expect(body).toMatchObject({
      title: 'Acme status',
      overall: 'major_outage',
      components: [{ name: 'Website', status: 'down' }],
      incidents: [{ component: 'Website', resolvedAt: null }],
      maintenance: [{ components: ['Website'] }],
    });
    expect(body.components[0]?.days).toHaveLength(90);

    const json = JSON.stringify(body);
    for (const secret of [
      'secret-internal',
      'token=abc',
      'http',
      'ECONNREFUSED',
      '10.0.0.5',
      'nginx',
      'stack trace',
      'connection_refused',
      'prod-db-admin-panel',
      monitorId,
      userId,
      incident.id,
      (page.body as StatusPageDto).id,
    ]) {
      expect(json, `public JSON leaks ${secret}`).not.toContain(secret);
    }
    expect(res.headers['cache-control']).toBe('public, max-age=30');
  });

  it('returns 404 for an unpublished page, an unknown slug, and a malformed one', async () => {
    const { agent } = await createSignedInAgent(t);
    const slug = newSlug();
    expect((await createPage(agent, { slug, title: 'Draft' })).status).toBe(201);
    expect((await publicStatus(slug)).status).toBe(404);
    expect((await publicStatus('no-such-page-here')).status).toBe(404);
    expect((await publicStatus('Not_A_Slug')).status).toBe(404);
  });

  it('serves a second request within 30 seconds from memory, without the database', async () => {
    const { agent } = await createSignedInAgent(t);
    const slug = newSlug();
    await createPage(agent, { slug, title: 'Before', published: true });
    expect((await publicStatus(slug)).body.title).toBe('Before');

    // Changed behind the API's back: only a database read would see it.
    await t.db.updateTable('status_pages').set({ title: 'After' }).where('slug', '=', slug).execute();
    expect((await publicStatus(slug)).body.title).toBe('Before');
  });

  it('drops the cached copy when the owner changes the page, so unpublishing takes effect at once', async () => {
    const { agent } = await createSignedInAgent(t);
    const slug = newSlug();
    const { body: page } = (await createPage(agent, { slug, title: 'Live', published: true })) as {
      body: StatusPageDto;
    };
    expect((await publicStatus(slug)).status).toBe(200);
    const res = await agent.patch(`/api/v1/status-pages/${page.id}`).set('origin', APP_URL).send({ published: false });
    expect(res.status).toBe(200);
    expect((await publicStatus(slug)).status).toBe(404);
  });

  it('enforces the slug rules and keeps slugs unique across users', async () => {
    const { agent } = await createSignedInAgent(t);
    for (const slug of ['ab', '-acme', 'acme-', 'Acme', 'acme_shop', 'a'.repeat(41)]) {
      const res = await createPage(agent, { slug, title: 'Shop' });
      expect(res.status, slug).toBe(400);
      expect(res.body.error.fields).toHaveProperty('slug');
    }
    const slug = newSlug();
    expect((await createPage(agent, { slug, title: 'Shop' })).status).toBe(201);
    const { agent: other } = await createSignedInAgent(t);
    const taken = await createPage(other, { slug, title: 'Copycat' });
    expect(taken.status).toBe(400);
    expect(taken.body.error.fields).toEqual({ slug: ['That address is taken'] });
  });

  it("stops at the plan's limit of one page", async () => {
    const { agent } = await createSignedInAgent(t);
    expect((await createPage(agent, { slug: newSlug(), title: 'First' })).status).toBe(201);
    const second = await createPage(agent, { slug: newSlug(), title: 'Second' });
    expect(second.status).toBe(422);
    expect(second.body.error.code).toBe('QUOTA_EXCEEDED');
  });

  it("refuses another user's monitor as a component, and hides another user's page", async () => {
    const alice = await createSignedInAgent(t);
    const bob = await createSignedInAgent(t);
    const alicesMonitor = await monitorFor(alice.agent, 'Shop', 'https://shop.example/');
    const res = await createPage(bob.agent, {
      slug: newSlug(),
      title: 'Not mine',
      components: [{ monitorId: alicesMonitor, displayName: 'Shop' }],
    });
    expect(res.status).toBe(404);

    const { body: page } = (await createPage(alice.agent, { slug: newSlug(), title: 'Alice' })) as {
      body: StatusPageDto;
    };
    expect((await bob.agent.get(`/api/v1/status-pages/${page.id}`)).status).toBe(404);
    expect(
      (await bob.agent.patch(`/api/v1/status-pages/${page.id}`).set('origin', APP_URL).send({ title: 'x' })).status,
    ).toBe(404);
    expect((await bob.agent.delete(`/api/v1/status-pages/${page.id}`).set('origin', APP_URL)).status).toBe(404);
  });

  it('keeps reserved addresses such as "watchdog" for admins, so no one can pose as our own page', async () => {
    const { agent } = await createSignedInAgent(t);
    const res = await createPage(agent, { slug: 'watchdog', title: 'Watchdog is shutting down' });
    expect(res.status).toBe(400);
    expect(res.body.error.fields).toEqual({ slug: ['That address is reserved'] });
    const { body: own } = (await createPage(agent, { slug: newSlug(), title: 'Mine' })) as { body: StatusPageDto };
    const renamed = await agent.patch(`/api/v1/status-pages/${own.id}`).set('origin', APP_URL).send({ slug: 'status' });
    expect(renamed.status).toBe(400);

    const admin = await createSignedInAgent(t);
    await admin.agent.get('/api/v1/me'); // the profile row is created on the first signed-in request
    await t.db.updateTable('profiles').set({ role: 'admin' }).where('user_id', '=', admin.userId).execute();
    const mine = await createPage(admin.agent, { slug: 'watchdog', title: 'Watchdog status' });
    expect(mine.status, JSON.stringify(mine.body)).toBe(201);
  });

  it("never shows another user's monitor, even if a row points at one", async () => {
    const alice = await createSignedInAgent(t);
    const bob = await createSignedInAgent(t);
    const bobsMonitor = await monitorFor(bob.agent, 'Bob internal', 'https://bob.example/');
    const slug = newSlug();
    const { body: page } = (await createPage(alice.agent, { slug, title: 'Alice', published: true })) as {
      body: StatusPageDto;
    };
    // Written straight to the database, past the ownership check: only the reads stand in the way.
    await t.db
      .insertInto('status_page_monitors')
      .values({ status_page_id: page.id, monitor_id: bobsMonitor, display_name: 'Leaked', position: 0 })
      .execute();
    expect(((await publicStatus(slug)).body as PublicStatusDto).components).toEqual([]);
    expect(((await alice.agent.get(`/api/v1/status-pages/${page.id}`)).body as StatusPageDto).components).toEqual([]);
  });

  it('keeps components in the chosen order and lets the owner reorder them', async () => {
    const { agent } = await createSignedInAgent(t);
    const a = await monitorFor(agent, 'A', 'https://a.example/');
    const b = await monitorFor(agent, 'B', 'https://b.example/');
    const slug = newSlug();
    const { body: page } = (await createPage(agent, {
      slug,
      title: 'Order',
      published: true,
      components: [
        { monitorId: a, displayName: 'API' },
        { monitorId: b, displayName: 'Website' },
      ],
    })) as { body: StatusPageDto };
    expect(page.components.map((c) => c.displayName)).toEqual(['API', 'Website']);

    const res = await agent
      .patch(`/api/v1/status-pages/${page.id}`)
      .set('origin', APP_URL)
      .send({
        components: [
          { monitorId: b, displayName: 'Website' },
          { monitorId: a, displayName: 'API' },
        ],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body as StatusPageDto).components.map((c) => c.displayName)).toEqual(['Website', 'API']);
    expect(((await publicStatus(slug)).body as PublicStatusDto).components.map((c) => c.name)).toEqual([
      'Website',
      'API',
    ]);
  });
});
