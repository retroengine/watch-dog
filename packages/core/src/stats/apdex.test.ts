import { describe, expect, it } from 'vitest';
import { apdex, apdexRating } from './apdex';
import { mtbf, mttr } from './reliability';

describe('apdex', () => {
  it('gives 0.93 for the example of section 8.6', () => {
    expect(apdex({ satisfied: 900, tolerating: 60, total: 1000 })).toBe(0.93);
    expect(apdexRating(0.93)).toBe('good');
  });

  it('returns null with no checks', () => {
    expect(apdex({ satisfied: 0, tolerating: 0, total: 0 })).toBeNull();
  });

  it('rates the conventional bands', () => {
    expect([0.94, 0.85, 0.7, 0.5, 0.2].map(apdexRating)).toEqual(['excellent', 'good', 'fair', 'poor', 'unacceptable']);
  });
});

describe('mttr and mtbf', () => {
  it('averages resolved incidents, and is null without any', () => {
    expect(
      mttr([
        { start: 0, end: 600_000 },
        { start: 0, end: 1_200_000 },
      ]),
    ).toBe(900_000);
    expect(mttr([])).toBeNull();
  });

  it('divides up time by incidents, hidden below two incidents', () => {
    expect(mtbf({ observedMs: 1000, downtimeMs: 100, incidents: 3 })).toBe(300);
    expect(mtbf({ observedMs: 1000, downtimeMs: 100, incidents: 1 })).toBeNull();
  });
});
