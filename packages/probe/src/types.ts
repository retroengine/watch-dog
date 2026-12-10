import type { IncomingHttpHeaders } from 'node:http';
import type { FailureReason } from '@watchdog/shared';
import type { TargetPolicy } from '@watchdog/core';

/** performance.now() readings taken during one request (section 8.2). */
export type Marks = {
  start: number;
  dnsStart?: number;
  dnsEnd?: number;
  connect?: number;
  tls?: number;
  sent?: number;
  headers?: number;
  end?: number;
  remoteAddress?: string;
  tlsInfo?: TlsInfo;
};

/** Phase durations in milliseconds. `tlsMs` is null for plain HTTP. */
export type Timings = {
  dnsMs: number;
  connectMs: number;
  tlsMs: number | null;
  serverMs: number;
  ttfbMs: number;
  downloadMs: number;
  totalMs: number;
};

export type TlsInfo = {
  protocol: string | null;
  validFrom: string;
  validTo: string;
  issuer: string;
  subjectAltName: string;
  fingerprint256: string;
};

export type BodySample = {
  /** At most maxBodyBytes, after decompression. */
  bytes: Buffer;
  truncated: boolean;
  /** Bytes received on the wire (compressed size when Content-Encoding is set). */
  wireBytes: number;
};

export type Hop = { url: string; statusCode: number; location: string; totalMs: number };

export const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export type ProbeRequest = {
  url: string;
  method: HttpMethod;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  followRedirects: boolean;
  maxRedirects: number;
  /**
   * Called before a redirect is followed to a host this probe hasn't contacted yet, after the new URL has
   * passed the target rules (its addresses are still checked when connecting). `host` is in the form
   * monitors store (`hostOf`: lower case, no brackets, no trailing dot). A refusal stops the probe before
   * that request is sent, as a failure with the given reason and message. The engine uses it to charge
   * each host's rate budget and to refuse blocked hosts (section M11, abuse protection). It can only
   * refuse: the hop's addresses are checked as strictly whatever it answers.
   */
  beforeNewHost?: (host: string) => HopDecision;
};

/** Whether the probe may follow a redirect to a new host. */
export type HopDecision =
  { ok: true } | { ok: false; reason: 'blocked_target' | 'redirect_not_followed'; message: string };

export type ProbeSuccess = {
  ok: true;
  statusCode: number;
  httpVersion: string;
  headers: IncomingHttpHeaders;
  finalUrl: string;
  remoteAddress: string | null;
  timings: Timings;
  tls: TlsInfo | null;
  body: BodySample;
  redirects: Hop[];
};

export type ProbeFailure = {
  ok: false;
  reason: FailureReason;
  message: string;
  /** The underlying Node error code, e.g. CERT_HAS_EXPIRED. */
  code: string | null;
  timings: Partial<Timings>;
  redirects: Hop[];
};

export type ProbeResult = ProbeSuccess | ProbeFailure;

export type Resolver = {
  resolve4(host: string): Promise<string[]>;
  resolve6(host: string): Promise<string[]>;
};

export type ProbeDeps = {
  resolver: Resolver;
  policy: TargetPolicy;
  userAgent: string;
  maxBodyBytes: number;
  /** Tests only: an extra trusted CA. Undefined in production. */
  extraCa?: string;
};
