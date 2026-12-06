import type { Db } from '@watchdog/db';
import type { FailureReason } from '@watchdog/shared';
import { sql } from 'kysely';
import { enqueueAlert, notifyAlerts } from './enqueue';

type DueReminder = {
  id: string;
  monitor_id: string;
  user_id: string;
  started_at: Date;
  confirmed_at: Date;
  cause: string;
  name: string;
  url: string | null;
};

/**
 * The reminders job (section M6 step 8), run every minute inside the job's transaction. Picks open
 * incidents whose "down" alert was written, not acknowledged, not in maintenance, on monitors that are
 * being checked and want reminders, once `reminder_minutes` have passed since the last reminder (or the
 * confirmation). SKIP LOCKED keeps two runs from reminding twice. Returns how many reminders it wrote.
 */
export async function sendDueReminders(trx: Db, now: Date): Promise<number> {
  const { rows } = await sql<DueReminder>`
    SELECT i.id, i.monitor_id, i.user_id, i.started_at, i.confirmed_at, i.cause, m.name, m.url
    FROM incidents i
    JOIN monitors m ON m.id = i.monitor_id
    WHERE i.resolved_at IS NULL
      AND i.acknowledged_at IS NULL
      AND NOT i.in_maintenance
      AND NOT m.is_paused
      AND m.suspended_reason IS NULL
      AND m.reminder_minutes IS NOT NULL
      AND coalesce(i.last_reminder_at, i.confirmed_at) + make_interval(mins => m.reminder_minutes) <= ${now}
      AND EXISTS (SELECT 1 FROM alert_events e WHERE e.incident_id = i.id AND e.kind = 'down')
    ORDER BY i.confirmed_at
    LIMIT 500
    FOR UPDATE OF i SKIP LOCKED
  `.execute(trx);

  let delivered = false;
  for (const r of rows) {
    const sent = await enqueueAlert(trx, {
      kind: 'reminder',
      userId: r.user_id,
      monitorId: r.monitor_id,
      incidentId: r.id,
      payload: {
        monitor: { id: r.monitor_id, name: r.name, url: r.url },
        incident: {
          id: r.id,
          startedAt: r.started_at.toISOString(),
          confirmedAt: r.confirmed_at.toISOString(),
          resolvedAt: null,
          cause: r.cause as FailureReason,
        },
      },
    });
    delivered ||= sent;
    await trx.updateTable('incidents').set({ last_reminder_at: now }).where('id', '=', r.id).execute();
  }
  if (delivered) await notifyAlerts(trx);
  return rows.length;
}
