export const MONITOR_STATUSES = ['pending', 'up', 'down'] as const;
export type MonitorStatus = (typeof MONITOR_STATUSES)[number];

export type MonitorState = {
  status: MonitorStatus;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  firstFailureAt: Date | null;
  firstSuccessAt: Date | null;
};

export type Settings = {
  failureThreshold: number;
  recoveryThreshold: number;
  retryDelaySeconds: number;
  intervalSeconds: number;
};

/** One check's result. `counts: false` means Watchdog's own network was unhealthy (section M6 step 7). */
export type Outcome = { ok: boolean; at: Date; counts: boolean };

export type NextCheck = { delaySeconds: number; mode: 'interval' | 'retry' };

export type Transition =
  | { next: MonitorState; event: 'none'; nextCheck: NextCheck }
  | { next: MonitorState; event: 'opened'; incidentStartedAt: Date; nextCheck: NextCheck }
  | { next: MonitorState; event: 'resolved'; resolvedAt: Date; nextCheck: NextCheck };

/**
 * The hysteresis state machine (section M6 step 1, concept 27). Pure: plain values in, plain values out.
 *
 * A status changes only after `failureThreshold` failures (or `recoveryThreshold` successes) in a row, so
 * one blip never alerts. An incident starts at the FIRST failure of the streak and ends at the FIRST
 * success of the recovery streak (guarantee 8): starting it at confirmation would undercount every outage.
 * While a streak is unconfirmed the next check is a quick retry; otherwise it waits a full interval.
 */
export function transition(state: MonitorState, outcome: Outcome, s: Settings): Transition {
  const interval: NextCheck = { delaySeconds: s.intervalSeconds, mode: 'interval' };
  const retry: NextCheck = { delaySeconds: s.retryDelaySeconds, mode: 'retry' };

  if (!outcome.counts) return { next: state, event: 'none', nextCheck: retry };

  if (outcome.ok) {
    const successes = state.consecutiveSuccesses + 1;
    const firstSuccessAt = state.consecutiveSuccesses === 0 ? outcome.at : (state.firstSuccessAt ?? outcome.at);
    const base: MonitorState = {
      ...state,
      consecutiveFailures: 0,
      firstFailureAt: null,
      consecutiveSuccesses: successes,
      firstSuccessAt,
    };
    if (state.status !== 'down') return { next: { ...base, status: 'up' }, event: 'none', nextCheck: interval };
    if (successes >= s.recoveryThreshold) {
      return { next: { ...base, status: 'up' }, event: 'resolved', resolvedAt: firstSuccessAt, nextCheck: interval };
    }
    return { next: base, event: 'none', nextCheck: retry }; // confirm the recovery quickly
  }

  const failures = state.consecutiveFailures + 1;
  const firstFailureAt = state.consecutiveFailures === 0 ? outcome.at : (state.firstFailureAt ?? outcome.at);
  const base: MonitorState = {
    ...state,
    consecutiveSuccesses: 0,
    firstSuccessAt: null,
    consecutiveFailures: failures,
    firstFailureAt,
  };
  if (state.status === 'down') return { next: base, event: 'none', nextCheck: interval };
  if (failures >= s.failureThreshold) {
    return {
      next: { ...base, status: 'down' },
      event: 'opened',
      incidentStartedAt: firstFailureAt,
      nextCheck: interval,
    };
  }
  return { next: base, event: 'none', nextCheck: retry }; // confirm the failure quickly
}
