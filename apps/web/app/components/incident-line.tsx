import { FAILURE_REASON_TEXT, type IncidentDto } from '@watchdog/shared';
import { Link } from 'react-router';
import { formatDateTime, formatDuration } from '~/lib/format';
import { DownIcon } from './icons';

/** One incident in a list: which monitor, why, how long, and when it started (in the profile's zone). */
export function IncidentLine({ incident: i, timeZone }: { incident: IncidentDto; timeZone: string }) {
  const ongoing = i.resolvedAt === null;
  const duration = (i.resolvedAt ? new Date(i.resolvedAt).getTime() : Date.now()) - new Date(i.startedAt).getTime();
  return (
    <li className="relative flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 hover:bg-surface-2">
      <div className="min-w-0">
        <Link to={`/incidents/${i.id}`} className="font-medium after:absolute after:inset-0">
          {i.monitorName}
        </Link>
        <p className="text-xs text-muted">{FAILURE_REASON_TEXT[i.cause]}</p>
      </div>
      <div className="text-right text-sm">
        <p className={ongoing ? 'font-medium text-down' : ''}>
          {ongoing ? (
            <span className="inline-flex items-center gap-1">
              <DownIcon size={14} /> Ongoing · {formatDuration(duration)}
            </span>
          ) : (
            <>Lasted {formatDuration(duration)}</>
          )}
        </p>
        <p className="text-xs text-muted">Started {formatDateTime(i.startedAt, timeZone)}</p>
      </div>
    </li>
  );
}
