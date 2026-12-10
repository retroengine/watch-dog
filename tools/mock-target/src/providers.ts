import { EventEmitter } from 'node:events';
import express, { type Request, type Response, type Router } from 'express';

/** How a fake provider answers (section 14.3). `times` limits a failure mode to the next N requests. */
export type ProviderMode = {
  mode: 'ok' | '500' | '429' | '404' | '410' | '403' | 'hang';
  times?: number;
  retryAfter?: number;
};

export type InboxEntry = {
  provider: 'telegram' | 'discord' | 'slack' | 'webhook' | 'push';
  /** The path after /fake/<provider>, e.g. "/api/webhooks/1/abc" or "sendMessage". */
  path: string;
  headers: Record<string, string | string[] | undefined>;
  /** The exact body received, for signature checks. */
  raw: string;
  body: unknown;
  at: string;
};

type TelegramUpdate = {
  update_id: number;
  message: { message_id: number; chat: { id: number }; text: string; date: number };
};

export type ProviderState = {
  modes: Map<string, ProviderMode>;
  inbox: InboxEntry[];
  telegram: {
    updates: TelegramUpdate[];
    nextId: number;
    polls: number;
    /** getUpdates calls refused with 409 because another was already waiting. */
    conflicts: number;
    polling: Set<string>;
    pushed: EventEmitter;
  };
};

export function newProviderState(): ProviderState {
  return {
    modes: new Map(),
    inbox: [],
    telegram: { updates: [], nextId: 1, polls: 0, conflicts: 0, polling: new Set(), pushed: new EventEmitter() },
  };
}

const parse = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

/** The mode for this request, counting it down; null means answer normally. */
function takeMode(state: ProviderState, provider: string): ProviderMode | null {
  const m = state.modes.get(provider);
  if (!m || m.mode === 'ok') return null;
  if (m.times !== undefined) {
    if (m.times <= 0) return null;
    m.times--;
  }
  return m;
}

