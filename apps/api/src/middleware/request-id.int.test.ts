import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

describe('request IDs', () => {
  it('echo a safe incoming X-Request-Id', async () => {
    const res = await request(t.app).get('/api/nope').set('x-request-id', 'demo-123');
    expect(res.headers['x-request-id']).toBe('demo-123');
    expect(res.body.error.requestId).toBe('demo-123');
  });

  it.each(['<script>', 'a'.repeat(65), 'has space', 'semi;colon'])(
    'replace the unsafe id %j with a UUID',
    async (unsafe) => {
      const res = await request(t.app).get('/api/nope').set('x-request-id', unsafe);
      expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
      expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
    },
  );

  it('generate an id when none is sent', async () => {
    const res = await request(t.app).get('/api/health');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
