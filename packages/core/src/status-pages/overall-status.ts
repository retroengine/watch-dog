import type { ComponentStatus, OverallStatus } from '@watchdog/shared';

/** What one monitor shows on a public page. Paused, suspended or not-yet-checked monitors are `unknown`. */
export function componentStatus(m: {
  status: string;
  degraded: boolean;
  isPaused: boolean;
  suspended: boolean;
  inMaintenance: boolean;
}): ComponentStatus {
  if (m.inMaintenance) return 'maintenance';
  if (m.isPaused || m.suspended || m.status === 'pending') return 'unknown';
  if (m.status === 'down') return 'down';
  return m.degraded ? 'degraded' : 'operational';
}

/**
 * The page's headline (section M10 step 5), first match wins: maintenance if a window is active; major
 * outage if every component is down; partial outage if some are; degraded if any is slow; else operational.
 * An empty page is operational: there's nothing to report.
 */
export function overallStatus(components: readonly ComponentStatus[]): OverallStatus {
  if (components.includes('maintenance')) return 'maintenance';
  const down = components.filter((c) => c === 'down').length;
  if (down > 0 && down === components.length) return 'major_outage';
  if (down > 0) return 'partial_outage';
  if (components.includes('degraded')) return 'degraded';
  return 'operational';
}
