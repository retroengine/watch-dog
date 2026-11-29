import type { Db } from '@watchdog/db';
import { sql } from 'kysely';

export const DAYS_AHEAD = 7;

/** Makes sure the checks partitions for today and the next seven UTC days exist. Safe to run any time. */
export async function ensurePartitions(trx: Db, daysAhead = DAYS_AHEAD): Promise<void> {
  await sql`
    SELECT ensure_checks_partition(d::date)
    FROM generate_series((now() AT TIME ZONE 'UTC')::date,
                         (now() AT TIME ZONE 'UTC')::date + ${daysAhead}::int,
                         interval '1 day') AS d
  `.execute(trx);
}
