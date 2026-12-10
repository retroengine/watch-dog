import type { MonitorDto } from '@watchdog/shared';
import { CheckIcon, DownIcon, PauseIcon, PendingIcon, SlowIcon } from './icons';

export type DisplayStatus = 'up' | 'down' | 'slow' | 'paused' | 'suspended' | 'pending';

/**
 * One status for display. Suspended by an admin wins, then paused (nothing is being checked); then down;
 * then slow while up.
 */
export function displayStatus(
  m: Pick<MonitorDto, 'status' | 'isPaused' | 'degraded'> & { suspendedReason?: MonitorDto['suspendedReason'] },
): DisplayStatus {
  if (m.suspendedReason) return 'suspended';
  if (m.isPaused) return 'paused';
  if (m.status === 'down') return 'down';
  if (m.status === 'up') return m.degraded ? 'slow' : 'up';
  return 'pending';
}

const STYLES: Record<DisplayStatus, { label: string; className: string; Icon: typeof CheckIcon }> = {
  up: { label: 'Up', className: 'bg-up-soft text-up', Icon: CheckIcon },
  down: { label: 'Down', className: 'bg-down-soft text-down', Icon: DownIcon },
  slow: { label: 'Slow', className: 'bg-warn-soft text-warn', Icon: SlowIcon },
  paused: { label: 'Paused', className: 'bg-idle-soft text-idle', Icon: PauseIcon },
  suspended: { label: 'Suspended', className: 'bg-warn-soft text-warn', Icon: PauseIcon },
  pending: { label: 'Pending', className: 'bg-idle-soft text-idle', Icon: PendingIcon },
};

/** Status as icon plus word, never colour alone (section M9 step 10). */
export function StatusBadge({ status, size = 'md' }: { status: DisplayStatus; size?: 'md' | 'lg' }) {
  const s = STYLES[status];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full font-medium ${s.className} ${
        size === 'lg' ? 'px-3 py-1 text-sm' : 'px-2 py-0.5 text-xs'
      }`}
    >
      <s.Icon size={size === 'lg' ? 16 : 14} />
      {s.label}
    </span>
  );
}
