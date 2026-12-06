import { randomUUID } from 'node:crypto';
import { enqueueAlert, openChannelConfig, signLink } from '@watchdog/core';
import { sql } from 'kysely';
import request, { type Agent } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent } from '../test/sign-in';
import { APP_URL, buildApp, createTestApp, OWN_DOMAIN, TEST_SIGNING_SECRET, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

const DISCORD = 'https://discord.com/api/webhooks/123456789012345678/AbC-def_GhIjK-secret-token-a91f';
const SLACK = 'https://hooks.slack.com/services/T000/B000/XXXXsecretXXXXb2c3';

const post = (agent: Agent, path: string, body: object) => agent.post(path).set('origin', APP_URL).send(body);
const createChannel = (agent: Agent, body: object) => post(agent, '/api/v1/channels', body);

async function user() {
  const signedIn = await createSignedInAgent(t);
  // The first API request creates the profile, and with it the account email channel.
  const { body } = await signedIn.agent.get('/api/v1/channels');
  return { ...signedIn, accountChannelId: body.items[0].id as string };
}

async function monitorOf(agent: Agent, channelIds?: string[]) {
  const res = await post(agent, '/api/v1/monitors', {
    name: 'Shop homepage',
    type: 'http',
    url: 'https://shop.example/',
    ...(channelIds && { channelIds }),
  });
  expect(res.status).toBe(201);
  return res.body as { id: string; channelIds: string[] };
}

describe('channels API', () => {
  it('starts every account with one verified "Account email" channel, masked', async () => {
    const { agent, email } = await createSignedInAgent(t);
    const res = await agent.get('/api/v1/channels');
    expect(res.body.items).toEqual([
      expect.objectContaining({ type: 'email', label: 'Account email', enabled: true, health: 'ok' }),
    ]);
    expect(res.body.items[0].verifiedAt).not.toBeNull();
    expect(res.body.items[0].display).toBe(`u…@test.example`);
    expect(JSON.stringify(res.body)).not.toContain(email);
  });

  it('accepts only real Discord and Slack webhook URLs', async () => {
    const { agent } = await user();
    expect((await createChannel(agent, { type: 'discord', label: 'Ops', webhookUrl: DISCORD })).status).toBe(201);
    expect(
      (
        await createChannel(agent, {
          type: 'discord',
          label: 'Ops',
          webhookUrl: 'https://discord.evil.example/api/webhooks/1/x',
        })
      ).status,
    ).toBe(400);
    expect(
      (await createChannel(agent, { type: 'discord', label: 'Ops', webhookUrl: `${DISCORD}/../../other` })).status,
    ).toBe(400);
    expect((await createChannel(agent, { type: 'slack', label: 'Team', webhookUrl: SLACK })).status).toBe(201);
    expect(
      (
        await createChannel(agent, {
          type: 'slack',
          label: 'Team',
          webhookUrl: 'http://hooks.slack.com/services/T/B/X',
        })
      ).status,
    ).toBe(400);
  });

  it('refuses webhooks to private addresses or to Watchdog itself with TARGET_NOT_ALLOWED', async () => {
    const { agent } = await user();
    for (const url of ['http://127.0.0.1:8080/hook', 'http://169.254.169.254/latest', `https://${OWN_DOMAIN}/hook`]) {
      const res = await createChannel(agent, { type: 'webhook', label: 'Hook', url });
      expect(res.status, url).toBe(422);
      expect(res.body.error.code).toBe('TARGET_NOT_ALLOWED');
    }
  });

  it('never returns a config unmasked; a webhook secret is shown once, at creation', async () => {
    const { agent } = await user();
    const discord = await createChannel(agent, { type: 'discord', label: 'Ops', webhookUrl: DISCORD });
    expect(discord.body.display).toBe('Discord …/a91f');
    const hook = await createChannel(agent, {
      type: 'webhook',
      label: 'Hook',
      url: 'https://hooks.customer.example/x/tok123',
    });
    expect(hook.body.secret).toMatch(/^whsec_/);
    expect(hook.body.display).toBe('hooks.customer.example/…');

    const list = JSON.stringify((await agent.get('/api/v1/channels')).body);
    for (const secret of ['AbC-def_GhIjK-secret-token', 'tok123', hook.body.secret]) expect(list).not.toContain(secret);
    expect(list).not.toContain('config');

    // Stored encrypted, bound to its row.
    const row = await t.db
      .selectFrom('alert_channels')
      .selectAll()
      .where('id', '=', hook.body.id)
      .executeTakeFirstOrThrow();
    expect(row.config_encrypted).not.toContain('hooks.customer.example');
    expect(openChannelConfig(t.keys, row)).toEqual({
      type: 'webhook',
      url: 'https://hooks.customer.example/x/tok123',
      secret: hook.body.secret,
    });
    expect(() => openChannelConfig(t.keys, { ...row, id: discord.body.id })).toThrow();
  });

  it('answers 404 for another user’s channel, whatever the method', async () => {
    const mine = await user();
    const theirs = await user();
    const path = `/api/v1/channels/${theirs.accountChannelId}`;
    expect((await mine.agent.patch(path).set('origin', APP_URL).send({ label: 'Mine now' })).status).toBe(404);
    expect((await mine.agent.delete(path).set('origin', APP_URL)).status).toBe(404);
    expect(
      (await post(mine.agent, '/api/v1/test-runs', { kind: 'channel', channelId: theirs.accountChannelId })).status,
    ).toBe(404);
    const monitor = await monitorOf(mine.agent);
    expect(
      (
        await mine.agent
          .put(`/api/v1/monitors/${monitor.id}/channels`)
          .set('origin', APP_URL)
          .send({ channelIds: [theirs.accountChannelId] })
      ).status,
    ).toBe(404);
    const row = await t.db
      .selectFrom('alert_channels')
      .select('label')
      .where('id', '=', theirs.accountChannelId)
      .executeTakeFirstOrThrow();
    expect(row.label).toBe('Account email');
  });

  it('refuses to attach an unverified channel with CHANNEL_NOT_VERIFIED', async () => {
    const { agent, accountChannelId } = await user();
    const discord = await createChannel(agent, { type: 'discord', label: 'Ops', webhookUrl: DISCORD });
    expect(discord.body.verifiedAt).toBeNull();
    const monitor = await monitorOf(agent);
    expect(monitor.channelIds).toEqual([accountChannelId]); // the unverified one isn't attached by default

    const put = await agent
      .put(`/api/v1/monitors/${monitor.id}/channels`)
      .set('origin', APP_URL)
      .send({ channelIds: [accountChannelId, discord.body.id] });
    expect(put.status).toBe(422);
    expect(put.body.error.code).toBe('CHANNEL_NOT_VERIFIED');
    const create = await post(agent, '/api/v1/monitors', {
      name: 'API',
      type: 'http',
      url: 'https://api.example/',
      channelIds: [discord.body.id],
    });
    expect(create.body.error.code).toBe('CHANNEL_NOT_VERIFIED');

    await t.db
      .updateTable('alert_channels')
      .set({ verified_at: sql<Date>`now()` })
      .where('id', '=', discord.body.id)
      .execute();
    const ok = await agent
      .put(`/api/v1/monitors/${monitor.id}/channels`)
      .set('origin', APP_URL)
      .send({ channelIds: [discord.body.id] });
    expect(ok.body.channelIds).toEqual([discord.body.id]);
    expect((await agent.get(`/api/v1/monitors/${monitor.id}`)).body.channelIds).toEqual([discord.body.id]);
  });

  it('renames, disables and deletes a channel', async () => {
    const { agent, accountChannelId } = await user();
    const path = `/api/v1/channels/${accountChannelId}`;
    const res = await agent.patch(path).set('origin', APP_URL).send({ label: 'Me', enabled: false });
    expect(res.body).toMatchObject({ label: 'Me', enabled: false });
    expect((await agent.delete(path).set('origin', APP_URL)).status).toBe(204);
    expect((await agent.get('/api/v1/channels')).body.items).toEqual([]);
  });

  it('refuses a channel type the plan doesn’t include', async () => {
    const { agent, userId } = await user();
    await sql`INSERT INTO plans (id, name, max_monitors, min_interval_seconds, max_status_pages, channel_types, raw_retention_days, rollup_retention_days)
              VALUES ('test-email-only', 'Email only', 5, 300, 1, ARRAY['email'], 30, 365) ON CONFLICT (id) DO NOTHING`.execute(
      t.db,
    );
    await t.db.updateTable('profiles').set({ plan_id: 'test-email-only' }).where('user_id', '=', userId).execute();
    const res = await createChannel(agent, { type: 'discord', label: 'Ops', webhookUrl: DISCORD });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CHANNEL_TYPE_NOT_IN_PLAN');
  });

  it('creates a Telegram link code that expires in 10 minutes', async () => {
    const { agent, userId } = await user();
    const res = await post(agent, '/api/v1/channels/telegram/link', { label: 'My phone' });
    expect(res.status).toBe(201);
    expect(res.body.url).toBe(`https://t.me/watchdog_test_bot?start=${res.body.code}`);
    expect(res.body.code).toMatch(/^[A-Z2-9]{8}$/);
    const row = await t.db
      .selectFrom('telegram_link_codes')
      .selectAll()
      .where('code', '=', res.body.code)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ user_id: userId, label: 'My phone', used_at: null });
    const minutes = (row.expires_at.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9);
    expect(minutes).toBeLessThanOrEqual(10);
  });
});

