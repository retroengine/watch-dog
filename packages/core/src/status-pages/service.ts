import type { Db, DB } from '@watchdog/db';
import {
  AppError,
  RESERVED_STATUS_SLUGS,
  type CreateStatusPageInput,
  type StatusPageDto,
  type UpdateStatusPageInput,
} from '@watchdog/shared';
import type { Selectable } from 'kysely';
import { recordAudit } from '../accounts/audit';
import { isUuid } from '../monitors/types';

type PageRow = Selectable<DB['status_pages']>;
type ComponentInput = CreateStatusPageInput['components'][number];

const notFound = () => new AppError('NOT_FOUND', 'Status page not found');
const slugTaken = () => new AppError('VALIDATION_FAILED', 'That address is taken', { slug: ['That address is taken'] });
const slugReserved = () =>
  new AppError('VALIDATION_FAILED', 'That address is reserved', { slug: ['That address is reserved'] });

/** Reserved slugs are for admins only, so nobody else can publish a page that poses as Watchdog's own. */
async function assertMayUseSlug(trx: Db, userId: string, slug: string): Promise<void> {
  if (!RESERVED_STATUS_SLUGS.has(slug)) return;
  const profile = await trx.selectFrom('profiles').select('role').where('user_id', '=', userId).executeTakeFirst();
  if (profile?.role !== 'admin') throw slugReserved();
}

async function toDto(db: Db, row: PageRow): Promise<StatusPageDto> {
  const components = await db
    .selectFrom('status_page_monitors as c')
    .innerJoin('monitors as m', 'm.id', 'c.monitor_id')
    .select(['c.monitor_id', 'c.display_name', 'c.position'])
    .where('c.status_page_id', '=', row.id)
    .where('m.user_id', '=', row.user_id) // defence in depth: writes check ownership too
    .orderBy('c.position')
    .execute();
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    timezone: row.timezone,
    published: row.published,
    components: components.map((c) => ({ monitorId: c.monitor_id, displayName: c.display_name, position: c.position })),
    createdAt: row.created_at.toISOString(),
  };
}

async function findOwned(db: Db, userId: string, id: string, lock = false): Promise<PageRow> {
  if (!isUuid(id)) throw notFound();
  let q = db.selectFrom('status_pages').selectAll().where('id', '=', id).where('user_id', '=', userId);
  if (lock) q = q.forUpdate();
  return q.executeTakeFirstOrThrow(notFound);
}

/** Someone else's monitor in the list is "not found", like everywhere else (tenancy, CLAUDE.md rule 2). */
async function assertOwnsMonitors(trx: Db, userId: string, components: readonly ComponentInput[]): Promise<void> {
  if (components.length === 0) return;
  const ids = components.map((c) => c.monitorId);
  const owned = await trx
    .selectFrom('monitors')
    .select('id')
    .where('user_id', '=', userId)
    .where('id', 'in', ids)
    .execute();
  if (owned.length !== new Set(ids).size) throw new AppError('NOT_FOUND', 'Monitor not found');
}

async function replaceComponents(trx: Db, pageId: string, components: readonly ComponentInput[]): Promise<void> {
  await trx.deleteFrom('status_page_monitors').where('status_page_id', '=', pageId).execute();
  if (components.length === 0) return;
  await trx
    .insertInto('status_page_monitors')
    .values(
      components.map((c, position) => ({
        status_page_id: pageId,
        monitor_id: c.monitorId,
        display_name: c.displayName,
        position,
      })),
    )
    .execute();
}

async function assertSlugFree(trx: Db, slug: string, exceptId: string | null): Promise<void> {
  let q = trx.selectFrom('status_pages').select('id').where('slug', '=', slug);
  if (exceptId) q = q.where('id', '!=', exceptId);
  if (await q.executeTakeFirst()) throw slugTaken();
}

/** A unique violation on the slug means another request took it between our check and our write. */
function isSlugConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    error.constraint === 'status_pages_slug_key'
  );
}

export async function listStatusPages(db: Db, userId: string): Promise<StatusPageDto[]> {
  const rows = await db
    .selectFrom('status_pages')
    .selectAll()
    .where('user_id', '=', userId)
    .orderBy('created_at')
    .execute();
  return Promise.all(rows.map((r) => toDto(db, r)));
}

export async function getStatusPage(db: Db, userId: string, id: string): Promise<StatusPageDto> {
  return toDto(db, await findOwned(db, userId, id));
}

