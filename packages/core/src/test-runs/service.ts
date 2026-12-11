import { randomUUID } from 'node:crypto';
import type { Db } from '@watchdog/db';
import {
  AppError,
  type TestRunDto,
  type MonitorTestRunInput,
  type ChannelTestResult,
  type TestRunResult,
  type TestRunStatus,
} from '@watchdog/shared';
import { sql } from 'kysely';
import { sealHeader, type KeyRing, type StoredSecretHeaders } from '../crypto';
import { assertHttpRules } from '../monitors/service';
import { isUuid } from '../monitors/types';
import { ensureProfile } from '../accounts/profiles';
import { assertHostNotBlocked } from '../admin/blocked-hosts';
import { assertTargetAllowed, hostOf, type TargetPolicy } from '../targets';

/** What a queued test run stores: the monitor definition with its secret values sealed per header. */
export type StoredTestRunInput = {
  monitor: Omit<MonitorTestRunInput['monitor'], 'secretHeaders'>;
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
  input: MonitorTestRunInput,
): Promise<{ id: string; status: 'queued' }> {
  await assertHostNotBlocked(deps.db, hostOf(assertTargetAllowed(input.monitor.url, deps.targetPolicy)));
  assertHttpRules(input.monitor.config);
  const id = randomUUID();
  const { secretHeaders, ...monitor } = input.monitor;
  const sealed: StoredSecretHeaders = {};
  for (const h of secretHeaders) sealed[h.name] = sealHeader(deps.keys, `test_run:${id}`, h.name, h.value);
  const stored: StoredTestRunInput = { monitor, secretHeaders: sealed };

  await insertQueued(deps.db, userId, id, 'monitor', stored);
  return { id, status: 'queued' };
}

/** What a queued channel test stores. */
export type StoredChannelTestInput = { channelId: string };

/**
 * Tests per channel. A test sends a real message to an address the user typed, so without a cap "Send test"
 * would let anyone mail or POST to anyone from our servers. Unverified email gets the tightest cap: it is
 * the one a stranger's address can be put in.
 */
export const CHANNEL_TEST_LIMITS = {
  unverifiedEmail: { max: 3, window: '24 hours', message: 'You can send 3 confirmation emails a day to one address.' },
  other: { max: 5, window: '1 hour', message: 'You can test a channel 5 times an hour.' },
} as const;

/**
 * A channel test (section M7 step 9): the notifier sends a test message through the channel and, if the
 * provider accepts it, marks the channel verified (email is verified by the link in the test instead).
 */
export async function queueChannelTest(
  db: Db,
  userId: string,
  channelId: string,
): Promise<{ id: string; status: 'queued' }> {
  if (!isUuid(channelId)) throw new AppError('NOT_FOUND', 'Channel not found');
  const channel = await db
    .selectFrom('alert_channels')
    .select(['id', 'type', 'verified_at'])
    .where('id', '=', channelId)
    .where('user_id', '=', userId)
    .executeTakeFirst();
  if (!channel) throw new AppError('NOT_FOUND', 'Channel not found');
  const limit =
    channel.type === 'email' && channel.verified_at === null
      ? CHANNEL_TEST_LIMITS.unverifiedEmail
      : CHANNEL_TEST_LIMITS.other;
  const id = randomUUID();
  const stored: StoredChannelTestInput = { channelId };
  await insertQueued(db, userId, id, 'channel', stored, async (trx) => {
    // Runs under the profile lock, so parallel requests can't all squeeze under the cap.
    const { count } = await trx
      .selectFrom('test_runs')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('user_id', '=', userId)
      .where('kind', '=', 'channel')
      .where(sql<boolean>`input->>'channelId' = ${channelId}`)
      .where('created_at', '>', sql<Date>`now() - ${limit.window}::interval`)
      .executeTakeFirstOrThrow();
    if (count >= limit.max) throw new AppError('RATE_LIMITED', limit.message);
  });
  return { id, status: 'queued' };
}

async function insertQueued(
  db: Db,
  userId: string,
  id: string,
  kind: 'monitor' | 'channel',
  input: unknown,
  check?: (trx: Db) => Promise<void>,
) {
  // Count-then-insert is safe only under the profile row lock (section 16.5): parallel requests queue.
  await ensureProfile(db, userId);
  await db.transaction().execute(async (trx) => {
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
    await check?.(trx);
    await trx
      .insertInto('test_runs')
      .values({ id, user_id: userId, kind, input: JSON.stringify(input) })
      .execute();
  });
  // Wakes the worker at once; it also polls, because a notification can be missed.
  await sql`SELECT pg_notify(${TEST_RUNS_CHANNEL}, ${id})`.execute(db);
}

export async function getTestRun(db: Db, userId: string, id: string): Promise<TestRunDto> {
  if (!isUuid(id)) throw new AppError('NOT_FOUND', 'Not found');
  const row = await db
    .selectFrom('test_runs')
    .select(['id', 'kind', 'status', 'result', 'created_at', 'finished_at'])
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .executeTakeFirstOrThrow(() => new AppError('NOT_FOUND', 'Not found'));
  const common = {
    id: row.id,
    status: row.status as TestRunStatus,
    createdAt: row.created_at.toISOString(),
    finishedAt: row.finished_at?.toISOString() ?? null,
  };
  return row.kind === 'channel'
    ? { ...common, kind: 'channel', result: (row.result as ChannelTestResult | null) ?? null }
    : { ...common, kind: 'monitor', result: (row.result as TestRunResult | null) ?? null };
}
