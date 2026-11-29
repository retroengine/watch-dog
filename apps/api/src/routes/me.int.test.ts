import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent } from '../test/sign-in';
import { APP_URL, createTestApp, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

describe('GET /api/v1/me', () => {
  it('returns the profile, the free plan and usage against its limits', async () => {
    const { agent, userId, email } = await createSignedInAgent(t, { name: 'Asha' });
    const res = await agent.get('/api/v1/me');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: userId,
      email,
      name: 'Asha',
      role: 'user',
      timezone: 'UTC',
      plan: {
        id: 'free',
        name: 'Free',
        maxMonitors: 20,
        minIntervalSeconds: 300,
        maxStatusPages: 1,
        channelTypes: ['email', 'telegram', 'discord', 'slack', 'webhook', 'push'],
      },
      usage: { monitors: { used: 0, allowed: 20 }, statusPages: { used: 0, allowed: 1 } },
    });
  });
});

describe('PATCH /api/v1/me', () => {
  it('updates the name and time zone', async () => {
    const { agent } = await createSignedInAgent(t);
    const res = await agent.patch('/api/v1/me').set('origin', APP_URL).send({ name: 'Ravi', timezone: 'Asia/Kolkata' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Ravi', timezone: 'Asia/Kolkata' });
  });

  it('refuses an unknown time zone with 400 and a field message', async () => {
    const { agent } = await createSignedInAgent(t);
    const res = await agent.patch('/api/v1/me').set('origin', APP_URL).send({ timezone: 'Mars/Olympus' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.fields.timezone).toEqual(['Unknown time zone']);
  });

  it('refuses fields it does not own, such as role', async () => {
    const { agent } = await createSignedInAgent(t);
    const res = await agent.patch('/api/v1/me').set('origin', APP_URL).send({ role: 'admin' });
    expect(res.status).toBe(400);
    expect((await agent.get('/api/v1/me')).body.role).toBe('user');
  });
});

describe('DELETE /api/v1/me', () => {
  it('requires confirm: "DELETE"', async () => {
    const { agent } = await createSignedInAgent(t);
    const res = await agent.delete('/api/v1/me').set('origin', APP_URL).send({ confirm: 'yes' });
    expect(res.status).toBe(400);
    expect((await agent.get('/api/v1/me')).status).toBe(200);
  });

  it("removes the user's rows, ends the session, and audit-logs the deletion", async () => {
    const { agent, userId, email } = await createSignedInAgent(t);
    await agent.get('/api/v1/me'); // creates the profile

    const res = await agent.delete('/api/v1/me').set('origin', APP_URL).send({ confirm: 'DELETE' });
    expect(res.status).toBe(204);

    const left = await sql<{ users: number; sessions: number; accounts: number; profiles: number }>`
      SELECT (SELECT count(*) FROM "user" WHERE id = ${userId})::int AS users,
             (SELECT count(*) FROM session WHERE "userId" = ${userId})::int AS sessions,
             (SELECT count(*) FROM account WHERE "userId" = ${userId})::int AS accounts,
             (SELECT count(*) FROM profiles WHERE user_id = ${userId})::int AS profiles
    `.execute(t.db);
    expect(left.rows[0]).toEqual({ users: 0, sessions: 0, accounts: 0, profiles: 0 });

    const audit = await t.db
      .selectFrom('audit_log')
      .select(['action', 'actor_id', 'request_id', 'details'])
      .where('target_id', '=', userId)
      .where('action', '=', 'user.delete')
      .executeTakeFirstOrThrow();
    expect(audit).toMatchObject({ actor_id: userId, details: { email } });
    expect(audit.request_id).toEqual(expect.any(String));

    expect((await agent.get('/api/v1/me')).status).toBe(401);
  });
});
