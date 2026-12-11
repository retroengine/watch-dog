import type { Db } from '@watchdog/db';
import {
  AppError,
  type DomainStatus,
  type SecurityFinding,
  type SecurityGrade,
  type SiteChecksDto,
} from '@watchdog/shared';
import { sql } from 'kysely';
import { isUuid } from '../monitors/types';
import type { SecurityGradeResult } from './grade';

/** How often a site's headers are graded again (section M13 D: daily). */
export const SCAN_EVERY_HOURS = 24;

export type DueScan = { monitorId: string; url: string };

/**
 * Active HTTPS monitors whose latest grade is older than a day (or missing). Only `https://` monitors:
 * the grade is about what a browser gets over HTTPS. Paused and suspended monitors (which includes
 * blocked hosts) are skipped.
 */
export async function dueSecurityScans(db: Db, now: Date, limit = 200): Promise<DueScan[]> {
  const before = new Date(now.getTime() - SCAN_EVERY_HOURS * 3600_000);
  const { rows } = await sql<{ id: string; url: string }>`
    SELECT m.id, m.url
    FROM monitors m
    WHERE m.type = 'http'
      AND m.url LIKE 'https://%'
      AND NOT m.is_paused
      AND m.suspended_reason IS NULL
      AND NOT EXISTS (SELECT 1 FROM security_scans s WHERE s.monitor_id = m.id AND s.scanned_at > ${before})
    ORDER BY m.id
    LIMIT ${limit}
  `.execute(db);
  return rows.map((r) => ({ monitorId: r.id, url: r.url }));
}

/** Stores one grade. Old grades are deleted by the daily retention pass after 90 days. */
export async function recordSecurityScan(
  db: Db,
  monitorId: string,
  result: SecurityGradeResult,
  at: Date,
): Promise<void> {
  await db
    .insertInto('security_scans')
    .values({
      monitor_id: monitorId,
      scanned_at: at,
      grade: result.grade,
      score: result.score,
      findings: JSON.stringify(result.findings),
    })
    .onConflict((oc) => oc.doNothing())
    .execute();
}

/** The latest grade and the domain's expiry for a monitor's card. Owner only: others' monitors are 404. */
export async function getSiteChecks(db: Db, userId: string, monitorId: string): Promise<SiteChecksDto> {
  if (!isUuid(monitorId)) throw new AppError('NOT_FOUND', 'Not found');
  const monitor = await db
    .selectFrom('monitors')
    .select(['id', 'registrable_domain'])
    .where('id', '=', monitorId)
    .where('user_id', '=', userId)
    .executeTakeFirst();
  if (!monitor) throw new AppError('NOT_FOUND', 'Not found');

  const scan = await db
    .selectFrom('security_scans')
    .selectAll()
    .where('monitor_id', '=', monitorId)
    .orderBy('scanned_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  const domain = monitor.registrable_domain
    ? await db
        .selectFrom('domain_status')
        .selectAll()
        .where('domain', '=', monitor.registrable_domain)
        .executeTakeFirst()
    : undefined;
  return {
    security: scan
      ? {
          grade: scan.grade as SecurityGrade,
          score: scan.score,
          scannedAt: scan.scanned_at.toISOString(),
          findings: scan.findings as SecurityFinding[],
        }
      : null,
    domain: domain
      ? {
          domain: domain.domain,
          status: domain.status as DomainStatus,
          expiresAt: domain.expires_at?.toISOString() ?? null,
          registrar: domain.registrar,
          checkedAt: domain.checked_at.toISOString(),
        }
      : null,
  };
}
