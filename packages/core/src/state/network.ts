import type { FailureReason } from '@watchdog/shared';

/** Failures that say nothing reached the server: our own network could be the cause (section M6 step 7). */
export const NETWORK_FAILURE_REASONS = [
  'dns',
  'refused',
  'unreachable',
  'connect_timeout',
  'timeout',
  'reset',
] as const satisfies readonly FailureReason[];

export function isNetworkReason(reason: FailureReason): boolean {
  return (NETWORK_FAILURE_REASONS as readonly string[]).includes(reason);
}

/**
 * Failures that say nothing against the monitored site, so they never count (section M11, ADR 0014). A
 * redirect not followed for lack of budget means the site *answered* (with a redirect); only Watchdog's
 * limit on the next host stopped the check, and other accounts' traffic must not page this owner.
 */
export const NEVER_COUNTED_REASONS = ['redirect_not_followed'] as const satisfies readonly FailureReason[];

/**
 * Whether a check result counts toward the thresholds (guarantee 12). While Watchdog's own network is
 * unhealthy, a network-level failure might be ours, so it doesn't count. An HTTP 500 or a missing keyword
 * still counts: getting an answer proves the network works.
 */
export function countsTowardThresholds(
  check: { ok: true } | { ok: false; reason: FailureReason },
  networkHealthy: boolean,
): boolean {
  if (check.ok) return true;
  if ((NEVER_COUNTED_REASONS as readonly string[]).includes(check.reason)) return false;
  return networkHealthy || !isNetworkReason(check.reason);
}
