import type { Db } from '@watchdog/db';
import { sql } from 'kysely';

/**
 * Clears up to `limit` incident snapshots (the failing check's details) from incidents that started before
 * `before` (section 10.14: kept 30 days). The incident itself stays as long as its monitor.
 */
export async function clearIncidentSnapshotsBefore(db: Db, before: Date, limit: number): Promise<number> {
  const result = await sql`
    UPDATE incidents SET snapshot = NULL
    WHERE id IN (SELECT id FROM incidents WHERE snapshot IS NOT NULL AND started_at < ${before} LIMIT ${limit})
  `.execute(db);
  return Number(result.numAffectedRows ?? 0n);
}