/** Fake Telegram, Discord, Slack and webhook receivers that record what they get. Never the real ones. */
export function providerRoutes(state: ProviderState): Router {
  const router = express.Router();

  const push = (entry: InboxEntry) => {
    state.inbox.push(entry);
    if (state.inbox.length > 10_000) state.inbox.shift();
  };
  const record = (provider: InboxEntry['provider'], path: string, req: Request) => {
    const raw = typeof req.body === 'string' ? req.body : '';
    push({ provider, path, headers: req.headers, raw, body: parse(raw), at: new Date().toISOString() });
  };

  // A fake web push service (RFC 8030). The body is encrypted for the browser (Content-Encoding:
  // aes128gcm), so it is drained, not parsed: tests check the headers (urgency, TTL, VAPID) and the size.
  // Before the text parser below, which would refuse that content encoding.
  router.post('/fake/push/*rest', (req, res) => {
    let size = 0;
    req.on('data', (chunk: Buffer) => (size += chunk.length));
    req.on('end', () => {
      push({
        provider: 'push',
        path: req.path.slice('/fake/push'.length),
        headers: req.headers,
        raw: '',
        body: { size },
        at: new Date().toISOString(),
      });
      if (fail('push', res)) return;
      res.status(201).end();
    });
  });

  // Raw text, so webhook signatures can be checked against the exact bytes sent.
  router.use('/fake', express.text({ type: '*/*', limit: '1mb' }));

  /** Answers with the provider's failure, or returns false to let the caller answer normally. */
  const fail = (provider: string, res: Response, telegram = false): boolean => {
    const m = takeMode(state, provider);
    if (!m) return false;
    if (m.mode === 'hang') return true; // never answer; the client's deadline ends it
    const status = Number(m.mode);
    if (status === 429 && m.retryAfter !== undefined) res.setHeader('retry-after', String(m.retryAfter));
    if (telegram) {
      res.status(status).json({
        ok: false,
        error_code: status,
        description: status === 403 ? 'Forbidden: bot was blocked by the user' : `Error ${status}`,
        ...(status === 429 && m.retryAfter !== undefined && { parameters: { retry_after: m.retryAfter } }),
      });
    } else {
      res.status(status).json({ message: `fake ${provider} error ${status}` });
    }
    return true;
  };

  router.post('/fake/telegram/bot:token/:method', async (req, res) => {
    const { token, method } = req.params as { token: string; method: string };
    const tg = state.telegram;
    if (method === 'getUpdates') {
      tg.polls++;
      // Telegram allows one poller per bot; a second gets 409 Conflict (section M7 step 8).
      if (tg.polling.has(token)) {
        tg.conflicts++;
        res
          .status(409)
          .json({ ok: false, error_code: 409, description: 'Conflict: terminated by other getUpdates request' });
        return;
      }
      const body = parse(typeof req.body === 'string' ? req.body : '') as { offset?: number; timeout?: number } | null;
      const offset = body?.offset ?? 0;
      tg.updates = tg.updates.filter((u) => u.update_id >= offset); // an offset confirms everything before it
      if (tg.updates.length === 0) {
        tg.polling.add(token);
        const waitMs = Math.min(body?.timeout ?? 0, 30) * 1000;
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            tg.pushed.off('update', done);
            res.off('close', done);
            resolve();
          };
          const timer = setTimeout(done, waitMs);
          tg.pushed.on('update', done);
          res.on('close', done);
        });
        tg.polling.delete(token);
      }
      if (!res.writableEnded && !res.destroyed) res.json({ ok: true, result: tg.updates.slice(0, 100) });
      return;
    }
    record('telegram', method, req);
    if (fail('telegram', res, true)) return;
    const chatId = (parse(String(req.body)) as { chat_id?: unknown } | null)?.chat_id;
    res.json({ ok: true, result: { message_id: state.inbox.length, chat: { id: chatId } } });
  });

  for (const provider of ['discord', 'slack', 'webhook'] as const) {
    router.post(`/fake/${provider}/*rest`, (req, res) => {
      record(provider, req.path.slice(`/fake/${provider}`.length), req);
      if (fail(provider, res)) return;
      // Discord answers 204, Slack "ok", webhooks whatever they like.
      if (provider === 'discord') res.status(204).end();
      else res.type('text/plain').send('ok');
    });
  }

  router.get('/fake/inbox', (req, res) => {
    const provider = typeof req.query.provider === 'string' ? req.query.provider : undefined;
    res.json(provider ? state.inbox.filter((e) => e.provider === provider) : state.inbox);
  });

  router.delete('/fake/inbox', (_req, res) => {
    state.inbox.length = 0;
    res.status(204).end();
  });

  router.get('/fake/telegram/stats', (_req, res) => {
    res.json({
      polls: state.telegram.polls,
      polling: state.telegram.polling.size,
      conflicts: state.telegram.conflicts,
    });
  });

  router.post('/control/provider/:name', express.json(), (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Partial<ProviderMode>;
    const modes = ['ok', '500', '429', '404', '410', '403', 'hang'] as const;
    const mode = modes.find((m) => m === body.mode) ?? 'ok';
    const entry: ProviderMode = { mode };
    if (typeof body.times === 'number') entry.times = body.times;
    if (typeof body.retryAfter === 'number') entry.retryAfter = body.retryAfter;
    state.modes.set(req.params.name as string, entry);
    res.json({ name: req.params.name, ...entry });
  });

  // A message to the fake bot, as if a user had sent it in Telegram (e.g. "/start CODE").
  router.post('/control/telegram/updates', express.json(), (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { text?: unknown; chatId?: unknown };
    const update: TelegramUpdate = {
      update_id: state.telegram.nextId++,
      message: {
        message_id: state.telegram.nextId,
        chat: { id: Number(body.chatId ?? 1) },
        text: String(body.text ?? ''),
        date: Math.floor(Date.now() / 1000),
      },
    };
    state.telegram.updates.push(update);
    state.telegram.pushed.emit('update');
    res.json(update);
  });

  return router;
}
