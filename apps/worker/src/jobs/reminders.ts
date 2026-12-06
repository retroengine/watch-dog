import { sendDueReminders } from '@watchdog/core';
import type { Db } from '@watchdog/db';
import type { JobDeps } from './cron';

/** Every minute: remind about long, unacknowledged incidents (section M6 step 8). */
export async function remindersJob(trx: Db, deps: JobDeps): Promise<void> {
  const sent = await sendDueReminders(trx, new Date());
  if (sent > 0) deps.logger.info({ reminders: sent }, 'reminders written');
}