describe('signed links', () => {
  async function deliveryFor() {
    const u = await user();
    const monitor = await monitorOf(u.agent);
    await enqueueAlert(t.db, {
      kind: 'down',
      userId: u.userId,
      monitorId: monitor.id,
      incidentId: null,
      payload: { monitor: { id: monitor.id, name: 'Shop homepage', url: 'https://shop.example/' } },
    });
    const d = await t.db
      .selectFrom('alert_deliveries as d')
      .innerJoin('alert_events as e', 'e.id', 'd.event_id')
      .select('d.id')
      .where('e.monitor_id', '=', monitor.id)
      .executeTakeFirstOrThrow();
    return { ...u, deliveryId: d.id };
  }
  const useful = (id: string) =>
    t.db.selectFrom('alert_deliveries').select('useful').where('id', '=', id).executeTakeFirstOrThrow();

  it('records feedback on POST with a valid token, without a session; a GET only describes', async () => {
    const { deliveryId } = await deliveryFor();
    const token = signLink(TEST_SIGNING_SECRET, 'feedback', deliveryId);
    const anonymous = t.app;

    const info = await request(anonymous).get('/api/v1/alerts/feedback').query({ token });
    expect(info.status).toBe(200);
    expect(info.body).toEqual({ kind: 'down', monitorName: 'Shop homepage', useful: null });
    expect((await useful(deliveryId)).useful).toBeNull();

    const res = await request(anonymous)
      .post('/api/v1/alerts/feedback')
      .set('origin', APP_URL)
      .send({ token, useful: true });
    expect(res.status).toBe(204);
    expect((await useful(deliveryId)).useful).toBe(true);
  });

  it('refuses tampered, foreign-purpose and expired tokens, and POSTs from other origins', async () => {
    const { deliveryId } = await deliveryFor();
    const good = signLink(TEST_SIGNING_SECRET, 'feedback', deliveryId);
    const wrongPurpose = signLink(TEST_SIGNING_SECRET, 'verify_channel', deliveryId);
    const expired = signLink(TEST_SIGNING_SECRET, 'feedback', deliveryId, new Date(Date.now() - 31 * 24 * 3600_000));
    const otherSecret = signLink('another-secret-of-sufficient-length-here', 'feedback', deliveryId);
    for (const token of [`${good}x`, wrongPurpose, expired, otherSecret]) {
      const res = await request(t.app)
        .post('/api/v1/alerts/feedback')
        .set('origin', APP_URL)
        .send({ token, useful: false });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('LINK_CODE_EXPIRED');
    }
    const crossSite = await request(t.app).post('/api/v1/alerts/feedback').send({ token: good, useful: false });
    expect(crossSite.status).toBe(403);
    expect((await useful(deliveryId)).useful).toBeNull();
  });

  it('verifies an email channel through the link in its test email', async () => {
    const { agent } = await user();
    const channel = await createChannel(agent, { type: 'email', label: 'Team inbox', address: 'team@test.example' });
    expect(channel.body.verifiedAt).toBeNull();
    const token = signLink(TEST_SIGNING_SECRET, 'verify_channel', channel.body.id);
    const res = await request(t.app).post('/api/v1/channels/verify').set('origin', APP_URL).send({ token });
    expect(res.body).toEqual({ label: 'Team inbox' });
    const after = (await agent.get('/api/v1/channels')).body.items.find(
      (c: { id: string }) => c.id === channel.body.id,
    );
    expect(after.verifiedAt).not.toBeNull();
  });
  it('refuses a feedback token at /channels/verify, and a verify link for anything but an email channel', async () => {
    const { agent } = await user();
    const email = await createChannel(agent, { type: 'email', label: 'Team inbox', address: 'team-2@test.example' });
    const discord = await createChannel(agent, { type: 'discord', label: 'Ops', webhookUrl: DISCORD });
    for (const token of [
      signLink(TEST_SIGNING_SECRET, 'feedback', email.body.id), // right channel, wrong purpose
      signLink(TEST_SIGNING_SECRET, 'verify_channel', discord.body.id), // Discord is verified by a test, not a link
    ]) {
      const res = await request(t.app).post('/api/v1/channels/verify').set('origin', APP_URL).send({ token });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('LINK_CODE_EXPIRED');
    }
    const items = (await agent.get('/api/v1/channels')).body.items as Array<{ id: string; verifiedAt: string | null }>;
    for (const id of [email.body.id, discord.body.id]) expect(items.find((c) => c.id === id)?.verifiedAt).toBeNull();
  });

  it('limits signed-link requests per IP address, so tokens can’t be guessed at speed', async () => {
    const limited = buildApp(t.testDb.url, undefined, { linkRateLimitPerMinute: 3 });
    const forged = signLink('another-secret-of-sufficient-length-here', 'feedback', randomUUID());
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) {
        statuses.push((await request(limited.app).get('/api/v1/alerts/feedback').query({ token: forged })).status);
      }
      expect(statuses).toEqual([422, 422, 422, 429]);
    } finally {
      await limited.destroy();
    }
  });
});

