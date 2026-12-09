import type { Db } from '@watchdog/db';
import { SUMMARY_RANGES, type UptimeSummaryDto } from '@watchdog/shared';
import type { Interval } from './intervals';
import { RANGE_MS } from './service';
import { computeUptime } from './uptime';

/**
 * Overall uptime for the dashboard's summary cards (section M9 step 8). Time-based like every uptime here:
 * each monitor's downtime and observed time come from its incidents and pauses, then they are added up
 * across monitors, so 1 − Σdowntime ÷ Σobserved. Never an average of per-monitor percentages, which would
 * weigh a monitor created an hour ago the same as one watched all month.
 */
export async function getUptimeSummary(db: Db, userId: string, now: Date): Promise<UptimeSummaryDto> {
  const end = now.getTime();
  const longest = new Date(end - Math.max(...SUMMARY_RANGES.map((r) => RANGE_MS[r])));
  const [monitors, incidentRows, pauseRows] = await Promise.all([
    db.selectFrom('monitors').select(['id', 'created_at']).where('user_id', '=', userId).execute(),
    db
      .selectFrom('incidents')
      .select(['monitor_id', 'started_at', 'resolved_at'])
      .where('user_id', '=', userId)
      .where('started_at', '<', now)
      .where((eb) => eb.or([eb('resolved_at', 'is', null), eb('resolved_at', '>', longest)]))
      .execute(),
    db
      .selectFrom('monitor_pauses as p')
      .innerJoin('monitors as m', 'm.id', 'p.monitor_id')
      .select(['p.monitor_id', 'p.paused_at', 'p.resumed_at'])
      .where('m.user_id', '=', userId)
      .where('p.paused_at', '<', now)
      .where((eb) => eb.or([eb('p.resumed_at', 'is', null), eb('p.resumed_at', '>', longest)]))
      .execute(),
  ]);

  // Open incidents and pauses last until now.
  const byMonitor = (rows: { monitor_id: string; start: Date; end: Date | null }[]) => {
    const map = new Map<string, Interval[]>();
    for (const r of rows) {
      const list = map.get(r.monitor_id) ?? [];
      list.push({ start: r.start.getTime(), end: r.end ? r.end.getTime() : end });
      map.set(r.monitor_id, list);
    }
    return map;
  };
  const incidents = byMonitor(incidentRows.map((i) => ({ monitor_id: i.monitor_id, start: i.started_at, end: i.resolved_at })));
  const pauses = byMonitor(pauseRows.map((p) => ({ monitor_id: p.monitor_id, start: p.paused_at, end: p.resumed_at })));

  const uptime = {} as UptimeSummaryDto['uptime'];
  for (const range of SUMMARY_RANGES) {
    const window: Interval = { start: end - RANGE_MS[range], end };
    let downtimeMs = 0;
    let observedMs = 0;
    for (const m of monitors) {
      const u = computeUptime({
        window,
        createdAt: m.created_at.getTime(),
        incidents: incidents.get(m.id) ?? [],
        excluded: pauses.get(m.id) ?? [],
      });
      downtimeMs += u.downtimeMs;
      observedMs += u.observedMs;
    }
    uptime[range] = observedMs === 0 ? null : 1 - downtimeMs / observedMs;
  }
  return { uptime, monitors: monitors.length };
}
