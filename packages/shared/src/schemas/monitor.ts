import { z } from 'zod';
import { FAILURE_REASONS, type FailureReason } from '../failure-reasons';
import type { SuspendedReason } from './admin';

export const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export const JSON_OPS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'exists',
  'not_exists',
  'contains',
  'type',
  'length_gt',
] as const;
export const MONITOR_STATUSES = ['pending', 'up', 'down'] as const;
export type MonitorStatus = (typeof MONITOR_STATUSES)[number];

// Headers that frame or route the request; the probe drops them, so refuse them up front (M1 review).
const RESERVED_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'te',
  'trailer',
  'upgrade',
  'expect',
]);

const HeaderName = z
  .string()
  .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/, 'Invalid header name')
  .refine((name) => {
    const lower = name.toLowerCase();
    return !RESERVED_HEADERS.has(lower) && !lower.startsWith('proxy-');
  }, 'This header is set by Watchdog and cannot be changed');
// No CR or LF: a value must never start a new header line.
const HeaderValue = z
  .string()
  .max(4096)
  .regex(/^[^\r\n]*$/, 'Header values cannot contain line breaks');
export const Header = z.object({ name: HeaderName, value: HeaderValue });
export type Header = z.infer<typeof Header>;

const StatusMatcher = z.string().regex(/^(?:[1-5]xx|[1-5]\d\d(?:-[1-5]\d\d)?)$/, 'Use 200, 2xx or 200-299');

export const HttpConfig = z.object({
  method: z.enum(HTTP_METHODS).default('GET'),
  headers: z.array(Header).max(20).default([]),
  body: z.string().max(10_000).nullable().default(null),
  expectedStatus: z.array(StatusMatcher).min(1).max(10).default(['2xx']),
  followRedirects: z.boolean().default(true),
  maxRedirects: z.number().int().min(0).max(10).default(5),
  expectFinalUrl: z.url().nullable().default(null),
  keyword: z
    .object({
      text: z.string().min(1).max(200),
      mode: z.enum(['present', 'absent']),
      caseSensitive: z.boolean().default(false),
    })
    .nullable()
    .default(null),
  jsonAssertions: z
    .array(
      z.object({
        path: z.string().min(1).max(200),
        op: z.enum(JSON_OPS),
        value: z.unknown().optional(),
      }),
    )
    .max(10)
    .default([]),
});
export type HttpConfig = z.infer<typeof HttpConfig>;

const MonitorFields = z.object({
  name: z.string().trim().min(1).max(100),
  type: z.literal('http'), // M13 turns this into a discriminated union
  url: z.url(),
  intervalSeconds: z.number().int().min(30).max(86_400).default(300),
  timeoutMs: z.number().int().min(1000).max(30_000).default(10_000),
  failureThreshold: z.number().int().min(1).max(10).default(3),
  recoveryThreshold: z.number().int().min(1).max(10).default(2),
  retryDelaySeconds: z.number().int().min(10).max(300).default(30),
  reminderMinutes: z
    .union([z.literal(30), z.literal(60), z.literal(360), z.literal(1440)])
    .nullable()
    .default(null),
  slowThresholdMs: z.number().int().min(50).max(30_000).nullable().default(null),
  slowAlerts: z.boolean().default(false),
  apdexTMs: z.number().int().min(50).max(10_000).default(500),
  sslWarnDays: z.union([z.literal(0), z.literal(7), z.literal(14), z.literal(30)]).default(14),
  config: HttpConfig.default(HttpConfig.parse({})),
  secretHeaders: z.array(Header).max(10).default([]), // stored encrypted, never echoed
  channelIds: z.array(z.uuid()).max(20).default([]),
});

function noDuplicateHeaderNames(
  m: { config?: { headers?: Header[] }; secretHeaders?: { name: string }[] },
  ctx: z.RefinementCtx,
) {
  const names = [...(m.config?.headers ?? []), ...(m.secretHeaders ?? [])].map((h) => h.name.toLowerCase());
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) {
      ctx.addIssue({ code: 'custom', path: ['secretHeaders'], message: `Header "${name}" is set more than once` });
      return;
    }
    seen.add(name);
  }
}

export const CreateMonitor = MonitorFields.superRefine(noDuplicateHeaderNames);
export type CreateMonitorInput = z.infer<typeof CreateMonitor>;

/**
 * Every field optional. For secret headers, `value: null` keeps the stored value, a string replaces it,
 * and a name left out of the list is removed. Omitting `secretHeaders` keeps them all.
 */
export const UpdateMonitor = MonitorFields.omit({ secretHeaders: true, config: true, type: true })
  .partial()
  .extend({
    config: HttpConfig.partial().optional(),
    secretHeaders: z
      .array(z.object({ name: HeaderName, value: HeaderValue.nullable() }))
      .max(10)
      .optional(),
  })
  .strict();
export type UpdateMonitorInput = z.infer<typeof UpdateMonitor>;

const hasOwn = (o: unknown, key: string) => typeof o === 'object' && o !== null && Object.hasOwn(o, key);

