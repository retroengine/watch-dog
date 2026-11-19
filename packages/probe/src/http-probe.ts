import dns from 'node:dns';
import { parseTarget, type TargetPolicy } from '@watchdog/core';
import { classify } from './classify';
import { ProbeError } from './errors';
import { sendOnce, type OnceResult } from './http-request';
import { completeTimings, timingsFrom } from './timings';
import type { Hop, HttpMethod, ProbeDeps, ProbeRequest, ProbeResult } from './types';

export const MAX_BODY_BYTES = 1024 * 1024;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const CREDENTIAL_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization']);

export function createProbeDeps(options: { policy: TargetPolicy; userAgent: string; extraCa?: string }): ProbeDeps {
  return {
    resolver: new dns.promises.Resolver({ timeout: 3000, tries: 2 }),
    policy: options.policy,
    userAgent: options.userAgent,
    maxBodyBytes: MAX_BODY_BYTES,
    extraCa: options.extraCa,
  };
}

/**
 * Probes a user-supplied URL. Never throws: every outcome is a ProbeResult (section 13.1).
 * Redirects are followed by hand inside one deadline, and every hop is validated again (section M1 step 7).
 */
export async function probeHttp(request: ProbeRequest, deps: ProbeDeps): Promise<ProbeResult> {
  const probeStart = performance.now();
  const deadline = probeStart + request.timeoutMs;
  const hops: Hop[] = [];
  try {
    const seen = new Set<string>();
    let url = parseTarget(request.url, deps.policy);
    let method: HttpMethod = request.method;
    let body = request.body;
    let headers = request.headers ?? {};

    for (;;) {
      seen.add(url.href);
      const once = await sendOnce({ url, method, headers, body, deadline, totalTimeoutMs: request.timeoutMs }, deps);
      const location = headerValue(once.headers.location);
      if (!request.followRedirects || !REDIRECT_STATUSES.has(once.statusCode) || !location) {
        return success(url, once, hops, probeStart);
      }
      if (hops.length >= request.maxRedirects) {
        throw new ProbeError('too_many_redirects', `More than ${request.maxRedirects} redirects`, once.marks);
      }
      hops.push({
        url: url.href,
        statusCode: once.statusCode,
        location,
        totalMs: (once.marks.end ?? 0) - once.marks.start,
      });

      const next = parseTarget(resolveLocation(location, url), deps.policy); // full validation on every hop
      if (seen.has(next.href)) throw new ProbeError('redirect_loop', `Redirect loop at ${next.href}`, once.marks);
      if (next.origin !== url.origin) headers = withoutCredentials(headers);
      if (once.statusCode === 303 || ((once.statusCode === 301 || once.statusCode === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
      url = next;
    }
  } catch (error) {
    const failure = classify(error);
    return {
      ok: false,
      reason: failure.reason,
      message: failure.message,
      code: failure.code ?? null,
      timings: failure.marks ? timingsFrom(failure.marks, probeStart) : { totalMs: performance.now() - probeStart },
      redirects: hops,
    };
  }
}

function success(url: URL, once: OnceResult, hops: Hop[], probeStart: number): ProbeResult {
  return {
    ok: true,
    statusCode: once.statusCode,
    httpVersion: once.httpVersion,
    headers: once.headers,
    finalUrl: url.href,
    remoteAddress: once.marks.remoteAddress ?? null,
    timings: completeTimings(once.marks, probeStart),
    tls: once.marks.tlsInfo ?? null,
    body: once.body,
    redirects: hops,
  };
}

function resolveLocation(location: string, base: URL): string {
  try {
    return new URL(location, base).href;
  } catch {
    throw new ProbeError('protocol', 'The server sent an invalid redirect location');
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Drops Authorization and Cookie when a redirect changes origin, so users' API keys never leak. */
export function withoutCredentials(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !CREDENTIAL_HEADERS.has(name.toLowerCase())));
}
