import {
  HeartbeatMonitorForm,
  HttpMonitorForm,
  TcpMonitorForm,
  type CreateHeartbeatMonitorInput,
  type CreateHttpMonitorInput,
  type CreateTcpMonitorInput,
  type HeartbeatMonitorDto,
  type HeartbeatMonitorFormValues,
  type HttpMonitorDto,
  type HttpMonitorFormValues,
  type TcpMonitorDto,
  type TcpMonitorFormValues,
  type UpdateMonitorInput,
} from '@watchdog/shared';

type MonitorFormValues = HttpMonitorFormValues;

/**
 * Conversions between the API's monitor and the form's values (section M9 step 6). Pure, so the tricky
 * parts are unit-tested: assertion values typed as text, and secret headers that must never come back.
 */

/** A new monitor's values: every default comes from the shared schema, so the form and API agree. */
export function newFormValues(): MonitorFormValues {
  const base = HttpMonitorForm.parse({ name: 'x', type: 'http', url: 'https://example.com/' });
  return { ...base, name: '', url: '' };
}

/**
 * The form for an existing monitor. Secret headers arrive masked; the form keeps only their names, with
 * value null meaning "keep what is stored". The masked text is shown as a placeholder, never as a value.
 */
export function formValuesFrom(m: HttpMonitorDto): MonitorFormValues {
  return {
    name: m.name,
    type: 'http',
    url: m.url,
    intervalSeconds: m.intervalSeconds,
    timeoutMs: m.timeoutMs,
    failureThreshold: m.failureThreshold,
    recoveryThreshold: m.recoveryThreshold,
    retryDelaySeconds: m.retryDelaySeconds,
    reminderMinutes: m.reminderMinutes as MonitorFormValues['reminderMinutes'],
    slowThresholdMs: m.slowThresholdMs,
    slowAlerts: m.slowAlerts,
    apdexTMs: m.apdexTMs,
    sslWarnDays: m.sslWarnDays as MonitorFormValues['sslWarnDays'],
    config: {
      ...m.config,
      jsonAssertions: m.config.jsonAssertions.map((a) => ({ ...a, value: valueToText(a.value) })),
      headerAssertions: m.config.headerAssertions ?? [],
      jsonSchema: m.config.jsonSchema ?? null,
    },
    secretHeaders: m.secretHeaders.map((h) => ({ name: h.name, value: null })),
    channelIds: m.channelIds,
  };
}

/* ---------- JSON assertion values: typed as text, sent as JSON ---------- */

const NO_VALUE = new Set(['exists', 'not_exists']);

/** Text that JSON.parse would read as something other than this same string. */
const looksLikeJson = (s: string) => {
  try {
    return typeof JSON.parse(s) !== 'string' || s.trim().startsWith('"');
  } catch {
    return false;
  }
};

/** What the input shows for a stored value. A string that looks like JSON is quoted, so it stays a string. */
export function valueToText(v: unknown): string {
  if (v === undefined) return '';
  if (typeof v === 'string') return looksLikeJson(v) ? JSON.stringify(v) : v;
  return JSON.stringify(v);
}

