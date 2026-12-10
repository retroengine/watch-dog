import type { Db } from '@watchdog/db';
import type { SuspendedReason } from '@watchdog/shared';
import { sql } from 'kysely';
import { resetMonitorStates } from './state';
import { MAX_CHECKS_PER_MINUTE_PER_HOST } from './types';

/**
 * Serialises every change to suspensions, so each recomputation sees the facts the previous one committed:
 * admin actions, and the owner's create, edit and delete (which read blocked hosts and quota, or free a
 * slot). Take it first in the transaction, before any row lock: one order everywhere means no deadlock.
 * Monitor writes are rare, so one lock for all of them costs little. Namespace 1 is jobs, 2 is per-host caps.
 */
export async function lockSuspensions(trx: Db): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(3, 0)`.execute(trx);
}

export type SuspensionChange = {
  id: string;
  userId: string;
  from: SuspendedReason | null;
  to: SuspendedReason | null;
  /** Back from a suspension, but paused: its host had no room left under the per-host cap. */
  paused: boolean;
};

/**
 * Re-derives `suspended_reason` for every monitor of these users from the facts that cause it (section
 * M11 step 1), most serious first: its host (or a parent domain) is blocked, the account is disabled, or
 * it is beyond the plan's monitor count (the oldest monitors are kept). One rule instead of per-action
 * bookkeeping, so "enabling reverses only what disabling did" holds by construction: a monitor whose host
 * was blocked meanwhile stays suspended. Call `lockSuspensions` first, in the same transaction.
 */
export async function refreshSuspensions(trx: Db, userIds: readonly string[]): Promise<SuspensionChange[]> {
  if (userIds.length === 0) return [];
  const { rows } = await sql<{ id: string; user_id: string; old: SuspendedReason | null; new: SuspendedReason | null }>`
    WITH ranked AS (
      SELECT m.id, m.user_id, m.target_host, m.suspended_reason,
             row_number() OVER (PARTITION BY m.user_id ORDER BY m.created_at, m.id) AS position
      FROM monitors m
      WHERE m.user_id = ANY(${[...userIds]}::text[])
    ), desired AS (
      SELECT r.id, r.suspended_reason AS old,
        CASE
          WHEN EXISTS (
            SELECT 1 FROM blocked_hosts b
            WHERE r.target_host = b.host OR right(r.target_host, length(b.host) + 1) = '.' || b.host
          ) THEN 'target_blocked'
          WHEN p.disabled_at IS NOT NULL THEN 'account_disabled'
          WHEN r.position > pl.max_monitors THEN 'over_quota'
        END AS reason
      FROM ranked r
      JOIN profiles p ON p.user_id = r.user_id
      JOIN plans pl ON pl.id = p.plan_id
    )
    UPDATE monitors m
    SET suspended_reason = d.reason, claim_id = NULL, updated_at = now()
    FROM desired d
    WHERE m.id = d.id AND d.old IS DISTINCT FROM d.reason
    RETURNING m.id, m.user_id, d.old, d.reason AS new
  `.execute(trx);
  if (rows.length === 0) return [];
  const restored = rows.filter((r) => r.new === null).map((r) => r.id);
  const paused = await pauseOverHostCap(trx, restored);
  await syncPauseRows(
    trx,
    rows.map((r) => r.id),
  );
  // Back in service: fresh counters and a check right away, like resuming a pause.
  await resetMonitorStates(
    trx,
    restored.filter((id) => !paused.has(id)),
  );
  return rows.map((r) => ({ id: r.id, userId: r.user_id, from: r.old, to: r.new, paused: paused.has(r.id) }));
}

/**
 * Monitors coming back must fit the per-host cap like a new or resumed one (assertTargetRate): a suspended
 * monitor doesn't count toward its host's load, so others may have taken the room meanwhile. The oldest
 * fit; the rest come back paused, and resuming one gives the owner the usual clear refusal. Without this,
 * lifting a suspension could push a host over the cap that protects it.
 */
async function pauseOverHostCap(trx: Db, restoredIds: readonly string[]): Promise<Set<string>> {
  if (restoredIds.length === 0) return new Set();
  const ids = [...restoredIds];
  const { rows: hosts } = await sql<{ host: string }>`
    SELECT DISTINCT target_host AS host FROM monitors
    WHERE id = ANY(${ids}::uuid[]) AND NOT is_paused AND target_host IS NOT NULL
    ORDER BY 1
  `.execute(trx);
  // assertTargetRate's lock for each host, in a fixed order, so parallel creates and resumes wait for us.
  for (const { host } of hosts) await sql`SELECT pg_advisory_xact_lock(2, hashtext(${host}))`.execute(trx);
  const { rows } = await sql<{ id: string }>`
    WITH restored AS (
      SELECT id, target_host, interval_seconds, created_at FROM monitors
      WHERE id = ANY(${ids}::uuid[]) AND NOT is_paused AND target_host IS NOT NULL
    ), others AS (
      SELECT m.target_host, SUM(60.0 / m.interval_seconds) AS per_minute
      FROM monitors m
      WHERE m.target_host IN (SELECT target_host FROM restored)
        AND NOT m.is_paused AND m.suspended_reason IS NULL AND m.id <> ALL(${ids}::uuid[])
      GROUP BY m.target_host
    ), load AS (
      SELECT r.id, COALESCE(o.per_minute, 0)
        + SUM(60.0 / r.interval_seconds) OVER (PARTITION BY r.target_host ORDER BY r.created_at, r.id) AS per_minute
      FROM restored r LEFT JOIN others o ON o.target_host = r.target_host
    )
    UPDATE monitors m SET is_paused = true, updated_at = now()
    FROM load l
    WHERE m.id = l.id AND l.per_minute > ${MAX_CHECKS_PER_MINUTE_PER_HOST} + 1e-9
    RETURNING m.id
  `.execute(trx);
  return new Set(rows.map((r) => r.id));
}

/**
 * Keeps one rule true for these monitors: a monitor has an open `monitor_pauses` row exactly while it is
 * paused or suspended. Uptime leaves those intervals out (section 8.4), so time an admin stopped the checks
 * never counts as downtime, and a pause during a suspension doesn't open a second row.
 */
export async function syncPauseRows(trx: Db, monitorIds: readonly string[]): Promise<void> {
  if (monitorIds.length === 0) return;
  const ids = [...monitorIds];
  await sql`
    INSERT INTO monitor_pauses (monitor_id, paused_at)
    SELECT m.id, now() FROM monitors m
    WHERE m.id = ANY(${ids}::uuid[]) AND (m.is_paused OR m.suspended_reason IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM monitor_pauses p WHERE p.monitor_id = m.id AND p.resumed_at IS NULL)
  `.execute(trx);
  await sql`
    UPDATE monitor_pauses p SET resumed_at = now()
    FROM monitors m
    WHERE p.monitor_id = m.id AND p.resumed_at IS NULL AND m.id = ANY(${ids}::uuid[])
      AND NOT m.is_paused AND m.suspended_reason IS NULL
  `.execute(trx);
}
