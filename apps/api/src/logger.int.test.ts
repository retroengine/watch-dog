import { Writable } from 'node:stream';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from './logger';
import { fakeClientIp } from './test/sign-in';
import { APP_URL, buildApp, createTestApp, waitFor, type TestApp } from './test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

function captureLogs() {
  const lines: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(...chunk.toString().split('\n').filter(Boolean));
      done();
    },
  });
  return { lines, logger: createLogger('info', sink) };
}

describe('request logs', () => {
  it('never contain the password, verification or reset tokens, or the session cookie across a full auth flow', async () => {
    const { lines, logger } = captureLogs();
    const built = buildApp(t.testDb.url, logger);
    try {
      const agent = request.agent(built.app).set('x-forwarded-for', fakeClientIp()).set('origin', APP_URL);
      const email = 'log-flow@test.example';
      const password = 'never-log-this-passphrase';
      await agent.post('/api/auth/sign-up/email').send({ email, password, name: 'Log' }).expect(200);
      const verify = await waitFor(() => built.sent.find((m) => m.to === email));
      const verifyUrl = new URL(/https?:\/\/\S+/.exec(verify.text)![0]);
      await agent.get(`${verifyUrl.pathname}${verifyUrl.search}`);
      const signIn = await agent.post('/api/auth/sign-in/email').send({ email, password }).expect(200);
      await agent.get('/api/v1/me').expect(200);

      await agent.post('/api/auth/request-password-reset').send({ email, redirectTo: '/r' }).expect(200);
      const reset = await waitFor(() => built.sent.find((m) => m.to === email && m.subject.includes('Reset')));
      const resetUrl = new URL(/https?:\/\/\S+/.exec(reset.text)![0]);
      await agent.get(`${resetUrl.pathname}${resetUrl.search}`);

      const secrets = [
        password,
        verifyUrl.searchParams.get('token')!,
        resetUrl.pathname.split('/').pop()!,
        ...([] as string[]).concat(signIn.headers['set-cookie'] ?? []).map((c) => c.split(';', 1)[0]!.split('=')[1]!),
      ];
      const logs = lines.join('\n');
      expect(lines.length).toBeGreaterThan(3);
      for (const secret of secrets) {
        expect(secret.length).toBeGreaterThan(8);
        expect(logs).not.toContain(secret);
      }
    } finally {
      await built.destroy();
    }
  });

  it('are JSON with the request id and redact cookies and authorization headers', async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(...chunk.toString().split('\n').filter(Boolean));
        done();
      },
    });
    const built = buildApp(t.testDb.url, createLogger('info', sink));
    await request(built.app)
      .get('/api/nope')
      .set('x-request-id', 'log-test-1')
      .set('authorization', 'Bearer super-secret')
      .set('cookie', 'session=also-secret');

    const entry = lines.map((l) => JSON.parse(l)).find((e) => e.req?.id === 'log-test-1');
    expect(entry).toBeDefined();
    expect(entry.req.headers.authorization).toBe('[redacted]');
    expect(entry.req.headers.cookie).toBe('[redacted]');
    expect(lines.join('\n')).not.toMatch(/super-secret|also-secret/);
    await built.destroy();
  });
});
