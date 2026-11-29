import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

/** end() can hang on a dead socket; never wait for it more than two seconds. */
async function endQuietly(client: pg.Client | null): Promise<void> {
  if (!client) return;
  await Promise.race([client.end().catch(() => {}), sleep(2000)]);
}

export type ListenLogger = { warn(obj: object, msg: string): void };

/** Channel names are fixed in code, never user input; this keeps them that way. */
const CHANNEL = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * A LISTEN connection that reconnects with exponential backoff (section M4 step 8). Notifications sent
 * while disconnected are lost, so every listener also polls on a timer; NOTIFY only wakes it up.
 */
export function listen(
  url: string,
  channels: readonly string[],
  onMessage: (channel: string, payload: string) => void,
  logger: ListenLogger,
  options: { baseDelayMs?: number; onConnected?: () => void } = {},
) {
  for (const channel of channels) if (!CHANNEL.test(channel)) throw new Error(`Invalid channel name: ${channel}`);
  const baseDelay = options.baseDelayMs ?? 500;
  let client: pg.Client | null = null;
  let stopped = false;
  let reconnecting = false;

  async function connect(attempt: number): Promise<void> {
    if (stopped) return;
    // keepAlive notices a half-open connection, which would otherwise hang silently.
    const c = new pg.Client({ connectionString: url, keepAlive: true, keepAliveInitialDelayMillis: 10_000 });
    client = c;
    c.on('notification', (msg) => onMessage(msg.channel, msg.payload ?? ''));
    // Events from an older, replaced client must never tear down the current one.
    c.on('error', (err) => {
      if (client !== c) return;
      logger.warn({ err }, 'listen connection error');
      void reconnect(attempt + 1);
    });
    c.on('end', () => {
      if (client === c && !stopped) void reconnect(attempt + 1);
    });
    try {
      await c.connect();
      for (const channel of channels) await c.query(`LISTEN ${channel}`);
      attempt = 0;
      options.onConnected?.();
    } catch (err) {
      logger.warn({ err }, 'listen connect failed');
      await reconnect(attempt + 1);
    }
  }

  async function reconnect(attempt: number): Promise<void> {
    if (stopped || reconnecting) return;
    reconnecting = true;
    try {
      await endQuietly(client);
      await sleep(Math.min(30_000, baseDelay * 2 ** Math.max(0, attempt - 1)));
    } finally {
      reconnecting = false;
    }
    await connect(attempt);
  }

  void connect(0);
  return {
    stop: async () => {
      stopped = true;
      await endQuietly(client);
    },
  };
}
