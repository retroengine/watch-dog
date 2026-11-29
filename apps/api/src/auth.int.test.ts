import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeClientIp, TEST_PASSWORD } from './test/sign-in';
import { APP_URL, createTestApp, waitFor, type TestApp } from './test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

const newEmail = () => `auth-${randomUUID()}@test.example`;

/** A client with its own address, so Better Auth's per-IP limits apply to it alone. */
function client() {
  return request.agent(t.app).set('x-forwarded-for', fakeClientIp()).set('origin', APP_URL);
}

function emailTo(address: string, subject: string) {
  return waitFor(() => t.sent.find((m) => m.to === address && m.subject.includes(subject)));
}

/** The path and query of the first link in an email, so tests can follow it against the test app. */
function linkIn(text: string): string {
  const match = /https?:\/\/\S+/.exec(text);
  if (!match) throw new Error('no link in email');
  const url = new URL(match[0]);
  return `${url.pathname}${url.search}`;
}

async function signUp(agent: ReturnType<typeof client>, email: string) {
  const res = await agent.post('/api/auth/sign-up/email').send({ email, password: TEST_PASSWORD, name: 'Asha' });
  expect(res.status).toBe(200);
}

describe('email and password auth', () => {
  it('sends a verification email on sign-up, refuses sign-in before verifying, and audits the sign-up', async () => {
    const agent = client();
    const email = newEmail();
    await signUp(agent, email);

    const mail = await emailTo(email, 'Verify your email');
    expect(mail.text).toContain('/api/auth/verify-email?token=');

    const res = await agent.post('/api/auth/sign-in/email').send({ email, password: TEST_PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');

    const audit = await sql<{ action: string }>`
      SELECT a.action FROM audit_log a JOIN "user" u ON u.id = a.target_id WHERE u.email = ${email}
    `.execute(t.db);
    expect(audit.rows.map((r) => r.action)).toContain('user.sign_up');
  });

  it('after verification, signs in with an HttpOnly, SameSite=Lax session cookie', async () => {
    const agent = client();
    const email = newEmail();
    await signUp(agent, email);
    const mail = await emailTo(email, 'Verify your email');
    const verify = await agent.get(linkIn(mail.text));
    expect([200, 302]).toContain(verify.status);

    const res = await agent.post('/api/auth/sign-in/email').send({ email, password: TEST_PASSWORD });
    expect(res.status).toBe(200);
    const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    const session = cookies.find((c) => c.includes('session_token='));
    expect(session).toBeDefined();
    expect(session).toMatch(/;\s*HttpOnly/i);
    expect(session).toMatch(/;\s*SameSite=Lax/i);

    const me = await agent.get('/api/v1/me');
    expect(me.status).toBe(200);
    expect(me.body.email).toBe(email);
  });

  it('rate-limits repeated failed sign-ins from one address, without affecting other addresses', async () => {
    const attacker = client();
    const email = newEmail();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await attacker.post('/api/auth/sign-in/email').send({ email, password: 'wrong-password-123' });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 3).every((s) => s === 401)).toBe(true);
    expect(statuses[3]).toBe(429);

    const other = await client().post('/api/auth/sign-in/email').send({ email, password: 'wrong-password-123' });
    expect(other.status).toBe(401);
  });

  it('resets a forgotten password through the emailed link, and the new password works', async () => {
    const agent = client();
    const email = newEmail();
    await signUp(agent, email);
    await agent.get(linkIn((await emailTo(email, 'Verify your email')).text));

    const ask = await client().post('/api/auth/request-password-reset').send({ email, redirectTo: '/reset-password' });
    expect(ask.status).toBe(200);
    const mail = await emailTo(email, 'Reset your Watchdog password');
    const token = /\/reset-password\/([^/?\s]+)/.exec(mail.text)?.[1];
    expect(token).toBeDefined();

    const newPassword = 'a-brand-new-passphrase';
    const reset = await client().post('/api/auth/reset-password').send({ token, newPassword });
    expect(reset.status).toBe(200);

    const oldPassword = await client().post('/api/auth/sign-in/email').send({ email, password: TEST_PASSWORD });
    expect(oldPassword.status).toBe(401);
    const signIn = await client().post('/api/auth/sign-in/email').send({ email, password: newPassword });
    expect(signIn.status).toBe(200);
  });

  it('answers a reset request the same way for unknown emails', async () => {
    const res = await client().post('/api/auth/request-password-reset').send({ email: newEmail(), redirectTo: '/' });
    expect(res.status).toBe(200);
  });
});
