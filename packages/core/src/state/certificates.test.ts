import { describe, expect, it } from 'vitest';
import { certificateStep, daysUntil, thresholdsFor } from './certificates';

const now = new Date('2026-12-06T12:00:00.000Z');
const inDays = (d: number) => new Date(now.getTime() + d * 86_400_000);

describe('thresholdsFor', () => {
  it('keeps the thresholds at or below the warning days', () => {
    expect(thresholdsFor(30)).toEqual([30, 14, 7, 3, 1]);
    expect(thresholdsFor(14)).toEqual([14, 7, 3, 1]);
    expect(thresholdsFor(7)).toEqual([7, 3, 1]);
    expect(thresholdsFor(0)).toEqual([]);
  });
});

describe('daysUntil', () => {
  it('counts whole days left, rounding down', () => {
    expect(daysUntil(inDays(13.9), now)).toBe(13);
    expect(daysUntil(inDays(14), now)).toBe(14);
    expect(daysUntil(inDays(-0.5), now)).toBe(-1);
  });
});

describe('certificateStep', () => {
  const step = (days: number, alertedDays: number | null, warnDays = 14) =>
    certificateStep({ validTo: inDays(days), now, warnDays, alertedDays });

  it('does nothing while the certificate is outside every threshold', () => {
    expect(step(40, null)).toEqual({ alertedDays: null, alert: null });
  });

  it('alerts once on crossing the largest threshold and remembers it', () => {
    expect(step(13.5, null)).toEqual({ alertedDays: 14, alert: { daysLeft: 13, threshold: 14 } });
    expect(step(12.5, 14)).toEqual({ alertedDays: 14, alert: null });
  });

  it('alerts again at each smaller threshold: 14, 7, 3, 1', () => {
    let alertedDays: number | null = null;
    const sent: number[] = [];
    for (let d = 20; d >= 0; d--) {
      const r = step(d + 0.5, alertedDays);
      alertedDays = r.alertedDays;
      if (r.alert) sent.push(r.alert.threshold);
    }
    expect(sent).toEqual([14, 7, 3, 1]);
  });

  it('sends one alert, not several, when many thresholds are crossed at once', () => {
    expect(step(2.5, null)).toEqual({ alertedDays: 3, alert: { daysLeft: 2, threshold: 3 } });
    expect(step(2.2, 3)).toEqual({ alertedDays: 3, alert: null });
  });

  it('clears the alerted threshold when the certificate is renewed', () => {
    expect(step(89, 3)).toEqual({ alertedDays: null, alert: null });
  });

  it('respects the warning days: 7 means no alert at 10 days', () => {
    expect(step(10.5, null, 7)).toEqual({ alertedDays: null, alert: null });
    expect(step(6.5, null, 7)).toEqual({ alertedDays: 7, alert: { daysLeft: 6, threshold: 7 } });
  });

  it('never alerts when warnings are off (0 days)', () => {
    expect(step(0.5, null, 0)).toEqual({ alertedDays: null, alert: null });
  });

  it('leaves the state alone when the check saw no certificate', () => {
    expect(certificateStep({ validTo: null, now, warnDays: 14, alertedDays: 7 })).toEqual({
      alertedDays: 7,
      alert: null,
    });
  });
});
