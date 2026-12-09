import type { Db, DB } from '@watchdog/db';
import {
  AppError,
  MAINTENANCE_START_SKEW_MS,
  windowProblem,
  type CreateMaintenanceWindowInput,
  type MaintenanceState,
  type MaintenanceWindowDto,
  type UpdateMaintenanceWindowInput,
} from '@watchdog/shared';
import type { Selectable } from 'kysely';
import { recordAudit } from '../accounts/audit';
import { isUuid } from '../monitors/types';

/** Upcoming or active windows per account: a bound on what one account can create. */
export const MAX_OPEN_WINDOWS = 50;
/** Ended windows stay listed this long. */
const LIST_ENDED_FOR_MS = 30 * 24 * 3600_000;

type WindowRow = Selectable<DB['maintenance_windows']> & { monitor_name: string | null };

const notFound = () => new AppError('NOT_FOUND', 'Maintenance window not found');
const invalid = (field: string, message: string) => new AppError('VALIDATION_FAILED', message, { [field]: [message] });

export function maintenanceState(startsAt: Date, endsAt: Date, now: Date): MaintenanceState {
  if (startsAt.getTime() > now.getTime()) return 'upcoming';
  return endsAt.getTime() > now.getTime() ? 'active' : 'ended';
}

function toDto(row: WindowRow, now: Date): MaintenanceWindowDto {
  return {
    id: row.id,
    monitorId: row.monitor_id,
    monitorName: row.monitor_name,
    startsAt: row.starts_at.toISOString(),
    endsAt: row.ends_at.toISOString(),
    reason: row.reason,
    state: maintenanceState(row.starts_at, row.ends_at, now),
    createdAt: row.created_at.toISOString(),
  };
}

function selectWindows(db: Db, userId: string) {
  return (
    db
      .selectFrom('maintenance_windows as w')
      // Joined on the owner too: defence in depth, since writes already check the monitor is theirs.
      .leftJoin('monitors as m', (j) => j.onRef('m.id', '=', 'w.monitor_id').onRef('m.user_id', '=', 'w.user_id'))
      .selectAll('w')
      .select('m.name as monitor_name')
      .where('w.user_id', '=', userId)
  );
}

/**
 * A start may be "now" by the browser's clock, a little behind ours. Within the skew it becomes now; before
 * that it's refused. A window can never reach into the past, or it would erase downtime already measured.
 */
function futureStart(startsAt: Date, now: Date): Date {
  if (startsAt.getTime() < now.getTime() - MAINTENANCE_START_SKEW_MS) {
    throw invalid('startsAt', "A window can't start in the past");
  }
  return startsAt.getTime() < now.getTime() ? now : startsAt;
}

function checkSpan(startsAt: Date, endsAt: Date): void {
  const problem = windowProblem(startsAt, endsAt);
  if (problem) throw invalid('endsAt', problem);
}

export async function listMaintenanceWindows(db: Db, userId: string, now: Date): Promise<MaintenanceWindowDto[]> {
  const rows = await selectWindows(db, userId)
    .where('w.ends_at', '>', new Date(now.getTime() - LIST_ENDED_FOR_MS))
    .orderBy('w.starts_at', 'desc')
    .limit(200)
    .execute();
  return rows.map((r) => toDto(r, now));
}

