import { formatDuration, formatUptime } from '~/lib/format';

/** A day's bar. Public status pages know the uptime but not the downtime in milliseconds. */
export type UptimeDay = { day: string; uptime: number | null; downtimeMs?: number };

const hadDowntime = (d: UptimeDay) =>
  d.downtimeMs !== undefined ? d.downtimeMs > 0 : d.uptime !== null && d.uptime < 1;

function tone(d: UptimeDay): { className: string; word: string } {
  if (d.uptime === null) return { className: 'bg-idle-soft', word: 'not monitored' };
  if (!hadDowntime(d)) return { className: 'bg-up', word: 'no downtime' };
  if (d.uptime >= 0.99) return { className: 'bg-warn', word: 'short downtime' };
  return { className: 'bg-down', word: 'downtime' };
}

const dayLabel = (day: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );

/**
 * One bar per day in the viewer's time zone (section M9 step 7; a status page's own zone in M10). Colour plus height plus a text label per
 * bar for screen readers; hovering shows the same text. Days come from incidents, not check counts.
 */
export function UptimeBars({ days }: { days: UptimeDay[] }) {
  const bad = days.filter(hadDowntime).length;
  return (
    <figure className="space-y-2">
      <ol className="flex h-10 items-end gap-[2px]" aria-label={`Uptime per day, last ${days.length} days`}>
        {days.map((d) => {
          const t = tone(d);
          const text = `${dayLabel(d.day)}: ${
            d.uptime === null ? 'not monitored' : `${formatUptime(d.uptime)} uptime`
          }${d.downtimeMs ? `, down ${formatDuration(d.downtimeMs)}` : ''}`;
          return (
            <li
              key={d.day}
              title={text}
              className={`min-w-[2px] flex-1 rounded-[2px] ${t.className} ${hadDowntime(d) ? 'h-full' : 'h-3/4'}`}
            >
              <span className="sr-only">{text}</span>
            </li>
          );
        })}
      </ol>
      <figcaption className="flex justify-between text-xs text-muted">
        <span>{days[0] ? dayLabel(days[0].day) : ''}</span>
        <span>{bad === 0 ? 'No downtime' : `${bad} ${bad === 1 ? 'day' : 'days'} with downtime`}</span>
        <span>Today</span>
      </figcaption>
    </figure>
  );
}
