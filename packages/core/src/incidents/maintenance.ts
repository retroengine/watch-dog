import type { Db } from '@watchdog/db';
import { sql } from 'kysely';

/** Whether a monitor is inside a maintenance window at `at` (silences alerts, excluded from downtime). */
export type MaintenanceCheck = (trx: Db, monitor: { id: string; user_id: string }, at: Date) => Promise<boolean>;

/**
 * The maintenance hook (section M10 step 3, replacing the M6 stub). A window with no monitor covers all of
 * the user's monitors. Runs inside the engine's transaction, so it's one indexed lookup and nothing else.
 */
export const isInMaintenance: MaintenanceCheck = async (trx, monitor, at) => {
  const { rows } = await sql`
    SELECT 1 FROM maintenance_windows
    WHERE user_id = ${monitor.user_id}
      AND (monitor_id IS NULL OR monitor_id = ${monitor.id})
      AND starts_at <= ${at} AND ends_at > ${at}
    LIMIT 1
  `.execute(trx);
  return rows.length > 0;
};