export async function createMaintenanceWindow(
  db: Db,
  userId: string,
  input: CreateMaintenanceWindowInput,
  now: Date,
  requestId: string | null = null,
): Promise<MaintenanceWindowDto> {
  const startsAt = futureStart(new Date(input.startsAt), now);
  const endsAt = new Date(input.endsAt);
  checkSpan(startsAt, endsAt);

  const id = await db.transaction().execute(async (trx) => {
    // Lock the profile row so two requests can't both pass the count check (section 16.5).
    await trx.selectFrom('profiles').select('user_id').where('user_id', '=', userId).forUpdate().execute();
    if (input.monitorId !== null) {
      const owned = isUuid(input.monitorId)
        ? await trx
            .selectFrom('monitors')
            .select('id')
            .where('id', '=', input.monitorId)
            .where('user_id', '=', userId)
            .executeTakeFirst()
        : undefined;
      if (!owned) throw new AppError('NOT_FOUND', 'Monitor not found');
    }
    const { count } = await trx
      .selectFrom('maintenance_windows')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('user_id', '=', userId)
      .where('ends_at', '>', now)
      .executeTakeFirstOrThrow();
    if (Number(count) >= MAX_OPEN_WINDOWS) {
      throw new AppError('QUOTA_EXCEEDED', `You can have ${MAX_OPEN_WINDOWS} upcoming or active maintenance windows.`);
    }
    const row = await trx
      .insertInto('maintenance_windows')
      .values({
        user_id: userId,
        monitor_id: input.monitorId,
        starts_at: startsAt,
        ends_at: endsAt,
        reason: input.reason,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await recordAudit(trx, {
      actorId: userId,
      action: 'maintenance.create',
      targetType: 'maintenance_window',
      targetId: row.id,
      requestId,
      details: { monitorId: input.monitorId, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() },
    });
    return row.id;
  });
  return getMaintenanceWindow(db, userId, id, now);
}

export async function getMaintenanceWindow(
  db: Db,
  userId: string,
  id: string,
  now: Date,
): Promise<MaintenanceWindowDto> {
  if (!isUuid(id)) throw notFound();
  const row = await selectWindows(db, userId).where('w.id', '=', id).executeTakeFirstOrThrow(notFound);
  return toDto(row, now);
}

/**
 * Changes a window without letting it reach further into the past than it already does:
 * an upcoming window follows the create rules; an active one can be ended early or extended, but its start
 * stays; an ended one is history, so only its reason can change. Shrinking a window only ever makes the
 * numbers stricter, so that's always allowed.
 */
export async function updateMaintenanceWindow(
  db: Db,
  userId: string,
  id: string,
  patch: UpdateMaintenanceWindowInput,
  now: Date,
  requestId: string | null = null,
): Promise<MaintenanceWindowDto> {
  if (!isUuid(id)) throw notFound();
  await db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom('maintenance_windows')
      .selectAll()
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .forUpdate()
      .executeTakeFirstOrThrow(notFound);

    const state = maintenanceState(row.starts_at, row.ends_at, now);
    const askedStart = patch.startsAt === undefined ? null : new Date(patch.startsAt);
    const askedEnd = patch.endsAt === undefined ? null : new Date(patch.endsAt);
    const startChanged = askedStart !== null && askedStart.getTime() !== row.starts_at.getTime();
    const endChanged = askedEnd !== null && askedEnd.getTime() !== row.ends_at.getTime();

    let startsAt = row.starts_at;
    const endsAt = askedEnd ?? row.ends_at;
    if (state === 'ended' && (startChanged || endChanged)) {
      throw invalid('endsAt', "An ended window can't be changed");
    }
    if (state === 'active' && startChanged) throw invalid('startsAt', 'A window that has started keeps its start');
    if (state === 'upcoming' && askedStart) startsAt = futureStart(askedStart, now);
    checkSpan(startsAt, endsAt);

    await trx
      .updateTable('maintenance_windows')
      .set({
        starts_at: startsAt,
        ends_at: endsAt,
        ...(patch.reason === undefined ? {} : { reason: patch.reason }),
      })
      .where('id', '=', id)
      .execute();
    await recordAudit(trx, {
      actorId: userId,
      action: 'maintenance.update',
      targetType: 'maintenance_window',
      targetId: id,
      requestId,
      details: { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() },
    });
  });
  return getMaintenanceWindow(db, userId, id, now);
}

/** Always allowed: removing a window only adds measured time back. */
export async function deleteMaintenanceWindow(
  db: Db,
  userId: string,
  id: string,
  requestId: string | null = null,
): Promise<void> {
  if (!isUuid(id)) throw notFound();
  await db.transaction().execute(async (trx) => {
    const deleted = await trx
      .deleteFrom('maintenance_windows')
      .where('id', '=', id)
      .where('user_id', '=', userId)
      .returning('id')
      .executeTakeFirst();
    if (!deleted) throw notFound();
    await recordAudit(trx, {
      actorId: userId,
      action: 'maintenance.delete',
      targetType: 'maintenance_window',
      targetId: id,
      requestId,
    });
  });
}
