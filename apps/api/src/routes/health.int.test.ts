import net from 'node:net';
import { createDb } from '@watchdog/db';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { createTestApp, silentLogger, testEnv, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

describe('health endpoints', () => {
  it('GET /api/health answers 200 ok', async () => {
    const res = await request(t.app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('GET /api/ready answers 200 when the database is reachable', async () => {
    const res = await request(t.app).get('/api/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ready' });
  });

  it('GET /api/ready answers 503 SERVICE_UNAVAILABLE when the pool points at a closed port', async () => {
    const url = `postgres://watchdog:watchdog@127.0.0.1:${await closedPort()}/watchdog`;
    const { db } = createDb(url);
    const app = createApp({ db, env: testEnv(url), logger: silentLogger });
    try {
      const res = await request(app).get('/api/ready');
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
      expect(res.body.error.requestId).toEqual(expect.any(String));
    } finally {
      await db.destroy();
    }
  });
});

async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
