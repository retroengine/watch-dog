import type { MonitorStatsDto } from '@watchdog/shared';
import { formatDuration, formatUptime } from '~/lib/format';

type Day = MonitorStatsDto['days'][number];

function tone(d: Day): { className: string; word: string } {
  if (d.uptime === null) return { className: 'bg-idle-soft', word: 'not monitored' };
  if (d.downtimeMs === 0) return { className: 'bg-up', word: 'no downtime' };
  if (d.uptime >= 0.99) return { className: 'bg-warn', word: 'short downtime' };
  return { className: 'bg-down', word: 'downtime' };
}

const dayLabel = (day: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );

/**
 * One bar per day in the profile's time zone (section M9 step 7). Colour plus height plus a text label per
 * bar for screen readers; hovering shows the same text. Days come from incidents, not check counts.
 */
export function UptimeBars({ days }: { days: Day[] }) {
  const bad = days.filter((d) => d.downtimeMs > 0).length;
  return (
    <figure className="space-y-2">
      <ol className="flex h-10 items-end gap-[2px]" aria-label={`Uptime per day, last ${days.length} days`}>
        {days.map((d) => {
          const t = tone(d);
          const text = `${dayLabel(d.day)}: ${
            d.uptime === null ? 'not monitored' : `${formatUptime(d.uptime)} uptime`
          }${d.downtimeMs > 0 ? `, down ${formatDuration(d.downtimeMs)}` : ''}`;
          return (
            <li
              key={d.day}
              title={text}
              className={`min-w-[2px] flex-1 rounded-[2px] ${t.className} ${d.downtimeMs > 0 ? 'h-full' : 'h-3/4'}`}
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
