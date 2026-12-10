import type { Db } from '@watchdog/db';
import { DOCTOR_CHECKS, type DoctorCheck, type DoctorReport } from '@watchdog/shared';
import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';
import { toEmail } from '../alerts/render';
import { listCheckPartitions } from '../checks/partitions';
import { readWatermark, WATERMARKS } from '../stats/rollups';

export const DOCTOR_STATE = 'doctor';
const EMAIL_STATE = 'doctor_email';
const SAMPLES = 5;

type Finding = { count: number; samples: string[] };

/** Rows breaking a rule: how many, and the first few ids. `rows` must select one text column, `id`. */
async function findings(db: Db, rows: RawBuilder<unknown>): Promise<Finding> {
  const { rows: out } = await sql<{ n: number; samples: string[] | null }>`
    SELECT count(*)::int AS n, (array_agg(x.id ORDER BY x.id))[1:${SAMPLES}] AS samples FROM (${rows}) x
  `.execute(db);
  return { count: out[0]?.n ?? 0, samples: out[0]?.samples ?? [] };
}

/**
 * The guarantees of section 9.5, checked against real data (section M11 step 4). Each check is a query for
 * rows that break one rule; zero rows means it holds. `now` is a parameter so tests can move time.
 */
const CHECKS: Record<DoctorCheck, (db: Db, now: Date) => Promise<Finding>> = {
  // Guarantee: an incident starts at the first failed check, so a down monitor always has an open one.
  down_without_incident: (db) =>
    findings(
      db,
      sql`SELECT m.id::text AS id FROM monitors m
          WHERE m.status = 'down'
            AND NOT EXISTS (SELECT 1 FROM incidents i WHERE i.monitor_id = m.id AND i.resolved_at IS NULL)`,
    ),
  incident_on_healthy_monitor: (db) =>
    findings(
      db,
      sql`SELECT i.id::text AS id FROM incidents i JOIN monitors m ON m.id = i.monitor_id
          WHERE i.resolved_at IS NULL AND m.status IN ('up', 'pending')`,
    ),
  current_incident_mismatch: (db) =>
    findings(
      db,
      sql`SELECT DISTINCT m.id::text AS id FROM monitors m
          LEFT JOIN incidents i ON i.monitor_id = m.id AND i.resolved_at IS NULL
          WHERE m.current_incident_id IS DISTINCT FROM i.id`,
    ),
  // The outbox row is written in the same transaction as the incident; if it's missing, alerting broke.
  down_alert_missing: (db, now) =>
    findings(
      db,
      sql`SELECT i.id::text AS id FROM incidents i
          WHERE i.resolved_at IS NULL AND NOT i.in_maintenance
            AND i.confirmed_at < ${now}::timestamptz - interval '5 minutes'
            AND EXISTS (SELECT 1 FROM monitor_channels mc JOIN alert_channels c ON c.id = mc.channel_id
                        WHERE mc.monitor_id = i.monitor_id AND c.enabled AND c.verified_at IS NOT NULL)
            AND NOT EXISTS (SELECT 1 FROM alert_events e WHERE e.incident_id = i.id AND e.kind = 'down')`,
    ),
  // Overdue by an hour, not merely an hour old: the retry backoff legitimately spans about 1 h 40 min.
  stuck_deliveries: (db, now) =>
    findings(
      db,
      sql`SELECT d.id::text AS id FROM alert_deliveries d
          WHERE (d.status = 'pending' AND d.next_attempt_at < ${now}::timestamptz - interval '1 hour')
             OR (d.status = 'sending' AND d.locked_until < ${now}::timestamptz - interval '1 hour')`,
    ),
  // The same filter as the engine's claim, every type. For a heartbeat, next_check_at is its deadline: a
  // deadline long past means the engine isn't recording missed pings.
  overdue_monitors: (db, now) =>
    findings(
      db,
      // Or deferred again and again: next_check_at keeps moving, but no result for 3 intervals (updated_at
      // moves with every recorded check; the engine records a refused redirect after 2). Heartbeats are
      // never deferred, and their pings are what move updated_at.
      sql`SELECT m.id::text AS id FROM monitors m
          WHERE NOT m.is_paused AND m.suspended_reason IS NULL
            AND (m.next_check_at < ${now}::timestamptz - interval '10 minutes'
              OR (m.type <> 'heartbeat'
                  AND m.updated_at < ${now}::timestamptz - make_interval(secs => 3 * m.interval_seconds)
                                     - interval '10 minutes'))`,
    ),
  // Checks for a day with no partition can't be written at all.
  future_partitions: async (db, now) => {
    const today = now.toISOString().slice(0, 10);
    const future = (await listCheckPartitions(db)).filter((p) => p.day > today);
    return { count: Math.max(0, 3 - future.length), samples: future.map((p) => p.name).slice(-SAMPLES) };
  },
  // Rollups run hourly, five minutes after the hour, so a healthy watermark is at most about 1 h behind.
  rollup_watermark_stale: async (db, now) => {
    const until = await readWatermark(db, WATERMARKS.hourly);
    const limit = new Date(now.getTime() - 3 * 3600_000);
    if (until !== null) return new Date(until) < limit ? { count: 1, samples: [until] } : { count: 0, samples: [] };
    // No watermark yet: only stale if there are checks old enough that a rollup should have covered them.
    const { rows } = await sql<{ old: boolean }>`
      SELECT EXISTS (SELECT 1 FROM checks WHERE checked_at < ${limit}) AS old
    `.execute(db);
    return rows[0]?.old ? { count: 1, samples: ['no watermark'] } : { count: 0, samples: [] };
  },
};

