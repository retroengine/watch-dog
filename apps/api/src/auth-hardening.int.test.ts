import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from './logger';
import { createSignedInAgent, fakeClientIp, TEST_PASSWORD } from './test/sign-in';
import { APP_URL, buildApp, createTestApp, waitFor, type TestApp } from './test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

const client = () => request.agent(t.app).set('x-forwarded-for', fakeClientIp()).set('origin', APP_URL);
const newEmail = () => `hard-${randomUUID()}@test.example`;

describe('Better Auth CSRF protection (on in tests too)', () => {
  it.each([
    ['another site', 'https://evil.example'],
    ['a look-alike', 'http://localhost:5173.evil.example'],
  ])('refuses a cookie-bearing sign-out from %s and keeps the session', async (_label, origin) => {
    const { agent } = await createSignedInAgent(t);
    const res = await agent.post('/api/auth/sign-out').set('origin', origin).send({});
    expect(res.status).toBe(403);
    expect((await agent.get('/api/v1/me')).status).toBe(200);
  });

  it('refuses a cookie-bearing update-user from another site', async () => {
    const { agent } = await createSignedInAgent(t, { name: 'Before' });
    const res = await agent.post('/api/auth/update-user').set('origin', 'https://evil.example').send({ name: 'Pwned' });
    expect(res.status).toBe(403);
    expect((await agent.get('/api/v1/me')).body.name).toBe('Before');
  });
});

describe('request bodies on /api/auth', () => {
  it('refuses a 1 MB sign-up with 413 and creates no user', async () => {
    const email = newEmail();
    const res = await client()
      .post('/api/auth/sign-up/email')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ email, password: TEST_PASSWORD, name: 'x'.repeat(1024 * 1024) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(await t.db.selectFrom('user').where('email', '=', email).select('id').executeTakeFirst()).toBeUndefined();
  });

  it.each([
    ['101 characters', 'x'.repeat(101)],
    ['a control character', 'Asha\u0000Admin'],
    ['only spaces', '   '],
  ])('refuses a sign-up name with %s and creates no user', async (_label, name) => {
    const email = newEmail();
    const res = await client().post('/api/auth/sign-up/email').send({ email, password: TEST_PASSWORD, name });
    expect(res.status).toBe(400);
    expect(await t.db.selectFrom('user').where('email', '=', email).select('id').executeTakeFirst()).toBeUndefined();
  });

  it('refuses the same bad names through update-user, which skips PATCH /me', async () => {
    const { agent } = await createSignedInAgent(t, { name: 'Kept' });
    const res = await agent
      .post('/api/auth/update-user')
      .set('origin', APP_URL)
      .send({ name: 'y'.repeat(101) });
    expect(res.status).toBe(400);
    expect((await agent.get('/api/v1/me')).body.name).toBe('Kept');
  });

  it('stores no image from sign-up', async () => {
    const email = newEmail();
    await client()
      .post('/api/auth/sign-up/email')
      .send({ email, password: TEST_PASSWORD, name: 'Img', image: 'javascript:alert(1)' })
      .expect(200);
    const user = await t.db.selectFrom('user').where('email', '=', email).select('image').executeTakeFirstOrThrow();
    expect(user.image).toBeNull();
  });
});

describe('sessions', () => {
  it('ends every session when the password is reset', async () => {
    const { agent, email } = await createSignedInAgent(t);
    expect((await agent.get('/api/v1/me')).status).toBe(200);

    await client().post('/api/auth/request-password-reset').send({ email, redirectTo: '/r' }).expect(200);
    const mail = await waitFor(() => t.sent.find((m) => m.to === email && m.subject.includes('Reset')));
    const token = /\/reset-password\/([^/?\s]+)/.exec(mail.text)?.[1];
    await client().post('/api/auth/reset-password').send({ token, newPassword: 'another-long-passphrase' }).expect(200);

    expect((await agent.get('/api/v1/me')).status).toBe(401);
  });

  it('refuses a session whose email is no longer verified', async () => {
    const { agent, userId } = await createSignedInAgent(t);
    await t.db.updateTable('user').set({ emailVerified: false }).where('id', '=', userId).execute();
    const res = await agent.get('/api/v1/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });
});

describe('per-user rate limit on /api/v1', () => {
  it('answers 429 RATE_LIMITED with Retry-After past the limit, without affecting other users', async () => {
    const limited = buildApp(t.testDb.url, undefined, { rateLimitPerMinute: 5 });
    try {
      const first = await createSignedInAgent(limited);
      const second = await createSignedInAgent(limited);
      for (let i = 0; i < 5; i++) expect((await first.agent.get('/api/v1/me')).status).toBe(200);

      const res = await first.agent.get('/api/v1/me');
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('RATE_LIMITED');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);

      expect((await second.agent.get('/api/v1/me')).status).toBe(200);
    } finally {
      await limited.destroy();
    }
  });
});

describe('logs', () => {
  it('redact a Referer that carries a reset token', async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    const logged = buildApp(t.testDb.url, createLogger('info', sink));
    try {
      await request(logged.app).get('/api/v1/me').set('referer', `${APP_URL}/reset-password?token=REFERER-SECRET-123`);
      expect(lines.join('')).toContain('"referer":"[redacted]"');
      expect(lines.join('')).not.toContain('REFERER-SECRET-123');
    } finally {
      await logged.destroy();
    }
  });
});
