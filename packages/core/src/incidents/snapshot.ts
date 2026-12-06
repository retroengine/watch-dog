import type { FailureReason } from '@watchdog/shared';
import { redactSecrets } from '../crypto';

export const SNAPSHOT_BODY_BYTES = 2048;

// NUL can't be stored in jsonb; binary responses would otherwise fail to save.
const clean = (s: string) => s.replaceAll('\u0000', '');

/**
 * The first `maxBytes` of a body as text, redacted BEFORE it is cut, so a secret crossing the cut is still
 * masked: decode a little more, redact, then trim back.
 */
export function redactedPreview(bytes: Uint8Array, secrets: readonly string[], maxBytes = SNAPSHOT_BODY_BYTES): string {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, maxBytes + 4096));
  const redacted = secrets.length > 0 ? redactSecrets(text, secrets) : text;
  const cut = Buffer.from(redacted, 'utf8').subarray(0, maxBytes);
  return clean(new TextDecoder('utf-8', { fatal: false }).decode(cut));
}

/** What the probe saw, in core's own terms (core never imports the probe). */
export type SnapshotSource = {
  reason: FailureReason;
  message: string;
  statusCode: number | null;
  headers: Record<string, string | string[] | undefined> | null;
  body: Uint8Array | null;
  bodyTruncated: boolean;
  remoteAddress: string | null;
  finalUrl: string | null;
  timings: Record<string, number | null | undefined>;
  tls: { protocol: string | null; validTo: string; issuer: string } | null;
};

export type IncidentSnapshot = {
  reason: FailureReason;
  message: string;
  statusCode: number | null;
  headers: Record<string, string>;
  bodyPreview: string | null;
  truncated: boolean;
  resolvedIp: string | null;
  finalUrl: string | null;
  timings: Record<string, number>;
  tls: { protocol: string | null; validTo: string; issuer: string } | null;
};

const DROPPED_HEADERS = new Set(['set-cookie', 'set-cookie2']);

/**
 * The failing response, kept with the incident (section M6 step 3): status, headers without cookies, the
 * first 2 KB of the body, resolved IP, timings and TLS. A target may echo request headers back, so every
 * value is redacted with the monitor's secret header values before it is stored.
 */
export function buildSnapshot(src: SnapshotSource, secrets: readonly string[]): IncidentSnapshot {
  const r = (s: string) => clean(secrets.length > 0 ? redactSecrets(s, secrets) : s);
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(src.headers ?? {})) {
    if (value === undefined || DROPPED_HEADERS.has(name.toLowerCase())) continue;
    headers[name] = r(Array.isArray(value) ? value.join(', ') : value).slice(0, 1000);
  }
  const timings: Record<string, number> = {};
  for (const [name, value] of Object.entries(src.timings)) {
    if (typeof value === 'number') timings[name] = Math.round(value);
  }
  return {
    reason: src.reason,
    message: r(src.message).slice(0, 500),
    statusCode: src.statusCode,
    headers,
    bodyPreview: src.body === null ? null : redactedPreview(src.body, secrets),
    truncated: src.body === null ? false : src.bodyTruncated || src.body.length > SNAPSHOT_BODY_BYTES,
    resolvedIp: src.remoteAddress,
    finalUrl: src.finalUrl === null ? null : r(src.finalUrl),
    timings,
    tls: src.tls ? { protocol: src.tls.protocol, validTo: src.tls.validTo, issuer: src.tls.issuer } : null,
  };
}
