import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent } from '../test/sign-in';
import { APP_URL, createTestApp, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

const run = (url = 'https://shop.example/') => ({ kind: 'monitor', monitor: { name: 't', type: 'http', url } });

describe('test runs, API side', () => {
  it('queues a run with 202 and lets the owner read it back as queued', async () => {
    const { agent } = await createSignedInAgent(t);
    const res = await agent.post('/api/v1/test-runs').set('origin', APP_URL).send(run());
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), status: 'queued' });
    const got = await agent.get(`/api/v1/test-runs/${res.body.id}`);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ id: res.body.id, status: 'queued', result: null });
  });

  it('refuses a disallowed target before queuing anything', async () => {
    const { agent, userId } = await createSignedInAgent(t);
    const res = await agent.post('/api/v1/test-runs').set('origin', APP_URL).send(run('http://127.0.0.1/'));
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('TARGET_NOT_ALLOWED');
    const queued = await t.db.selectFrom('test_runs').select('id').where('user_id', '=', userId).execute();
    expect(queued).toEqual([]);
  });

  it('stores secret header values sealed, never in plain text', async () => {
    const { agent } = await createSignedInAgent(t);
    const body = run();
    const res = await agent
      .post('/api/v1/test-runs')
      .set('origin', APP_URL)
      .send({
        ...body,
        monitor: { ...body.monitor, secretHeaders: [{ name: 'X-Api-Key', value: 'test-run-secret-777' }] },
      });
    expect(res.status).toBe(202);
    const row = await t.db
      .selectFrom('test_runs')
      .select('input')
      .where('id', '=', res.body.id)
      .executeTakeFirstOrThrow();
    expect(JSON.stringify(row.input)).not.toContain('test-run-secret-777');
  });

  it('refuses a 4th run while three are still queued or running', async () => {
    const { agent } = await createSignedInAgent(t);
    for (let i = 0; i < 3; i++)
      expect((await agent.post('/api/v1/test-runs').set('origin', APP_URL).send(run())).status).toBe(202);
    const res = await agent.post('/api/v1/test-runs').set('origin', APP_URL).send(run());
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });

  it('holds the active-runs cap under 10 parallel requests', async () => {
    const { agent, userId } = await createSignedInAgent(t);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => agent.post('/api/v1/test-runs').set('origin', APP_URL).send(run())),
    );
    expect(results.filter((r) => r.status === 202)).toHaveLength(3);
    const active = await t.db.selectFrom('test_runs').select('id').where('user_id', '=', userId).execute();
    expect(active).toHaveLength(3);
  });

  it('answers the 11th run in a minute with RATE_LIMITED, even when earlier runs have finished', async () => {
    const { agent, userId } = await createSignedInAgent(t);
    for (let i = 0; i < 10; i++) {
      expect((await agent.post('/api/v1/test-runs').set('origin', APP_URL).send(run())).status).toBe(202);
      await t.db.updateTable('test_runs').set({ status: 'done' }).where('user_id', '=', userId).execute();
    }
    const res = await agent.post('/api/v1/test-runs').set('origin', APP_URL).send(run());
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });

  it("answers 404 for another user's run and for unknown ids", async () => {
    const owner = await createSignedInAgent(t);
    const other = await createSignedInAgent(t);
    const { body } = await owner.agent.post('/api/v1/test-runs').set('origin', APP_URL).send(run());
    expect((await other.agent.get(`/api/v1/test-runs/${body.id}`)).status).toBe(404);
    expect((await owner.agent.get(`/api/v1/test-runs/${randomUUID()}`)).status).toBe(404);
  });
});
