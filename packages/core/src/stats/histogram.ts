/**
 * Upper bounds of the latency buckets in ms (section 8.5). A histogram has one more count than there are
 * bounds: the last count is "30 s or more". The SQL rollups receive this same list as a parameter.
 */
export const LATENCY_BUCKETS_MS = [50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000, 30000] as const;
export const HISTOGRAM_SIZE = LATENCY_BUCKETS_MS.length + 1;

/**
 * The bucket a latency falls in, exactly as PostgreSQL's `width_bucket(ms, bounds)` decides: bucket i holds
 * [bound i−1, bound i), so 50 ms is in bucket 1, not 0. The rollups use width_bucket; tests use this.
 */
export function bucketIndex(ms: number): number {
  let i = 0;
  while (i < LATENCY_BUCKETS_MS.length && ms >= LATENCY_BUCKETS_MS[i]!) i++;
  return i;
}

/** Fewer samples than this and the percentile rests on a handful of checks: show "not enough data". */
export const MIN_SAMPLES = { p50: 1, p95: 100, p99: 1000 } as const;

/**
 * Reads a percentile from bucket counts: walk the buckets until the running total reaches p of all counts,
 * then interpolate inside that bucket. An estimate as good as the bucket width; histograms can be summed
 * across hours and days, percentiles can't.
 */
export function percentileFromHistogram(hist: readonly number[], p: number): number | null {
  const total = hist.reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  const rank = p * total;
  let cumulative = 0;
  for (let i = 0; i < hist.length; i++) {
    const count = hist[i] ?? 0;
    if (count > 0 && cumulative + count >= rank) {
      const lower = i === 0 ? 0 : LATENCY_BUCKETS_MS[i - 1]!;
      const upper = LATENCY_BUCKETS_MS[i];
      if (upper === undefined) return lower; // the open-ended last bucket
      return lower + ((rank - cumulative) / count) * (upper - lower);
    }
    cumulative += count;
  }
  return LATENCY_BUCKETS_MS.at(-1)!;
}

/** Element-wise sum, so many hours' histograms become one. */
export function sumHistograms(list: readonly (readonly number[])[]): number[] {
  const out = new Array<number>(HISTOGRAM_SIZE).fill(0);
  for (const h of list) for (let i = 0; i < HISTOGRAM_SIZE; i++) out[i]! += h[i] ?? 0;
  return out;
}

/** The p50, p95 and p99 a sample count can support; null for the rest. */
export function percentilesFromHistogram(hist: readonly number[]): {
  p50: number | null;
  p95: number | null;
  p99: number | null;
} {
  const n = hist.reduce((a, b) => a + b, 0);
  const at = (p: number, min: number) => (n >= min ? percentileFromHistogram(hist, p) : null);
  return { p50: at(0.5, MIN_SAMPLES.p50), p95: at(0.95, MIN_SAMPLES.p95), p99: at(0.99, MIN_SAMPLES.p99) };
}
