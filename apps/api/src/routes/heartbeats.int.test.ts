import { Writable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import type { HeartbeatMonitorDto, HeartbeatPingDto } from '@watchdog/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from '../logger';
import { createSignedInAgent, fakeClientIp } from '../test/sign-in';
import { APP_URL, buildApp, createTestApp, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

const HOUR = 3600_000;

async function heartbeat(body: Record<string, unknown> = {}) {
  const { agent, userId } = await createSignedInAgent(t);
  const res = await agent
    .post('/api/v1/monitors')
    .set('origin', APP_URL)
    .send({
      type: 'heartbeat',
      name: 'Nightly backup',
      schedule: { kind: 'period', periodSeconds: 3600 },
      graceSeconds: 300,
      ...body,
    });
  expect(res.status).toBe(201);
  const monitor = res.body as HeartbeatMonitorDto;
  return { agent, userId, monitor, token: monitor.heartbeat.token };
}

/** Each test pings from its own address, so the per-IP limit never couples tests. */
function pinger() {
  const ip = fakeClientIp();
  return {
    get: (path: string) => request(t.app).get(path).set('x-forwarded-for', ip),
    post: (path: string, body: string, type = 'text/plain') =>
      request(t.app).post(path).set('x-forwarded-for', ip).set('content-type', type).send(body),
    head: (path: string) => request(t.app).head(path).set('x-forwarded-for', ip),
  };
}

const monitorRow = (id: string) =>
  t.db.selectFrom('monitors').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

describe('heartbeat pings', () => {
  it('creates a heartbeat with a 43-character token and a first deadline one period plus grace away', async () => {
    const before = Date.now();
    const { monitor, token } = await heartbeat();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(monitor).toMatchObject({ type: 'heartbeat', failureThreshold: 1, recoveryThreshold: 1 });
    const row = await monitorRow(monitor.id);
    expect(row.next_check_at.getTime()).toBeGreaterThanOrEqual(before + HOUR + 300_000 - 1000);
    expect(row.next_check_at.getTime()).toBeLessThanOrEqual(Date.now() + HOUR + 300_000 + 1000);
  });

  it('marks the heartbeat up on a ping, stores the ping and moves the deadline to one period plus grace from now', async () => {
    const { agent, monitor, token } = await heartbeat();
    await t.db
      .updateTable('monitors')
      .set({ next_check_at: new Date(Date.now() + 60_000) })
      .where('id', '=', monitor.id)
      .execute();

    const res = await pinger().get(`/hb/${token}`);
    expect(res.status).toBe(200);
    expect(res.text).toBe('OK\n');
    expect(res.headers['content-type']).toContain('text/plain');

    const row = await monitorRow(monitor.id);
    expect(row.status).toBe('up');
    expect(row.last_ping_at).not.toBeNull();
    expect(row.claim_id).toBeNull();
    expect(row.next_check_at.getTime()).toBeGreaterThan(Date.now() + HOUR + 300_000 - 5000);
    const pings = (await agent.get(`/api/v1/monitors/${monitor.id}/pings`)).body as { items: HeartbeatPingDto[] };
    expect(pings.items).toMatchObject([{ kind: 'success', durationMs: null, body: null }]);
  });

  it('opens an incident at once on /fail, with the first line of the body as the message', async () => {
    const { monitor, token } = await heartbeat();
    const res = await pinger().post(
      `/hb/${token}/fail`,
      'disk full\nwhile writing /backups/db.dump',
      'application/x-www-form-urlencoded',
    );
    expect(res.status).toBe(200);

    const row = await monitorRow(monitor.id);
    expect(row.status).toBe('down');
    const incident = await t.db
      .selectFrom('incidents')
      .selectAll()
      .where('monitor_id', '=', monitor.id)
      .executeTakeFirstOrThrow();
    expect(incident.cause).toBe('heartbeat_failed');
    expect(incident.resolved_at).toBeNull();
    const check = await t.db
      .selectFrom('checks')
      .selectAll()
      .where('monitor_id', '=', monitor.id)
      .executeTakeFirstOrThrow();
    expect(check).toMatchObject({ ok: false, failure_reason: 'heartbeat_failed', region: 'ping' });
    expect(check.error_message).toBe('The job reported a failure: disk full');
    const events = await t.db.selectFrom('alert_events').select('kind').where('monitor_id', '=', monitor.id).execute();
    expect(events.map((e) => e.kind)).toEqual(['down']);

    // The next success resolves it.
    expect((await pinger().get(`/hb/${token}`)).status).toBe(200);
    expect((await monitorRow(monitor.id)).status).toBe('up');
    const resolved = await t.db
      .selectFrom('incidents')
      .selectAll()
      .where('id', '=', incident.id)
      .executeTakeFirstOrThrow();
    expect(resolved.resolved_at).not.toBeNull();
  });

  it('records how long the job took when a success follows /start', async () => {
    const { agent, monitor, token } = await heartbeat();
    const p = pinger();
    expect((await p.get(`/hb/${token}/start`)).status).toBe(200);
    // /start alone changes no state.
    expect((await monitorRow(monitor.id)).status).toBe('pending');
    await t.db
      .updateTable('monitors')
      .set({ last_start_at: new Date(Date.now() - 90_000) })
      .where('id', '=', monitor.id)
      .execute();
    expect((await p.get(`/hb/${token}`)).status).toBe(200);

    const pings = ((await agent.get(`/api/v1/monitors/${monitor.id}/pings`)).body as { items: HeartbeatPingDto[] })
      .items;
    expect(pings.map((x) => x.kind)).toEqual(['success', 'start']);
    expect(pings[0]?.durationMs).toBeGreaterThanOrEqual(90_000);
    expect(pings[0]?.durationMs).toBeLessThan(100_000);
  });

  it('expects a cron job at its next run in its own time zone (02:00 in Asia/Kolkata is 20:30 UTC)', async () => {
    const before = new Date();
    const { monitor } = await heartbeat({
      schedule: { kind: 'cron', expression: '0 2 * * *', timezone: 'Asia/Kolkata' },
      graceSeconds: 600,
    });
    let next = Date.UTC(before.getUTCFullYear(), before.getUTCMonth(), before.getUTCDate(), 20, 30);
    if (next <= before.getTime()) next += 24 * HOUR;
    expect((await monitorRow(monitor.id)).next_check_at.getTime()).toBe(next + 600_000);
    expect(monitor.heartbeat.schedule).toEqual({ kind: 'cron', expression: '0 2 * * *', timezone: 'Asia/Kolkata' });
  });

  it('rejects a cron expression with seconds, and one that never runs', async () => {
    const { agent } = await createSignedInAgent(t);
    const create = (expression: string) =>
      agent
        .post('/api/v1/monitors')
        .set('origin', APP_URL)
        .send({ type: 'heartbeat', name: 'Job', schedule: { kind: 'cron', expression, timezone: 'UTC' } });
    const seconds = await create('0 0 2 * * *');
    expect(seconds.status).toBe(400);
    expect(seconds.body.error.fields['schedule.expression']).toBeDefined();
    expect((await create('0 0 30 2 *')).status).toBe(400); // 30 February
  });

  it('answers unknown and malformed tokens with a plain 404', async () => {
    const p = pinger();
    const unknown = await p.get(`/hb/${randomBytes(32).toString('base64url')}`);
    expect(unknown.status).toBe(404);
    expect(unknown.text).toBe('Not found\n');
    expect((await p.get('/hb/not-a-token')).status).toBe(404);
    expect((await p.post(`/hb/${randomBytes(32).toString('base64url')}/fail`, 'x')).status).toBe(404);
  });

  it('accepts HEAD and POST, and keeps the first 10,000 characters of a body', async () => {
    const { agent, monitor, token } = await heartbeat();
    const p = pinger();
    expect((await p.head(`/hb/${token}`)).status).toBe(200);
    expect((await p.post(`/hb/${token}`, 'x'.repeat(20_000))).status).toBe(200);
    expect((await p.post(`/hb/${token}`, JSON.stringify({ rows: 3 }), 'application/json')).status).toBe(200);
    const pings = ((await agent.get(`/api/v1/monitors/${monitor.id}/pings`)).body as { items: HeartbeatPingDto[] })
      .items;
    expect(pings).toHaveLength(3);
    expect(pings[0]?.body).toBe('{"rows":3}');
    expect(pings[1]?.body).toHaveLength(10_000);
    expect(pings[2]?.body).toBeNull();
  });

  it('limits pings to 60 a minute per token, whatever the address', async () => {
    const { token } = await heartbeat();
    for (let i = 0; i < 60; i++) expect((await pinger().get(`/hb/${token}`)).status).toBe(200);
    const res = await pinger().get(`/hb/${token}`);
    expect(res.status).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('limits pings to 60 a minute per address, whatever the token', async () => {
    const p = pinger();
    for (let i = 0; i < 60; i++) expect((await p.get(`/hb/${randomBytes(32).toString('base64url')}`)).status).toBe(404);
    expect((await p.get(`/hb/${randomBytes(32).toString('base64url')}`)).status).toBe(429);
  });

  it('stores a ping to a paused heartbeat without changing its state', async () => {
    const { agent, monitor, token } = await heartbeat();
    expect((await agent.post(`/api/v1/monitors/${monitor.id}/pause`).set('origin', APP_URL)).status).toBe(200);
    expect((await pinger().post(`/hb/${token}/fail`, 'boom')).status).toBe(200);
    const row = await monitorRow(monitor.id);
    expect(row).toMatchObject({ is_paused: true, status: 'pending', consecutive_failures: 0 });
    expect(row.last_ping_at).not.toBeNull();
    expect(await t.db.selectFrom('incidents').select('id').where('monitor_id', '=', monitor.id).execute()).toEqual([]);
  });

  it("returns 404 for another user's pings, and for a monitor that isn't a heartbeat", async () => {
    const { monitor } = await heartbeat();
    const { agent: other } = await createSignedInAgent(t);
    expect((await other.get(`/api/v1/monitors/${monitor.id}/pings`)).status).toBe(404);
    const http = await other
      .post('/api/v1/monitors')
      .set('origin', APP_URL)
      .send({ type: 'http', name: 'Shop', url: 'https://shop.example/' });
    expect((await other.get(`/api/v1/monitors/${http.body.id as string}/pings`)).status).toBe(404);
  });

  it('never writes the token to the access log', async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(...chunk.toString().split('\n').filter(Boolean));
        done();
      },
    });
    const built = buildApp(t.testDb.url, createLogger('info', sink));
    try {
      const token = randomBytes(32).toString('base64url');
      const ip = fakeClientIp();
      await request(built.app).get(`/hb/${token}/fail?x=1`).set('x-forwarded-for', ip).expect(404);
      await request(built.app).get(`/HB/${token}`).set('x-forwarded-for', ip).expect(404);
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.join('\n')).not.toContain(token);
      expect(lines.join('\n')).toContain('/hb/[redacted]/fail');
    } finally {
      await built.destroy();
    }
  });
});
