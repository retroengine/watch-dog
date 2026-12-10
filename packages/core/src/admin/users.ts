import type { Db } from '@watchdog/db';
import {
  AppError,
  SUSPENDED_REASONS,
  type AdminUserDetail,
  type AdminUserRow,
  type PlanDto,
  type Role,
  type SuspendedReason,
} from '@watchdog/shared';
import { sql } from 'kysely';
import { recordAudit } from '../accounts/audit';
import { MONITOR_EVENTS_CHANNEL } from '../alerts/enqueue';
import { toEmail } from '../alerts/render';
import type { Mailer } from '../mail/mailer';
import { lockSuspensions, refreshSuspensions } from '../monitors/suspension';

export type AdminDeps = {
  db: Db;
  mailer: Mailer;
  appUrl: string;
  logger: { warn: (details: object, message: string) => void };
};
export type Actor = { id: string; requestId: string | null };

type UserRow = {
  id: string;
  email: string;
  name: string;
  created_at: Date;
  role: string | null;
  plan_id: string | null;
  disabled_at: Date | null;
  disabled_reason: string | null;
  monitors: number;
};

// A user who never made an API request has no profile yet; they get one with the defaults on first use.
const USER_COLUMNS = sql`
  u.id, u.email, u.name, u."createdAt" AS created_at, p.role, p.plan_id, p.disabled_at, p.disabled_reason,
  (SELECT count(*)::int FROM monitors m WHERE m.user_id = u.id) AS monitors
`;

function toRow(r: UserRow): AdminUserRow {
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    role: (r.role === 'admin' ? 'admin' : 'user') satisfies Role,
    planId: r.plan_id ?? 'free',
    createdAt: r.created_at.toISOString(),
    disabledAt: r.disabled_at?.toISOString() ?? null,
    disabledReason: r.disabled_reason,
    monitors: r.monitors,
  };
}

/** The 50 newest accounts whose email or name contains `q` (all of them when q is empty). */
export async function searchUsers(db: Db, q: string): Promise<AdminUserRow[]> {
  // ILIKE wildcards in the search text are matched literally.
  const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const { rows } = await sql<UserRow>`
    SELECT ${USER_COLUMNS}
    FROM "user" u LEFT JOIN profiles p ON p.user_id = u.id
    WHERE ${q} = '' OR u.email ILIKE ${pattern} OR u.name ILIKE ${pattern}
    ORDER BY u."createdAt" DESC
    LIMIT 50
  `.execute(db);
  return rows.map(toRow);
}

export async function getUserDetail(db: Db, userId: string): Promise<AdminUserDetail> {
  const { rows } = await sql<
    UserRow & {
      email_verified: boolean;
      active: number;
      suspended: Record<string, number> | null;
      channels: number;
      status_pages: number;
      per_minute: number;
      sessions: number;
    }
  >`
    SELECT ${USER_COLUMNS}, u."emailVerified" AS email_verified,
      (SELECT count(*)::int FROM monitors m WHERE m.user_id = u.id AND NOT m.is_paused AND m.suspended_reason IS NULL) AS active,
      (SELECT jsonb_object_agg(s.reason, s.n) FROM (
         SELECT suspended_reason AS reason, count(*)::int AS n FROM monitors
         WHERE user_id = u.id AND suspended_reason IS NOT NULL GROUP BY suspended_reason) s) AS suspended,
      (SELECT count(*)::int FROM alert_channels c WHERE c.user_id = u.id) AS channels,
      (SELECT count(*)::int FROM status_pages s WHERE s.user_id = u.id) AS status_pages,
      (SELECT COALESCE(sum(60.0 / m.interval_seconds), 0)::float8 FROM monitors m
       WHERE m.user_id = u.id AND NOT m.is_paused AND m.suspended_reason IS NULL) AS per_minute,
      (SELECT count(*)::int FROM session s WHERE s."userId" = u.id AND s."expiresAt" > now()) AS sessions
    FROM "user" u LEFT JOIN profiles p ON p.user_id = u.id
    WHERE u.id = ${userId}
  `.execute(db);
  const r = rows[0];
  if (!r) throw new AppError('NOT_FOUND', 'User not found');
  const suspended = Object.fromEntries(SUSPENDED_REASONS.map((k) => [k, r.suspended?.[k] ?? 0])) as Record<
    SuspendedReason,
    number
  >;
  return {
    ...toRow(r),
    emailVerified: r.email_verified,
    activeMonitors: r.active,
    suspended,
    channels: r.channels,
    statusPages: r.status_pages,
    checksPerMinute: Math.round(r.per_minute * 10) / 10,
    sessions: r.sessions,
  };
}

export async function listPlans(db: Db): Promise<PlanDto[]> {
  const rows = await db.selectFrom('plans').selectAll().orderBy('max_monitors').execute();
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    maxMonitors: p.max_monitors,
    maxStatusPages: p.max_status_pages,
    minIntervalSeconds: p.min_interval_seconds,
  }));
}

/** The target's profile, locked, created with the defaults if they never used the API. */
async function lockProfile(trx: Db, userId: string) {
  const exists = await trx.selectFrom('user').select('id').where('id', '=', userId).executeTakeFirst();
  if (!exists) throw new AppError('NOT_FOUND', 'User not found');
  await trx
    .insertInto('profiles')
    .values({ user_id: userId })
    .onConflict((oc) => oc.column('user_id').doNothing())
    .execute();
  return trx.selectFrom('profiles').selectAll().where('user_id', '=', userId).forUpdate().executeTakeFirstOrThrow();
}

