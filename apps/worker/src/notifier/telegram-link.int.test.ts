import { randomInt, randomUUID } from 'node:crypto';
import { createTelegramLink, openChannelConfig, parseKeyRing } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { startMockTarget, type MockTarget } from '@watchdog/mock-target';
import { MAX_BODY_BYTES, type ProbeDeps } from '@watchdog/probe';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { startTelegramLinker } from './telegram-linker';

let testDb: TestDatabase;
let db: Db;
let target: MockTarget;
const keys = parseKeyRing(`t:${Buffer.alloc(32, 4).toString('base64')}`, 't');
const probe: ProbeDeps = {
  resolver: { resolve4: () => Promise.reject(new Error('no dns')), resolve6: () => Promise.resolve([]) },
  policy: { allowPrivateTargets: true, allowAnyPort: true, blockedHosts: new Set() },
  userAgent: 'WatchdogBot/test',
  maxBodyBytes: MAX_BODY_BYTES,
};
const running: { stop: () => Promise<void> }[] = [];

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
  target = await startMockTarget({ httpsPorts: false });
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((r) => r.stop()));
});
afterAll(async () => {
  await target.close();
  await db.destroy();
  await testDb.drop();
});

function linker() {
  const l = startTelegramLinker({
    db,
    databaseUrl: testDb.url,
    keys,
    probe,
    logger: pino({ level: 'silent' }),
    telegram: { apiBase: target.url('/fake/telegram'), token: '123456:test-token-abcdefghij' },
    pollSeconds: 1,
    retryMs: 100,
  });
  running.push(l);
  return l;
}

async function newUser(): Promise<string> {
  const id = randomUUID();
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${id}, 'A', ${`${id}@test.example`}, true)`.execute(
    db,
  );
  await db.insertInto('profiles').values({ user_id: id }).execute();
  return id;
}

/** Polls until `check` returns a value, or fails after `timeoutMs`. */
async function until<T>(check: () => Promise<T | undefined>, timeoutMs = 5000): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (performance.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const repliesTo = (chatId: number) =>
  target
    .inbox('telegram')
    .map((e) => e.body as { chat_id: string; text: string })
    .filter((b) => b.chat_id === String(chatId))
    .map((b) => b.text);

const telegramChannels = (userId: string) =>
  db.selectFrom('alert_channels').selectAll().where('user_id', '=', userId).where('type', '=', 'telegram').execute();

describe('Telegram linking', () => {
  it('links the chat that sends a valid code, verified, and confirms in the chat', async () => {
    const userId = await newUser();
    const { code, url } = await createTelegramLink(db, userId, { label: 'My phone', botUsername: 'watchdog_test_bot' });
    expect(url).toBe(`https://t.me/watchdog_test_bot?start=${code}`);
    linker();
    const chatId = randomInt(1, 2 ** 40);
    target.telegramUpdate(chatId, `/start ${code}`);

    const [channel] = await until(async () => {
      const rows = await telegramChannels(userId);
      return rows.length > 0 ? rows : undefined;
    });
    expect(channel).toMatchObject({ label: 'My phone', enabled: true });
    expect(channel!.verified_at).not.toBeNull();
    expect(openChannelConfig(keys, channel!)).toEqual({ type: 'telegram', chatId: String(chatId) });
    await until(async () => (repliesTo(chatId).length > 0 ? true : undefined));
    expect(repliesTo(chatId)).toEqual(['Connected. Alerts will arrive here.']);
    const used = await db
      .selectFrom('telegram_link_codes')
      .select('used_at')
      .where('code', '=', code)
      .executeTakeFirstOrThrow();
    expect(used.used_at).not.toBeNull();
  });

  it('rejects an expired code and a code that was already used', async () => {
    const userId = await newUser();
    const { code } = await createTelegramLink(db, userId, { label: 'Phone', botUsername: 'watchdog_test_bot' });
    await db
      .insertInto('telegram_link_codes')
      .values({ code: 'EXP1RED2', user_id: userId, label: 'Old', expires_at: sql<Date>`now() - interval '1 second'` })
      .execute();
    linker();
    const [first, second, third] = [randomInt(1, 2 ** 40), randomInt(1, 2 ** 40), randomInt(1, 2 ** 40)];
    target.telegramUpdate(first, '/start EXP1RED2');
    target.telegramUpdate(second, `/start ${code}`);
    target.telegramUpdate(third, `/start ${code}`); // someone else replays the same link

    await until(async () => (repliesTo(third).length > 0 ? true : undefined));
    expect(repliesTo(first)).toEqual(['This link has expired or was already used. Create a new one in Watchdog.']);
    expect(repliesTo(second)).toEqual(['Connected. Alerts will arrive here.']);
    expect(repliesTo(third)).toEqual(['This link has expired or was already used. Create a new one in Watchdog.']);
    const channels = await telegramChannels(userId);
    expect(channels.map((c) => openChannelConfig(keys, c))).toEqual([{ type: 'telegram', chatId: String(second) }]);
  });

  it('polls from one leader only; a second linker waits, and takes over when the first stops', async () => {
    const first = linker();
    await until(async () => (first.isLeader() ? true : undefined));
    const second = linker();
    const pollsBefore = target.telegramStats().polls;
    // Several of the second linker's lock retries (every 100 ms) and the leader's polls (1 s each).
    await until(async () => (target.telegramStats().polls >= pollsBefore + 2 ? true : undefined), 5000);
    expect(second.isLeader()).toBe(false);
    expect(target.telegramStats().conflicts).toBe(0); // Telegram never saw a second poller

    await first.stop();
    await until(async () => (second.isLeader() ? true : undefined));
    // The new leader picks up where the old one stopped.
    const userId = await newUser();
    const { code } = await createTelegramLink(db, userId, { label: 'Phone', botUsername: 'watchdog_test_bot' });
    const chatId = randomInt(1, 2 ** 40);
    target.telegramUpdate(chatId, `/start ${code}`);
    await until(async () => (repliesTo(chatId).length > 0 ? true : undefined));
    expect(repliesTo(chatId)).toEqual(['Connected. Alerts will arrive here.']);
    expect(target.telegramStats().conflicts).toBe(0);
  });
});
