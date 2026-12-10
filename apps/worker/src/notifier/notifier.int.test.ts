import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import net, { type AddressInfo } from 'node:net';
import {
  createMemoryMailer,
  displayFor,
  enqueueAlert,
  MailError,
  parseKeyRing,
  sealChannelConfig,
  verifyLink,
  type AlertKind,
  type ChannelConfig,
} from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { startMockTarget, type InboxEntry, type MockTarget } from '@watchdog/mock-target';
import { MAX_BODY_BYTES, type ProbeDeps } from '@watchdog/probe';
import { sql } from 'kysely';
import pino, { type Logger } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createNotifier } from './notifier';

let testDb: TestDatabase;
let db: Db;
let target: MockTarget;
const keys = parseKeyRing(`t:${Buffer.alloc(32, 3).toString('base64')}`, 't');
const SIGNING_SECRET = 'notifier-test-signing-secret-32-chars-long';
const APP = 'https://watchdog.test';
const mailer = createMemoryMailer();

const probe: ProbeDeps = {
  resolver: { resolve4: () => Promise.reject(new Error('no dns')), resolve6: () => Promise.resolve([]) },
  policy: { allowPrivateTargets: true, allowAnyPort: true, blockedHosts: new Set() },
  userAgent: 'WatchdogBot/test',
  maxBodyBytes: MAX_BODY_BYTES,
};

const BOT_TOKEN = '123456:test-token-abcdefghij';

type NotifierOptions = {
  maxPerHour?: number;
  probe?: ProbeDeps;
  logger?: Logger;
  timeoutMs?: number;
  telegramApiBase?: string;
};

function notifier(over: NotifierOptions = {}) {
  return createNotifier({
    db,
    keys,
    logger: over.logger ?? pino({ level: 'silent' }),
    appUrl: APP,
    signingSecret: SIGNING_SECRET,
    random: () => 0.5, // no jitter
    senders: {
      probe: over.probe ?? probe,
      mailer,
      telegram: { apiBase: over.telegramApiBase ?? target.url('/fake/telegram'), token: BOT_TOKEN },
      fakeProvidersUrl: target.url('/fake'),
      ...(over.timeoutMs !== undefined && { timeoutMs: over.timeoutMs }),
    },
    ...(over.maxPerHour !== undefined && { maxPerHour: over.maxPerHour }),
  });
}

/** The production policy, with a resolver that says hook.test is 127.0.0.1 (DNS rebinding, in effect). */
const strictProbe: ProbeDeps = {
  ...probe,
  resolver: {
    resolve4: (host) => (host === 'hook.test' ? Promise.resolve(['127.0.0.1']) : Promise.reject(new Error('no dns'))),
    resolve6: () => Promise.resolve([]),
  },
  policy: { allowPrivateTargets: false, allowAnyPort: true, blockedHosts: new Set() },
};

/** A port nothing listens on, so a connection there is refused. */
async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Polls until `check` returns a value, or fails after `timeoutMs`. */
async function until<T>(check: () => Promise<T | undefined>, timeoutMs = 5000): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (performance.now() > deadline) throw new Error(`until timed out after ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
  target = await startMockTarget({ httpsPorts: false });
});
afterAll(async () => {
  await target.close();
  await db.destroy();
  await testDb.drop();
});
beforeEach(() => {
  for (const p of ['telegram', 'discord', 'slack', 'webhook']) target.setProvider(p, { mode: 'ok' });
  mailer.failWith = null;
});

async function newUser(): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  const email = `${id}@test.example`;
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${id}, 'A', ${email}, true)`.execute(db);
  await db.insertInto('profiles').values({ user_id: id, timezone: 'Asia/Kolkata' }).execute();
  return { id, email };
}

async function newMonitor(userId: string, name = 'Shop homepage'): Promise<string> {
  const id = randomUUID();
  await db
    .insertInto('monitors')
    .values({
      id,
      user_id: userId,
      name,
      type: 'http',
      url: 'https://shop.example.in/',
      target_host: 'shop.example.in',
      config: JSON.stringify({}),
      interval_seconds: 300,
      next_check_at: sql<Date>`now() + interval '1 day'`,
    })
    .execute();
  return id;
}

type Kind = 'telegram' | 'discord' | 'slack' | 'webhook' | 'email';

