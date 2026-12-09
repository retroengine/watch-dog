import { deleteOldTestRuns, runRetention } from '@watchdog/core';
import type { Db } from '@watchdog/db';
import type { JobDeps } from './cron';

/** At 00:30 UTC, after the daily rollup (section M8 step 6). Runs with `session: true`: batches commit one by one. */
export async function retentionJob(conn: Db, deps: JobDeps, now = new Date()): Promise<void> {
  deps.logger.info(await runRetention(conn, now), 'retention done');
}

/** Hourly: test runs live 24 hours (section 10.14). */
export async function testRunRetentionJob(conn: Db, deps: JobDeps, now = new Date()): Promise<void> {
  const deleted = await deleteOldTestRuns(conn, now);
  if (deleted > 0) deps.logger.info({ deleted }, 'old test runs deleted');
}
