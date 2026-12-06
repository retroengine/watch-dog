import { describe, expect, it } from 'vitest';
import { slowStep, type SlowState } from './slow';

const fast = { ok: true, slow: false } as const;
const slow = { ok: true, slow: true } as const;
const failed = { ok: false, slow: false } as const;

function feed(results: (typeof fast | typeof slow | typeof failed)[], slowAlerts = true, start?: SlowState) {
  let state: SlowState = start ?? { consecutiveSlow: 0, degraded: false };
  return results.map((r) => {
    const step = slowStep(state, r, slowAlerts);
    state = { consecutiveSlow: step.consecutiveSlow, degraded: step.degraded };
    return step;
  });
}

describe('slowStep', () => {
  it('three slow successes in a row mark the monitor degraded and alert once', () => {
    const steps = feed([slow, slow, slow, slow]);
    expect(steps.map((s) => s.degraded)).toEqual([false, false, true, true]);
    expect(steps.map((s) => s.alert)).toEqual([false, false, true, false]);
    expect(steps.map((s) => s.changed)).toEqual([false, false, true, false]);
  });

  it('a fast success resets the streak', () => {
    const steps = feed([slow, slow, fast, slow, slow]);
    expect(steps.every((s) => !s.degraded)).toBe(true);
    expect(steps.at(-1)?.consecutiveSlow).toBe(2);
  });

  it('a failure resets the streak but does not clear degraded', () => {
    const steps = feed([slow, slow, slow, failed]);
    expect(steps.at(-1)).toMatchObject({ consecutiveSlow: 0, degraded: true, changed: false });
  });

  it('the next fast success clears degraded', () => {
    const steps = feed([slow, slow, slow, fast]);
    expect(steps.at(-1)).toEqual({ consecutiveSlow: 0, degraded: false, changed: true, alert: false });
  });

  it('marks degraded without alerting when slow alerts are off', () => {
    const steps = feed([slow, slow, slow], false);
    expect(steps.at(-1)).toMatchObject({ degraded: true, changed: true, alert: false });
  });
});