/** What an input's text means: JSON if it parses (5, true, null, "5", [1]), otherwise the text itself. */
export function textToValue(text: unknown): unknown {
  if (typeof text !== 'string') return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function config(values: MonitorFormValues) {
  return {
    ...values.config,
    body: values.config.body === '' ? null : values.config.body,
    headerAssertions: values.config.headerAssertions.map((a) =>
      NO_VALUE.has(a.op) ? { name: a.name, op: a.op, value: null } : { name: a.name, op: a.op, value: a.value ?? '' },
    ),
    expectFinalUrl: values.config.expectFinalUrl === '' ? null : values.config.expectFinalUrl,
    jsonAssertions: values.config.jsonAssertions.map((a) =>
      NO_VALUE.has(a.op) ? { path: a.path, op: a.op } : { path: a.path, op: a.op, value: textToValue(a.value) },
    ),
  };
}

/* ---------- to the API ---------- */

export function toCreateInput(values: MonitorFormValues): CreateHttpMonitorInput {
  return {
    ...values,
    config: config(values),
    secretHeaders: values.secretHeaders.map((h) => ({ name: h.name, value: h.value ?? '' })),
  };
}

/** A PATCH with every field: unchanged secret headers are sent as null, so the server keeps them. */
export function toUpdateInput(values: MonitorFormValues): UpdateMonitorInput {
  const { type: _type, ...rest } = values;
  return { ...rest, config: config(values), secretHeaders: values.secretHeaders };
}

/**
 * A "Test now" request. Stored secret values never reach the browser, so a header left unchanged can't be
 * sent with the test; it is left out and named, so the panel can say so.
 */
export function toTestRun(values: MonitorFormValues): { monitor: CreateHttpMonitorInput; skippedSecrets: string[] } {
  const kept = values.secretHeaders.filter((h): h is { name: string; value: string } => h.value !== null);
  const skippedSecrets = values.secretHeaders.filter((h) => h.value === null).map((h) => h.name);
  return { monitor: { ...toCreateInput(values), secretHeaders: kept }, skippedSecrets };
}

/* ---------- expected status: one text input for a list ---------- */

export const statusListToText = (list: readonly string[]) => list.join(', ');
export const textToStatusList = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

/* ---------- TCP and heartbeat monitors (section M13) ---------- */

export function newTcpValues(): TcpMonitorFormValues {
  return { ...TcpMonitorForm.parse({ name: 'x', type: 'tcp', host: 'example.com', port: 443 }), name: '', host: '' };
}

export function tcpValuesFrom(m: TcpMonitorDto): TcpMonitorFormValues {
  return {
    type: 'tcp',
    name: m.name,
    host: m.host,
    port: m.port,
    intervalSeconds: m.intervalSeconds,
    timeoutMs: m.timeoutMs,
    failureThreshold: m.failureThreshold,
    recoveryThreshold: m.recoveryThreshold,
    retryDelaySeconds: m.retryDelaySeconds,
    reminderMinutes: m.reminderMinutes as TcpMonitorFormValues['reminderMinutes'],
    slowThresholdMs: m.slowThresholdMs,
    slowAlerts: m.slowAlerts,
    apdexTMs: m.apdexTMs,
    channelIds: m.channelIds,
  };
}

export const toCreateTcp = (values: TcpMonitorFormValues): CreateTcpMonitorInput => values;

export function toUpdateTcp(values: TcpMonitorFormValues): UpdateMonitorInput {
  const { type: _type, ...rest } = values;
  return rest;
}

export function newHeartbeatValues(timezone: string): HeartbeatMonitorFormValues {
  const base = HeartbeatMonitorForm.parse({
    name: 'x',
    type: 'heartbeat',
    schedule: { kind: 'period', periodSeconds: 86_400 },
  });
  return { ...base, name: '', schedule: { kind: 'cron', expression: '0 2 * * *', timezone } };
}

export function heartbeatValuesFrom(m: HeartbeatMonitorDto): HeartbeatMonitorFormValues {
  return {
    type: 'heartbeat',
    name: m.name,
    schedule: m.heartbeat.schedule,
    graceSeconds: m.heartbeat.graceSeconds,
    failureThreshold: m.failureThreshold,
    recoveryThreshold: m.recoveryThreshold,
    reminderMinutes: m.reminderMinutes as HeartbeatMonitorFormValues['reminderMinutes'],
    channelIds: m.channelIds,
  };
}

export const toCreateHeartbeat = (values: HeartbeatMonitorFormValues): CreateHeartbeatMonitorInput => values;

export function toUpdateHeartbeat(values: HeartbeatMonitorFormValues): UpdateMonitorInput {
  const { type: _type, ...rest } = values;
  return rest;
}
