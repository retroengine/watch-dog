import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { serveMetrics } from '@watchdog/core';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApiMetrics } from './metrics';
import { createSignedInAgent } from './test/sign-in';
import { buildApp, type BuiltApp } from './test/test-app';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

let testDb: TestDatabase;
let t: BuiltApp;
const metrics = createApiMetrics();

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  t = buildApp(testDb.url, undefined, { metrics });
});
afterAll(async () => {
  await t.destroy();
  await testDb.drop();
});

describe('API /metrics', () => {
  it('serves request metrics by route template, with no ids or URLs in any label', async () => {
    const { agent } = await createSignedInAgent(t);
    await agent.get(`/api/v1/monitors/${randomUUID()}`); // 404 inside a router
    await agent.get('/api/v1/monitors');
    await request(t.app).get('/api/health');
    await request(t.app).get(`/api/v1/public/status/${randomUUID()}`);
    await request(t.app).get(`/nothing/here/${randomUUID()}?u=https://example.com/`);

    const server = await serveMetrics(metrics.registry, 0, '127.0.0.1');
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/metrics`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/plain');
      const body = await res.text();
      expect(body).toContain('http_request_duration_seconds_bucket');
      expect(body).toContain('process_cpu_user_seconds_total');
      expect(body).toContain('nodejs_eventloop_lag_p99_seconds');
      expect(body).toMatch(/route="\/api\/v1\/monitors\/:id",method="GET",status="404"/);
      expect(body).toMatch(/route="\/api\/health",method="GET",status="200"/);
      expect(body).toMatch(/route="unmatched",method="GET",status="404"/);
      expect(body).not.toMatch(UUID);
      expect(body).not.toMatch(/https?:\/\//);
      expect((await fetch(`http://127.0.0.1:${port}/other`)).status).toBe(404);
    } finally {
      server.close();
    }
  });
});
