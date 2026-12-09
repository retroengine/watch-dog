import { runDailyRollup, runHourlyRollup } from '@watchdog/core';
import type { Db } from '@watchdog/db';
import { sql } from 'kysely';
import type { JobDeps } from './cron';

/**
 * At five past each hour: roll up every complete hour since the watermark (section M8 step 4). Catching up
 * after downtime reads many raw rows, so this transaction gets a longer statement timeout than the API's.
 */
export async function hourlyRollupJob(trx: Db, deps: JobDeps, now = new Date()): Promise<void> {
  await sql`SET LOCAL statement_timeout = '5min'`.execute(trx);
  const done = await runHourlyRollup(trx, now);
  if (done) deps.logger.info({ from: done.from, to: done.to }, 'hourly rollup done');
}

/** At 00:15 UTC: sum the hourly rows of each complete UTC day into one daily row (section M8 step 5). */
export async function dailyRollupJob(trx: Db, deps: JobDeps): Promise<void> {
  await sql`SET LOCAL statement_timeout = '5min'`.execute(trx);
  const done = await runDailyRollup(trx);
  if (done) deps.logger.info(done, 'daily rollup done');
}