/** A verified channel of each kind, pointing at its own address on the fake providers. */
function configFor(kind: Kind): ChannelConfig {
  const tag = randomUUID().slice(0, 8);
  switch (kind) {
    case 'telegram':
      return { type: 'telegram', chatId: String(randomInt(1, 2 ** 40)) };
    case 'discord':
      return { type: 'discord', webhookUrl: `https://discord.com/api/webhooks/${randomInt(1, 2 ** 40)}/tok-${tag}` };
    case 'slack':
      return { type: 'slack', webhookUrl: `https://hooks.slack.com/services/T${tag}/B1/X${tag}` };
    case 'webhook':
      return { type: 'webhook', url: target.url(`/fake/webhook/${tag}`), secret: `whsec_${tag}${'x'.repeat(24)}` };
    case 'email':
      return { type: 'email', address: `alerts-${tag}@test.example` };
  }
}

async function addChannel(
  userId: string,
  config: ChannelConfig,
  monitorIds: string[],
  verified = true,
): Promise<string> {
  const id = randomUUID();
  await db
    .insertInto('alert_channels')
    .values({
      id,
      user_id: userId,
      type: config.type,
      label: `My ${config.type}`,
      config_encrypted: sealChannelConfig(keys, id, config),
      display: displayFor(config),
      verified_at: verified ? sql<Date>`now()` : null,
    })
    .execute();
  for (const monitorId of monitorIds) {
    await db.insertInto('monitor_channels').values({ monitor_id: monitorId, channel_id: id }).execute();
  }
  return id;
}

async function alert(userId: string, monitorId: string, kind: AlertKind = 'down', name = 'Shop homepage') {
  await enqueueAlert(db, {
    kind,
    userId,
    monitorId,
    incidentId: null,
    payload: {
      monitor: { id: monitorId, name, url: 'https://shop.example.in/' },
      incident: {
        id: randomUUID(),
        startedAt: '2026-10-22T04:35:00.000Z',
        confirmedAt: '2026-10-22T04:36:10.000Z',
        resolvedAt: kind === 'recovered' ? '2026-10-22T04:46:10.000Z' : null,
        cause: 'timeout',
      },
      check: {
        at: '2026-10-22T04:36:10.000Z',
        ok: false,
        reason: 'timeout',
        message: "The server didn't respond within 10 seconds.",
        statusCode: null,
        totalMs: 10000,
      },
    },
  });
}

const deliveries = (channelId: string) =>
  db.selectFrom('alert_deliveries').selectAll().where('channel_id', '=', channelId).orderBy('created_at').execute();

/** Moves retries forward in time, instead of waiting for them. */
const makeDue = (channelId: string) =>
  db
    .updateTable('alert_deliveries')
    .set({ next_attempt_at: sql<Date>`now()` })
    .where('channel_id', '=', channelId)
    .where('status', '=', 'pending')
    .execute();

const inboxFor = (config: ChannelConfig): InboxEntry[] =>
  target.inbox().filter((e) => {
    if (config.type === 'telegram') return (e.body as { chat_id?: string } | null)?.chat_id === config.chatId;
    if (config.type === 'discord' || config.type === 'slack') return config.webhookUrl.endsWith(e.path);
    if (config.type === 'webhook') return config.url.endsWith(`/fake/webhook${e.path}`);
    return false;
  });

async function queueTest(userId: string, channelId: string): Promise<string> {
  const row = await db
    .insertInto('test_runs')
    .values({ user_id: userId, kind: 'channel', input: JSON.stringify({ channelId }) })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}
