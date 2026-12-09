import type { ComponentStatus, OverallStatus } from '@watchdog/shared';
import { CheckIcon, DownIcon, PendingIcon, SlowIcon, WrenchIcon } from './icons';

const COMPONENT: Record<ComponentStatus, { label: string; className: string; Icon: typeof CheckIcon }> = {
  operational: { label: 'Operational', className: 'bg-up-soft text-up', Icon: CheckIcon },
  degraded: { label: 'Degraded', className: 'bg-warn-soft text-warn', Icon: SlowIcon },
  down: { label: 'Down', className: 'bg-down-soft text-down', Icon: DownIcon },
  maintenance: { label: 'Maintenance', className: 'bg-accent-soft text-accent', Icon: WrenchIcon },
  unknown: { label: 'Unknown', className: 'bg-idle-soft text-idle', Icon: PendingIcon },
};

const OVERALL: Record<OverallStatus, { label: string; className: string; Icon: typeof CheckIcon }> = {
  operational: { label: 'All systems operational', className: 'border-up/40 bg-up-soft text-up', Icon: CheckIcon },
  degraded: { label: 'Degraded performance', className: 'border-warn/40 bg-warn-soft text-warn', Icon: SlowIcon },
  partial_outage: { label: 'Partial outage', className: 'border-down/40 bg-down-soft text-down', Icon: DownIcon },
  major_outage: { label: 'Major outage', className: 'border-down/40 bg-down-soft text-down', Icon: DownIcon },
  maintenance: {
    label: 'Under maintenance',
    className: 'border-accent/40 bg-accent-soft text-accent',
    Icon: WrenchIcon,
  },
};

/** A component's status as icon plus word, never colour alone (concept 35). */
export function ComponentStatusBadge({ status }: { status: ComponentStatus }) {
  const s = COMPONENT[status];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${s.className}`}
    >
      <s.Icon size={14} />
      {s.label}
    </span>
  );
}

/** The page's headline. */
export function OverallBanner({ status, compact = false }: { status: OverallStatus; compact?: boolean }) {
  const s = OVERALL[status];
  return (
    <div
      className={`flex items-center gap-3 rounded-xl border font-medium ${s.className} ${compact ? 'px-3 py-2 text-sm' : 'px-4 py-3 text-lg'}`}
    >
      <s.Icon size={compact ? 16 : 22} />
      {s.label}
    </div>
  );
}

export const overallLabel = (status: OverallStatus) => OVERALL[status].label;
