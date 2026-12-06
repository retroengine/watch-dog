import type { Db } from '@watchdog/db';
import {
  AppError,
  type AlertDeliveryDto,
  type FailureReason,
  type IncidentDetailDto,
  type IncidentDto,
  type IncidentSnapshotDto,
} from '@watchdog/shared';
import { sql } from 'kysely';
import { isUuid } from '../monitors/types';

type Page = { cursor?: string; limit: number };
type IncidentRow = {
  id: string;
  monitor_id: string;
  monitor_name: string;
  started_at: Date;
  confirmed_at: Date;
  resolved_at: Date | null;
  cause: string;
  last_error: string | null;
  in_maintenance: boolean;
  acknowledged_at: Date | null;
};

const notFound = () => new AppError('NOT_FOUND', 'Not found');

// Newest first, ties broken by id, so a page boundary between two incidents that started together is exact.
const encodeCursor = (row: IncidentRow) =>
  Buffer.from(`${row.started_at.toISOString()}|${row.id}`).toString('base64url');

function decodeCursor(cursor: string): { startedAt: Date; id: string } {
  const [iso = '', id = ''] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const startedAt = new Date(iso);
  if (Number.isNaN(startedAt.getTime()) || !isUuid(id)) {
    throw new AppError('VALIDATION_FAILED', 'Invalid cursor', { cursor: ['Invalid cursor'] });
  }
  return { startedAt, id };
}

function toDto(r: IncidentRow): IncidentDto {
  return {
    id: r.id,
    monitorId: r.monitor_id,
    monitorName: r.monitor_name,
    startedAt: r.started_at.toISOString(),
    confirmedAt: r.confirmed_at.toISOString(),
    resolvedAt: r.resolved_at?.toISOString() ?? null,
    cause: r.cause as FailureReason,
    lastError: r.last_error,
    inMaintenance: r.in_maintenance,
    acknowledgedAt: r.acknowledged_at?.toISOString() ?? null,
  };
}

function baseQuery(db: Db, userId: string) {
  return db
    .selectFrom('incidents as i')
    .innerJoin('monitors as m', 'm.id', 'i.monitor_id')
    .select([
      'i.id',
      'i.monitor_id',
      'm.name as monitor_name',
      'i.started_at',
      'i.confirmed_at',
      'i.resolved_at',
      'i.cause',
      'i.last_error',
      'i.in_maintenance',
      'i.acknowledged_at',
    ])
    .where('i.user_id', '=', userId)
    .where('m.user_id', '=', userId);
}

/**
 * The caller's incidents, newest first (section M6 step 9), all of them or one monitor's. Another user's
 * monitor is 404, like a missing one.
 */
export async function listIncidents(
  db: Db,
  userId: string,
  filter: { monitorId?: string },
  page: Page,
): Promise<{ items: IncidentDto[]; nextCursor: string | null }> {
  let query = baseQuery(db, userId);
  if (filter.monitorId !== undefined) {
    if (!isUuid(filter.monitorId)) throw notFound();
    const owned = await db
      .selectFrom('monitors')
      .select('id')
      .where('id', '=', filter.monitorId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    if (!owned) throw notFound();
    query = query.where('i.monitor_id', '=', filter.monitorId);
  }
  if (page.cursor) {
    const c = decodeCursor(page.cursor);
    query = query.where(sql<boolean>`(i.started_at, i.id) < (${c.startedAt}, ${c.id})`);
  }
  const rows = (await query
    .orderBy('i.started_at', 'desc')
    .orderBy('i.id', 'desc')
    .limit(page.limit + 1)
    .execute()) as IncidentRow[];
  const items = rows.slice(0, page.limit);
  const last = items.at(-1);
  return {
    items: items.map(toDto),
    nextCursor: rows.length > page.limit && last ? encodeCursor(last) : null,
  };
}

/** One incident with its failing-response snapshot and every alert delivery. Owner only. */
export async function getIncident(db: Db, userId: string, id: string): Promise<IncidentDetailDto> {
  if (!isUuid(id)) throw notFound();
  const row = await baseQuery(db, userId).select('i.snapshot').where('i.id', '=', id).executeTakeFirst();
  if (!row) throw notFound();
  const deliveries = await db
    .selectFrom('alert_deliveries as d')
    .innerJoin('alert_events as e', 'e.id', 'd.event_id')
    .innerJoin('alert_channels as c', 'c.id', 'd.channel_id')
    .select([
      'e.kind',
      'c.id as channel_id',
      'c.type as channel_type',
      'c.label as channel_label',
      'd.status',
      'd.attempts',
      'd.sent_at',
      'd.last_error',
      'd.created_at',
    ])
    .where('e.incident_id', '=', id)
    .where('e.user_id', '=', userId)
    .where('c.user_id', '=', userId)
    .orderBy('d.created_at')
    .orderBy('d.id')
    .execute();
  return {
    ...toDto(row as IncidentRow),
    snapshot: (row.snapshot ?? null) as IncidentSnapshotDto | null,
    deliveries: deliveries.map((d): AlertDeliveryDto => ({
      kind: d.kind as AlertDeliveryDto['kind'],
      channel: { id: d.channel_id, type: d.channel_type, label: d.channel_label },
      status: d.status as AlertDeliveryDto['status'],
      attempts: d.attempts,
      sentAt: d.sent_at?.toISOString() ?? null,
      lastError: d.last_error,
      createdAt: d.created_at.toISOString(),
    })),
  };
}

/**
 * Acknowledges an incident: someone is on it, so reminders stop. Idempotent: acknowledging again keeps
 * the first time and person.
 */
export async function acknowledgeIncident(db: Db, userId: string, id: string): Promise<IncidentDto> {
  if (!isUuid(id)) throw notFound();
  await db
    .updateTable('incidents')
    .set({ acknowledged_at: sql`now()`, acknowledged_by: userId })
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .where('acknowledged_at', 'is', null)
    .execute();
  const row = await baseQuery(db, userId).where('i.id', '=', id).executeTakeFirst();
  if (!row) throw notFound();
  return toDto(row as IncidentRow);
}
