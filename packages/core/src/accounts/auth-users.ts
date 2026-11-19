// The only module that queries Better Auth's own tables ("user", "session", ...), whose columns are
// camelCase and quoted. Everything else goes through these functions.
import type { Db } from '@watchdog/db';

export type AuthUser = { id: string; email: string; name: string; emailVerified: boolean };

export async function findAuthUserById(db: Db, userId: string): Promise<AuthUser | undefined> {
  return db
    .selectFrom('user')
    .select(['id', 'email', 'name', 'emailVerified'])
    .where('id', '=', userId)
    .executeTakeFirst();
}

export async function findAuthUserByEmail(db: Db, email: string): Promise<AuthUser | undefined> {
  return db
    .selectFrom('user')
    .select(['id', 'email', 'name', 'emailVerified'])
    .where('email', '=', email.trim().toLowerCase())
    .executeTakeFirst();
}

export async function updateAuthUserName(db: Db, userId: string, name: string): Promise<void> {
  await db.updateTable('user').set({ name, updatedAt: new Date() }).where('id', '=', userId).execute();
}

/** Deletes the user; foreign keys cascade to sessions, accounts, the profile and (later) monitors. */
export async function deleteAuthUser(db: Db, userId: string): Promise<void> {
  await db.deleteFrom('user').where('id', '=', userId).execute();
}

/** Ends every session of a user, e.g. when an admin disables the account (section 16.8). */
export async function deleteSessionsOf(db: Db, userId: string): Promise<void> {
  await db.deleteFrom('session').where('userId', '=', userId).execute();
}

/** Tests only: skip clicking the verification link. */
export async function markEmailVerified(db: Db, userId: string): Promise<void> {
  await db.updateTable('user').set({ emailVerified: true }).where('id', '=', userId).execute();
}
