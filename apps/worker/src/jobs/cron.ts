import type { Db } from '@watchdog/db';
import { Cron } from 'croner';
import { sql } from 'kysely';
import type { Logger } from 'pino';

export type JobDeps = { db: Db; logger: Logger };
export type JobFn = (trx: Db, deps: JobDeps) => Promise<void>;

/**
 * Runs `fn` only if no other worker is running the same job (section M5 step 8). The transaction-level
 * advisory lock is released when the transaction ends, including when the process crashes. Namespace 1
 * is jobs; host caps use namespace 2, so a host name can never collide with a job name.
 */
export async function runExclusive(db: Db, job: string, fn: (trx: Db) => Promise<void>): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql<{
      locked: boolean;
    }>`SELECT pg_try_advisory_xact_lock(1, hashtext(${job})) AS locked`.execute(trx);
    if (!rows[0]?.locked) return false;
    await fn(trx);
    return true;
  });
}

/** Runs the job once now, then on its UTC cron pattern. `protect` skips a run while the last one is going. */
export function schedule(
  pattern: string,
  job: string,
  deps: JobDeps,
  fn: JobFn,
  options: { runNow?: boolean } = {},
): Cron {
  const tick = async () => {
    const started = performance.now();
    try {
      const ran = await runExclusive(deps.db, job, (trx) => fn(trx, deps));
      if (ran) deps.logger.info({ job, durationMs: Math.round(performance.now() - started) }, 'job finished');
    } catch (err) {
      deps.logger.error({ err, job }, 'job failed');
    }
  };
  const cron = new Cron(pattern, { timezone: 'UTC', protect: true }, tick);
  if (options.runNow) void tick();
  return cron;
}
