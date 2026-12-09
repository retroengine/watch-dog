import type { Db } from '@watchdog/db';
import { AppError, PUBLIC_STATUS_DAYS, type PublicStatusDto } from '@watchdog/shared';
import type { Interval } from '../stats/intervals';
import { computeUptime } from '../stats/uptime';
import { loadUptimeInputs } from '../stats/uptime-inputs';
import { startOfZonedDay, zonedDay, zonedDays } from '../stats/zoned-days';
import { componentStatus, overallStatus } from './overall-status';

/** Incidents listed on a public page: open ones, and those that started within this many days. */
const RECENT_INCIDENT_DAYS = 14;
const MAX_INCIDENTS = 20;
const MAX_MAINTENANCE = 10;
const DAY = 24 * 3600_000;

const notFound = () => new AppError('NOT_FOUND', 'Status page not found');

/** The calendar day `n` days before `day` ('YYYY-MM-DD'). */
function daysBefore(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
}

/**
 * A published status page (section M10 step 5). Built field by field into its own DTO from the columns it
 * needs, so a URL, error message, snapshot, reason or internal ID can't leak by accident. Unpublished and
 * unknown slugs are the same 404. Uptime is time-based from incidents, minus pauses and maintenance; the 90
 * day bars are calendar days in the page's time zone.
 */
export async function getPublicStatus(db: Db, slug: string, now: Date): Promise<PublicStatusDto> {
  const page = await db
    .selectFrom('status_pages')
    .select(['id', 'user_id', 'title', 'description', 'timezone'])
    .where('slug', '=', slug)
    .where('published', '=', true)
    .executeTakeFirst();
  if (!page) throw notFound();

  const monitors = await db
    .selectFrom('status_page_monitors as c')
    .innerJoin('monitors as m', 'm.id', 'c.monitor_id')
    .select(['m.id', 'm.status', 'm.degraded', 'm.is_paused', 'm.suspended_reason', 'm.created_at', 'c.display_name'])
    .where('c.status_page_id', '=', page.id)
    .where('m.user_id', '=', page.user_id) // defence in depth: only the owner's monitors, ever
    .orderBy('c.position')
    .execute();
  const ids = monitors.map((m) => m.id);
  const nameOf = new Map(monitors.map((m) => [m.id, m.display_name]));

  const today = zonedDay(now.getTime(), page.timezone);
  const window: Interval = {
    start: startOfZonedDay(daysBefore(today, PUBLIC_STATUS_DAYS - 1), page.timezone),
    end: now.getTime(),
  };
  const [inputs, windows] = await Promise.all([
    loadUptimeInputs(db, page.user_id, ids, new Date(window.start), now),
    ids.length === 0
      ? Promise.resolve([])
      : db
          .selectFrom('maintenance_windows')
          .select(['monitor_id', 'starts_at', 'ends_at'])
          .where('user_id', '=', page.user_id)
          .where('ends_at', '>', now)
          .where((eb) => eb.or([eb('monitor_id', 'is', null), eb('monitor_id', 'in', ids)]))
          .orderBy('starts_at')
          .limit(MAX_MAINTENANCE)
          .execute(),
  ]);

  const covers = (w: { monitor_id: string | null }, id: string) => w.monitor_id === null || w.monitor_id === id;
  const activeNow = (w: { starts_at: Date; ends_at: Date }) => w.starts_at <= now && w.ends_at > now;
  const days = zonedDays(window, page.timezone);

  const components = monitors.map((m) => {
    const { incidents, excluded } = inputs.get(m.id) ?? { incidents: [], excluded: [] };
    const createdAt = m.created_at.getTime();
    return {
      name: m.display_name,
      status: componentStatus({
        status: m.status,
        degraded: m.degraded,
        isPaused: m.is_paused,
        suspended: m.suspended_reason !== null,
        inMaintenance: windows.some((w) => activeNow(w) && covers(w, m.id)),
      }),
      uptime90d: computeUptime({ window, createdAt, incidents, excluded }).uptime,
      days: days.map((d) => ({
        date: d.day,
        uptime: computeUptime({ window: d, createdAt, incidents, excluded }).uptime,
      })),
    };
  });

  const recentSince = now.getTime() - RECENT_INCIDENT_DAYS * DAY;
  const incidents = ids
    .flatMap((id) =>
      (inputs.get(id)?.incidents ?? []).filter((i) => i.open || i.start >= recentSince).map((i) => ({ id, ...i })),
    )
    .sort((a, b) => b.start - a.start)
    .slice(0, MAX_INCIDENTS)
    .map((i) => ({
      component: nameOf.get(i.id) ?? '',
      startedAt: new Date(i.start).toISOString(),
      resolvedAt: i.open ? null : new Date(i.end).toISOString(),
    }));

  const maintenance = windows.map((w) => ({
    components: monitors.filter((m) => covers(w, m.id)).map((m) => m.display_name),
    startsAt: w.starts_at.toISOString(),
    endsAt: w.ends_at.toISOString(),
  }));

  return {
    title: page.title,
    description: page.description,
    timezone: page.timezone,
    overall: overallStatus(components.map((c) => c.status)),
    components,
    incidents,
    maintenance,
    updatedAt: now.toISOString(),
  };
}