const run = (id: string) => db.selectFrom('test_runs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const channel = (id: string) =>
  db.selectFrom('alert_channels').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

/** Section 11.7's verification example, as a receiver would run it. */
function verifyWatchdogSignature(rawBody: string, headers: Record<string, string>, secret: string): boolean {
  const timestamp = Number(headers['x-watchdog-timestamp']);
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const given = (headers['x-watchdog-signature'] ?? '').replace(/^v1=/, '');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(given, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

describe('notifier', () => {
  it('delivers one "down" to Telegram, Discord and a webhook exactly once each, and records latency', async () => {
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const configs = (['telegram', 'discord', 'webhook'] as const).map(configFor);
    const ids = await Promise.all(configs.map((c) => addChannel(user.id, c, [monitor])));
    await alert(user.id, monitor);

    expect(await notifier().runOnce()).toBe(3);
    expect(await notifier().runOnce()).toBe(0); // nothing left: a second pass sends nothing again
    for (const config of configs) expect(inboxFor(config), config.type).toHaveLength(1);
    for (const id of ids) {
      const [d] = await deliveries(id);
      expect(d).toMatchObject({ status: 'sent', attempts: 1, last_error: null });
      expect(d!.latency_ms).toBeGreaterThanOrEqual(0);
    }
    const telegram = inboxFor(configs[0]!)[0]!.body as { text: string; disable_web_page_preview: boolean };
    expect(telegram.text).toContain('[DOWN] Shop homepage');
    expect(telegram.text).toContain('Down since: 22 Oct 2026, 10:05 IST');
    expect(telegram.disable_web_page_preview).toBe(true);
    const discord = inboxFor(configs[1]!)[0]!.body as { allowed_mentions: unknown };
    expect(discord.allowed_mentions).toEqual({ parse: [] });
  });

  it('signs webhooks so the receiver can verify them, with the delivery id in a header', async () => {
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const config = configFor('webhook');
    const channelId = await addChannel(user.id, config, [monitor]);
    await alert(user.id, monitor);
    await notifier().runOnce();

    const [entry] = inboxFor(config);
    const headers = entry!.headers as Record<string, string>;
    const [delivery] = await deliveries(channelId);
    expect(config.type === 'webhook' && verifyWatchdogSignature(entry!.raw, headers, config.secret)).toBe(true);
    expect(verifyWatchdogSignature(entry!.raw.replace('Shop', 'Shoq'), headers, 'whsec_wrong')).toBe(false);
    expect(headers['x-watchdog-delivery']).toBe(delivery!.id);
    expect(headers['x-watchdog-event']).toBe('monitor.down');
    expect(entry!.body).toMatchObject({
      event: 'monitor.down',
      deliveryId: delivery!.id,
      monitor: { id: monitor, name: 'Shop homepage' },
      incident: { cause: 'timeout', message: "The server didn't respond within 10 seconds." },
    });
  });

  it('retries 500s with backoff and sends on the third attempt', async () => {
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const config = configFor('discord');
    const channelId = await addChannel(user.id, config, [monitor]);
    await alert(user.id, monitor);
    target.setProvider('discord', { mode: '500', times: 2 });

    const before = Date.now();
    await notifier().runOnce();
    let [d] = await deliveries(channelId);
    expect(d).toMatchObject({ status: 'pending', attempts: 1, last_error: 'Provider error 500' });
    expect(d!.next_attempt_at.getTime() - before).toBeGreaterThanOrEqual(29_000); // 30 s, no jitter
    expect(await notifier().runOnce()).toBe(0); // not due yet

    await makeDue(channelId);
    await notifier().runOnce();
    [d] = await deliveries(channelId);
    expect(d).toMatchObject({ status: 'pending', attempts: 2 });
    expect(d!.next_attempt_at.getTime() - Date.now()).toBeGreaterThan(100_000); // 120 s

    await makeDue(channelId);
    await notifier().runOnce();
    [d] = await deliveries(channelId);
    expect(d).toMatchObject({ status: 'sent', attempts: 3, last_error: null });
    expect(inboxFor(config)).toHaveLength(3);
  });

  it('waits at least as long as a 429’s retry_after', async () => {
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const config = configFor('telegram');
    const channelId = await addChannel(user.id, config, [monitor]);
    await alert(user.id, monitor);
    target.setProvider('telegram', { mode: '429', times: 1, retryAfter: 900 });

    const before = Date.now();
    await notifier().runOnce();
    const [d] = await deliveries(channelId);
    expect(d).toMatchObject({ status: 'pending', last_error: 'Rate limited by provider' });
    expect(d!.next_attempt_at.getTime() - before).toBeGreaterThanOrEqual(900_000);
  });

  it('fails a 404 at once; three in a row mark the channel broken and email the owner', async () => {
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const config = configFor('slack');
    const channelId = await addChannel(user.id, config, [monitor]);
    target.setProvider('slack', { mode: '404' });

    for (const [i, kind] of (['down', 'reminder', 'recovered'] as const).entries()) {
      await alert(user.id, monitor, kind);
      await notifier().runOnce();
      const channel = await db
        .selectFrom('alert_channels')
        .selectAll()
        .where('id', '=', channelId)
        .executeTakeFirstOrThrow();
      expect(channel.consecutive_failures).toBe(i + 1);
      expect(channel.health).toBe(i < 2 ? 'ok' : 'broken');
    }
    const all = await deliveries(channelId);
    expect(all.map((d) => [d.status, d.attempts])).toEqual([
      ['failed', 1],
      ['failed', 1],
      ['failed', 1],
    ]);
    expect(all[0]!.last_error).toBe('Rejected with 404');

    const owner = mailer.sent.filter((m) => m.to === user.email);
    expect(owner).toHaveLength(1);
    expect(owner[0]).toMatchObject({ stream: 'alerts', subject: '[ACTION NEEDED] Alerts to "My slack" are failing' });
    const audit = await db.selectFrom('audit_log').selectAll().where('target_id', '=', channelId).execute();
    expect(audit.map((a) => a.action)).toEqual(['channel.broken']);

    // A fourth failure doesn't email again.
    await alert(user.id, monitor, 'slow');
    await notifier().runOnce();
    expect(mailer.sent.filter((m) => m.to === user.email)).toHaveLength(1);
  });

  it('sends again a delivery left in "sending" by a notifier that died (at-least-once)', async () => {
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const config = configFor('discord');
    const channelId = await addChannel(user.id, config, [monitor]);
    await alert(user.id, monitor);
    // As if a notifier claimed it a minute ago and crashed before recording anything.
    await db
      .updateTable('alert_deliveries')
      .set({ status: 'sending', attempts: 1, locked_until: sql<Date>`now() - interval '1 second'` })
      .where('channel_id', '=', channelId)
      .execute();

    expect(await notifier().runOnce()).toBe(1);
    const [d] = await deliveries(channelId);
    expect(d).toMatchObject({ status: 'sent', attempts: 2 });
    expect(inboxFor(config)).toHaveLength(1);
  });

  it('leaves a delivery alone while another notifier’s lease on it is still running', async () => {
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const channelId = await addChannel(user.id, configFor('discord'), [monitor]);
    await alert(user.id, monitor);
    await db
      .updateTable('alert_deliveries')
      .set({ status: 'sending', attempts: 1, locked_until: sql<Date>`now() + interval '50 seconds'` })
      .where('channel_id', '=', channelId)
      .execute();
    expect(await notifier().runOnce()).toBe(0);
  });

  it('combines five monitors going down at once on one channel into one summary', async () => {
    const user = await newUser();
    const names = ['Shop', 'API', 'Blog', 'Docs', 'Status'];
    const monitors = await Promise.all(names.map((n) => newMonitor(user.id, n)));
    const config = configFor('telegram');
    const channelId = await addChannel(user.id, config, monitors);
    for (const [i, m] of monitors.entries()) await alert(user.id, m, 'down', names[i]);

    await notifier().runOnce();
    const inbox = inboxFor(config);
    expect(inbox).toHaveLength(1);
    expect((inbox[0]!.body as { text: string }).text).toContain(
      '[DOWN] 5 monitors are down: Shop, API, Blog and 2 more',
    );
    const all = await deliveries(channelId);
    expect(all.every((d) => d.status === 'sent')).toBe(true);
    expect(new Set(all.map((d) => d.sent_at?.toISOString())).size).toBe(1); // one message
  });

  it('skips the 31st message in an hour, and still shows it on the incident', async () => {
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const config = configFor('discord');
    const channelId = await addChannel(user.id, config, [monitor]);
    // Thirty messages already sent in the last hour.
    for (let i = 0; i < 30; i++) {
      const event = await db
        .insertInto('alert_events')
        .values({ user_id: user.id, monitor_id: monitor, kind: 'slow', payload: JSON.stringify({}) })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('alert_deliveries')
        .values({
          event_id: event.id,
          channel_id: channelId,
          status: 'sent',
          attempts: 1,
          sent_at: sql<Date>`now() - make_interval(mins => ${i + 1})`,
        })
        .execute();
    }
    await alert(user.id, monitor);
    await notifier().runOnce();
    const latest = (await deliveries(channelId)).find((d) => d.status !== 'sent');
    expect(latest).toMatchObject({
      status: 'skipped',
      last_error: 'Over the limit of 30 messages per hour for this channel',
    });
    expect(inboxFor(config)).toHaveLength(0);
  });

  it('emails alerts; a 5xx SMTP refusal is final and a 4xx is retried', async () => {
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const config = configFor('email');
    const channelId = await addChannel(user.id, config, [monitor]);
    await alert(user.id, monitor);
    await notifier().runOnce();
    const email = mailer.sent.find((m) => config.type === 'email' && m.to === config.address);
    expect(email).toMatchObject({ stream: 'alerts', subject: '[DOWN] Shop homepage' });
    expect(email!.text).toContain('Was this alert useful?');

    mailer.failWith = new MailError('The mail server refused the message (451)', 451);
    await alert(user.id, monitor, 'reminder');
    await notifier().runOnce();
    mailer.failWith = new MailError('The mail server refused the message (550)', 550);
    await alert(user.id, monitor, 'recovered');
    await notifier().runOnce();
    const all = await deliveries(channelId);
    expect(all.map((d) => d.status)).toEqual(['sent', 'pending', 'failed']);
  });

  it('puts a working feedback link in every message', async () => {
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const config = configFor('telegram');
    const channelId = await addChannel(user.id, config, [monitor]);
    await alert(user.id, monitor);
    await notifier().runOnce();
    const text = (inboxFor(config)[0]!.body as { text: string }).text;
    const token = /links\/feedback\?token=([\w.-]+)/.exec(text)?.[1];
    const [d] = await deliveries(channelId);
    expect(verifyLink(SIGNING_SECRET, 'feedback', token ?? '')).toBe(d!.id);
  });

  it('skips deliveries for a channel disabled after they were written', async () => {
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const config = configFor('discord');
    const channelId = await addChannel(user.id, config, [monitor]);
    await alert(user.id, monitor);
    await db.updateTable('alert_channels').set({ enabled: false }).where('id', '=', channelId).execute();
    await notifier().runOnce();
    expect((await deliveries(channelId))[0]).toMatchObject({
      status: 'skipped',
      last_error: 'The channel is disabled',
    });
    expect(inboxFor(config)).toHaveLength(0);
  });
});

describe('channel tests', () => {
  it('verifies a Discord channel when its test message is accepted', async () => {
    const user = await newUser();
    const config = configFor('discord');
    const channelId = await addChannel(user.id, config, [], false);
    const id = await queueTest(user.id, channelId);
    expect(await notifier().runChannelTestsOnce()).toBe(1);
    expect(await run(id)).toMatchObject({ status: 'done', result: { ok: true, message: 'Test message delivered.' } });
    expect((await channel(channelId)).verified_at).not.toBeNull();
    expect((inboxFor(config)[0]!.body as { content: string }).content).toContain(
      '\\[TEST\\] Watchdog alerts work here',
    ); // escaped markdown, shown as [TEST]
  });

  it('leaves a channel unverified when the provider refuses the test', async () => {
    const user = await newUser();
    const channelId = await addChannel(user.id, configFor('slack'), [], false);
    target.setProvider('slack', { mode: '403' });
    const id = await queueTest(user.id, channelId);
    await notifier().runChannelTestsOnce();
    expect(await run(id)).toMatchObject({ status: 'done', result: { ok: false, message: 'Rejected with 403' } });
    expect((await channel(channelId)).verified_at).toBeNull();
  });

  it('sends an email test with a verification link, and verifies only through that link', async () => {
    const user = await newUser();
    const config = configFor('email');
    const channelId = await addChannel(user.id, config, [], false);
    await queueTest(user.id, channelId);
    await notifier().runChannelTestsOnce();
    expect((await channel(channelId)).verified_at).toBeNull();
    const email = mailer.sent.find((m) => config.type === 'email' && m.to === config.address);
    const token = /links\/verify-channel\?token=([\w.-]+)/.exec(email!.text)?.[1];
    expect(verifyLink(SIGNING_SECRET, 'verify_channel', token ?? '')).toBe(channelId);
  });

  it('never tests another user’s channel', async () => {
    const owner = await newUser();
    const other = await newUser();
    const config = configFor('discord');
    const channelId = await addChannel(owner.id, config, [], false);
    const id = await queueTest(other.id, channelId);
    await notifier().runChannelTestsOnce();
    expect(await run(id)).toMatchObject({ result: { ok: false, message: 'The channel no longer exists.' } });
    expect(inboxFor(config)).toHaveLength(0);
  });
});

describe('notifier safety', () => {
  const hookConfig = (): ChannelConfig => ({
    type: 'webhook',
    url: `http://hook.test:${target.httpPort}/fake/webhook/${randomUUID().slice(0, 8)}`,
    secret: `whsec_${'y'.repeat(32)}`,
  });

  it('never posts an alert to a webhook whose name resolves to a private address, and never retries it', async () => {
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const channelId = await addChannel(user.id, hookConfig(), [monitor]);
    await alert(user.id, monitor);
    const before = target.connectionCount();

    await notifier({ probe: strictProbe }).runOnce();

    const [d] = await deliveries(channelId);
    expect(d).toMatchObject({ status: 'failed', attempts: 1 });
    expect(d!.last_error).toContain('private or reserved address');
    expect(target.connectionCount()).toBe(before);
  });

  it('stops posting to a webhook once an admin blocks its host, for alerts and channel tests', async () => {
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const config = hookConfig();
    const channelId = await addChannel(user.id, config, [monitor]);
    await db.insertInto('blocked_hosts').values({ host: 'hook.test', reason: 'Abuse' }).execute();
    try {
      await alert(user.id, monitor);
      const before = target.connectionCount();
      await notifier().runOnce();
      const [d] = await deliveries(channelId);
      expect(d).toMatchObject({ status: 'skipped', last_error: "The webhook's site is blocked on Watchdog." });

      const id = await queueTest(user.id, channelId);
      await notifier().runChannelTestsOnce();
      expect(await run(id)).toMatchObject({
        result: { ok: false, message: "The webhook's site is blocked on Watchdog." },
      });
      expect(target.connectionCount()).toBe(before);
    } finally {
      await db.deleteFrom('blocked_hosts').where('host', '=', 'hook.test').execute();
    }
  });

  it('fails a channel test to a private address and leaves the channel unverified', async () => {
    const user = await newUser();
    const channelId = await addChannel(user.id, hookConfig(), [], false);
    const id = await queueTest(user.id, channelId);
    const before = target.connectionCount();

    await notifier({ probe: strictProbe }).runChannelTestsOnce();

    expect(await run(id)).toMatchObject({ status: 'done', result: { ok: false } });
    expect((await channel(channelId)).verified_at).toBeNull();
    expect(target.connectionCount()).toBe(before);
  });

  it('never puts the bot token in a delivery error, a channel error, a test result or a log line', async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'trace' }, { write: (line: string) => void lines.push(line) });
    const user = await newUser();
    const monitor = await newMonitor(user.id);
    const channelId = await addChannel(user.id, configFor('telegram'), [monitor]);
    await alert(user.id, monitor);

    // Refused connection, then a timeout, then a provider error: each failure path the token's URL can reach.
    const refused = `http://127.0.0.1:${await closedPort()}/fake/telegram`;
    await notifier({ logger, telegramApiBase: refused }).runOnce();
    target.setProvider('telegram', { mode: 'hang', times: 1 });
    await makeDue(channelId);
    await notifier({ logger, timeoutMs: 300 }).runOnce();
    target.setProvider('telegram', { mode: '500', times: 1 });
    await makeDue(channelId);
    await notifier({ logger }).runOnce();
    const testId = await queueTest(user.id, channelId);
    await notifier({ logger, telegramApiBase: refused }).runChannelTestsOnce();

    const [d] = await deliveries(channelId);
    expect(d!.attempts).toBe(3);
    expect(d!.last_error).toBeTruthy();
    const stored = JSON.stringify([await deliveries(channelId), await channel(channelId), await run(testId)]);
    const secretPart = BOT_TOKEN.split(':')[1]!;
    expect(stored).not.toContain(secretPart);
    expect(lines.join('\n')).not.toContain(secretPart);
  });

  it('keeps delivering to other channels while one webhook hangs', async () => {
    const slow = await newUser();
    const slowMonitor = await newMonitor(slow.id);
    const hook = configFor('webhook');
    const hookId = await addChannel(slow.id, hook, [slowMonitor]);
    target.setProvider('webhook', { mode: 'hang', times: 1 });
    const loop = notifier({ timeoutMs: 3000 }).start(testDb.url, { pollMs: 50 });
    try {
      await alert(slow.id, slowMonitor);
      await until(async () => (inboxFor(hook).length > 0 ? true : undefined)); // the webhook is hanging now

      const user = await newUser();
      const monitor = await newMonitor(user.id);
      const discordId = await addChannel(user.id, configFor('discord'), [monitor]);
      await alert(user.id, monitor);

      // Well inside the webhook's 3 s timeout: the Discord alert didn't wait behind it.
      await until(async () => ((await deliveries(discordId))[0]?.status === 'sent' ? true : undefined), 2000);
      expect((await deliveries(hookId))[0]?.status).toBe('sending');
    } finally {
      await loop.stop();
    }
  });
});
