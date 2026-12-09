import { overlapMs, subtract, totalMs, type Interval } from './intervals';

export type UptimeResult = {
  /** 0 to 1, or null when nothing was observed (the window is before the monitor existed, or all paused). */
  uptime: number | null;
  downtimeMs: number;
  observedMs: number;
};

/**
 * Time-based uptime (section 8.4): observed time is the window from the monitor's creation, minus pauses and
 * maintenance; downtime is the part of incidents inside it (open incidents end at "now", which the caller
 * passes as their end). Never counts checks: retries would add failures, and long outages would hide.
 */
export function computeUptime(input: {
  window: Interval;
  createdAt: number;
  incidents: readonly Interval[];
  excluded: readonly Interval[];
}): UptimeResult {
  const start = Math.max(input.window.start, input.createdAt);
  if (start >= input.window.end) return { uptime: null, downtimeMs: 0, observedMs: 0 };
  const observed = subtract([{ start, end: input.window.end }], input.excluded);
  const observedMs = totalMs(observed);
  const downtimeMs = overlapMs(observed, input.incidents);
  return { uptime: observedMs === 0 ? null : 1 - downtimeMs / observedMs, downtimeMs, observedMs };
}

/** The downtime a target allows over the observed time, and how much of it was used (section 8.4). */
export function errorBudget(target: number, result: UptimeResult): { allowedMs: number; usedMs: number } {
  return { allowedMs: Math.round((1 - target) * result.observedMs), usedMs: result.downtimeMs };
}
