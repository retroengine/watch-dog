import { randomUUID } from 'node:crypto';
import { bucketIndex, HISTOGRAM_SIZE } from '@watchdog/core';
import type { Db } from '@watchdog/db';
import type { SeededCheck } from '@watchdog/seed';
import { sql } from 'kysely';

/** A user (with a Free profile) and one HTTP monitor created at `createdAt`, for job tests. */
export async function userWithMonitor(
  db: Db,
  over: { createdAt?: Date; slowThresholdMs?: number | null; apdexTMs?: number } = {},
): Promise<{ userId: string; monitorId: string }> {
  const userId = randomUUID();
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${userId}, 'J', ${`${userId}@test.example`}, true)`.execute(
    db,
  );
  await db.insertInto('profiles').values({ user_id: userId }).execute();
  const monitorId = randomUUID();
  await db
    .insertInto('monitors')
    .values({
      id: monitorId,
      user_id: userId,
      name: 'Shop homepage',
      type: 'http',
      url: 'https://shop.example.in/',
      target_host: 'shop.example.in',
      config: JSON.stringify({}),
      interval_seconds: 60,
      next_check_at: sql<Date>`now() + interval '1 day'`,
      slow_threshold_ms: over.slowThresholdMs ?? null,
      ...(over.apdexTMs !== undefined && { apdex_t_ms: over.apdexTMs }),
      ...(over.createdAt && { created_at: over.createdAt }),
    })
    .execute();
  return { userId, monitorId };
}

export async function setWatermark(db: Db, name: string, until: string | null): Promise<void> {
  await db.deleteFrom('job_state').where('name', '=', name).execute();
  if (until !== null)
    await db
      .insertInto('job_state')
      .values({ name, value: JSON.stringify({ until }) })
      .execute();
}

export type Expected = {
  total: number;
  failed: number;
  slow: number;
  sum_ms: number;
  min_ms: number | null;
  max_ms: number | null;
  latency_hist: number[];
  apdex_satisfied: number;
  apdex_tolerating: number;
};

/** What a rollup must contain, worked out from the seeded rows in TypeScript, independently of the SQL. */
export function expectedBy(
  checks: readonly SeededCheck[],
  key: (c: SeededCheck) => string,
  apdexT: number,
): Map<string, Expected> {
  const out = new Map<string, Expected>();
  for (const c of checks) {
    const k = key(c);
    let e = out.get(k);
    if (!e) {
      e = {
        total: 0,
        failed: 0,
        slow: 0,
        sum_ms: 0,
        min_ms: null,
        max_ms: null,
        latency_hist: new Array<number>(HISTOGRAM_SIZE).fill(0),
        apdex_satisfied: 0,
        apdex_tolerating: 0,
      };
      out.set(k, e);
    }
    e.total++;
    if (c.slow) e.slow++;
    if (!c.ok) {
      e.failed++;
      continue;
    }
    e.sum_ms += c.totalMs;
    e.min_ms = e.min_ms === null ? c.totalMs : Math.min(e.min_ms, c.totalMs);
    e.max_ms = e.max_ms === null ? c.totalMs : Math.max(e.max_ms, c.totalMs);
    e.latency_hist[bucketIndex(c.totalMs)]!++;
    if (c.totalMs <= apdexT) e.apdex_satisfied++;
    else if (c.totalMs <= 4 * apdexT) e.apdex_tolerating++;
  }
  return out;
}

export const hourOf = (c: SeededCheck) =>
  new Date(Math.floor(c.checkedAt.getTime() / 3600_000) * 3600_000).toISOString();
export const dayOf = (c: SeededCheck) => c.checkedAt.toISOString().slice(0, 10);
