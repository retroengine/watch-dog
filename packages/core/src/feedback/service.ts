import type { Db } from '@watchdog/db';
import { AppError, type FeedbackDto, type FeedbackKind } from '@watchdog/shared';
import { sql } from 'kysely';

/** Per user per hour: enough for real feedback, too few to flood the admin page. */
export const FEEDBACK_PER_HOUR = 10;

/** Stores in-app feedback (section M11). Counted under the profile lock so parallel posts can't pass the cap. */
export async function createFeedback(
  db: Db,
  userId: string,
  input: { kind: FeedbackKind; message: string; page: string | null },
): Promise<{ id: number }> {
  return db.transaction().execute(async (trx) => {
    await trx.selectFrom('profiles').select('user_id').where('user_id', '=', userId).forUpdate().execute();
    const { count } = await trx
      .selectFrom('feedback')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('user_id', '=', userId)
      .where('created_at', '>', sql<Date>`now() - interval '1 hour'`)
      .executeTakeFirstOrThrow();
    if (Number(count) >= FEEDBACK_PER_HOUR) {
      throw new AppError('RATE_LIMITED', 'Thanks! You have sent a lot of feedback this hour; please try again later.');
    }
    const row = await trx
      .insertInto('feedback')
      .values({ user_id: userId, kind: input.kind, message: input.message, page: input.page })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { id: Number(row.id) };
  });
}

/** The 100 newest messages, for the admin feedback page. */
export async function listFeedback(db: Db): Promise<FeedbackDto[]> {
  const rows = await db
    .selectFrom('feedback as f')
    .leftJoin('user as u', 'u.id', 'f.user_id')
    .select(['f.id', 'f.user_id', 'u.email', 'f.kind', 'f.message', 'f.page', 'f.created_at'])
    .orderBy('f.id', 'desc')
    .limit(100)
    .execute();
  return rows.map((r) => ({
    id: Number(r.id),
    userId: r.user_id,
    userEmail: r.email,
    kind: r.kind as FeedbackKind,
    message: r.message,
    page: r.page,
    createdAt: r.created_at.toISOString(),
  }));
}
