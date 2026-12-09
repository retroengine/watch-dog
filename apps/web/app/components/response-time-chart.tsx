import type { MonitorStatsDto } from '@watchdog/shared';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatDate, formatDateTime, formatMs, formatTime } from '~/lib/format';
import { useReducedMotion } from '~/lib/theme';

/**
 * Average and p95 response time over the range (section M9 step 7). Each point's p95 comes from that
 * bucket's own checks or summed histogram, never from averaging percentiles.
 */
export function ResponseTimeChart({ stats, timeZone }: { stats: MonitorStatsDto; timeZone: string }) {
  const reduced = useReducedMotion();
  const data = stats.series.map((p) => ({ ...p, t: new Date(p.at).getTime() }));
  // Drawing 700 hourly points takes seconds; animate only short series, and never with reduced motion.
  const animate = !reduced && data.length <= 300;
  const tick = (t: number) => (stats.resolution === '5m' ? formatTime(new Date(t), timeZone) : formatDate(new Date(t), timeZone));
  const summary =
    stats.latency.p50Ms === null
      ? 'Not enough successful checks yet to chart response times.'
      : `Median ${formatMs(stats.latency.p50Ms)}, 95th percentile ${formatMs(stats.latency.p95Ms)}.`;

  return (
    <figure>
      <figcaption className="sr-only">Response time chart. {summary}</figcaption>
      <div className="h-64" aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={[new Date(stats.from).getTime(), new Date(stats.to).getTime()]}
              tickFormatter={tick}
              tick={{ fill: 'var(--muted)', fontSize: 11 }}
              stroke="var(--border)"
              minTickGap={40}
            />
            <YAxis
              tickFormatter={(v: number) => formatMs(v)}
              tick={{ fill: 'var(--muted)', fontSize: 11 }}
              stroke="var(--border)"
              width={56}
            />
            <Tooltip
              contentStyle={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                color: 'var(--text)',
                fontSize: 12,
              }}
              labelFormatter={(t) => formatDateTime(new Date(Number(t)), timeZone)}
              formatter={(v, name) => [formatMs(typeof v === 'number' ? v : null), name]}
            />
            <Line
              name="Average"
              dataKey="avgMs"
              stroke="var(--chart-1)"
              strokeWidth={2}
              dot={false}
              connectNulls={false}
              isAnimationActive={animate}
            />
            <Line
              name="p95"
              dataKey="p95Ms"
              stroke="var(--chart-2)"
              strokeWidth={1.5}
              strokeDasharray="4 3"
              dot={false}
              connectNulls={false}
              isAnimationActive={animate}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-2 flex gap-4 text-xs text-muted" aria-hidden="true">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 bg-[var(--chart-1)]" /> Average
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 border-t-2 border-dashed border-[var(--chart-2)]" /> p95
        </span>
      </div>
    </figure>
  );
}
