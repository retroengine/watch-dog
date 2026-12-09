import { describe, expect, it } from 'vitest';
import {
  bucketIndex,
  HISTOGRAM_SIZE,
  percentileFromHistogram,
  percentilesFromHistogram,
  sumHistograms,
} from './histogram';

const empty = () => new Array<number>(HISTOGRAM_SIZE).fill(0);

describe('percentileFromHistogram', () => {
  it('gives 400 ms for the example of section 8.5', () => {
    // 1,000 checks: 930 at or below 300 ms, 40 between 300 and 500 ms, 30 slower.
    const hist = empty();
    hist[3] = 930;
    hist[4] = 40;
    hist[5] = 30;
    expect(percentileFromHistogram(hist, 0.95)).toBe(400);
  });

  it('returns null with no samples', () => {
    expect(percentileFromHistogram(empty(), 0.95)).toBeNull();
  });

  it('returns 30,000 when everything is in the open-ended last bucket', () => {
    const hist = empty();
    hist[HISTOGRAM_SIZE - 1] = 50;
    expect(percentileFromHistogram(hist, 0.5)).toBe(30_000);
    expect(percentileFromHistogram(hist, 0.99)).toBe(30_000);
  });

  it('interpolates inside the first bucket from zero', () => {
    const hist = empty();
    hist[0] = 10;
    expect(percentileFromHistogram(hist, 0.5)).toBe(25);
  });
});

describe('sumHistograms', () => {
  it('adds element by element', () => {
    const a = empty();
    const b = empty();
    a[0] = 1;
    a[13] = 2;
    b[0] = 3;
    expect(sumHistograms([a, b])).toEqual([4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2]);
    expect(sumHistograms([])).toEqual(empty());
  });
});

describe('percentilesFromHistogram', () => {
  it('hides p95 below 100 samples and p99 below 1,000', () => {
    const hist = empty();
    hist[2] = 99;
    expect(percentilesFromHistogram(hist)).toMatchObject({ p95: null, p99: null });
    expect(percentilesFromHistogram(hist).p50).not.toBeNull();
    hist[2] = 100;
    expect(percentilesFromHistogram(hist).p95).not.toBeNull();
    hist[2] = 1000;
    expect(percentilesFromHistogram(hist).p99).not.toBeNull();
  });
});

describe('bucketIndex', () => {
  it('matches width_bucket: a value equal to a bound goes in the bucket above it', () => {
    expect([0, 49, 50, 99, 100, 29_999, 30_000, 120_000].map(bucketIndex)).toEqual([0, 0, 1, 1, 2, 12, 13, 13]);
  });
});
