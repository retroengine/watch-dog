import { randomUUID } from 'node:crypto';
import { createMemoryMailer, failingChecks, MailError, readDoctorReport, runDoctor } from '@watchdog/core';
import { createDb, type Db } from '@watchdog/db';
import { createTestDatabase, type TestDatabase } from '@watchdog/db/testing';
import { DOCTOR_CHECKS, type DoctorCheck } from '@watchdog/shared';
import { sql } from 'kysely';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { doctorJob } from './doctor';

let testDb: TestDatabase;
let db: Db;
const logger = pino({ level: 'silent' });

beforeAll(async () => {
  testDb = await createTestDatabase(inject('templateDatabaseUrl'));
  db = createDb(testDb.url).db;
  await healthyWorld(db);
});
afterAll(async () => {
  await db.destroy();
  await testDb.drop();
});

/** Runs `fn` in a transaction that is always rolled back, so each broken rule stays in its own test. */
class Rollback extends Error {}
async function inRollback(fn: (trx: Db) => Promise<void>): Promise<void> {
  await db
    .transaction()
    .execute(async (trx) => {
      await fn(trx);
      throw new Rollback();
    })
    .catch((err: unknown) => {
      if (!(err instanceof Rollback)) throw err;
    });
}

async function user(trx: Db, role: 'user' | 'admin' = 'user'): Promise<string> {
  const id = randomUUID();
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${id}, 'D', ${`${id}@test.example`}, true)`.execute(
    trx,
  );
  await trx.insertInto('profiles').values({ user_id: id, role }).execute();
  return id;
}

async function monitor(trx: Db, userId: string, over: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await trx
    .insertInto('monitors')
    .values({
      id,
      user_id: userId,
      name: 'Doctor patient',
      type: 'http',
      url: 'https://patient.example/',
      target_host: 'patient.example',
      config: JSON.stringify({}),
      interval_seconds: 300,
      next_check_at: sql<Date>`now() + interval '1 minute'`,
      status: 'up',
      ...over,
    })
    .execute();
  return id;
}

async function incident(
  trx: Db,
  monitorId: string,
  userId: string,
  over: Record<string, unknown> = {},
): Promise<string> {
  const row = await trx
    .insertInto('incidents')
    .values({
      monitor_id: monitorId,
      user_id: userId,
      started_at: sql<Date>`now() - interval '20 minutes'`,
      confirmed_at: sql<Date>`now() - interval '19 minutes'`,
      cause: 'status',
      ...over,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function verifiedChannel(trx: Db, userId: string, monitorId: string): Promise<string> {
  const row = await trx
    .insertInto('alert_channels')
    .values({
      user_id: userId,
      type: 'email',
      label: 'Ops',
      config_encrypted: 'sealed',
      display: 'o***@x',
      verified_at: sql<Date>`now()`,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await trx.insertInto('monitor_channels').values({ monitor_id: monitorId, channel_id: row.id }).execute();
  return row.id;
}

/**
 * Data in every healthy shape: an up monitor; a down monitor with its open incident, its channel, its
 * "down" event and a sent delivery; a resolved incident; a paused monitor long overdue (paused is fine).
 */
async function healthyWorld(trx: Db): Promise<void> {
  const u = await user(trx);
  await monitor(trx, u);
  const down = await monitor(trx, u, { status: 'down' });
  const open = await incident(trx, down, u);
  await trx.updateTable('monitors').set({ current_incident_id: open }).where('id', '=', down).execute();
  const channel = await verifiedChannel(trx, u, down);
  const event = await trx
    .insertInto('alert_events')
    .values({ user_id: u, monitor_id: down, incident_id: open, kind: 'down', payload: JSON.stringify({}) })
    .returning('id')
    .executeTakeFirstOrThrow();
  await trx
    .insertInto('alert_deliveries')
    .values({ event_id: event.id, channel_id: channel, status: 'sent', sent_at: sql<Date>`now()` })
    .execute();
  const recovered = await monitor(trx, u);
  await incident(trx, recovered, u, { resolved_at: sql<Date>`now() - interval '1 minute'` });
  await monitor(trx, u, { is_paused: true, next_check_at: sql<Date>`now() - interval '1 day'` });
}

async function expectOnlyFailing(trx: Db, check: DoctorCheck): Promise<void> {
  const report = await runDoctor(trx, new Date());
  expect(failingChecks(report)).toEqual([check]);
  expect(report.failures[check]).toBeGreaterThan(0);
}

describe('the doctor', () => {
  it('passes every check on healthy data', async () => {
    const report = await runDoctor(db, new Date());
    expect(failingChecks(report)).toEqual([]);
    expect(Object.keys(report.failures).sort()).toEqual([...DOCTOR_CHECKS].sort());
  });

  it('finds a down monitor with no open incident', async () => {
    await inRollback(async (trx) => {
      await monitor(trx, await user(trx), { status: 'down' });
      await expectOnlyFailing(trx, 'down_without_incident');
    });
  });

  it('finds an open incident on a monitor that is up', async () => {
    await inRollback(async (trx) => {
      const u = await user(trx);
      const m = await monitor(trx, u, { status: 'up' });
      const i = await incident(trx, m, u);
      await trx.updateTable('monitors').set({ current_incident_id: i }).where('id', '=', m).execute();
      await expectOnlyFailing(trx, 'incident_on_healthy_monitor');
    });
  });

  it("finds a monitor whose current_incident_id isn't its open incident", async () => {
    await inRollback(async (trx) => {
      const u = await user(trx);
      const m = await monitor(trx, u, { status: 'down' });
      await incident(trx, m, u); // open, but current_incident_id stays NULL
      await expectOnlyFailing(trx, 'current_incident_mismatch');
    });
  });

  it('finds a confirmed incident whose "down" alert was never written', async () => {
    await inRollback(async (trx) => {
      const u = await user(trx);
      const m = await monitor(trx, u, { status: 'down' });
      const i = await incident(trx, m, u);
      await trx.updateTable('monitors').set({ current_incident_id: i }).where('id', '=', m).execute();
      await verifiedChannel(trx, u, m);
      await expectOnlyFailing(trx, 'down_alert_missing');
    });
  });

  it('does not expect a "down" alert for an incident during maintenance', async () => {
    await inRollback(async (trx) => {
      const u = await user(trx);
      const m = await monitor(trx, u, { status: 'down' });
      const i = await incident(trx, m, u, { in_maintenance: true });
      await trx.updateTable('monitors').set({ current_incident_id: i }).where('id', '=', m).execute();
      await verifiedChannel(trx, u, m);
      expect(failingChecks(await runDoctor(trx, new Date()))).toEqual([]);
    });
  });

  it('finds a delivery overdue by more than an hour', async () => {
    await inRollback(async (trx) => {
      const u = await user(trx);
      const m = await monitor(trx, u);
      const channel = await verifiedChannel(trx, u, m);
      const event = await trx
        .insertInto('alert_events')
        .values({ user_id: u, monitor_id: m, incident_id: null, kind: 'ssl_expiring', payload: JSON.stringify({}) })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('alert_deliveries')
        .values({ event_id: event.id, channel_id: channel, next_attempt_at: sql<Date>`now() - interval '2 hours'` })
        .execute();
      await expectOnlyFailing(trx, 'stuck_deliveries');
    });
  });

  it('finds an active monitor more than 10 minutes overdue', async () => {
    await inRollback(async (trx) => {
      await monitor(trx, await user(trx), { next_check_at: sql<Date>`now() - interval '11 minutes'` });
      await expectOnlyFailing(trx, 'overdue_monitors');
    });
  });

  it('finds an active monitor that keeps being postponed without a result', async () => {
    await inRollback(async (trx) => {
      // Due in the future, so not overdue by next_check_at, but nothing recorded for over 3 intervals.
      await monitor(trx, await user(trx), {
        interval_seconds: 60,
        next_check_at: sql<Date>`now() + interval '30 seconds'`,
        updated_at: sql<Date>`now() - interval '14 minutes'`,
      });
      await expectOnlyFailing(trx, 'overdue_monitors');
    });
  });

  it('finds fewer than 3 future daily partitions', async () => {
    await inRollback(async (trx) => {
      const { rows } = await sql<{ name: string }>`
        SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
        WHERE i.inhparent = 'checks'::regclass
          AND c.relname > 'checks_' || to_char((now() AT TIME ZONE 'UTC')::date + 2, 'YYYYMMDD')
      `.execute(trx);
      for (const { name } of rows) await sql`DROP TABLE ${sql.id(name)}`.execute(trx);
      await expectOnlyFailing(trx, 'future_partitions');
    });
  });

  it('finds an hourly rollup watermark more than 3 hours behind', async () => {
    await inRollback(async (trx) => {
      const until = new Date(Date.now() - 4 * 3600_000).toISOString();
      await trx
        .insertInto('job_state')
        .values({ name: 'rollup_hourly', value: JSON.stringify({ until }) })
        .execute();
      await expectOnlyFailing(trx, 'rollup_watermark_stale');
    });
  });
});

describe('the doctor job', () => {
  it('saves its report and emails the admins at most once an hour while a check fails', async () => {
    await inRollback(async (trx) => {
      const admin = await user(trx, 'admin');
      await monitor(trx, await user(trx), { status: 'down' });
      const mailer = createMemoryMailer();
      const deps = { db: trx, logger, mailer, appUrl: 'https://watchdog.example' };
      const now = new Date();

      await doctorJob(trx, { ...deps, now: () => now });
      expect((await readDoctorReport(trx))?.failures.down_without_incident).toBe(1);
      expect(mailer.sent.map((m) => m.to)).toEqual([`${admin}@test.example`]);
      expect(mailer.sent[0]!.subject).toBe('Watchdog doctor: 1 check is failing');
      expect(mailer.sent[0]!.html).toContain('https://watchdog.example/admin/system');

      await doctorJob(trx, { ...deps, now: () => new Date(now.getTime() + 10 * 60_000) });
      expect(mailer.sent).toHaveLength(1);
      await doctorJob(trx, { ...deps, now: () => new Date(now.getTime() + 61 * 60_000) });
      expect(mailer.sent).toHaveLength(2);
    });
  });

  it('tries the email again at the next run when sending failed', async () => {
    await inRollback(async (trx) => {
      await user(trx, 'admin');
      await monitor(trx, await user(trx), { status: 'down' });
      const mailer = createMemoryMailer();
      mailer.failWith = new MailError('The mail server could not be reached', null);
      const deps = { db: trx, logger, mailer, appUrl: 'https://watchdog.example' };
      await doctorJob(trx, deps);
      mailer.failWith = null;
      await doctorJob(trx, deps);
      expect(mailer.sent).toHaveLength(1);
    });
  });
});
