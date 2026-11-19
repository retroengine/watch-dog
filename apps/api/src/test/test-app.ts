// Builds the real app against a private test database (section 14.2). Test-only.
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import pino from 'pino';
import { inject } from 'vitest';
import { createApp } from '../app';
import { loadEnv } from '../env';

export const silentLogger = pino({ level: 'silent' });

export function testEnv(databaseUrl: string) {
  return loadEnv({
    NODE_ENV: 'test',
    APP_URL: 'http://localhost:5173',
    DATABASE_URL: databaseUrl,
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-long',
    BETTER_AUTH_URL: 'http://localhost:5173',
    SMTP_URL: 'smtp://localhost:1025',
    EMAIL_FROM_ACCOUNT: 'Watchdog <account@test.example>',
  });
}

export type TestApp = { app: ReturnType<typeof createApp>; db: Db; testDb: TestDatabase; close: () => Promise<void> };

export async function createTestApp(): Promise<TestApp> {
  const testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  const { db } = createDb(testDb.url);
  const app = createApp({ db, env: testEnv(testDb.url), logger: silentLogger });
  return {
    app,
    db,
    testDb,
    close: async () => {
      await db.destroy();
      await testDb.drop();
    },
  };
}
