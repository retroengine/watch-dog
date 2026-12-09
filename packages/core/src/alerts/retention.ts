import type { Db } from '@watchdog/db';
import { sql } from 'kysely';

/**
 * Deletes up to `limit` alert events created before `before`; their deliveries go with them (ON DELETE
 * CASCADE). One small batch per call, so the retention job never runs one huge DELETE (section M8 step 6).
 */
export async function deleteAlertEventsBefore(db: Db, before: Date, limit: number): Promise<number> {
  const result = await sql`
    DELETE FROM alert_events
    WHERE id IN (SELECT id FROM alert_events WHERE created_at < ${before} LIMIT ${limit})
  `.execute(db);
  return Number(result.numAffectedRows ?? 0n);
}
