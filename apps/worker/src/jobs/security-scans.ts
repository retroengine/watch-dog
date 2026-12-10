import {
  dueSecurityScans,
  gradeSecurityHeaders,
  hostCandidates,
  recordSecurityScan,
  type SecurityGradeResult,
} from '@watchdog/core';
import type { Db } from '@watchdog/db';
import { probeHttp, type ProbeDeps } from '@watchdog/probe';
import type { JobDeps } from './cron';

export type SiteJobDeps = JobDeps & { probe: ProbeDeps; now?: () => Date };

const SCAN_TIMEOUT_MS = 15_000;

/** Hosts an admin blocked (section M11): redirects to them aren't followed, as in the engine. */
async function blockedHostSet(conn: Db): Promise<Set<string>> {
  const rows = await conn.selectFrom('blocked_hosts').select('host').execute();
  return new Set(rows.map((r) => r.host));
}

/**
 * The security-headers grade (section M13 D), hourly for whichever HTTPS monitors weren't graded in the
 * last day, so each is graded daily and a new monitor within the hour. One plain GET through the probe,
 * one site at a time: none of the monitor's own headers or secrets are sent, because the grade is about
 * what any visitor gets. A certificate failure is an automatic F; any other failure (down, timeout) is
 * skipped and tried again next hour, since there are no headers to grade. Runs without a transaction.
 */
export async function securityScanJob(conn: Db, deps: SiteJobDeps): Promise<{ graded: number; skipped: number }> {
  const due = await dueSecurityScans(conn, deps.now?.() ?? new Date());
  if (due.length === 0) return { graded: 0, skipped: 0 };
  const blocked = await blockedHostSet(conn);
  let graded = 0;
  let skipped = 0;
  for (const { monitorId, url } of due) {
    try {
      const result = await probeHttp(
        {
          url,
          method: 'GET',
          timeoutMs: SCAN_TIMEOUT_MS,
          followRedirects: true,
          maxRedirects: 5,
          beforeNewHost: (host) =>
            hostCandidates(host).some((h) => blocked.has(h))
              ? { ok: false, reason: 'blocked_target', message: 'Redirects to a blocked host' }
              : { ok: true },
        },
        deps.probe,
      );
      let grade: SecurityGradeResult;
      if (result.ok) {
        // A redirect from HTTPS down to plain HTTP leaves the visitor without HTTPS: also an F.
        const https = result.tls !== null && URL.parse(result.finalUrl)?.protocol === 'https:';
        grade = gradeSecurityHeaders(result.headers, https);
      } else if (result.reason === 'tls') {
        grade = gradeSecurityHeaders({}, false);
      } else {
        skipped++;
        continue;
      }
      await recordSecurityScan(conn, monitorId, grade, deps.now?.() ?? new Date());
      graded++;
    } catch (err) {
      skipped++;
      deps.logger.warn({ err, monitorId }, 'security scan failed');
    }
  }
  if (graded + skipped > 0) deps.logger.info({ graded, skipped }, 'security scans done');
  return { graded, skipped };
}
