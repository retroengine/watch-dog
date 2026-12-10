import dns from 'node:dns';
import { assertPolicyAllowedIn, hostOf, parseTarget, type TargetPolicy } from '@watchdog/core';
import { classify } from './classify';
import { ProbeError } from './errors';
import { sendOnce, type OnceResult } from './http-request';
import { completeTimings, timingsFrom } from './timings';
import type { Hop, HttpMethod, ProbeDeps, ProbeRequest, ProbeResult } from './types';

export const MAX_BODY_BYTES = 1024 * 1024;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
// Harmless headers kept when a redirect changes origin. Everything else the user set (Authorization,
// Cookie, and custom secrets like X-Api-Key, which can have any name) is dropped so it never leaks.
const CROSS_ORIGIN_SAFE_HEADERS = new Set(['accept', 'accept-language']);

export function createProbeDeps(options: {
  policy: TargetPolicy;
  userAgent: string;
  /** process.env.NODE_ENV; relaxed policies and extra CAs are refused in production. */
  nodeEnv: string | undefined;
  extraCa?: string;
}): ProbeDeps {
  assertPolicyAllowedIn(options.nodeEnv, options.policy, { extraCa: options.extraCa !== undefined });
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
    const hosts = new Set([hostOf(url)]); // keyed like target_host, so `a.test.` is the same host as `a.test`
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
      const nextHost = hostOf(next);
      if (!hosts.has(nextHost)) {
        const decision = request.beforeNewHost?.(nextHost) ?? { ok: true };
        if (!decision.ok) throw new ProbeError(decision.reason, decision.message, once.marks);
        hosts.add(nextHost);
      }
      if (next.origin !== url.origin) headers = headersForNewOrigin(headers);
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

/** The user headers that may follow a redirect to another origin: only harmless ones. */
export function headersForNewOrigin(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => CROSS_ORIGIN_SAFE_HEADERS.has(name.toLowerCase())),
  );
}
