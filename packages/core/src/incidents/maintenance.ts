import type { Db } from '@watchdog/db';

/** Whether a monitor is inside a maintenance window at `at` (silences alerts, excluded from downtime). */
export type MaintenanceCheck = (trx: Db, monitor: { id: string; user_id: string }, at: Date) => Promise<boolean>;

/** The maintenance hook (section M6): always false until maintenance windows arrive in M10. */
export const isInMaintenance: MaintenanceCheck = async () => false;
