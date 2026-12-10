import type { Db } from '@watchdog/db';
import { sql } from 'kysely';
import type { ClaimedMonitor } from './types';

/**
 * Claims up to `limit` due monitors with a lease (section M5 step 1). SKIP LOCKED lets several engines
 * claim at once without overlapping. Moving next_check_at forward is the lease: if this engine dies, the
 * monitor is due again when the lease ends. claim_id identifies this claim, so a late result from an
 * old claim can be recognised and discarded. Every type: for a heartbeat, being due means its deadline
 * passed without a ping (section M13 A step 3).
 */
export async function claimDueMonitors(db: Db, limit: number, leaseSeconds = 120): Promise<ClaimedMonitor[]> {
  if (limit <= 0) return [];
  const { rows } = await sql<ClaimedMonitor>`
    WITH due AS (
      SELECT id, next_check_at AS due_at
      FROM monitors
      WHERE next_check_at <= now()
        AND NOT is_paused
        AND suspended_reason IS NULL
      ORDER BY next_check_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE monitors AS m
    SET next_check_at = now() + make_interval(secs => ${leaseSeconds}),
        claim_id = gen_random_uuid()
    FROM due
    WHERE m.id = due.id
    RETURNING m.*, due.due_at
  `.execute(db);
  return rows;
}
