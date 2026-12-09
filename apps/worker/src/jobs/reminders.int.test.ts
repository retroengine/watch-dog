import { randomUUID } from 'node:crypto';
import { enqueueAlert, sendDueReminders } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

let testDb: TestDatabase;
let db: Db;

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
});
afterAll(async () => {
  await db.destroy();
  await testDb.drop();
});

const confirmedAt = new Date('2026-12-06T10:06:10.000Z');
const minutesAfter = (m: number) => new Date(confirmedAt.getTime() + m * 60_000);

/** A user with a DOWN monitor (reminders every 30 minutes), its open incident and its "down" alert. */
async function downMonitor(over: { monitor?: Record<string, unknown>; downAlert?: boolean } = {}) {
  const userId = randomUUID();
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${userId}, 'R', ${`${userId}@test.example`}, true)`.execute(
    db,
  );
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
      interval_seconds: 300,
      status: 'down',
      reminder_minutes: 30,
      next_check_at: sql<Date>`now() + interval '1 day'`,
      ...over.monitor,
    })
    .execute();
  const incident = await db
    .insertInto('incidents')
    .values({
      monitor_id: monitorId,
      user_id: userId,
      started_at: new Date(confirmedAt.getTime() - 70_000),
      confirmed_at: confirmedAt,
      cause: 'timeout',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (over.downAlert !== false) {
    await enqueueAlert(db, {
      kind: 'down',
      userId,
      monitorId,
      incidentId: incident.id,
      payload: { monitor: { id: monitorId, name: 'Shop homepage', url: null } },
    });
  }
  return { userId, monitorId, incidentId: incident.id };
}

const remindersOf = (incidentId: string) =>
  db
    .selectFrom('alert_events')
    .selectAll()
    .where('incident_id', '=', incidentId)
    .where('kind', '=', 'reminder')
    .execute();

/** Runs the job the way the worker does: inside one transaction. */
const runJob = (now: Date) => db.transaction().execute((trx) => sendDueReminders(trx, now));

describe('reminders', () => {
  it('sends a reminder once the interval has passed, then one per interval after that', async () => {
    const { incidentId } = await downMonitor();
    await runJob(minutesAfter(29));
    expect(await remindersOf(incidentId)).toHaveLength(0);

    await runJob(minutesAfter(30));
    const [first] = await remindersOf(incidentId);
    expect(first?.payload).toMatchObject({ incident: { id: incidentId, cause: 'timeout', resolvedAt: null } });
    await runJob(minutesAfter(31)); // the next run, a minute later: nothing new
    expect(await remindersOf(incidentId)).toHaveLength(1);

    await runJob(minutesAfter(60));
    expect(await remindersOf(incidentId)).toHaveLength(2);
    const incident = await db
      .selectFrom('incidents')
      .selectAll()
      .where('id', '=', incidentId)
      .executeTakeFirstOrThrow();
    expect(incident.last_reminder_at).toEqual(minutesAfter(60));
  });

  it('sends none after the incident is acknowledged', async () => {
    const { incidentId, userId } = await downMonitor();
    await db
      .updateTable('incidents')
      .set({ acknowledged_at: minutesAfter(5), acknowledged_by: userId })
      .where('id', '=', incidentId)
      .execute();
    await runJob(minutesAfter(90));
    expect(await remindersOf(incidentId)).toHaveLength(0);
  });

  it('sends none while the monitor is paused', async () => {
    const { incidentId } = await downMonitor({ monitor: { is_paused: true } });
    await runJob(minutesAfter(90));
    expect(await remindersOf(incidentId)).toHaveLength(0);
  });

  it('sends none for an incident whose "down" was never sent (maintenance), or a monitor without reminders', async () => {
    const silenced = await downMonitor({ downAlert: false });
    const noReminders = await downMonitor({ monitor: { reminder_minutes: null } });
    await runJob(minutesAfter(90));
    expect(await remindersOf(silenced.incidentId)).toHaveLength(0);
    expect(await remindersOf(noReminders.incidentId)).toHaveLength(0);
  });

  it('sends none while a maintenance window covers the monitor, even for an outage that began before it', async () => {
    const forMonitor = await downMonitor();
    const forAll = await downMonitor();
    const otherMonitor = await downMonitor();
    const sibling = randomUUID(); // another of the same user's monitors
    await db
      .insertInto('monitors')
      .values({
        id: sibling,
        user_id: otherMonitor.userId,
        name: 'Blog',
        type: 'http',
        url: 'https://blog.example.in/',
        target_host: 'blog.example.in',
        config: JSON.stringify({}),
        interval_seconds: 300,
        next_check_at: sql<Date>`now() + interval '1 day'`,
      })
      .execute();
    await db
      .insertInto('maintenance_windows')
      .values([
        {
          user_id: forMonitor.userId,
          monitor_id: forMonitor.monitorId,
          starts_at: minutesAfter(20),
          ends_at: minutesAfter(60),
        },
        { user_id: forAll.userId, monitor_id: null, starts_at: minutesAfter(20), ends_at: minutesAfter(60) },
        // A window on the same user's other monitor doesn't apply.
        { user_id: otherMonitor.userId, monitor_id: sibling, starts_at: minutesAfter(20), ends_at: minutesAfter(60) },
      ])
      .execute();
    await runJob(minutesAfter(30));
    expect(await remindersOf(forMonitor.incidentId)).toHaveLength(0);
    expect(await remindersOf(forAll.incidentId)).toHaveLength(0);
    expect(await remindersOf(otherMonitor.incidentId)).toHaveLength(1);

    await runJob(minutesAfter(60)); // the window has ended
    expect(await remindersOf(forMonitor.incidentId)).toHaveLength(1);
    expect(await remindersOf(forAll.incidentId)).toHaveLength(1);
  });

  it('never reminds twice when two workers run the job at the same moment', async () => {
    const { incidentId } = await downMonitor();
    await Promise.all([runJob(minutesAfter(30)), runJob(minutesAfter(30))]);
    expect(await remindersOf(incidentId)).toHaveLength(1);
  });
});
