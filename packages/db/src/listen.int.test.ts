import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDb, type Db } from './create-db';
import { listen } from './listen';
import { createTestDatabase, type TestDatabase } from './testing';

let testDb: TestDatabase;
let db: Db;
beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
});
afterAll(async () => {
  await db.destroy();
  await testDb.drop();
});

const quiet = { warn: () => {} };

async function until(check: () => boolean, timeoutMs = 5000) {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > deadline) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('listen', () => {
  it('delivers notifications, and reconnects after the connection is killed', async () => {
    const got: string[] = [];
    let connections = 0;
    const l = listen(testDb.url, ['test_channel'], (_c, payload) => got.push(payload), quiet, {
      baseDelayMs: 20,
      onConnected: () => connections++,
    });
    try {
      await until(() => connections === 1);
      await sql`SELECT pg_notify('test_channel', 'first')`.execute(db);
      await until(() => got.includes('first'));

      await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
                WHERE datname = current_database() AND query LIKE 'LISTEN%'`.execute(db);
      await until(() => connections === 2);
      await sql`SELECT pg_notify('test_channel', 'second')`.execute(db);
      await until(() => got.includes('second'));
    } finally {
      await l.stop();
    }
  });

  it('refuses channel names that are not plain identifiers', () => {
    expect(() => listen(testDb.url, ['bad; DROP TABLE x'], () => {}, quiet)).toThrow(/Invalid channel/);
  });
});
