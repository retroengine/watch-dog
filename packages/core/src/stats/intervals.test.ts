import { describe, expect, it } from 'vitest';
import { merge, overlapMs, subtract, totalMs } from './intervals';

const i = (start: number, end: number) => ({ start, end });

describe('merge', () => {
  it('joins overlapping, touching and nested intervals, and drops empty ones', () => {
    expect(merge([i(5, 8), i(0, 3), i(2, 4)])).toEqual([i(0, 4), i(5, 8)]);
    expect(merge([i(0, 3), i(3, 6)])).toEqual([i(0, 6)]);
    expect(merge([i(0, 10), i(2, 3), i(4, 9)])).toEqual([i(0, 10)]);
    expect(merge([i(4, 4), i(6, 5)])).toEqual([]);
    expect(merge([])).toEqual([]);
  });

  it('never changes its input', () => {
    const input = [i(0, 3), i(2, 4)];
    merge(input);
    expect(input).toEqual([i(0, 3), i(2, 4)]);
  });
});

describe('subtract', () => {
  it('cuts out the middle, an edge, or everything', () => {
    expect(subtract([i(0, 10)], [i(3, 5)])).toEqual([i(0, 3), i(5, 10)]);
    expect(subtract([i(0, 10)], [i(-5, 2)])).toEqual([i(2, 10)]);
    expect(subtract([i(0, 10)], [i(8, 20)])).toEqual([i(0, 8)]);
    expect(subtract([i(0, 10)], [i(-1, 11)])).toEqual([]);
    expect(subtract([i(0, 10)], [i(1, 2), i(4, 5), i(4, 6)])).toEqual([i(0, 1), i(2, 4), i(6, 10)]);
  });

  it('handles empty inputs', () => {
    expect(subtract([], [i(0, 5)])).toEqual([]);
    expect(subtract([i(0, 5)], [])).toEqual([i(0, 5)]);
  });
});

describe('overlapMs and totalMs', () => {
  it('counts shared time once, even when one list overlaps itself', () => {
    expect(overlapMs([i(0, 10)], [i(5, 15)])).toBe(5);
    expect(overlapMs([i(0, 10)], [i(2, 4), i(3, 6)])).toBe(4);
    expect(overlapMs([i(0, 10)], [i(10, 20)])).toBe(0);
    expect(overlapMs([], [i(0, 1)])).toBe(0);
    expect(totalMs([i(0, 10), i(5, 15), i(20, 25)])).toBe(20);
  });
});
