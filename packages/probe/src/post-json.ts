import { probeHttp } from './http-probe';
import type { ProbeDeps, ProbeResult } from './types';

export type PostJsonOptions = {
  timeoutMs: number;
  /** Extra headers, or a function of the exact body sent (webhook signatures sign the raw bytes). */
  headers?: Record<string, string> | ((rawBody: string) => Record<string, string>);
};

/**
 * POSTs JSON for the notifier (section M7 step 4): provider APIs and users' own webhooks. Every request
 * takes the same path as a check (the safe lookup that refuses any non-public address, a connection to
 * exactly the checked address, a deadline), so one guard protects all of them. Redirects are never
 * followed: a webhook that answers 3xx is a failure, not a way to reach somewhere else. Never throws.
 */
export function postJson(url: string, body: unknown, options: PostJsonOptions, deps: ProbeDeps): Promise<ProbeResult> {
  const raw = JSON.stringify(body);
  const extra = typeof options.headers === 'function' ? options.headers(raw) : (options.headers ?? {});
  return probeHttp(
    {
      url,
      method: 'POST',
      headers: { ...extra, 'content-type': 'application/json' },
      body: raw,
      timeoutMs: options.timeoutMs,
      followRedirects: false,
      maxRedirects: 0,
    },
    deps,
  );
}
