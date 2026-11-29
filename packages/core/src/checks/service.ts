import type { Db } from '@watchdog/db';
import { AppError, type CheckDto, type FailureReason } from '@watchdog/shared';
import { isUuid } from '../monitors/types';

const encodeCursor = (checkedAt: Date) => Buffer.from(checkedAt.toISOString()).toString('base64url');

function decodeCursor(cursor: string): Date {
  const date = new Date(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (Number.isNaN(date.getTime()))
    throw new AppError('VALIDATION_FAILED', 'Invalid cursor', { cursor: ['Invalid cursor'] });
  return date;
}

/** A monitor's checks, newest first, with an opaque cursor on checked_at (section M5 step 9). Owner only. */
export async function listChecks(
  db: Db,
  userId: string,
  monitorId: string,
  page: { cursor?: string; limit: number },
): Promise<{ items: CheckDto[]; nextCursor: string | null }> {
  if (!isUuid(monitorId)) throw new AppError('NOT_FOUND', 'Not found');
  const owned = await db
    .selectFrom('monitors')
    .select('id')
    .where('id', '=', monitorId)
    .where('user_id', '=', userId)
    .executeTakeFirst();
  if (!owned) throw new AppError('NOT_FOUND', 'Not found');

  let query = db
    .selectFrom('checks')
    .selectAll()
    .where('monitor_id', '=', monitorId)
    .orderBy('checked_at', 'desc')
    .limit(page.limit + 1);
  if (page.cursor) query = query.where('checked_at', '<', decodeCursor(page.cursor));
  const rows = await query.execute();
  const items = rows.slice(0, page.limit);
  const last = items.at(-1);
  return {
    items: items.map((r) => ({
      checkedAt: r.checked_at.toISOString(),
      ok: r.ok,
      slow: r.slow,
      failureReason: r.failure_reason as FailureReason | null,
      statusCode: r.status_code,
      totalMs: r.total_ms,
      dnsMs: r.dns_ms,
      connectMs: r.connect_ms,
      tlsMs: r.tls_ms,
      serverMs: r.server_ms,
      downloadMs: r.download_ms,
      responseBytes: r.response_bytes,
      redirectCount: r.redirect_count,
      tlsVersion: r.tls_version,
      errorMessage: r.error_message,
      region: r.region,
    })),
    nextCursor: rows.length > page.limit && last ? encodeCursor(last.checked_at) : null,
  };
}