/** Creates a page within the plan's limit (section M10 step 4). Slugs are global: they're public addresses. */
export async function createStatusPage(
  db: Db,
  userId: string,
  input: CreateStatusPageInput,
  requestId: string | null = null,
): Promise<StatusPageDto> {
  try {
    const row = await db.transaction().execute(async (trx) => {
      // Lock the profile row so two requests can't both pass the count check (section 16.5).
      const plan = await trx
        .selectFrom('profiles')
        .innerJoin('plans', 'plans.id', 'profiles.plan_id')
        .select('plans.max_status_pages')
        .where('profiles.user_id', '=', userId)
        .forUpdate('profiles')
        .executeTakeFirstOrThrow(() => new AppError('NOT_FOUND', 'Not found'));
      const { count } = await trx
        .selectFrom('status_pages')
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .where('user_id', '=', userId)
        .executeTakeFirstOrThrow();
      if (Number(count) >= plan.max_status_pages) {
        const n = plan.max_status_pages;
        throw new AppError('QUOTA_EXCEEDED', `Your plan allows ${n} status page${n === 1 ? '' : 's'}.`);
      }
      await assertMayUseSlug(trx, userId, input.slug);
      await assertSlugFree(trx, input.slug, null);
      await assertOwnsMonitors(trx, userId, input.components);
      const page = await trx
        .insertInto('status_pages')
        .values({
          user_id: userId,
          slug: input.slug,
          title: input.title,
          description: input.description,
          timezone: input.timezone,
          published: input.published,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await replaceComponents(trx, page.id, input.components);
      await recordAudit(trx, {
        actorId: userId,
        action: 'status_page.create',
        targetType: 'status_page',
        targetId: page.id,
        requestId,
        details: { slug: input.slug, published: input.published },
      });
      return page;
    });
    return await toDto(db, row);
  } catch (error) {
    if (isSlugConflict(error)) throw slugTaken();
    throw error;
  }
}

/** Returns the page and the slug it had before, so the caller can drop both from the public cache. */
export async function updateStatusPage(
  db: Db,
  userId: string,
  id: string,
  patch: UpdateStatusPageInput,
  requestId: string | null = null,
): Promise<{ page: StatusPageDto; previousSlug: string }> {
  try {
    const { row, previousSlug } = await db.transaction().execute(async (trx) => {
      const before = await findOwned(trx, userId, id, true);
      if (patch.slug !== undefined && patch.slug !== before.slug) {
        await assertMayUseSlug(trx, userId, patch.slug);
        await assertSlugFree(trx, patch.slug, id);
      }
      if (patch.components) {
        await assertOwnsMonitors(trx, userId, patch.components);
        await replaceComponents(trx, id, patch.components);
      }
      const changes = {
        ...(patch.slug === undefined ? {} : { slug: patch.slug }),
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.description === undefined ? {} : { description: patch.description }),
        ...(patch.timezone === undefined ? {} : { timezone: patch.timezone }),
        ...(patch.published === undefined ? {} : { published: patch.published }),
      };
      // A components-only change has no columns to set, and an empty SET is invalid SQL.
      const row =
        Object.keys(changes).length === 0
          ? before
          : await trx
              .updateTable('status_pages')
              .set(changes)
              .where('id', '=', id)
              .returningAll()
              .executeTakeFirstOrThrow();
      if (patch.published !== undefined && patch.published !== before.published) {
        await recordAudit(trx, {
          actorId: userId,
          action: patch.published ? 'status_page.publish' : 'status_page.unpublish',
          targetType: 'status_page',
          targetId: id,
          requestId,
          details: { slug: row.slug },
        });
      }
      return { row, previousSlug: before.slug };
    });
    return { page: await toDto(db, row), previousSlug };
  } catch (error) {
    if (isSlugConflict(error)) throw slugTaken();
    throw error;
  }
}

/** Returns the deleted page's slug, for the public cache. */
export async function deleteStatusPage(
  db: Db,
  userId: string,
  id: string,
  requestId: string | null = null,
): Promise<string> {
  if (!isUuid(id)) throw notFound();
  return db.transaction().execute(async (trx) => {
    const deleted = await trx
      .deleteFrom('status_pages')
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .returning('slug')
      .executeTakeFirst();
    if (!deleted) throw notFound();
    await recordAudit(trx, {
      actorId: userId,
      action: 'status_page.delete',
      targetType: 'status_page',
      targetId: id,
      requestId,
      details: { slug: deleted.slug },
    });
    return deleted.slug;
  });
}
