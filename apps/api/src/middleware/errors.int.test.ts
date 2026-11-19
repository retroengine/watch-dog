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

describe('error responses', () => {
  it('answer an unknown route with 404 NOT_FOUND in the standard shape', async () => {
    const res = await request(t.app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'NOT_FOUND', message: 'Not found', fields: null, requestId: res.headers['x-request-id'] },
    });
  });

  it('answer invalid JSON with 400 VALIDATION_FAILED', async () => {
    const res = await request(t.app).post('/api/nope').set('content-type', 'application/json').send('{"broken": ');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('answer a 200 KB body with 413 PAYLOAD_TOO_LARGE', async () => {
    const res = await request(t.app)
      .post('/api/nope')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ blob: 'x'.repeat(200 * 1024) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('answer an unexpected error with 500 and no stack trace or internal message', async () => {
    // A wrong password makes PostgreSQL fail with 28P01, an error the app doesn't know how to handle.
    const url = new URL(t.testDb.url);
    url.password = 'wrong-password';
    const { db } = createDb(url.toString());
    const app = createApp({ db, env: testEnv(url.toString()), logger: silentLogger });
    try {
      const res = await request(app).get('/api/ready');
      expect(res.status).toBe(500);
      expect(res.body.error).toMatchObject({ code: 'INTERNAL_ERROR', message: 'Something went wrong', fields: null });
      expect(res.text).not.toMatch(/password|authentication|at \w+ \(|node_modules/i);
    } finally {
      await db.destroy();
    }
  });
});
