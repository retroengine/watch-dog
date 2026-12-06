/** Slow successes in a row before a monitor counts as degraded. */
export const SLOW_STREAK = 3;

export type SlowState = { consecutiveSlow: number; degraded: boolean };

export type SlowStep = SlowState & {
  /** `degraded` flipped: listeners should hear about it. */
  changed: boolean;
  /** Send a `slow` alert: the monitor just became degraded and the user wants slow alerts. */
  alert: boolean;
};

/**
 * The slow-response streak (section M6 step 6). Pure. A slow success extends the streak; anything else
 * resets it. Reaching the streak marks the monitor degraded (and alerts once, if enabled); only a fast
 * success clears degraded, so a failure in between doesn't announce a recovery that didn't happen.
 */
export function slowStep(state: SlowState, check: { ok: boolean; slow: boolean }, slowAlerts: boolean): SlowStep {
  if (check.ok && check.slow) {
    const consecutiveSlow = state.consecutiveSlow + 1;
    const becomesDegraded = !state.degraded && consecutiveSlow >= SLOW_STREAK;
    return {
      consecutiveSlow,
      degraded: state.degraded || becomesDegraded,
      changed: becomesDegraded,
      alert: becomesDegraded && slowAlerts,
    };
  }
  if (check.ok) return { consecutiveSlow: 0, degraded: false, changed: state.degraded, alert: false };
  return { consecutiveSlow: 0, degraded: state.degraded, changed: false, alert: false };
}
