import { setTimeout as sleep } from 'node:timers/promises';
import { linkTelegramChat, type KeyRing } from '@watchdog/core';
import { trySessionLock, type Db, type SessionLock } from '@watchdog/db';
import { postJson, type ProbeDeps } from '@watchdog/probe';
import { sql } from 'kysely';
import type { Logger } from 'pino';

/** Namespace 3 of the two-key advisory locks (1: scheduled jobs, 2: per-host caps). */
const LEADER_LOCK = [3, 1] as const;
const OFFSET_KEY = 'telegram_offset';

export type TelegramLinkerDeps = {
  db: Db;
  databaseUrl: string;
  keys: KeyRing;
  probe: ProbeDeps;
  logger: Logger;
  telegram: { apiBase: string; token: string };
  /** Long-poll timeout Telegram holds each getUpdates open for (25 s in production). */
  pollSeconds?: number;
  /** How often a follower retries the leader lock. */
  retryMs?: number;
};

type Update = { update_id: number; message?: { chat?: { id?: unknown }; text?: unknown } };

/**
 * Telegram linking, step 3 (section M7 step 8). Telegram allows one getUpdates poller per bot; a second
 * gets 409 Conflict. So exactly one worker, the leader, polls: it holds a session-level advisory lock on a
 * dedicated connection, which PostgreSQL releases by itself if the process or the connection dies. The
 * others retry the lock now and then. Long polling needs no public URL, so it works everywhere.
 */
export function startTelegramLinker(deps: TelegramLinkerDeps) {
  const pollSeconds = deps.pollSeconds ?? 25;
  const abort = new AbortController();
  let leader = false;

  const api = (method: string, body: unknown, timeoutMs: number) =>
    postJson(`${deps.telegram.apiBase}/bot${deps.telegram.token}/${method}`, body, { timeoutMs }, deps.probe);

  async function reply(chatId: string, text: string): Promise<void> {
    const res = await api('sendMessage', { chat_id: chatId, text }, 10_000);
    if (!res.ok || res.statusCode >= 300) deps.logger.warn('telegram reply was not accepted');
  }

  /** "/start CODE" from a chat: link it, mark the code used, confirm in the chat. */
  async function handle(update: Update): Promise<void> {
    const text = typeof update.message?.text === 'string' ? update.message.text.trim() : '';
    const chat = update.message?.chat?.id;
    if (typeof chat !== 'number' && typeof chat !== 'string') return;
    const chatId = String(chat);
    const match = /^\/start(?:@\w+)?\s+([A-Za-z0-9]{8})$/.exec(text);
    if (!match) {
      if (text.startsWith('/start')) await reply(chatId, 'To connect this chat, open the link from Watchdog again.');
      return;
    }
    const outcome = await linkTelegramChat(deps.db, deps.keys, match[1]!.toUpperCase(), chatId);
    await reply(
      chatId,
      outcome.ok
        ? 'Connected. Alerts will arrive here.'
        : outcome.reason === 'limit'
          ? 'Your account has reached its channel limit. Remove a channel in Watchdog and try again.'
          : 'This link has expired or was already used. Create a new one in Watchdog.',
    );
  }

  async function loadOffset(): Promise<number> {
    const row = await deps.db.selectFrom('job_state').select('value').where('name', '=', OFFSET_KEY).executeTakeFirst();
    const value = (row?.value as { offset?: unknown } | undefined)?.offset;
    return typeof value === 'number' ? value : 0;
  }

  async function saveOffset(offset: number): Promise<void> {
    const value = JSON.stringify({ offset });
    await sql`
      INSERT INTO job_state (name, value, updated_at) VALUES (${OFFSET_KEY}, ${value}::jsonb, now())
      ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
    `.execute(deps.db);
  }

  /** One getUpdates round. Returns false when Telegram answered with an error, to back off. */
  async function pollOnce(offset: number): Promise<{ ok: boolean; offset: number }> {
    const res = await api(
      'getUpdates',
      { offset, timeout: pollSeconds, allowed_updates: ['message'] },
      (pollSeconds + 10) * 1000,
    );
    if (!res.ok || res.statusCode !== 200) {
      deps.logger.warn({ status: res.ok ? res.statusCode : res.reason }, 'telegram getUpdates failed');
      return { ok: false, offset };
    }
    let updates: Update[] = [];
    try {
      const body = JSON.parse(res.body.bytes.toString('utf8')) as { result?: unknown };
      if (Array.isArray(body.result)) updates = body.result as Update[];
    } catch {
      return { ok: false, offset };
    }
    let next = offset;
    for (const update of updates) {
      if (typeof update.update_id !== 'number') continue;
      try {
        await handle(update);
      } catch (err) {
        deps.logger.error({ err }, 'handling a telegram update failed');
      }
      next = Math.max(next, update.update_id + 1); // the next call's offset confirms this update to Telegram
    }
    if (next !== offset) await saveOffset(next);
    return { ok: true, offset: next };
  }

  async function lead(lock: SessionLock): Promise<void> {
    let offset = await loadOffset();
    while (!abort.signal.aborted) {
      // Losing the dedicated connection loses the lock: stop polling and compete again.
      await lock.check();
      const round = await pollOnce(offset);
      offset = round.offset;
      if (!round.ok) await sleep(5000, undefined, { signal: abort.signal }).catch(() => {});
    }
  }

  async function run(): Promise<void> {
    while (!abort.signal.aborted) {
      let lock: SessionLock | null = null;
      try {
        lock = await trySessionLock(deps.databaseUrl, LEADER_LOCK);
        if (lock) {
          leader = true;
          deps.logger.info('telegram linker is the leader');
          await lead(lock);
        }
      } catch (err) {
        if (!abort.signal.aborted) deps.logger.warn({ err }, 'telegram linker lost its connection');
      } finally {
        leader = false;
        await lock?.release(); // ending the session releases the lock
      }
      await sleep(deps.retryMs ?? 30_000, undefined, { signal: abort.signal }).catch(() => {});
    }
  }

  const done = run();
  return {
    isLeader: () => leader,
    stop: async () => {
      abort.abort();
      await done;
    },
  };
}
