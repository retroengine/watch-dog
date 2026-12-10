import type { Db } from '@watchdog/db';
import { sql } from 'kysely';

/**
 * After a change that alters what a check means (URL, request, rules, interval, timeout): forget the
 * counters, discard any in-flight result (claim_id = NULL) and check now (section M4 step 4).
 */
export async function resetMonitorState(trx: Db, monitorId: string): Promise<void> {
  await resetMonitorStates(trx, [monitorId]);
}

/** resetMonitorState for many monitors in one statement. */
export async function resetMonitorStates(trx: Db, monitorIds: readonly string[]): Promise<void> {
  if (monitorIds.length === 0) return;
  await trx
    .updateTable('monitors')
    .set({
      consecutive_failures: 0,
      consecutive_successes: 0,
      consecutive_slow: 0,
      first_failure_at: null,
      first_success_at: null,
      claim_id: null,
      next_check_at: sql`now()`,
    })
    .where('id', 'in', [...monitorIds])
    .execute();
}
