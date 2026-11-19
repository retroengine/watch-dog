export type DetectionSettings = {
  intervalSeconds: number;
  failureThreshold: number;
  retryDelaySeconds: number;
  timeoutMs: number;
};

/**
 * Worst-case seconds from a real failure to the confirming check (section 8.3).
 *
 * The site fails just after a check: we wait a full interval, that check times out
 * (failure 1), then each further failure the threshold demands costs a retry delay
 * plus another timeout. Alert delivery time is not included.
 */
export function worstCaseDetectSeconds(s: DetectionSettings): number {
  const timeout = s.timeoutMs / 1000;
  return Math.round(s.intervalSeconds + (s.failureThreshold - 1) * (s.retryDelaySeconds + timeout) + timeout);
}
