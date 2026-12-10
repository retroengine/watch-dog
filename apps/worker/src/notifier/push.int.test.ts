import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import {
  createMemoryMailer,
  displayFor,
  enqueueAlert,
  parseKeyRing,
  sealChannelConfig,
  type ChannelConfig,
} from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import { MAX_BODY_BYTES, type ProbeDeps } from '@watchdog/probe';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
import { createNotifier } from './notifier';

let testDb: TestDatabase;
let db: Db;
let target: MockTarget;
let origin: string;
let probe: ProbeDeps;
const keys = parseKeyRing(`t:${Buffer.alloc(32, 5).toString('base64')}`, 't');
const vapid = generateVAPIDKeys();

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
  target = await startMockTarget();
  origin = `https://127.0.0.1:${target.httpsPorts?.good}`;
  probe = {
    resolver: { resolve4: () => Promise.reject(new Error('no dns')), resolve6: () => Promise.resolve([]) },
    policy: { allowPrivateTargets: true, allowAnyPort: true, blockedHosts: new Set() },
    userAgent: 'WatchdogBot/test',
    maxBodyBytes: MAX_BODY_BYTES,
    extraCa: target.caPem ?? undefined,
  };
});
afterAll(async () => {
  await target.close();
  await db.destroy();
  await testDb.drop();
});
beforeEach(() => target.setProvider('push', { mode: 'ok' }));

function notifier() {
  return createNotifier({
    db,
    keys,
    logger: pino({ level: 'silent' }),
    appUrl: 'https://watchdog.test',
    signingSecret: 'push-test-signing-secret-at-least-32-chars',
    random: () => 0.5,
    senders: {
      probe,
      mailer: createMemoryMailer(),
      telegram: null,
      push: {
        vapid: { subject: 'mailto:ops@test.example', publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        testOrigin: origin,
      },
    },
  });
}

/** What a browser's PushManager.subscribe() returns: a real P-256 key and auth secret, so encryption works. */
function subscription(endpoint: string): ChannelConfig {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    type: 'push',
    endpoint,
    keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  };
}

async function pushChannelWithAlert(endpoint: string, kind: 'down' | 'recovered' = 'down') {
  const userId = randomUUID();
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${userId}, 'P', ${`${userId}@test.example`}, true)`.execute(
    db,
  );
  await db.insertInto('profiles').values({ user_id: userId }).execute();
  const monitorId = randomUUID();
  await db
    .insertInto('monitors')
    .values({
      id: monitorId,
      user_id: userId,
      name: 'Shop homepage',
      type: 'http',
      url: 'https://shop.example.in/',
      target_host: 'shop.example.in',
      config: JSON.stringify({}),
      interval_seconds: 300,
      next_check_at: sql<Date>`now() + interval '1 day'`,
    })
    .execute();
  const channelId = randomUUID();
  const config = subscription(endpoint);
  await db
    .insertInto('alert_channels')
    .values({
      id: channelId,
      user_id: userId,
      type: 'push',
      label: 'This device',
      config_encrypted: sealChannelConfig(keys, channelId, config),
      display: displayFor(config),
      verified_at: sql<Date>`now()`,
    })
    .execute();
  await db.insertInto('monitor_channels').values({ monitor_id: monitorId, channel_id: channelId }).execute();
  await enqueueAlert(db, {
    kind,
    userId,
    monitorId,
    incidentId: null,
    payload: {
      monitor: { id: monitorId, name: 'Shop homepage', url: 'https://shop.example.in/' },
      incident: {
        id: randomUUID(),
        startedAt: '2026-12-10T04:35:00.000Z',
        confirmedAt: '2026-12-10T04:36:10.000Z',
        resolvedAt: kind === 'recovered' ? '2026-12-10T04:46:10.000Z' : null,
        cause: 'timeout',
      },
    },
  });
  return channelId;
}

const delivery = (channelId: string) =>
  db.selectFrom('alert_deliveries').selectAll().where('channel_id', '=', channelId).executeTakeFirstOrThrow();
const channel = (id: string) =>
  db.selectFrom('alert_channels').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const pushesTo = (path: string) => target.inbox('push').filter((e) => e.path === path);

describe('web push', () => {
  it('sends an encrypted, VAPID-signed push with high urgency for a down alert', async () => {
    const path = `/${randomUUID()}`;
    const id = await pushChannelWithAlert(`${origin}/fake/push${path}`);
    await notifier().runOnce();

    expect((await delivery(id)).status).toBe('sent');
    const [push, ...more] = pushesTo(path);
    expect(more).toEqual([]);
    expect(push?.headers).toMatchObject({ urgency: 'high', ttl: '86400', 'content-encoding': 'aes128gcm' });
    expect(String(push?.headers.authorization)).toMatch(/^vapid t=.+, k=/);
    expect((push?.body as { size: number }).size).toBeGreaterThan(0);
  });

  it('sends recoveries with normal urgency', async () => {
    const path = `/${randomUUID()}`;
    await pushChannelWithAlert(`${origin}/fake/push${path}`, 'recovered');
    await notifier().runOnce();
    expect(pushesTo(path)[0]?.headers.urgency).toBe('normal');
  });

  it('disables the channel when the push service answers 410 Gone, without retrying', async () => {
    const path = `/${randomUUID()}`;
    const id = await pushChannelWithAlert(`${origin}/fake/push${path}`);
    target.setProvider('push', { mode: '410' });
    await notifier().runOnce();

    expect(await delivery(id)).toMatchObject({ status: 'failed', last_error: 'This browser is no longer subscribed' });
    expect((await channel(id)).enabled).toBe(false);
  });

  it('refuses a stored endpoint that is not a known push service, without sending anything', async () => {
    const before = target.inbox('push').length;
    const id = await pushChannelWithAlert('https://push.evil.example/steal');
    await notifier().runOnce();
    expect(await delivery(id)).toMatchObject({ status: 'failed' });
    expect((await delivery(id)).last_error).toContain('not on a known push service');
    expect(target.inbox('push').length).toBe(before);
  });
});