/**
 * Disables an account in one transaction (section M11 step 1): marks it, suspends its monitors with
 * `account_disabled` (claim_id = NULL drops any check in flight), ends every session so the next request
 * is 401, and writes the audit row. Admins can't be disabled here, and nobody can disable themselves.
 */
export async function disableUser(
  deps: AdminDeps,
  actor: Actor,
  userId: string,
  reason: string,
): Promise<AdminUserDetail> {
  if (userId === actor.id) throw new AppError('FORBIDDEN', "You can't disable your own account");
  await deps.db.transaction().execute(async (trx) => {
    await lockSuspensions(trx);
    const profile = await lockProfile(trx, userId);
    if (profile.role === 'admin')
      throw new AppError('FORBIDDEN', 'Remove the admin role before disabling this account');
    if (profile.disabled_at === null) {
      await trx
        .updateTable('profiles')
        .set({ disabled_at: sql`now()`, disabled_reason: reason })
        .where('user_id', '=', userId)
        .execute();
    }
    const changes = await refreshSuspensions(trx, [userId]);
    const ended = await sql`DELETE FROM session WHERE "userId" = ${userId}`.execute(trx);
    // Open live streams outlive their session; this tells every API instance to end them (at commit).
    await sql`SELECT pg_notify(${MONITOR_EVENTS_CHANNEL}, ${JSON.stringify({ userId, signedOut: true })})`.execute(trx);
    await recordAudit(trx, {
      actorId: actor.id,
      action: 'admin.user.disable',
      targetType: 'user',
      targetId: userId,
      requestId: actor.requestId,
      details: {
        reason,
        suspended: changes.filter((c) => c.to === 'account_disabled').length,
        sessionsEnded: Number(ended.numAffectedRows ?? 0n),
      },
    });
  });
  return getUserDetail(deps.db, userId);
}

/** Re-enables an account. Only `account_disabled` suspensions lift; a blocked host or quota still applies. */
export async function enableUser(deps: AdminDeps, actor: Actor, userId: string): Promise<AdminUserDetail> {
  await deps.db.transaction().execute(async (trx) => {
    await lockSuspensions(trx);
    await lockProfile(trx, userId);
    await trx
      .updateTable('profiles')
      .set({ disabled_at: null, disabled_reason: null })
      .where('user_id', '=', userId)
      .execute();
    const changes = await refreshSuspensions(trx, [userId]);
    await recordAudit(trx, {
      actorId: actor.id,
      action: 'admin.user.enable',
      targetType: 'user',
      targetId: userId,
      requestId: actor.requestId,
      details: {
        restored: changes.filter((c) => c.from === 'account_disabled' && c.to === null).length,
        pausedAtHostCap: changes.filter((c) => c.paused).length,
      },
    });
  });
  return getUserDetail(deps.db, userId);
}

/**
 * Moves an account to another plan. Over the new monitor limit, the newest monitors beyond it are suspended
 * with `over_quota` and the owner is emailed after the commit; a bigger plan brings them back.
 */
export async function changePlan(
  deps: AdminDeps,
  actor: Actor,
  userId: string,
  planId: string,
): Promise<AdminUserDetail> {
  const result = await deps.db.transaction().execute(async (trx) => {
    await lockSuspensions(trx);
    const plan = await trx.selectFrom('plans').selectAll().where('id', '=', planId).executeTakeFirst();
    if (!plan) throw new AppError('VALIDATION_FAILED', 'Some fields are invalid', { planId: ['Unknown plan'] });
    const profile = await lockProfile(trx, userId);
    await trx.updateTable('profiles').set({ plan_id: planId }).where('user_id', '=', userId).execute();
    const changes = await refreshSuspensions(trx, [userId]);
    const suspendedIds = changes.filter((c) => c.to === 'over_quota').map((c) => c.id);
    const restored = changes.filter((c) => c.from === 'over_quota' && c.to === null).length;
    await recordAudit(trx, {
      actorId: actor.id,
      action: 'admin.user.plan',
      targetType: 'user',
      targetId: userId,
      requestId: actor.requestId,
      details: {
        from: profile.plan_id,
        to: planId,
        suspended: suspendedIds.length,
        restored,
        pausedAtHostCap: changes.filter((c) => c.paused).length,
      },
    });
    if (suspendedIds.length === 0) return null;
    const names = await trx
      .selectFrom('monitors')
      .select('name')
      .where('id', 'in', suspendedIds)
      .orderBy('name')
      .execute();
    const owner = await trx.selectFrom('user').select('email').where('id', '=', userId).executeTakeFirstOrThrow();
    return { email: owner.email, planName: plan.name, limit: plan.max_monitors, names: names.map((n) => n.name) };
  });

  // After the commit: no network inside a transaction. A failed email doesn't undo the change.
  if (result) {
    const message = toEmail({
      title: `${result.names.length} of your monitors are suspended`,
      lines: [
        `Your Watchdog plan is now ${result.planName}, which allows ${result.limit} monitors.`,
        `We kept your oldest monitors running and suspended these: ${result.names.join(', ')}.`,
        'Delete monitors you no longer need, or change plan, to resume them.',
      ],
      links: [{ label: 'Your monitors', url: new URL('/dashboard', deps.appUrl).href }],
    });
    await deps.mailer.sendAccountEmail(result.email, message.subject, message).catch((err: unknown) => {
      // The error's name only: SMTP errors can quote the recipient's address.
      const name = err instanceof Error ? err.name : 'Error';
      deps.logger.warn({ userId, error: name }, 'plan change email failed; the owner was not told');
    });
  }
  return getUserDetail(deps.db, userId);
}
