import type { MonitorDto } from '@watchdog/shared';
import { FAILURE_REASON_TEXT } from '@watchdog/shared';
import { Link } from 'react-router';
import { formatAgo, formatDateTime, formatMs } from '~/lib/format';
import { displayStatus, StatusBadge, type DisplayStatus } from './status-badge';

/** Down first, then slow, then waiting, then up, then suspended and paused: what needs attention is on top. */
const ORDER: Record<DisplayStatus, number> = { down: 0, slow: 1, pending: 2, up: 3, suspended: 4, paused: 5 };
export const byAttention = (a: MonitorDto, b: MonitorDto) =>
  ORDER[displayStatus(a)] - ORDER[displayStatus(b)] || a.name.localeCompare(b.name);

/** One monitor in the dashboard list: status, name, address, last response and when it was checked. */
export function MonitorRow({ monitor: m, timeZone }: { monitor: MonitorDto; timeZone: string }) {
  const status = displayStatus(m);
  const last = m.lastCheck;
  return (
    <li className="relative grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-surface-2 sm:grid-cols-[6rem_1fr_7rem_8rem]">
      <StatusBadge status={status} />
      <div className="min-w-0">
        <Link to={`/monitors/${m.id}`} className="font-medium after:absolute after:inset-0">
          {m.name}
        </Link>
        <p className="num truncate text-xs text-muted">{m.url}</p>
        {last && !last.ok && last.reason && <p className="text-xs text-down">{FAILURE_REASON_TEXT[last.reason]}</p>}
      </div>
      <p className="num col-start-2 text-sm sm:col-start-auto sm:text-right">
        <span className="sr-only">Last response: </span>
        {!last ? '—' : last.ok ? formatMs(last.totalMs) : last.statusCode ? `HTTP ${last.statusCode}` : 'Failed'}
      </p>
      <p
        className="col-start-2 text-xs text-muted sm:col-start-auto sm:text-right"
        title={m.lastCheckedAt ? formatDateTime(m.lastCheckedAt, timeZone) : undefined}
      >
        {m.suspendedReason
          ? 'Not being checked'
          : m.isPaused
            ? 'Paused'
            : m.lastCheckedAt
              ? `Checked ${formatAgo(m.lastCheckedAt)}`
              : 'First check soon'}
      </p>
    </li>
  );
}
