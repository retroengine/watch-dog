import type { Db } from '@watchdog/db';
import type { AuditEntryDto, SystemHealthDto, TopTargetDto } from '@watchdog/shared';
import { sql } from 'kysely';
import { readDoctorReport } from '../ops/doctor';

/**
 * Scheduled checks per minute by target host across all accounts (section M11 step 1): one site being
 * hammered by many accounts shows up at the top. Only active monitors count, so a blocked host (its
 * monitors suspended) drops off the list.
 */
export async function topTargets(db: Db): Promise<TopTargetDto[]> {
  const { rows } = await sql<{
    host: string;
    monitors: number;
    accounts: number;
    per_minute: number;
  }>`
    SELECT m.target_host AS host, count(*)::int AS monitors, count(DISTINCT m.user_id)::int AS accounts,
      sum(60.0 / m.interval_seconds)::float8 AS per_minute
    FROM monitors m
    WHERE NOT m.is_paused AND m.suspended_reason IS NULL AND m.target_host IS NOT NULL
    GROUP BY m.target_host
    ORDER BY per_minute DESC, host
    LIMIT 50
  `.execute(db);
  return rows.map((r) => ({
    host: r.host,
    monitors: r.monitors,
    accounts: r.accounts,
    checksPerMinute: Math.round(r.per_minute * 10) / 10,
  }));
}

/** The admin system page: the doctor's last report, every job's state, the outbox backlog and totals. */
export async function systemHealth(db: Db): Promise<SystemHealthDto> {
  const [doctor, jobs, counts] = await Promise.all([
    readDoctorReport(db),
    db.selectFrom('job_state').select(['name', 'value', 'updated_at']).orderBy('name').execute(),
    sql<{
      outbox: number;
      users: number;
      disabled: number;
      active: number;
      suspended: number;
    }>`
      SELECT
        (SELECT count(*)::int FROM alert_deliveries WHERE status IN ('pending', 'sending')) AS outbox,
        (SELECT count(*)::int FROM "user") AS users,
        (SELECT count(*)::int FROM profiles WHERE disabled_at IS NOT NULL) AS disabled,
        (SELECT count(*)::int FROM monitors WHERE NOT is_paused AND suspended_reason IS NULL) AS active,
        (SELECT count(*)::int FROM monitors WHERE suspended_reason IS NOT NULL) AS suspended
    `.execute(db),
  ]);
  const c = counts.rows[0]!;
  return {
    doctor,
    // The doctor's report is shown on its own; the email claim is bookkeeping.
    jobs: jobs
      .filter((j) => j.name !== 'doctor' && j.name !== 'doctor_email')
      .map((j) => ({ name: j.name, value: j.value, updatedAt: j.updated_at.toISOString() })),
    outboxPending: c.outbox,
    users: c.users,
    disabledUsers: c.disabled,
    activeMonitors: c.active,
    suspendedMonitors: c.suspended,
  };
}

/** The 100 newest audit entries, optionally for one actor or target, older than `before` for the next page. */
export async function listAudit(
  db: Db,
  filter: { actorId?: string; targetId?: string; before?: number },
): Promise<AuditEntryDto[]> {
  let query = db
    .selectFrom('audit_log as a')
    .leftJoin('user as u', 'u.id', 'a.actor_id')
    .select(['a.id', 'a.actor_id', 'u.email', 'a.action', 'a.target_type', 'a.target_id', 'a.details', 'a.created_at'])
    .orderBy('a.id', 'desc')
    .limit(100);
  if (filter.actorId) query = query.where('a.actor_id', '=', filter.actorId);
  if (filter.targetId) query = query.where('a.target_id', '=', filter.targetId);
  if (filter.before) query = query.where('a.id', '<', String(filter.before));
  const rows = await query.execute();
  return rows.map((r) => ({
    id: Number(r.id),
    actorId: r.actor_id,
    actorEmail: r.email,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    details: r.details,
    createdAt: r.created_at.toISOString(),
  }));
}