describe('channel tests from the API', () => {
  const testChannel = (agent: Agent, channelId: string) =>
    post(agent, '/api/v1/test-runs', { kind: 'channel', channelId });
  /** The worker would finish these; finishing them here keeps the active-runs cap out of the way. */
  const finishAll = (userId: string) =>
    t.db.updateTable('test_runs').set({ status: 'done' }).where('user_id', '=', userId).execute();

  it('sends at most 3 confirmation emails a day to one unconfirmed address', async () => {
    const { agent, userId } = await user();
    const email = await createChannel(agent, { type: 'email', label: 'Team inbox', address: 'team-3@test.example' });
    for (let i = 0; i < 3; i++) {
      expect((await testChannel(agent, email.body.id)).status).toBe(202);
      await finishAll(userId);
    }
    const fourth = await testChannel(agent, email.body.id);
    expect(fourth.status).toBe(429);
    expect(fourth.body.error).toMatchObject({
      code: 'RATE_LIMITED',
      message: 'You can send 3 confirmation emails a day to one address.',
    });
  });

  it('tests any other channel at most 5 times an hour, counted per channel', async () => {
    const { agent, userId } = await user();
    const first = await createChannel(agent, { type: 'discord', label: 'Ops', webhookUrl: DISCORD });
    const second = await createChannel(agent, { type: 'slack', label: 'Team', webhookUrl: SLACK });
    for (let i = 0; i < 5; i++) {
      expect((await testChannel(agent, first.body.id)).status).toBe(202);
      await finishAll(userId);
    }
    const sixth = await testChannel(agent, first.body.id);
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.message).toBe('You can test a channel 5 times an hour.');
    expect((await testChannel(agent, second.body.id)).status).toBe(202);
  });
});
