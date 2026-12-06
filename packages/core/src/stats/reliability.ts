import type { Interval } from './intervals';

/** Mean time to recovery (section 8.7): the average length of resolved incidents, or null if none. */
export function mttr(resolved: readonly Interval[]): number | null {
  if (resolved.length === 0) return null;
  return resolved.reduce((sum, i) => sum + (i.end - i.start), 0) / resolved.length;
}

/**
 * Mean time between failures (section 8.7): up time divided by the number of incidents. Hidden (null) with
 * fewer than two incidents: one number from one event means little.
 */
export function mtbf(input: { observedMs: number; downtimeMs: number; incidents: number }): number | null {
  if (input.incidents < 2) return null;
  return (input.observedMs - input.downtimeMs) / input.incidents;
}
