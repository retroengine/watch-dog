import { z } from 'zod';
import { FAILURE_REASONS, type FailureReason } from '../failure-reasons';
import { isValidTimeZone } from '../time-zones';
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

export const MONITOR_TYPES = ['http', 'tcp', 'heartbeat'] as const;
export type MonitorType = (typeof MONITOR_TYPES)[number];

/** Response-header checks (section M13 C). Names are compared case-insensitively. */
export const HEADER_OPS = ['equals', 'contains', 'exists', 'not_exists'] as const;
export type HeaderOp = (typeof HEADER_OPS)[number];
export const HeaderAssertion = z
  .object({
    name: z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/, 'Invalid header name'),
    op: z.enum(HEADER_OPS),
    value: z.string().max(500).nullable().default(null),
  })
  .refine((a) => a.op === 'exists' || a.op === 'not_exists' || (a.value !== null && a.value !== ''), {
    message: 'Give a value to compare with',
    path: ['value'],
  });
export type HeaderAssertion = z.infer<typeof HeaderAssertion>;

/** A JSON Schema is stored in the config; the API compiles it before saving (section M13 C). */
export const JSON_SCHEMA_MAX_CHARS = 20_000;
/** Regex keywords run on RE2 (linear time); this keeps each pattern small. */
export const REGEX_MAX_CHARS = 200;

const jsonSize = (v: unknown) => {
  try {
    return JSON.stringify(v).length;
  } catch {
    return Infinity;
  }
};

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
      text: z.string().min(1).max(REGEX_MAX_CHARS),
      mode: z.enum(['present', 'absent']),
      caseSensitive: z.boolean().default(false),
      /** The text is an RE2 regular expression: no backreferences or lookarounds. */
      regex: z.boolean().default(false),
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
  headerAssertions: z.array(HeaderAssertion).max(10).default([]),
  jsonSchema: z
    .record(z.string(), z.unknown())
    .nullable()
    .default(null)
    .refine((v) => v === null || jsonSize(v) <= JSON_SCHEMA_MAX_CHARS, 'The schema is larger than 20 KB'),
});
export type HttpConfig = z.infer<typeof HttpConfig>;

const Name = z.string().trim().min(1).max(100);
const ReminderMinutes = z
  .union([z.literal(30), z.literal(60), z.literal(360), z.literal(1440)])
  .nullable()
  .default(null);
const ChannelIds = z.array(z.uuid()).max(20).default([]);

/** What HTTP and TCP checks share: a request on a schedule, judged against thresholds. */
const CheckedFields = {
  name: Name,
  intervalSeconds: z.number().int().min(30).max(86_400).default(300),
  timeoutMs: z.number().int().min(1000).max(30_000).default(10_000),
  failureThreshold: z.number().int().min(1).max(10).default(3),
  recoveryThreshold: z.number().int().min(1).max(10).default(2),
  retryDelaySeconds: z.number().int().min(10).max(300).default(30),
  reminderMinutes: ReminderMinutes,
  slowThresholdMs: z.number().int().min(50).max(30_000).nullable().default(null),
  slowAlerts: z.boolean().default(false),
  apdexTMs: z.number().int().min(50).max(10_000).default(500),
  channelIds: ChannelIds,
};

const HttpFields = z.object({
  ...CheckedFields,
  type: z.literal('http'),
  url: z.url(),
  sslWarnDays: z.union([z.literal(0), z.literal(7), z.literal(14), z.literal(30)]).default(14),
  config: HttpConfig.default(HttpConfig.parse({})),
  secretHeaders: z.array(Header).max(10).default([]), // stored encrypted, never echoed
});

/**
 * A host name or an IP address, without a scheme, port or path. Whether it may be checked (public, not
 * blocked) is decided by the target rules, like a URL's host.
 */
export const TcpHost = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(253)
  .regex(/^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?|[0-9a-f:.]+)$/, 'Enter a host name or an IP address, without a port');

const TcpFields = z.object({
  ...CheckedFields,
  type: z.literal('tcp'),
  host: TcpHost,
  port: z.number().int().min(1).max(65_535),
});

