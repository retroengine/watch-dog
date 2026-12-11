import type { Db } from '@watchdog/db';
import { sql } from 'kysely';
import { heartbeatDeadline, scheduleOf } from '../heartbeats/schedule';

/**
 * After a change that alters what a check means (URL, request, rules, interval, timeout): forget the
 * counters, discard any in-flight result (claim_id = NULL) and check now (section M4 step 4).
 */
export async function resetMonitorState(trx: Db, monitorId: string): Promise<void> {
  await resetMonitorStates(trx, [monitorId]);
}

/**
 * resetMonitorState for many monitors in one statement. A heartbeat can't be "checked now": its next
 * deadline starts from now instead (section M13 A), or a resume would count as a missed ping at once.
 */
export async function resetMonitorStates(trx: Db, monitorIds: readonly string[], now = new Date()): Promise<void> {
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
  const heartbeats = await trx
    .selectFrom('monitors')
    .select(['id', 'heartbeat_period_seconds', 'heartbeat_grace_seconds', 'cron_expression', 'cron_timezone'])
    .where('id', 'in', [...monitorIds])
    .where('type', '=', 'heartbeat')
    .execute();
  for (const h of heartbeats) {
    await trx
      .updateTable('monitors')
      .set({ next_check_at: heartbeatDeadline(scheduleOf(h), h.heartbeat_grace_seconds ?? 0, now) })
      .where('id', '=', h.id)
      .execute();
  }
}
