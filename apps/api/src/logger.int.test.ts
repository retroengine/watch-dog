import { Writable } from 'node:stream';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { createLogger } from './logger';
import { createTestApp, testEnv, type TestApp } from './test/test-app';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

describe('request logs', () => {
  it('are JSON with the request id and redact cookies and authorization headers', async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(...chunk.toString().split('\n').filter(Boolean));
        done();
      },
    });
    const app = createApp({ db: t.db, env: testEnv(t.testDb.url), logger: createLogger('info', sink) });
    await request(app)
      .get('/api/nope')
      .set('x-request-id', 'log-test-1')
      .set('authorization', 'Bearer super-secret')
      .set('cookie', 'session=also-secret');

    const entry = lines.map((l) => JSON.parse(l)).find((e) => e.req?.id === 'log-test-1');
    expect(entry).toBeDefined();
    expect(entry.req.headers.authorization).toBe('[redacted]');
    expect(entry.req.headers.cookie).toBe('[redacted]');
    expect(lines.join('\n')).not.toMatch(/super-secret|also-secret/);
  });
});
