import { setRoleByEmail } from '@watchdog/core';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent } from '../test/sign-in';
import { createTestApp, silentLogger, type TestApp } from '../test/test-app';
import { errorHandler } from './error-handler';
import { currentUser, requireAdmin, requireUser } from './require-user';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

describe('requireUser', () => {
  it('answers 401 UNAUTHENTICATED without a session cookie', async () => {
    const res = await request(t.app).get('/api/v1/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('answers 401 for a forged session cookie', async () => {
    const res = await request(t.app).get('/api/v1/me').set('cookie', 'better-auth.session_token=forged.value');
    expect(res.status).toBe(401);
  });

  it('creates the profile with the free plan on first use', async () => {
    const { agent, userId } = await createSignedInAgent(t);
    expect(
      await t.db.selectFrom('profiles').where('user_id', '=', userId).selectAll().executeTakeFirst(),
    ).toBeUndefined();

    const res = await agent.get('/api/v1/me');
    expect(res.status).toBe(200);
    const profile = await t.db
      .selectFrom('profiles')
      .where('user_id', '=', userId)
      .selectAll()
      .executeTakeFirstOrThrow();
    expect(profile).toMatchObject({ plan_id: 'free', role: 'user', timezone: 'UTC', disabled_at: null });
  });

  it('rejects a disabled account on its next request with 403 ACCOUNT_DISABLED', async () => {
    const { agent, userId } = await createSignedInAgent(t);
    expect((await agent.get('/api/v1/me')).status).toBe(200);

    await t.db.updateTable('profiles').set({ disabled_at: new Date() }).where('user_id', '=', userId).execute();
    const res = await agent.get('/api/v1/me');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ACCOUNT_DISABLED');
  });
});

describe('requireAdmin', () => {
  // A tiny app with the real middleware; admin routes themselves arrive in M11.
  const adminApp = () =>
    express()
      .get('/admin-only', requireUser(t), requireAdmin, (req, res) => {
        res.json({ id: currentUser(req).id });
      })
      .use(errorHandler(silentLogger));

  it('answers 403 FORBIDDEN for a signed-in non-admin', async () => {
    const { cookie } = await createSignedInAgent(t);
    const res = await request(adminApp()).get('/admin-only').set('cookie', cookie);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('lets an admin through after make-admin, and audits the role change', async () => {
    const { cookie, email, userId } = await createSignedInAgent(t);
    await setRoleByEmail(t.db, email, 'admin', null);
    const res = await request(adminApp()).get('/admin-only').set('cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(userId);

    const audit = await t.db
      .selectFrom('audit_log')
      .select(['action', 'details'])
      .where('target_id', '=', userId)
      .where('action', '=', 'user.role_change')
      .executeTakeFirstOrThrow();
    expect(audit.details).toEqual({ role: 'admin' });
  });
});
