// Shared by the probe's integration tests. Not exported from the package.
import type { TargetPolicy } from '@watchdog/core';
import { MAX_BODY_BYTES, probeHttp } from './http-probe';
import type { ProbeDeps, ProbeRequest, ProbeResult, Resolver } from './types';

/** A resolver that answers from a table and counts calls. Unknown names fail like real DNS. */
export function tableResolver(table: Record<string, string[] | (() => string[])>) {
  const calls: string[] = [];
  const answer = (name: string, family: 4 | 6) => {
    const host = name.replace(/\.+$/, ''); // like real DNS, `evil.test.` is `evil.test`
    calls.push(host);
    const entry = table[host];
    const all = typeof entry === 'function' ? entry() : entry;
    if (!all) return Promise.reject(Object.assign(new Error(`queryA ENOTFOUND ${host}`), { code: 'ENOTFOUND' }));
    return Promise.resolve(all.filter((a) => (family === 6 ? a.includes(':') : !a.includes(':'))));
  };
  const resolver: Resolver = { resolve4: (h) => answer(h, 4), resolve6: (h) => answer(h, 6) };
  return { resolver, calls };
}

export function testDeps(policy: Partial<TargetPolicy>, extra: Partial<ProbeDeps> = {}): ProbeDeps {
  return {
    resolver: tableResolver({}).resolver,
    policy: { allowPrivateTargets: false, allowAnyPort: false, blockedHosts: new Set(), ...policy },
    userAgent: 'WatchdogBot/test',
    maxBodyBytes: MAX_BODY_BYTES,
    ...extra,
  };
}

export function probe(deps: ProbeDeps, url: string, overrides: Partial<ProbeRequest> = {}): Promise<ProbeResult> {
  return probeHttp({ url, method: 'GET', timeoutMs: 5000, followRedirects: true, maxRedirects: 5, ...overrides }, deps);
}

export function expectOk(result: ProbeResult) {
  if (!result.ok) throw new Error(`expected success, got ${result.reason}: ${result.message}`);
  return result;
}

export function expectFailure(result: ProbeResult) {
  if (result.ok) throw new Error(`expected failure, got ${result.statusCode}`);
  return result;
}
