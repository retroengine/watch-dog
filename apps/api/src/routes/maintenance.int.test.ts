import type { MaintenanceWindowDto, UptimeSummaryDto } from '@watchdog/shared';
import { sql } from 'kysely';
import type { Agent } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedInAgent } from '../test/sign-in';
import { APP_URL, createTestApp, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();

async function userWithMonitor(): Promise<{ agent: Agent; userId: string; monitorId: string }> {
  const { agent, userId } = await createSignedInAgent(t);
  const res = await agent
    .post('/api/v1/monitors')
    .set('origin', APP_URL)
    .send({ name: 'Shop homepage', type: 'http', url: 'https://shop.example/' });
  expect(res.status).toBe(201);
  return { agent, userId, monitorId: res.body.id as string };
}

const create = (agent: Agent, body: Record<string, unknown>) =>
  agent.post('/api/v1/maintenance-windows').set('origin', APP_URL).send(body);
const patch = (agent: Agent, id: string, body: Record<string, unknown>) =>
  agent.patch(`/api/v1/maintenance-windows/${id}`).set('origin', APP_URL).send(body);

describe('maintenance windows API', () => {
  it('creates, lists, updates and deletes a window for one monitor', async () => {
    const { agent, monitorId } = await userWithMonitor();
    const created = await create(agent, {
      monitorId,
      startsAt: at(HOUR),
      endsAt: at(2 * HOUR),
      reason: 'Database upgrade',
    });
    expect(created.status).toBe(201);
    const w = created.body as MaintenanceWindowDto;
    expect(w).toMatchObject({ monitorId, monitorName: 'Shop homepage', reason: 'Database upgrade', state: 'upcoming' });

    const list = await agent.get('/api/v1/maintenance-windows');
    expect((list.body.items as MaintenanceWindowDto[]).map((i) => i.id)).toEqual([w.id]);

    const moved = await patch(agent, w.id, { endsAt: at(3 * HOUR) });
    expect(moved.status).toBe(200);
    expect(new Date(moved.body.endsAt as string).getTime()).toBeGreaterThan(new Date(w.endsAt).getTime());

    expect((await agent.delete(`/api/v1/maintenance-windows/${w.id}`).set('origin', APP_URL)).status).toBe(204);
    expect((await agent.get('/api/v1/maintenance-windows')).body.items).toEqual([]);
  });

  it('creates a window for all monitors when monitorId is null', async () => {
    const { agent } = await userWithMonitor();
    const res = await create(agent, { monitorId: null, startsAt: at(HOUR), endsAt: at(2 * HOUR) });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ monitorId: null, monitorName: null, reason: null });
  });

  it('refuses a window that ends before it starts, or lasts more than 7 days', async () => {
    const { agent, monitorId } = await userWithMonitor();
    const backwards = await create(agent, { monitorId, startsAt: at(2 * HOUR), endsAt: at(HOUR) });
    expect(backwards.status).toBe(400);
    expect(backwards.body.error.fields).toEqual({ endsAt: ['A window must end after it starts'] });

    const long = await create(agent, { monitorId, startsAt: at(HOUR), endsAt: at(HOUR + 7 * 24 * HOUR + MIN) });
    expect(long.status).toBe(400);
    expect(long.body.error.fields).toEqual({ endsAt: ['A window can last at most 7 days'] });
  });

  it('refuses a window that starts in the past, so downtime already measured cannot be erased', async () => {
    const { agent, monitorId } = await userWithMonitor();
    const res = await create(agent, { monitorId, startsAt: at(-HOUR), endsAt: at(HOUR) });
    expect(res.status).toBe(400);
    expect(res.body.error.fields).toEqual({ startsAt: ["A window can't start in the past"] });
  });

  it('treats a start a minute ago (clock skew) as now', async () => {
    const { agent, monitorId } = await userWithMonitor();
    const before = Date.now();
    const res = await create(agent, { monitorId, startsAt: at(-MIN), endsAt: at(HOUR) });
    expect(res.status).toBe(201);
    expect(new Date(res.body.startsAt as string).getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(res.body.state).toBe('active');
  });

  it('lets an active window be ended early or extended, but never moves its start', async () => {
    const { agent, monitorId } = await userWithMonitor();
    const { body: w } = (await create(agent, { monitorId, startsAt: at(0), endsAt: at(HOUR) })) as {
      body: MaintenanceWindowDto;
    };
    const earlier = await patch(agent, w.id, { startsAt: at(-30 * MIN) });
    expect(earlier.status).toBe(400);
    expect(earlier.body.error.fields).toEqual({ startsAt: ['A window that has started keeps its start'] });

    const ended = await patch(agent, w.id, { endsAt: at(1000) });
    expect(ended.status).toBe(200);
    expect((await patch(agent, w.id, { endsAt: at(2 * HOUR) })).status).toBe(200);
  });

  it('keeps an ended window as history: only its reason can change', async () => {
    const { agent, userId, monitorId } = await userWithMonitor();
    const row = await t.db
      .insertInto('maintenance_windows')
      .values({
        user_id: userId,
        monitor_id: monitorId,
        starts_at: new Date(Date.now() - 3 * HOUR),
        ends_at: new Date(Date.now() - 2 * HOUR),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const extended = await patch(agent, row.id, { endsAt: at(HOUR) });
    expect(extended.status).toBe(400);
    expect(extended.body.error.fields).toEqual({ endsAt: ["An ended window can't be changed"] });
    const renamed = await patch(agent, row.id, { reason: 'Planned DNS move' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ reason: 'Planned DNS move', state: 'ended' });
  });

  it("returns 404 for another user's monitor and another user's window", async () => {
    const alice = await userWithMonitor();
    const bob = await userWithMonitor();
    const onAlices = await create(bob.agent, { monitorId: alice.monitorId, startsAt: at(HOUR), endsAt: at(2 * HOUR) });
    expect(onAlices.status).toBe(404);

    const { body: w } = (await create(alice.agent, { monitorId: null, startsAt: at(HOUR), endsAt: at(2 * HOUR) })) as {
      body: MaintenanceWindowDto;
    };
    expect((await patch(bob.agent, w.id, { reason: 'mine now' })).status).toBe(404);
    expect((await bob.agent.delete(`/api/v1/maintenance-windows/${w.id}`).set('origin', APP_URL)).status).toBe(404);
    expect((await bob.agent.get('/api/v1/maintenance-windows')).body.items).toEqual([]);
  });

  it('leaves time inside a window out of the dashboard summary', async () => {
    const { agent, userId, monitorId } = await userWithMonitor();
    await t.db
      .updateTable('monitors')
      .set({ created_at: sql<Date>`now() - interval '4 hours'` })
      .where('id', '=', monitorId)
      .execute();
    // A one-hour outage, entirely inside a window.
    await t.db
      .insertInto('incidents')
      .values({
        monitor_id: monitorId,
        user_id: userId,
        started_at: new Date(Date.now() - 3 * HOUR),
        confirmed_at: new Date(Date.now() - 3 * HOUR + MIN),
        resolved_at: new Date(Date.now() - 2 * HOUR),
        cause: 'timeout',
        in_maintenance: true,
      })
      .execute();
    const summary = async () => ((await agent.get('/api/v1/stats/summary')).body as UptimeSummaryDto).uptime['24h'];
    expect(await summary()).toBeCloseTo(0.75, 3); // 1 hour down out of 4

    await t.db
      .insertInto('maintenance_windows')
      .values({
        user_id: userId,
        monitor_id: null,
        starts_at: new Date(Date.now() - 3.5 * HOUR),
        ends_at: new Date(Date.now() - 1.5 * HOUR),
      })
      .execute();
    expect(await summary()).toBe(1);
  });
});