/** When a heartbeat is expected: every N seconds, or on a cron schedule in a time zone (section M13 A). */
export const HeartbeatSchedule = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('period'),
    periodSeconds: z
      .number()
      .int()
      .min(60)
      .max(30 * 86_400),
  }),
  z.object({
    kind: z.literal('cron'),
    expression: z.string().trim().min(9).max(100),
    timezone: z.string().refine(isValidTimeZone, 'Unknown time zone'),
  }),
]);
export type HeartbeatSchedule = z.infer<typeof HeartbeatSchedule>;

const HeartbeatFields = z.object({
  name: Name,
  type: z.literal('heartbeat'),
  schedule: HeartbeatSchedule,
  /** How late a ping may be before it counts as missed. */
  graceSeconds: z
    .number()
    .int()
    .min(0)
    .max(7 * 86_400)
    .default(300),
  // One missed ping is the signal; there is nothing to retry (section M13 A step 3).
  failureThreshold: z.number().int().min(1).max(10).default(1),
  recoveryThreshold: z.number().int().min(1).max(10).default(1),
  reminderMinutes: ReminderMinutes,
  channelIds: ChannelIds,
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

export const CreateHttpMonitor = HttpFields.superRefine(noDuplicateHeaderNames);
export const CreateTcpMonitor = TcpFields;
export const CreateHeartbeatMonitor = HeartbeatFields;
/** Section M13: a discriminated union on `type`. */
export const CreateMonitor = z.discriminatedUnion('type', [
  CreateHttpMonitor,
  CreateTcpMonitor,
  CreateHeartbeatMonitor,
]);
export type CreateMonitorInput = z.infer<typeof CreateMonitor>;
export type CreateHttpMonitorInput = z.infer<typeof CreateHttpMonitor>;
export type CreateTcpMonitorInput = z.infer<typeof CreateTcpMonitor>;
export type CreateHeartbeatMonitorInput = z.infer<typeof CreateHeartbeatMonitor>;

/** The fields an edit may send for each type. Anything else is refused, so a typo never passes silently. */
export const UPDATABLE_FIELDS: Record<MonitorType, readonly string[]> = {
  http: [
    'name',
    'intervalSeconds',
    'timeoutMs',
    'failureThreshold',
    'recoveryThreshold',
    'retryDelaySeconds',
    'reminderMinutes',
    'slowThresholdMs',
    'slowAlerts',
    'apdexTMs',
    'channelIds',
    'url',
    'sslWarnDays',
    'config',
    'secretHeaders',
  ],
  tcp: [
    'name',
    'intervalSeconds',
    'timeoutMs',
    'failureThreshold',
    'recoveryThreshold',
    'retryDelaySeconds',
    'reminderMinutes',
    'slowThresholdMs',
    'slowAlerts',
    'apdexTMs',
    'channelIds',
    'host',
    'port',
  ],
  heartbeat: [
    'name',
    'schedule',
    'graceSeconds',
    'failureThreshold',
    'recoveryThreshold',
    'reminderMinutes',
    'channelIds',
  ],
};

/**
 * Every field optional; the type can't change. For secret headers, `value: null` keeps the stored value, a
 * string replaces it, and a name left out of the list is removed. Omitting `secretHeaders` keeps them all.
 * The service checks the merged result against the monitor's own type.
 */
export const UpdateMonitor = z
  .object({
    ...CheckedFields,
    url: HttpFields.shape.url,
    sslWarnDays: HttpFields.shape.sslWarnDays,
    config: HttpConfig.partial(),
    secretHeaders: z.array(z.object({ name: HeaderName, value: HeaderValue.nullable() })).max(10),
    host: TcpHost,
    port: TcpFields.shape.port,
    schedule: HeartbeatSchedule,
    graceSeconds: HeartbeatFields.shape.graceSeconds,
  })
  .partial()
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
export const HttpMonitorForm = HttpFields.extend({
  secretHeaders: z
    .array(z.object({ name: HeaderName, value: HeaderValue.nullable() }))
    .max(10)
    .default([]),
}).superRefine(noDuplicateHeaderNames);
export type HttpMonitorFormInput = z.input<typeof HttpMonitorForm>;
export type HttpMonitorFormValues = z.output<typeof HttpMonitorForm>;
export const TcpMonitorForm = TcpFields;
export type TcpMonitorFormInput = z.input<typeof TcpMonitorForm>;
export type TcpMonitorFormValues = z.output<typeof TcpMonitorForm>;
export const HeartbeatMonitorForm = HeartbeatFields;
export type HeartbeatMonitorFormInput = z.input<typeof HeartbeatMonitorForm>;
export type HeartbeatMonitorFormValues = z.output<typeof HeartbeatMonitorForm>;

export const MonitorForm = z.discriminatedUnion('type', [HttpMonitorForm, TcpMonitorForm, HeartbeatMonitorForm]);
export type MonitorFormInput = z.input<typeof MonitorForm>;
export type MonitorFormValues = z.output<typeof MonitorForm>;

/** Test runs (section M4) are for HTTP monitors: a TCP check is one connect, and heartbeats make no request. */
export const MonitorTestRunRequest = z.object({ kind: z.literal('monitor'), monitor: CreateHttpMonitor }).strict();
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

type MonitorDtoBase = {
  id: string;
  name: string;
  intervalSeconds: number;
  timeoutMs: number;
  failureThreshold: number;
  recoveryThreshold: number;
  retryDelaySeconds: number;
  reminderMinutes: number | null;
  slowThresholdMs: number | null;
  slowAlerts: boolean;
  apdexTMs: number;
  worstCaseDetectSeconds: number;
  status: MonitorStatus;
  isPaused: boolean;
  /** Set when an admin action stopped the checks (M11); null while it runs normally. */
  suspendedReason: SuspendedReason | null;
  degraded: boolean;
  lastCheckedAt: string | null;
  lastCheck: LastCheck | null;
  nextCheckAt: string;
  channelIds: string[];
  /** The badge's public id (M10), or null when the badge is off. */
  publicId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type HttpMonitorDto = MonitorDtoBase & {
  type: 'http';
  url: string;
  sslWarnDays: number;
  certificate: Certificate | null;
  config: HttpConfig;
  secretHeaders: MaskedHeader[];
};

export type TcpMonitorDto = MonitorDtoBase & { type: 'tcp'; host: string; port: number };

export type HeartbeatDto = {
  /** The ping URL's secret part, shown to the owner only. Never in logs or public pages. */
  token: string;
  schedule: HeartbeatSchedule;
  graceSeconds: number;
  lastPingAt: string | null;
  lastStartAt: string | null;
};

export type HeartbeatMonitorDto = MonitorDtoBase & { type: 'heartbeat'; heartbeat: HeartbeatDto };

export type MonitorDto = HttpMonitorDto | TcpMonitorDto | HeartbeatMonitorDto;

/** The target as one line for lists and alerts: a URL, host:port, or "Heartbeat". */
export function monitorTarget(m: MonitorDto): string {
  if (m.type === 'http') return m.url;
  if (m.type === 'tcp') return m.host.includes(':') ? `[${m.host}]:${m.port}` : `${m.host}:${m.port}`;
  return 'Heartbeat';
}

export const HEARTBEAT_PING_KINDS = ['success', 'start', 'fail'] as const;
export type HeartbeatPingKind = (typeof HEARTBEAT_PING_KINDS)[number];

export type HeartbeatPingDto = {
  kind: HeartbeatPingKind;
  receivedAt: string;
  durationMs: number | null;
  sourceIp: string | null;
  body: string | null;
};

export const SECURITY_GRADES = ['A', 'B', 'C', 'D', 'F'] as const;
export type SecurityGrade = (typeof SECURITY_GRADES)[number];

/** One line of the security-headers check (section M13 D): what was seen and the one-line fix. */
export type SecurityFinding = {
  check: string;
  ok: boolean;
  points: number;
  maxPoints: number;
  message: string;
  fix: string | null;
};

export type SecurityScanDto = { grade: SecurityGrade; score: number; scannedAt: string; findings: SecurityFinding[] };

export const DOMAIN_STATUSES = ['ok', 'unsupported', 'error'] as const;
export type DomainStatus = (typeof DOMAIN_STATUSES)[number];

export type DomainStatusDto = {
  domain: string;
  status: DomainStatus;
  expiresAt: string | null;
  registrar: string | null;
  checkedAt: string;
};

/** The daily site checks of an HTTP monitor: the security-headers grade and the domain's expiry. */
export type SiteChecksDto = { security: SecurityScanDto | null; domain: DomainStatusDto | null };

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
