import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent } from '../test/sign-in';
import { APP_URL, createTestApp, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

async function monitorWithChecks(count: number) {
  const signedIn = await createSignedInAgent(t);
  const { body } = await signedIn.agent
    .post('/api/v1/monitors')
    .set('origin', APP_URL)
    .send({ name: 'c', type: 'http', url: 'https://checks.example/' });
  for (let i = 0; i < count; i++) {
    await sql`INSERT INTO checks (monitor_id, checked_at, ok, status_code, total_ms)
              VALUES (${body.id}, now() - make_interval(mins => ${i}), ${i % 3 !== 0}, 200, ${100 + i})`.execute(t.db);
  }
  return { ...signedIn, monitorId: body.id as string };
}

describe('GET /api/v1/monitors/:id/checks', () => {
  it('returns checks newest first and pages through them with a cursor', async () => {
    const { agent, monitorId } = await monitorWithChecks(25);
    const seen: string[] = [];
    let cursor: string | null = null;
    const pages: number[] = [];
    do {
      const query: Record<string, string | number> = { limit: 10, ...(cursor ? { cursor } : {}) };
      const res = await agent.get(`/api/v1/monitors/${monitorId}/checks`).query(query);
      expect(res.status).toBe(200);
      pages.push(res.body.items.length);
      seen.push(...res.body.items.map((c: { checkedAt: string }) => c.checkedAt));
      cursor = res.body.nextCursor;
    } while (cursor);
    expect(pages).toEqual([10, 10, 5]);
    expect(new Set(seen).size).toBe(25);
    expect([...seen].sort().reverse()).toEqual(seen);
  });

  it('returns the check fields in camelCase', async () => {
    const { agent, monitorId } = await monitorWithChecks(1);
    const res = await agent.get(`/api/v1/monitors/${monitorId}/checks`);
    expect(res.body.items[0]).toMatchObject({ ok: false, statusCode: 200, totalMs: 100, region: 'primary' });
    expect(res.body.nextCursor).toBeNull();
  });

  it('answers 404 to another user and 400 for a bad limit or cursor', async () => {
    const { agent, monitorId } = await monitorWithChecks(1);
    const other = await createSignedInAgent(t);
    expect((await other.agent.get(`/api/v1/monitors/${monitorId}/checks`)).status).toBe(404);
    expect((await agent.get(`/api/v1/monitors/${monitorId}/checks`).query({ limit: 500 })).status).toBe(400);
    expect((await agent.get(`/api/v1/monitors/${monitorId}/checks`).query({ cursor: 'garbage' })).status).toBe(400);
  });
});
