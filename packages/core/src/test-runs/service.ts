import { randomUUID } from 'node:crypto';
import type { Db } from '@watchdog/db';
import {
  AppError,
  type TestRunDto,
  type TestRunRequestInput,
  type TestRunResult,
  type TestRunStatus,
} from '@watchdog/shared';
import { sql } from 'kysely';
import { sealHeader, type KeyRing, type StoredSecretHeaders } from '../crypto';
import { isUuid } from '../monitors/types';
import { ensureProfile } from '../accounts/profiles';
import { assertTargetAllowed, type TargetPolicy } from '../targets';

/** What a queued test run stores: the monitor definition with its secret values sealed per header. */
export type StoredTestRunInput = {
  monitor: Omit<TestRunRequestInput['monitor'], 'secretHeaders'>;
  secretHeaders: StoredSecretHeaders;
};

export const TEST_RUNS_CHANNEL = 'test_runs';

/** A user's queued plus running test runs; more waits, so one user can't fill the worker's queue. */
export const MAX_ACTIVE_TEST_RUNS = 3;

/**
 * "Test now": the API validates and queues; the worker runs the check (section M4 step 7). The API never
 * opens a connection to the target. Secret values are sealed with the run's id as context.
 */
export async function queueTestRun(
  deps: { db: Db; keys: KeyRing; targetPolicy: TargetPolicy },
  userId: string,
  input: TestRunRequestInput,
): Promise<{ id: string; status: 'queued' }> {
  assertTargetAllowed(input.monitor.url, deps.targetPolicy);
  const id = randomUUID();
  const { secretHeaders, ...monitor } = input.monitor;
  const sealed: StoredSecretHeaders = {};
  for (const h of secretHeaders) sealed[h.name] = sealHeader(deps.keys, `test_run:${id}`, h.name, h.value);
  const stored: StoredTestRunInput = { monitor, secretHeaders: sealed };

  // Count-then-insert is safe only under the profile row lock (section 16.5): parallel requests queue.
  await ensureProfile(deps.db, userId);
  await deps.db.transaction().execute(async (trx) => {
    await trx.selectFrom('profiles').select('user_id').where('user_id', '=', userId).forUpdate().execute();
    const { count } = await trx
      .selectFrom('test_runs')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('user_id', '=', userId)
      .where('status', 'in', ['queued', 'running'])
      .executeTakeFirstOrThrow();
    if (count >= MAX_ACTIVE_TEST_RUNS) {
      throw new AppError('RATE_LIMITED', `Wait for your other ${count} tests to finish first.`);
    }
    await trx
      .insertInto('test_runs')
      .values({ id, user_id: userId, kind: input.kind, input: JSON.stringify(stored) })
      .execute();
  });
  // Wakes the worker at once; it also polls, because a notification can be missed.
  await sql`SELECT pg_notify(${TEST_RUNS_CHANNEL}, ${id})`.execute(deps.db);
  return { id, status: 'queued' };
}

export async function getTestRun(db: Db, userId: string, id: string): Promise<TestRunDto> {
  if (!isUuid(id)) throw new AppError('NOT_FOUND', 'Not found');
  const row = await db
    .selectFrom('test_runs')
    .select(['id', 'status', 'result', 'created_at', 'finished_at'])
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .executeTakeFirstOrThrow(() => new AppError('NOT_FOUND', 'Not found'));
  return {
    id: row.id,
    status: row.status as TestRunStatus,
    result: (row.result as TestRunResult | null) ?? null,
    createdAt: row.created_at.toISOString(),
    finishedAt: row.finished_at?.toISOString() ?? null,
  };
}
