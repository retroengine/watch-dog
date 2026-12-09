import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { MONITOR_EVENTS_CHANNEL } from '@watchdog/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listenForEvents } from '../live/listen-events';
import { createSignedInAgent } from '../test/sign-in';
import { buildApp, silentLogger, waitFor, type BuiltApp } from '../test/test-app';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { inject } from 'vitest';

let testDb: TestDatabase;
let t: BuiltApp;
let server: http.Server;
let port: number;
let listener: { stop: () => Promise<void> };

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  t = buildApp(testDb.url, silentLogger, { livePingMs: 50 });
  let connected!: () => void;
  const ready = new Promise<void>((resolve) => (connected = resolve));
  listener = listenForEvents(testDb.url, t.events, silentLogger, { onConnected: connected, baseDelayMs: 20 });
  await ready;
  server = t.app.listen(0);
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await listener.stop();
  t.events.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await t.destroy();
  await testDb.drop();
});

type Received = { event: string; data: string };

/** An SSE client on a real socket: collects events and comment lines as they arrive. */
function openStream(cookie: string) {
  const events: Received[] = [];
  const comments: string[] = [];
  let buffer = '';
  const req = http.get({ port, path: '/api/v1/events', headers: { cookie, accept: 'text/event-stream' } });
  const response = new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>(
    (resolve, reject) => {
      req.on('error', reject);
      req.on('response', (res) => {
        res.setEncoding('utf8');
        if (res.statusCode !== 200) {
          let body = '';
          res.on('data', (c: string) => (body += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
          return;
        }
        res.on('data', (chunk: string) => {
          buffer += chunk;
          let end;
          while ((end = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const lines = block.split('\n');
            if (lines.every((l) => l.startsWith(':'))) comments.push(...lines.map((l) => l.slice(1).trim()));
            const event = lines.find((l) => l.startsWith('event: '))?.slice(7);
            const data = lines.find((l) => l.startsWith('data: '))?.slice(6);
            if (event !== undefined && data !== undefined) events.push({ event, data });
          }
        });
        resolve({ status: 200, headers: res.headers, body: '' });
      });
    },
  );
  let ended = false;
  req.on('response', (res) => res.on('end', () => (ended = true)));
  return { response, events, comments, ended: () => ended, close: () => req.destroy() };
}

async function notify(payload: object) {
  await sql`SELECT pg_notify(${MONITOR_EVENTS_CHANNEL}, ${JSON.stringify(payload)})`.execute(t.db);
}

const event = (userId: string, monitorId = randomUUID()) => ({
  userId,
  monitorId,
  status: 'down',
  degraded: false,
  incidentId: randomUUID(),
  at: new Date().toISOString(),
});

describe('GET /api/v1/events', () => {
  it("delivers a NOTIFY for user A to A's stream and not to B's", async () => {
    const a = await createSignedInAgent(t);
    const b = await createSignedInAgent(t);
    const streamA = openStream(a.cookie);
    const streamB = openStream(b.cookie);
    const res = await streamA.response;
    await streamB.response;
    expect(res.headers['content-type']).toBe('text/event-stream');
    expect(res.headers['cache-control']).toBe('no-cache, no-transform');
    await waitFor(() => (streamA.comments.includes('connected') && streamB.comments.includes('connected')) || undefined);

    const forA = event(a.userId);
    await notify(forA);
    // B's sentinel comes after A's event; if B had received A's, it would arrive first.
    const sentinel = event(b.userId);
    await notify(sentinel);

    await waitFor(() => streamB.events[0]);
    expect(streamA.events).toHaveLength(1);
    expect(streamA.events[0]?.event).toBe('monitor');
    const { userId: _a, ...expectedA } = forA;
    expect(JSON.parse(streamA.events[0]?.data ?? '')).toEqual(expectedA);
    expect(streamB.events).toHaveLength(1);
    expect(JSON.parse(streamB.events[0]?.data ?? '').monitorId).toBe(sentinel.monitorId);
    streamA.close();
    streamB.close();
  });

  it('refuses a sixth open stream for one user with 429', async () => {
    const a = await createSignedInAgent(t);
    const open = Array.from({ length: 5 }, () => openStream(a.cookie));
    for (const s of open) expect((await s.response).status).toBe(200);

    const sixth = await openStream(a.cookie).response;
    expect(sixth.status).toBe(429);
    expect(JSON.parse(sixth.body).error.code).toBe('RATE_LIMITED');

    for (const s of open) s.close();
  });

  it('unsubscribes when the client closes the connection', async () => {
    const a = await createSignedInAgent(t);
    const s = openStream(a.cookie);
    await s.response;
    await waitFor(() => (t.events.streamCount(a.userId) === 1 ? true : undefined));

    s.close();

    await waitFor(() => (t.events.streamCount(a.userId) === 0 ? true : undefined));
  });

  it('sends keep-alive comments while idle', async () => {
    const a = await createSignedInAgent(t);
    const s = openStream(a.cookie);
    await s.response;

    await waitFor(() => (s.comments.filter((c) => c === 'ping').length >= 2 ? true : undefined));
    s.close();
  });

  it('tells open streams to resync after the LISTEN connection is lost and comes back', async () => {
    const a = await createSignedInAgent(t);
    const s = openStream(a.cookie);
    await s.response;
    await waitFor(() => s.comments.includes('connected') || undefined);

    await sql`
      SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE query LIKE 'LISTEN%' AND datname = current_database() AND pid <> pg_backend_pid()
    `.execute(t.db);

    const resync = await waitFor(() => s.events.find((e) => e.event === 'resync'), 5000);
    expect(resync.data).toBe('{}');
    // And it is listening again.
    const after = event(a.userId);
    await notify(after);
    const monitor = await waitFor(() => s.events.find((e) => e.event === 'monitor'), 5000);
    expect(JSON.parse(monitor.data).monitorId).toBe(after.monitorId);
    s.close();
  });

  it('ends open streams when the hub closes for shutdown', async () => {
    const own = buildApp(testDb.url, silentLogger);
    const ownServer = own.app.listen(0);
    const a = await createSignedInAgent(own);
    const events: string[] = [];
    const ended = new Promise<void>((resolve) => {
      http.get(
        { port: (ownServer.address() as AddressInfo).port, path: '/api/v1/events', headers: { cookie: a.cookie } },
        (res) => {
          res.on('data', (c: Buffer) => events.push(c.toString()));
          res.on('end', resolve);
        },
      );
    });
    await waitFor(() => (own.events.streamCount(a.userId) === 1 ? true : undefined));

    own.events.close();

    await ended;
    await new Promise((resolve) => ownServer.close(resolve));
    await own.destroy();
  });

  it('requires a session', async () => {
    const res = await openStream('').response;
    expect(res.status).toBe(401);
  });
});
