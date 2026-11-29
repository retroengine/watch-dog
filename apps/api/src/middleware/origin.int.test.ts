import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent } from '../test/sign-in';
import { APP_URL, createTestApp, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

describe('Origin check on /api/v1', () => {
  it.each(['POST', 'PATCH', 'PUT', 'DELETE'] as const)(
    'refuses %s without an Origin header with 403 BAD_ORIGIN',
    async (method) => {
      const { agent } = await createSignedInAgent(t);
      const res = await agent[method.toLowerCase() as 'post'](`/api/v1/me`).send({});
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('BAD_ORIGIN');
    },
  );

  it.each(['https://evil.example', 'http://localhost:5173.evil.example', 'null', 'http://localhost:3000'])(
    'refuses a state-changing request from origin %s',
    async (origin) => {
      const { agent } = await createSignedInAgent(t);
      const res = await agent.patch('/api/v1/me').set('origin', origin).send({ name: 'Mallory' });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('BAD_ORIGIN');
    },
  );

  it('lets a state-changing request from APP_URL through', async () => {
    const { agent } = await createSignedInAgent(t);
    const res = await agent.patch('/api/v1/me').set('origin', APP_URL).send({ name: 'Asha' });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Asha');
  });

  it('checks the origin before authentication, so anonymous cross-site posts also get 403', async () => {
    const res = await request(t.app).post('/api/v1/anything').send({});
    expect(res.status).toBe(403);
  });

  it('lets a GET without an Origin header through', async () => {
    const { agent } = await createSignedInAgent(t);
    expect((await agent.get('/api/v1/me')).status).toBe(200);
  });
});
