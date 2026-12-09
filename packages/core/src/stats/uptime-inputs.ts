import type { Db } from '@watchdog/db';
import type { Interval } from './intervals';

export type UptimeInputs = {
  /** Incidents overlapping the range; open ones end at `now`. */
  incidents: (Interval & { open: boolean })[];
  /** Time that doesn't count as observed: pauses and maintenance windows (section 8.4, M10 step 3). */
  excluded: Interval[];
};

/**
 * Everything `computeUptime` needs for some of one user's monitors over [since, now]. The one place that
 * decides what counts as observed time, shared by monitor stats, the dashboard summary, status pages and
 * badges. A window with no monitor covers all of the user's monitors. Every query filters by user_id.
 */
export async function loadUptimeInputs(
  db: Db,
  userId: string,
  monitorIds: readonly string[],
  since: Date,
  now: Date,
): Promise<Map<string, UptimeInputs>> {
  const result = new Map<string, UptimeInputs>(monitorIds.map((id) => [id, { incidents: [], excluded: [] }]));
  if (monitorIds.length === 0) return result;
  const ids = [...monitorIds];
  const end = now.getTime();

  const [incidentRows, pauseRows, windowRows] = await Promise.all([
    db
      .selectFrom('incidents')
      .select(['monitor_id', 'started_at', 'resolved_at'])
      .where('user_id', '=', userId)
      .where('monitor_id', 'in', ids)
      .where('started_at', '<', now)
      .where((eb) => eb.or([eb('resolved_at', 'is', null), eb('resolved_at', '>', since)]))
      .execute(),
    db
      .selectFrom('monitor_pauses as p')
      .innerJoin('monitors as m', 'm.id', 'p.monitor_id')
      .select(['p.monitor_id', 'p.paused_at', 'p.resumed_at'])
      .where('m.user_id', '=', userId)
      .where('p.monitor_id', 'in', ids)
      .where('p.paused_at', '<', now)
      .where((eb) => eb.or([eb('p.resumed_at', 'is', null), eb('p.resumed_at', '>', since)]))
      .execute(),
    db
      .selectFrom('maintenance_windows')
      .select(['monitor_id', 'starts_at', 'ends_at'])
      .where('user_id', '=', userId)
      .where('starts_at', '<', now)
      .where('ends_at', '>', since)
      .where((eb) => eb.or([eb('monitor_id', 'is', null), eb('monitor_id', 'in', ids)]))
      .execute(),
  ]);

  for (const i of incidentRows) {
    result.get(i.monitor_id)?.incidents.push({
      start: i.started_at.getTime(),
      end: i.resolved_at ? i.resolved_at.getTime() : end,
      open: i.resolved_at === null,
    });
  }
  for (const p of pauseRows) {
    result.get(p.monitor_id)?.excluded.push({ start: p.paused_at.getTime(), end: p.resumed_at?.getTime() ?? end });
  }
  for (const w of windowRows) {
    const span = { start: w.starts_at.getTime(), end: Math.min(w.ends_at.getTime(), end) };
    const targets = w.monitor_id === null ? ids : [w.monitor_id];
    for (const id of targets) result.get(id)?.excluded.push({ ...span });
  }
  return result;
}
