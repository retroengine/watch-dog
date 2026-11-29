import { evaluateHttp, openHeaders, parseStoredSecrets, storedConfig } from '@watchdog/core';
import { probeHttp, type ProbeRequest, type ProbeResult } from '@watchdog/probe';
import type { CheckOutcome, ClaimedMonitor, EngineDeps } from './types';

/** Whether this monitor learned that its server refuses HEAD (stored beside the user's config). */
export function usesHeadFallback(m: Pick<ClaimedMonitor, 'config'>): boolean {
  return (
    typeof m.config === 'object' && m.config !== null && (m.config as { headFallback?: unknown }).headFallback === true
  );
}

/**
 * Runs one HTTP check (section M5 step 4). Secret values are decrypted only here, for this request.
 * The probe goes through the host limiter; HEAD answered with 405 or 501 is retried once as GET.
 */
export async function runHttpCheck(deps: EngineDeps, m: ClaimedMonitor): Promise<CheckOutcome> {
  const startedAt = new Date();
  const config = storedConfig(m.config);
  const verdictFor = (result: ProbeResult) => evaluateHttp(result, config, { slowThresholdMs: m.slow_threshold_ms });

  let secrets: Record<string, string>;
  try {
    secrets = openHeaders(deps.keys, `monitor:${m.id}`, parseStoredSecrets(m.secrets_encrypted));
  } catch {
    // Our fault, not the target's: record it so the user sees it, and never log the stored values.
    deps.logger.error({ monitorId: m.id }, 'secret headers could not be decrypted');
    const result: ProbeResult = {
      ok: false,
      reason: 'unknown',
      message: 'A stored secret header could not be read; please re-enter it.',
      code: null,
      timings: {},
      redirects: [],
    };
    return { startedAt, result, verdict: verdictFor(result), learnedHeadFallback: false };
  }

  const method = config.method === 'HEAD' && usesHeadFallback(m) ? 'GET' : config.method;
  const request: ProbeRequest = {
    url: m.url ?? '',
    method,
    headers: { ...Object.fromEntries(config.headers.map((h) => [h.name, h.value])), ...secrets },
    body: config.body ?? undefined,
    timeoutMs: m.timeout_ms,
    followRedirects: config.followRedirects,
    maxRedirects: config.maxRedirects,
  };
  const host = m.target_host ?? '';
  let result = await deps.hostLimiter.run(host, () => probeHttp(request, deps.probe));
  let learnedHeadFallback = false;
  if (result.ok && request.method === 'HEAD' && (result.statusCode === 405 || result.statusCode === 501)) {
    result = await deps.hostLimiter.run(host, () => probeHttp({ ...request, method: 'GET' }, deps.probe));
    learnedHeadFallback = true;
  }
  return { startedAt, result, verdict: verdictFor(result), learnedHeadFallback };
}
