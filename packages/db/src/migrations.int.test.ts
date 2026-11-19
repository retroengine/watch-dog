import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createDb } from './create-db';
import { migrateToLatest } from './migrate';
import { migrations } from './migrations';
import { createTestDatabase, type TestDatabase } from './testing';

let empty: TestDatabase;

beforeAll(async () => {
  empty = await createTestDatabase(inject('templateDatabaseUrl'), { empty: true });
});
afterAll(() => empty.drop());

describe('migrations', () => {
  it('apply in order to an empty database, then a second run applies nothing', async () => {
    const first = await migrateToLatest(empty.url);
    expect(first.map((r) => [r.migrationName, r.status])).toEqual(
      Object.keys(migrations).map((name) => [name, 'Success']),
    );
    expect(await migrateToLatest(empty.url)).toEqual([]);
  });

  it('create the free plan with the launch limits', async () => {
    const { db } = createDb(empty.url);
    try {
      await migrateToLatest(empty.url);
      const free = await db.selectFrom('plans').selectAll().where('id', '=', 'free').executeTakeFirstOrThrow();
      expect(free).toMatchObject({ name: 'Free', max_monitors: 20, min_interval_seconds: 300, max_status_pages: 1 });
      expect(free.channel_types).toEqual(['email', 'telegram', 'discord', 'slack', 'webhook', 'push']);
    } finally {
      await db.destroy();
    }
  });

  it('run sessions in UTC and parse BIGINT as a number', async () => {
    const { db } = createDb(empty.url);
    try {
      const tz = await sql<{ tz: string }>`SELECT current_setting('TimeZone') AS tz`.execute(db);
      expect(tz.rows[0]?.tz).toBe('UTC');
      const big = await sql<{ n: number }>`SELECT 9007199254740991::bigint AS n`.execute(db);
      expect(big.rows[0]?.n).toBe(Number.MAX_SAFE_INTEGER);
    } finally {
      await db.destroy();
    }
  });
});
