import type { Db } from '@watchdog/db';
import { SUMMARY_RANGES, type UptimeSummaryDto } from '@watchdog/shared';
import type { Interval } from './intervals';
import { RANGE_MS } from './service';
import { computeUptime } from './uptime';
import { loadUptimeInputs } from './uptime-inputs';

/**
 * Overall uptime for the dashboard's summary cards (section M9 step 8). Time-based like every uptime here:
 * each monitor's downtime and observed time come from its incidents, pauses and maintenance, then they are added up
 * across monitors, so 1 − Σdowntime ÷ Σobserved. Never an average of per-monitor percentages, which would
 * weigh a monitor created an hour ago the same as one watched all month.
 */
export async function getUptimeSummary(db: Db, userId: string, now: Date): Promise<UptimeSummaryDto> {
  const end = now.getTime();
  const longest = new Date(end - Math.max(...SUMMARY_RANGES.map((r) => RANGE_MS[r])));
  const monitors = await db.selectFrom('monitors').select(['id', 'created_at']).where('user_id', '=', userId).execute();
  const inputs = await loadUptimeInputs(
    db,
    userId,
    monitors.map((m) => m.id),
    longest,
    now,
  );

  const uptime = {} as UptimeSummaryDto['uptime'];
  for (const range of SUMMARY_RANGES) {
    const window: Interval = { start: end - RANGE_MS[range], end };
    let downtimeMs = 0;
    let observedMs = 0;
    for (const m of monitors) {
      const u = computeUptime({
        window,
        createdAt: m.created_at.getTime(),
        incidents: inputs.get(m.id)?.incidents ?? [],
        excluded: inputs.get(m.id)?.excluded ?? [],
      });
      downtimeMs += u.downtimeMs;
      observedMs += u.observedMs;
    }
    uptime[range] = observedMs === 0 ? null : 1 - downtimeMs / observedMs;
  }
  return { uptime, monitors: monitors.length };
}
