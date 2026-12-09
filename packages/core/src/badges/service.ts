import { randomBytes } from 'node:crypto';
import type { Db } from '@watchdog/db';
import { AppError, type BadgeDto, type BadgeKind, type ComponentStatus } from '@watchdog/shared';
import { recordAudit } from '../accounts/audit';
import { isInMaintenance } from '../incidents/maintenance';
import { isUuid } from '../monitors/types';
import { computeUptime } from '../stats/uptime';
import { loadUptimeInputs } from '../stats/uptime-inputs';
import { componentStatus } from '../status-pages/overall-status';
import { badgeSvg, uptimeColor, uptimeLabel, type BadgeColor } from './svg';

/** 12 random bytes as base64url: 16 characters, unguessable, and nothing like the monitor's UUID. */
const PUBLIC_ID = /^[A-Za-z0-9_-]{16}$/;
const BADGE_UPTIME_MS = 30 * 24 * 3600_000;

const monitorNotFound = () => new AppError('NOT_FOUND', 'Monitor not found');

/** Turns the badge on (idempotent: an existing id is kept, so links already pasted keep working). */
export async function enableBadge(
  db: Db,
  userId: string,
  monitorId: string,
  requestId: string | null = null,
): Promise<BadgeDto> {
  if (!isUuid(monitorId)) throw monitorNotFound();
  return db.transaction().execute(async (trx) => {
    const m = await trx
      .selectFrom('monitors')
      .select('public_id')
      .where('id', '=', monitorId)
      .where('user_id', '=', userId)
      .forUpdate()
      .executeTakeFirstOrThrow(monitorNotFound);
    if (m.public_id) return { publicId: m.public_id };
    const publicId = randomBytes(12).toString('base64url');
    await trx.updateTable('monitors').set({ public_id: publicId }).where('id', '=', monitorId).execute();
    await recordAudit(trx, {
      actorId: userId,
      action: 'badge.enable',
      targetType: 'monitor',
      targetId: monitorId,
      requestId,
    });
    return { publicId };
  });
}

/** Turns the badge off. Enabling again issues a new id, so an old link stays dead. */
export async function disableBadge(
  db: Db,
  userId: string,
  monitorId: string,
  requestId: string | null = null,
): Promise<BadgeDto> {
  if (!isUuid(monitorId)) throw monitorNotFound();
  await db.transaction().execute(async (trx) => {
    const updated = await trx
      .updateTable('monitors')
      .set({ public_id: null })
      .where('id', '=', monitorId)
      .where('user_id', '=', userId)
      .returning('id')
      .executeTakeFirst();
    if (!updated) throw monitorNotFound();
    await recordAudit(trx, {
      actorId: userId,
      action: 'badge.disable',
      targetType: 'monitor',
      targetId: monitorId,
      requestId,
    });
  });
  return { publicId: null };
}

const STATUS_BADGE: Record<ComponentStatus, { value: string; color: BadgeColor }> = {
  operational: { value: 'up', color: 'green' },
  degraded: { value: 'degraded', color: 'yellow' },
  down: { value: 'down', color: 'red' },
  maintenance: { value: 'maintenance', color: 'blue' },
  unknown: { value: 'unknown', color: 'grey' },
};

/**
 * The SVG for `GET /badge/:publicId.svg` (section M10 step 6). Looked up by the random public id only;
 * an unknown or malformed id is a 404. The label is the monitor's name, escaped by `badgeSvg`.
 */
export async function renderBadge(db: Db, publicId: string, kind: BadgeKind, now: Date): Promise<string> {
  if (!PUBLIC_ID.test(publicId)) throw new AppError('NOT_FOUND', 'Badge not found');
  const m = await db
    .selectFrom('monitors')
    .select(['id', 'user_id', 'name', 'status', 'degraded', 'is_paused', 'suspended_reason', 'created_at'])
    .where('public_id', '=', publicId)
    .executeTakeFirst();
  if (!m) throw new AppError('NOT_FOUND', 'Badge not found');

  if (kind === 'uptime30d') {
    const since = new Date(now.getTime() - BADGE_UPTIME_MS);
    const inputs = await loadUptimeInputs(db, m.user_id, [m.id], since, now);
    const { incidents, excluded } = inputs.get(m.id) ?? { incidents: [], excluded: [] };
    const { uptime } = computeUptime({
      window: { start: since.getTime(), end: now.getTime() },
      createdAt: m.created_at.getTime(),
      incidents,
      excluded,
    });
    return badgeSvg(m.name, uptimeLabel(uptime), uptimeColor(uptime));
  }

  const status = componentStatus({
    status: m.status,
    degraded: m.degraded,
    isPaused: m.is_paused,
    suspended: m.suspended_reason !== null,
    inMaintenance: await isInMaintenance(db, m, now),
  });
  const { value, color } = STATUS_BADGE[status];
  return badgeSvg(m.name, value, color);
}
