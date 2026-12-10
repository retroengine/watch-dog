import {
  adminEmails,
  claimDoctorEmail,
  failingChecks,
  releaseDoctorEmail,
  renderDoctorEmail,
  runDoctor,
  saveDoctorReport,
  type Mailer,
} from '@watchdog/core';
import type { Db } from '@watchdog/db';
import type { DoctorReport } from '@watchdog/shared';
import type { JobDeps } from './cron';

export type DoctorDeps = JobDeps & { mailer: Mailer; appUrl: string; now?: () => Date };

/**
 * The doctor (section M11 step 4), every 10 minutes on one worker: check the guarantees against real data,
 * keep the report in job_state (the admin system page and the metrics read it), and email the admins at
 * most once an hour while anything fails. Runs without a transaction (scheduled with `session: true`), so
 * the email is never sent while one is open.
 */
export async function doctorJob(conn: Db, deps: DoctorDeps): Promise<DoctorReport> {
  const now = deps.now?.() ?? new Date();
  const report = await runDoctor(conn, now);
  await saveDoctorReport(conn, report);
  const failing = failingChecks(report);
  if (failing.length === 0) return report;

  deps.logger.warn(
    { failures: Object.fromEntries(failing.map((c) => [c, report.failures[c]])) },
    'doctor: guarantees broken',
  );
  if (!(await claimDoctorEmail(conn, now))) return report;
  const to = await adminEmails(conn);
  if (to.length === 0) {
    deps.logger.warn('doctor: no admin account to email (make one with make-admin)');
    return report;
  }
  const email = renderDoctorEmail(report, deps.appUrl);
  try {
    for (const address of to) await deps.mailer.sendAlertEmail(address, email.subject, email);
  } catch (err) {
    deps.logger.error({ err }, 'doctor: email failed; trying again at the next run');
    await releaseDoctorEmail(conn);
  }
  return report;
}