/**
 * Keeps only the fields the client actually sent. Zod 4 fills `.default()`s even inside `.partial()`, so
 * without this a PATCH of just the name would reset the interval, thresholds and config to defaults.
 */
export function keepProvided(parsed: UpdateMonitorInput, raw: unknown): UpdateMonitorInput {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) if (hasOwn(raw, key)) out[key] = value;
  if (parsed.config && hasOwn(raw, 'config')) {
    const rawConfig = (raw as { config: unknown }).config;
    out.config = Object.fromEntries(Object.entries(parsed.config).filter(([key]) => hasOwn(rawConfig, key)));
  }
  return out as UpdateMonitorInput;
}

/**
 * The add and edit form (section M9 step 6): the create shape, except that a secret header's value may be
 * null, meaning "keep the stored value" (editing only; the form never receives stored values).
 */
export const MonitorForm = MonitorFields.extend({
  secretHeaders: z
    .array(z.object({ name: HeaderName, value: HeaderValue.nullable() }))
    .max(10)
    .default([]),
}).superRefine(noDuplicateHeaderNames);
export type MonitorFormInput = z.input<typeof MonitorForm>;
export type MonitorFormValues = z.output<typeof MonitorForm>;

export const MonitorTestRunRequest = z.object({ kind: z.literal('monitor'), monitor: CreateMonitor }).strict();
export type MonitorTestRunInput = z.infer<typeof MonitorTestRunRequest>;
/** A channel test (section M7 step 9): the worker sends a test message through the channel. */
export const ChannelTestRunRequest = z.object({ kind: z.literal('channel'), channelId: z.uuid() }).strict();
export const TestRunRequest = z.discriminatedUnion('kind', [MonitorTestRunRequest, ChannelTestRunRequest]);
export type TestRunRequestInput = z.infer<typeof TestRunRequest>;

export type MaskedHeader = { name: string; value: string };

/** The latest check in brief, kept on the monitor row for list views (section 10, `last_check_summary`). */
export const LastCheck = z.object({
  ok: z.boolean(),
  slow: z.boolean(),
  reason: z.enum(FAILURE_REASONS).nullable(),
  statusCode: z.number().int().nullable(),
  totalMs: z.number().int().nullable(),
  checkedAt: z.iso.datetime(),
});
export type LastCheck = z.infer<typeof LastCheck>;

/** The certificate the latest HTTPS check saw (`ssl_info`): enough for the certificate card, nothing secret. */
export const Certificate = z.object({
  protocol: z.string().nullable(),
  validFrom: z.iso.datetime(),
  validTo: z.iso.datetime(),
  issuer: z.string(),
  subjectAltName: z.string(),
});
export type Certificate = z.infer<typeof Certificate>;

export type MonitorDto = {
  id: string;
  name: string;
  type: 'http';
  url: string;
  intervalSeconds: number;
  timeoutMs: number;
  failureThreshold: number;
  recoveryThreshold: number;
  retryDelaySeconds: number;
  reminderMinutes: number | null;
  slowThresholdMs: number | null;
  slowAlerts: boolean;
  apdexTMs: number;
  sslWarnDays: number;
  worstCaseDetectSeconds: number;
  status: MonitorStatus;
  isPaused: boolean;
  /** Set when an admin action stopped the checks (M11); null while it runs normally. */
  suspendedReason: SuspendedReason | null;
  degraded: boolean;
  lastCheckedAt: string | null;
  lastCheck: LastCheck | null;
  certificate: Certificate | null;
  nextCheckAt: string;
  config: HttpConfig;
  secretHeaders: MaskedHeader[];
  channelIds: string[];
  /** The badge's public id (M10), or null when the badge is off. */
  publicId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type TestRunStatus = 'queued' | 'running' | 'done' | 'error';

/** A test run's outcome: what the probe saw, and how the monitor's rules judged it. */
export type TestRunResult = {
  ok: boolean;
  reason: FailureReason | null;
  message: string | null;
  statusCode: number | null;
  timings: Record<string, number | null>;
  tls: Record<string, unknown> | null;
  redirects: { url: string; statusCode: number }[];
  finalUrl: string | null;
  bodyPreview: string | null;
  truncated: boolean;
  assertions: { name: string; ok: boolean; message: string }[];
};

export type CheckDto = {
  checkedAt: string;
  ok: boolean;
  slow: boolean;
  failureReason: FailureReason | null;
  statusCode: number | null;
  totalMs: number | null;
  dnsMs: number | null;
  connectMs: number | null;
  tlsMs: number | null;
  serverMs: number | null;
  downloadMs: number | null;
  responseBytes: number | null;
  redirectCount: number | null;
  tlsVersion: string | null;
  errorMessage: string | null;
  region: string;
};

export const ListChecksQuery = z
  .object({
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

/** A channel test's outcome: whether the provider accepted the test message, and why not. */
export type ChannelTestResult = { ok: boolean; message: string | null };

export type TestRunDto = {
  id: string;
  status: TestRunStatus;
  createdAt: string;
  finishedAt: string | null;
} & ({ kind: 'monitor'; result: TestRunResult | null } | { kind: 'channel'; result: ChannelTestResult | null });
