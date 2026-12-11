// Builds the real app against a private test database (section 14.2). Test-only.
import { createMemoryMailer, type KeyRing, type SentEmail } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import pino from 'pino';
import { inject } from 'vitest';
import { createApp } from '../app';
import { createAuth, type Auth } from '../auth';
import { createEventsHub, type EventsHub } from '../live/events-hub';
import { loadEnv } from '../env';
import { buildSecurity } from '../security';
import type { Logger } from '../logger';
import type { ApiMetrics } from '../metrics';

export const APP_URL = 'http://localhost:5173';
export const silentLogger = pino({ level: 'silent' });

export const TEST_ENCRYPTION_KEYS = `test:${Buffer.alloc(32, 7).toString('base64')}`;
export const TEST_SIGNING_SECRET = 'test-signing-secret-that-is-at-least-32-chars';
/** Stands in for Watchdog's public domain, which monitors may never target. */
export const OWN_DOMAIN = 'watchdog.example';

export function testEnv(databaseUrl: string, overrides: Record<string, string> = {}) {
  return loadEnv({
    ENCRYPTION_KEYS: TEST_ENCRYPTION_KEYS,
    ENCRYPTION_KEY_CURRENT: 'test',
    NODE_ENV: 'test',
    APP_URL,
    DATABASE_URL: databaseUrl,
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-long',
    BETTER_AUTH_URL: APP_URL,
    SMTP_URL: 'smtp://localhost:1025',
    EMAIL_FROM_ACCOUNT: 'Watchdog <account@test.example>',
    SIGNING_SECRET: TEST_SIGNING_SECRET,
    TELEGRAM_BOT_USERNAME: 'watchdog_test_bot',
    ...overrides,
  });
}

export type BuiltApp = {
  app: ReturnType<typeof createApp>;
  db: Db;
  auth: Auth;
  keys: KeyRing;
  /** The live-updates hub, with no LISTEN connection unless a test adds one. */
  events: EventsHub;
  /** Every email the app "sent", newest last. */
  sent: SentEmail[];
  destroy: () => Promise<void>;
};

/** The whole app (auth included) against any database URL, with an in-memory mailer. */
export function buildApp(
  databaseUrl: string,
  logger: Logger = silentLogger,
  options: {
    rateLimitPerMinute?: number;
    linkRateLimitPerMinute?: number;
    allowPrivateTargets?: boolean;
    livePingMs?: number;
    contactLimitPerHour?: number;
    publicStatusTtlMs?: number;
    metrics?: ApiMetrics;
    env?: Record<string, string>;
    heartbeatPingsPerMinute?: number;
    pushTestOrigin?: string;
  } = {},
): BuiltApp {
  const env = testEnv(databaseUrl, {
    ...(options.allowPrivateTargets ? { ALLOW_PRIVATE_TARGETS: 'true' } : {}),
    ...options.env,
  });
  const { keys, targetPolicy } = buildSecurity(env, [OWN_DOMAIN]);
  const { db, pool } = createDb(databaseUrl);
  const mailer = createMemoryMailer();
  const auth = createAuth({ pool, db, env, mailer, logger });
  const events = createEventsHub();
  const app = createApp({
    db,
    env,
    logger,
    auth,
    mailer,
    keys,
    targetPolicy,
    events,
    livePingMs: options.livePingMs,
    contactLimitPerHour: options.contactLimitPerHour,
    publicStatusTtlMs: options.publicStatusTtlMs,
    rateLimitPerMinute: options.rateLimitPerMinute,
    linkRateLimitPerMinute: options.linkRateLimitPerMinute,
    metrics: options.metrics,
    heartbeatPingsPerMinute: options.heartbeatPingsPerMinute,
    pushTestOrigin: options.pushTestOrigin,
  });
  return {
    app,
    db,
    auth,
    keys,
    events,
    sent: mailer.sent,
    destroy: async () => {
      events.close();
      await db.destroy();
    },
  };
}

export type TestApp = BuiltApp & { testDb: TestDatabase; close: () => Promise<void> };

export async function createTestApp(options: Parameters<typeof buildApp>[2] = {}): Promise<TestApp> {
  const testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  const built = buildApp(testDb.url, silentLogger, options);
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
