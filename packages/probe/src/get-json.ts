import https from 'node:https';
import { createSafeLookup } from './lookup';
import { probeHttp } from './http-probe';
import type { ProbeDeps, ProbeResult } from './types';

/**
 * GETs a JSON document through the guard, for the daily jobs (section M13: the RDAP bootstrap file and RDAP
 * servers). The same path as a check: the safe lookup, every redirect hop validated, one deadline, the body
 * capped. Parsing is the caller's job. Never throws.
 */
export function getJson(
  url: string,
  options: { timeoutMs: number; accept?: string; maxRedirects?: number },
  deps: ProbeDeps,
): Promise<ProbeResult> {
  return probeHttp(
    {
      url,
      method: 'GET',
      headers: { accept: options.accept ?? 'application/json' },
      timeoutMs: options.timeoutMs,
      followRedirects: (options.maxRedirects ?? 3) > 0,
      maxRedirects: options.maxRedirects ?? 3,
    },
    deps,
  );
}

/**
 * An https.Agent whose connections resolve through the safe lookup, for a library that makes its own
 * requests (web push, section M13 F). The push-service allowlist is the main guard; this adds the probe's
 * address check underneath it. One agent per request: no connection is reused.
 */
export function createGuardedAgent(deps: ProbeDeps, timeoutMs: number): https.Agent {
  return new https.Agent({
    keepAlive: false,
    lookup: createSafeLookup(deps.resolver, deps.policy, { start: performance.now() }),
    ca: deps.extraCa, // tests only; undefined in production
    rejectUnauthorized: true, // never turn this off
    timeout: timeoutMs,
  });
}