/** Runs every check. Read-only. */
export async function runDoctor(db: Db, now: Date): Promise<DoctorReport> {
  const report: DoctorReport = {
    ranAt: now.toISOString(),
    failures: Object.fromEntries(DOCTOR_CHECKS.map((c) => [c, 0])) as Record<DoctorCheck, number>,
    samples: {},
  };
  for (const check of DOCTOR_CHECKS) {
    const found = await CHECKS[check](db, now);
    report.failures[check] = found.count;
    if (found.count > 0) report.samples[check] = found.samples;
  }
  return report;
}

export const failingChecks = (report: DoctorReport): DoctorCheck[] =>
  DOCTOR_CHECKS.filter((c) => report.failures[c] > 0);

export async function saveDoctorReport(db: Db, report: DoctorReport): Promise<void> {
  const value = JSON.stringify(report);
  await db
    .insertInto('job_state')
    .values({ name: DOCTOR_STATE, value })
    .onConflict((oc) => oc.column('name').doUpdateSet({ value, updated_at: sql`now()` }))
    .execute();
}

/** The stored report's shape; anything else (an older format, a hand edit) reads as "no report yet". */
const StoredReport = z.object({
  ranAt: z.string(),
  failures: z.record(z.enum(DOCTOR_CHECKS), z.number()),
  samples: z.partialRecord(z.enum(DOCTOR_CHECKS), z.array(z.string())),
});

export async function readDoctorReport(db: Db): Promise<DoctorReport | null> {
  const row = await db.selectFrom('job_state').select('value').where('name', '=', DOCTOR_STATE).executeTakeFirst();
  const parsed = StoredReport.safeParse(row?.value);
  return parsed.success ? parsed.data : null;
}

/**
 * Takes the right to email about doctor failures, at most once an hour across all workers: the upsert
 * only succeeds when the last email is an hour old. Taken before sending, so two workers can't both send.
 */
export async function claimDoctorEmail(db: Db, now: Date): Promise<boolean> {
  const value = JSON.stringify({ at: now.toISOString() });
  const { rows } = await sql`
    INSERT INTO job_state (name, value, updated_at) VALUES (${EMAIL_STATE}, ${value}::jsonb, now())
    ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
    WHERE (job_state.value->>'at')::timestamptz <= ${now}::timestamptz - interval '1 hour'
    RETURNING name
  `.execute(db);
  return rows.length > 0;
}

/** Gives the claim back when the email couldn't be sent, so the next run tries again. */
export async function releaseDoctorEmail(db: Db): Promise<void> {
  await db.deleteFrom('job_state').where('name', '=', EMAIL_STATE).execute();
}

/** Who hears about doctor failures: every enabled admin. */
export async function adminEmails(db: Db): Promise<string[]> {
  const rows = await db
    .selectFrom('profiles')
    .innerJoin('user', 'user.id', 'profiles.user_id')
    .select('user.email')
    .where('profiles.role', '=', 'admin')
    .where('profiles.disabled_at', 'is', null)
    .execute();
  return rows.map((r) => r.email);
}

export function renderDoctorEmail(report: DoctorReport, appUrl: string) {
  const failing = failingChecks(report);
  return toEmail({
    title: `Watchdog doctor: ${failing.length} ${failing.length === 1 ? 'check is' : 'checks are'} failing`,
    lines: [
      `The doctor ran at ${report.ranAt} (UTC) and found data that breaks Watchdog's guarantees.`,
      ...failing.map(
        (c) => `${c}: ${report.failures[c]} (for example ${(report.samples[c] ?? []).join(', ') || 'n/a'})`,
      ),
      'The runbook (docs/runbook.md, "Doctor failures") says how to investigate each one.',
    ],
    links: [{ label: 'System health', url: new URL('/admin/system', appUrl).href }],
  });
}
