import type { Db } from '@watchdog/db';
import { AppError, type MeDto, type Role, type UpdateMeInput } from '@watchdog/shared';
import { recordAudit } from './audit';
import { deleteAuthUser, findAuthUserByEmail, findAuthUserById, updateAuthUserName } from './auth-users';

export type Profile = {
  userId: string;
  planId: string;
  role: Role;
  timezone: string;
  disabledAt: Date | null;
};

/**
 * Returns the user's profile, creating it with the defaults on first use (section M3 step 4). `onCreate`
 * runs in the same transaction as the insert, only for the request that actually created the profile, so
 * whatever it sets up (the default alert channel) exists exactly once, or not at all.
 */
export async function ensureProfile(db: Db, userId: string, onCreate?: (trx: Db) => Promise<void>): Promise<Profile> {
  const select = () =>
    db
      .selectFrom('profiles')
      .select(['user_id', 'plan_id', 'role', 'timezone', 'disabled_at'])
      .where('user_id', '=', userId)
      .executeTakeFirst();
  let row = await select();
  if (!row) {
    await db.transaction().execute(async (trx) => {
      const inserted = await trx
        .insertInto('profiles')
        .values({ user_id: userId })
        .onConflict((oc) => oc.column('user_id').doNothing())
        .returning('user_id')
        .executeTakeFirst();
      if (inserted && onCreate) await onCreate(trx);
    });
    row = await select();
  }
  if (!row) throw new AppError('NOT_FOUND', 'Not found');
  return {
    userId: row.user_id,
    planId: row.plan_id,
    role: row.role === 'admin' ? 'admin' : 'user',
    timezone: row.timezone,
    disabledAt: row.disabled_at,
  };
}

/** What the account uses against its plan. */
async function countUsage(db: Db, userId: string): Promise<{ monitors: number; statusPages: number }> {
  const count = (table: 'monitors' | 'status_pages') =>
    db
      .selectFrom(table)
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('user_id', '=', userId)
      .executeTakeFirstOrThrow()
      .then((r) => Number(r.count));
  const [monitors, statusPages] = await Promise.all([count('monitors'), count('status_pages')]);
  return { monitors, statusPages };
}

export async function getMe(db: Db, userId: string): Promise<MeDto> {
  const row = await db
    .selectFrom('profiles')
    .innerJoin('user', 'user.id', 'profiles.user_id')
    .innerJoin('plans', 'plans.id', 'profiles.plan_id')
    .select([
      'user.id',
      'user.email',
      'user.name',
      'profiles.role',
      'profiles.timezone',
      'plans.id as plan_id',
      'plans.name as plan_name',
      'plans.max_monitors',
      'plans.min_interval_seconds',
      'plans.max_status_pages',
      'plans.channel_types',
    ])
    .where('profiles.user_id', '=', userId)
    .executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'Not found');
  const usage = await countUsage(db, userId);
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role === 'admin' ? 'admin' : 'user',
    timezone: row.timezone,
    plan: {
      id: row.plan_id,
      name: row.plan_name,
      maxMonitors: row.max_monitors,
      minIntervalSeconds: row.min_interval_seconds,
      maxStatusPages: row.max_status_pages,
      channelTypes: row.channel_types,
    },
    usage: {
      monitors: { used: usage.monitors, allowed: row.max_monitors },
      statusPages: { used: usage.statusPages, allowed: row.max_status_pages },
    },
  };
}

export async function updateMe(db: Db, userId: string, input: UpdateMeInput): Promise<MeDto> {
  await db.transaction().execute(async (trx) => {
    if (input.name !== undefined) await updateAuthUserName(trx, userId, input.name);
    if (input.timezone !== undefined) {
      await trx.updateTable('profiles').set({ timezone: input.timezone }).where('user_id', '=', userId).execute();
    }
  });
  return getMe(db, userId);
}

/** Deletes the account and everything it owns; the audit row is written in the same transaction. */
export async function deleteAccount(db: Db, userId: string, requestId: string | null): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const user = await findAuthUserById(trx, userId);
    if (!user) throw new AppError('NOT_FOUND', 'Not found');
    await recordAudit(trx, {
      actorId: userId,
      action: 'user.delete',
      targetType: 'user',
      targetId: userId,
      requestId,
      details: { email: user.email },
    });
    await deleteAuthUser(trx, userId);
  });
}

/** Changes a user's role by email (the make-admin script). There is no API to become admin. */
export async function setRoleByEmail(db: Db, email: string, role: Role, actorId: string | null): Promise<string> {
  const user = await findAuthUserByEmail(db, email);
  if (!user) throw new AppError('NOT_FOUND', `No user with email ${email}`);
  await ensureProfile(db, user.id);
  await db.transaction().execute(async (trx) => {
    await trx.updateTable('profiles').set({ role }).where('user_id', '=', user.id).execute();
    await recordAudit(trx, {
      actorId,
      action: 'user.role_change',
      targetType: 'user',
      targetId: user.id,
      details: { role },
    });
  });
  return user.id;
}
