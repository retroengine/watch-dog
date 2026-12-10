import type { Db } from '@watchdog/db';
import { AppError } from '@watchdog/shared';
import { sql } from 'kysely';
import { MAX_CHECKS_PER_MINUTE_PER_HOST } from './types';

/**
 * Protects other people's servers: active monitors on one host, across all users, may not add up to more
 * than MAX_CHECKS_PER_MINUTE_PER_HOST. A transaction-scoped advisory lock on the host serialises checks
 * for that host, so parallel creates can't both squeeze under the cap.
 */
export async function assertTargetRate(
  trx: Db,
  host: string,
  intervalSeconds: number,
  excludeMonitorId: string | null,
): Promise<void> {
  // Namespace 2 is per-host caps; scheduled jobs use namespace 1.
  await sql`SELECT pg_advisory_xact_lock(2, hashtext(${host}))`.execute(trx);
  const { rows } = await sql<{ per_minute: number }>`
    SELECT COALESCE(SUM(60.0 / interval_seconds), 0)::float8 AS per_minute
    FROM monitors
    WHERE target_host = ${host} AND NOT is_paused AND suspended_reason IS NULL
      AND (${excludeMonitorId}::uuid IS NULL OR id <> ${excludeMonitorId}::uuid)
  `.execute(trx);
  const existing = rows[0]?.per_minute ?? 0;
  if (existing + 60 / intervalSeconds > MAX_CHECKS_PER_MINUTE_PER_HOST + 1e-9) {
    throw new AppError(
      'TARGET_RATE_LIMIT',
      `${host} is already checked very often by Watchdog users. Try a longer interval.`,
    );
  }
}

/** The plan limits for a user. `lock` takes the profile row lock that serialises quota checks. */
export async function planFor(trx: Db, userId: string, lock: boolean) {
  let query = trx
    .selectFrom('profiles')
    .innerJoin('plans', 'plans.id', 'profiles.plan_id')
    .select(['plans.max_monitors', 'plans.min_interval_seconds', 'profiles.disabled_at'])
    .where('profiles.user_id', '=', userId);
  if (lock) query = query.forUpdate('profiles');
  return query.executeTakeFirstOrThrow(() => new AppError('NOT_FOUND', 'Not found'));
}

export function assertInterval(intervalSeconds: number, minIntervalSeconds: number): void {
  if (intervalSeconds < minIntervalSeconds) {
    const minutes = minIntervalSeconds / 60;
    throw new AppError(
      'INTERVAL_TOO_SHORT',
      `The minimum interval on your plan is ${Number.isInteger(minutes) ? `${minutes} minutes` : `${minIntervalSeconds} seconds`}.`,
      { intervalSeconds: [`At least ${minIntervalSeconds} seconds on your plan`] },
    );
  }
}
