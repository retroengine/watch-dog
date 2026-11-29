import { describe, expect, it } from 'vitest';
import { nextCheckAt } from './next-check-at';

const due = new Date('2026-11-29T10:00:00.000Z');
const at = (ms: number) => new Date(due.getTime() + ms);

describe('nextCheckAt', () => {
  it('keeps the cadence anchored to the due time when on time, whatever the jitter', () => {
    for (const r of [0, 0.5, 0.999]) {
      expect(nextCheckAt(due, at(1_200), 300, 'interval', () => r)).toEqual(at(300_000));
    }
  });

  it('never drifts: ten checks that each run 2 s late stay on the 5-minute grid', () => {
    let d = due;
    for (let i = 0; i < 10; i++) d = nextCheckAt(d, new Date(d.getTime() + 2_000), 300, 'interval', () => 0.5);
    expect(d).toEqual(at(10 * 300_000));
  });

  it('when behind schedule, checks within the next 60 s instead of all at once', () => {
    const now = at(3_600_000); // an hour late
    expect(nextCheckAt(due, now, 300, 'interval', () => 0)).toEqual(now);
    const late = nextCheckAt(due, now, 300, 'interval', () => 0.999);
    expect(late.getTime() - now.getTime()).toBeGreaterThan(29_000);
    expect(late.getTime() - now.getTime()).toBeLessThanOrEqual(30_000); // 10% of 300 s
    // A daily monitor two days behind: 10% of a day would be 2.4 hours, but jitter is capped at 60 s.
    const twoDaysLate = at(2 * 86_400_000);
    const daily = nextCheckAt(due, twoDaysLate, 86_400, 'interval', () => 0.999);
    expect(daily.getTime() - twoDaysLate.getTime()).toBeLessThanOrEqual(60_000);
  });

  it('retries add the retry delay plus up to 10% jitter from now', () => {
    const now = at(5_000);
    expect(nextCheckAt(due, now, 30, 'retry', () => 0)).toEqual(new Date(now.getTime() + 30_000));
    expect(nextCheckAt(due, now, 30, 'retry', () => 0.999).getTime() - now.getTime()).toBeCloseTo(32_997, -1);
  });
});
