import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

export type SessionLock = {
  /** Throws if the connection, and with it the lock, is gone. */
  check: () => Promise<void>;
  release: () => Promise<void>;
};

/**
 * A session-level advisory lock on a dedicated connection, for leader election (one Telegram poller). It is
 * held until release(), and PostgreSQL drops it by itself if the process dies or the connection breaks, so
 * a crashed leader never blocks the others. Returns null if another session holds it.
 */
export async function trySessionLock(url: string, key: readonly [number, number]): Promise<SessionLock | null> {
  const client = new pg.Client({ connectionString: url, keepAlive: true, keepAliveInitialDelayMillis: 10_000 });
  client.on('error', () => {}); // surfaces through the next check()
  const end = () => Promise.race([client.end().catch(() => {}), sleep(2000)]).then(() => {});
  try {
    await client.connect();
    const { rows } = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1, $2) AS locked', [
      key[0],
      key[1],
    ]);
    if (rows[0]?.locked) {
      return { check: async () => void (await client.query('SELECT 1')), release: end };
    }
  } catch (err) {
    await end();
    throw err;
  }
  await end();
  return null;
}
