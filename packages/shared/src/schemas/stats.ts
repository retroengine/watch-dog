import { z } from 'zod';
import type { FailureReason } from '../failure-reasons';

export const STATS_RANGES = ['24h', '7d', '30d', '90d', '1y'] as const;
export type StatsRange = (typeof STATS_RANGES)[number];

/** Uptime targets the error budget can be shown for (section 8.4). */
export const UPTIME_TARGETS = [0.99, 0.995, 0.999, 0.9995, 0.9999] as const;

export const APDEX_RATING_LABELS = ['excellent', 'good', 'fair', 'poor', 'unacceptable'] as const;
export type ApdexRatingLabel = (typeof APDEX_RATING_LABELS)[number];

export const StatsQuery = z
  .object({
    range: z.enum(STATS_RANGES).default('24h'),
    target: z.coerce
      .number()
      .refine((v) => (UPTIME_TARGETS as readonly number[]).includes(v), {
        message: `Pick one of ${UPTIME_TARGETS.join(', ')}`,
      })
      .default(0.999),
  })
  .strict();
export type StatsQuery = z.infer<typeof StatsQuery>;

/** One point of the response-time chart: 5 minutes (24 h), an hour (7 and 30 days) or a UTC day (longer). */
export type StatsPointDto = {
  at: string;
  checks: number;
  failed: number;
  avgMs: number | null;
  p95Ms: number | null;
};

/** Median of each phase over successful checks (section 8.2). */
export type PhaseBreakdownDto = {
  dnsMs: number | null;
  connectMs: number | null;
  tlsMs: number | null;
  serverMs: number | null;
  downloadMs: number | null;
};

/**
 * GET /monitors/:id/stats (section M8 step 7). Uptime, incidents, MTTR and MTBF always come from incidents
 * and pauses; latency from raw checks up to 30 days and from summed histograms beyond. `null` means "not
 * enough data", never zero.
 */
export type MonitorStatsDto = {
  range: StatsRange;
  from: string;
  to: string;
  timeZone: string;
  resolution: '5m' | '1h' | '1d';
  uptime: number | null;
  downtimeMs: number;
  observedMs: number;
  errorBudget: { target: number; allowedMs: number; usedMs: number };
  incidents: number;
  mttrMs: number | null;
  mtbfMs: number | null;
  checks: { total: number; failed: number; slow: number };
  /** `exact` is false when read from histograms (90 days and 1 year): an estimate within one bucket. */
  latency: { p50Ms: number | null; p95Ms: number | null; p99Ms: number | null; samples: number; exact: boolean };
  apdex: { score: number; rating: ApdexRatingLabel; thresholdMs: number } | null;
  series: StatsPointDto[];
  /** Null for 90 days and 1 year: raw checks are kept 30 days. */
  phases: PhaseBreakdownDto | null;
  failureReasons: Array<{ reason: FailureReason; count: number }> | null;
  /** Uptime per day in the viewer's time zone, oldest first (the uptime bars). */
  days: Array<{ day: string; uptime: number | null; downtimeMs: number }>;
};

/** The ranges the dashboard's summary cards show. */
export const SUMMARY_RANGES = ['24h', '7d', '30d'] as const;
export type SummaryRange = (typeof SUMMARY_RANGES)[number];

/**
 * Overall uptime across all of a user's monitors: 1 − total downtime ÷ total observed time, so a monitor
 * paused or created part-way through counts only for the time it was watched. Null with nothing observed.
 */
export type UptimeSummaryDto = {
  uptime: Record<SummaryRange, number | null>;
  monitors: number;
};
