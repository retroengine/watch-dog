import { enqueueAlert } from '@watchdog/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent } from '../test/sign-in';
import { APP_URL, createTestApp, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

/** A signed-in user with one monitor, a verified channel and `count` incidents a day apart, newest open. */
async function userWithIncidents(count: number) {
  const signedIn = await createSignedInAgent(t);
  const { body: monitor } = await signedIn.agent
    .post('/api/v1/monitors')
    .set('origin', APP_URL)
    .send({ name: 'Shop homepage', type: 'http', url: 'https://shop.example/' });
  const channel = await t.db
    .insertInto('alert_channels')
    .values({
      user_id: signedIn.userId,
      type: 'email',
      label: 'Inbox',
      config_encrypted: 'sealed',
      display: 'a…@test.example',
      verified_at: sql<Date>`now()`,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await t.db.insertInto('monitor_channels').values({ monitor_id: monitor.id, channel_id: channel.id }).execute();

  const ids: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const startedAt = new Date(Date.UTC(2026, 11, 6 - i, 10, 5));
    const row = await t.db
      .insertInto('incidents')
      .values({
        monitor_id: monitor.id,
        user_id: signedIn.userId,
        started_at: startedAt,
        confirmed_at: new Date(startedAt.getTime() + 70_000),
        resolved_at: i === 0 ? null : new Date(startedAt.getTime() + 670_000),
        cause: 'timeout',
        snapshot: JSON.stringify({ reason: 'timeout', statusCode: null, headers: {}, bodyPreview: null }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await enqueueAlert(t.db, {
      kind: 'down',
      userId: signedIn.userId,
      monitorId: monitor.id,
      incidentId: row.id,
      payload: { monitor: { id: monitor.id, name: 'Shop homepage', url: 'https://shop.example/' } },
    });
    ids.unshift(row.id); // newest first
  }
  return { ...signedIn, monitorId: monitor.id as string, channelId: channel.id, incidentIds: ids };
}

describe('incidents API', () => {
  it('lists the caller’s incidents newest first, and pages through them with a cursor', async () => {
    const { agent, incidentIds } = await userWithIncidents(3);
    await userWithIncidents(1); // someone else's
    const first = await agent.get('/api/v1/incidents').query({ limit: 2 });
    expect(first.status).toBe(200);
    expect(first.body.items.map((i: { id: string }) => i.id)).toEqual(incidentIds.slice(0, 2));
    expect(first.body.items[0]).toMatchObject({ monitorName: 'Shop homepage', resolvedAt: null, cause: 'timeout' });
    const second = await agent.get('/api/v1/incidents').query({ limit: 2, cursor: first.body.nextCursor });
    expect(second.body.items.map((i: { id: string }) => i.id)).toEqual(incidentIds.slice(2));
    expect(second.body.nextCursor).toBeNull();
  });

  it('lists one monitor’s incidents, and 404s for another user’s monitor', async () => {
    const mine = await userWithIncidents(2);
    const theirs = await userWithIncidents(1);
    const res = await mine.agent.get(`/api/v1/monitors/${mine.monitorId}/incidents`);
    expect(res.body.items).toHaveLength(2);
    expect((await mine.agent.get(`/api/v1/monitors/${theirs.monitorId}/incidents`)).status).toBe(404);
  });

  it('shows one incident with its snapshot and deliveries, owner only', async () => {
    const mine = await userWithIncidents(1);
    const theirs = await userWithIncidents(1);
    const res = await mine.agent.get(`/api/v1/incidents/${mine.incidentIds[0]}`);
    expect(res.status).toBe(200);
    expect(res.body.snapshot).toMatchObject({ reason: 'timeout' });
    expect(res.body.deliveries).toEqual([
      expect.objectContaining({
        kind: 'down',
        status: 'pending',
        channel: { id: mine.channelId, type: 'email', label: 'Inbox' },
      }),
    ]);
    expect((await mine.agent.get(`/api/v1/incidents/${theirs.incidentIds[0]}`)).status).toBe(404);
    expect((await mine.agent.get('/api/v1/incidents/not-a-uuid')).status).toBe(404);
  });

  it('acknowledges an incident once: acknowledging again keeps the first time', async () => {
    const { agent, incidentIds } = await userWithIncidents(1);
    const url = `/api/v1/incidents/${incidentIds[0]}/acknowledge`;
    const first = await agent.post(url).set('origin', APP_URL);
    expect(first.status).toBe(200);
    expect(first.body.acknowledgedAt).not.toBeNull();
    const again = await agent.post(url).set('origin', APP_URL);
    expect(again.status).toBe(200);
    expect(again.body.acknowledgedAt).toBe(first.body.acknowledgedAt);
  });

  it('refuses to acknowledge another user’s incident, or without the app’s Origin', async () => {
    const mine = await userWithIncidents(1);
    const theirs = await userWithIncidents(1);
    expect(
      (await mine.agent.post(`/api/v1/incidents/${theirs.incidentIds[0]}/acknowledge`).set('origin', APP_URL)).status,
    ).toBe(404);
    expect((await mine.agent.post(`/api/v1/incidents/${mine.incidentIds[0]}/acknowledge`)).status).toBe(403);
    const row = await t.db
      .selectFrom('incidents')
      .select('acknowledged_at')
      .where('id', '=', theirs.incidentIds[0] as string)
      .executeTakeFirstOrThrow();
    expect(row.acknowledged_at).toBeNull();
  });
});
