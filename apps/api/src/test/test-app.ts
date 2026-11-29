// Builds the real app against a private test database (section 14.2). Test-only.
import { createMemoryMailer, type SentEmail } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import pino from 'pino';
import { inject } from 'vitest';
import { createApp } from '../app';
import { createAuth, type Auth } from '../auth';
import { loadEnv } from '../env';
import type { Logger } from '../logger';

export const APP_URL = 'http://localhost:5173';
export const silentLogger = pino({ level: 'silent' });

export function testEnv(databaseUrl: string) {
  return loadEnv({
    NODE_ENV: 'test',
    APP_URL,
    DATABASE_URL: databaseUrl,
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-long',
    BETTER_AUTH_URL: APP_URL,
    SMTP_URL: 'smtp://localhost:1025',
    EMAIL_FROM_ACCOUNT: 'Watchdog <account@test.example>',
  });
}

export type BuiltApp = {
  app: ReturnType<typeof createApp>;
  db: Db;
  auth: Auth;
  /** Every email the app "sent", newest last. */
  sent: SentEmail[];
  destroy: () => Promise<void>;
};

/** The whole app (auth included) against any database URL, with an in-memory mailer. */
export function buildApp(
  databaseUrl: string,
  logger: Logger = silentLogger,
  options: { rateLimitPerMinute?: number } = {},
): BuiltApp {
  const env = testEnv(databaseUrl);
  const { db, pool } = createDb(databaseUrl);
  const mailer = createMemoryMailer();
  const auth = createAuth({ pool, db, env, mailer, logger });
  const app = createApp({ db, env, logger, auth, rateLimitPerMinute: options.rateLimitPerMinute });
  return { app, db, auth, sent: mailer.sent, destroy: () => db.destroy() };
}

export type TestApp = BuiltApp & { testDb: TestDatabase; close: () => Promise<void> };

export async function createTestApp(): Promise<TestApp> {
  const testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  const built = buildApp(testDb.url);
  return {
    ...built,
    testDb,
    close: async () => {
      await built.destroy();
      await testDb.drop();
    },
  };
}

/** Polls until `check` returns a value, or fails after `timeoutMs`. For effects the app doesn't await. */
export async function waitFor<T>(check: () => T | undefined, timeoutMs = 2000): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value !== undefined) return value;
    if (performance.now() > deadline) throw new Error(`waitFor timed out after ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
