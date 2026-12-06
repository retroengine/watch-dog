import {
  buildSnapshot,
  evaluateHttp,
  openHeaders,
  parseStoredSecrets,
  redactSecrets,
  storedConfig,
  type IncidentSnapshot,
  type Verdict,
} from '@watchdog/core';
import { probeHttp, type ProbeRequest, type ProbeResult } from '@watchdog/probe';
import type { HttpConfig } from '@watchdog/shared';
import type { CheckOutcome, ClaimedMonitor, EngineDeps } from './types';

/** Whether this monitor learned that its server refuses HEAD (stored beside the user's config). */
export function usesHeadFallback(m: Pick<ClaimedMonitor, 'config'>): boolean {
  return (
    typeof m.config === 'object' && m.config !== null && (m.config as { headFallback?: unknown }).headFallback === true
  );
}

/**
 * The verdict, safely: rules never throw out of the engine (a pathological body becomes a failed check),
 * and any secret value a target echoed into a failure message is masked before it is stored or alerted.
 */
function safeVerdict(
  result: ProbeResult,
  config: HttpConfig,
  slowThresholdMs: number | null,
  secrets: string[],
): Verdict {
  let verdict: Verdict;
  try {
    verdict = evaluateHttp(result, config, { slowThresholdMs });
  } catch {
    verdict = { ok: false, reason: 'unknown', message: 'The response could not be evaluated.', assertions: [] };
  }
  if (secrets.length === 0) return verdict;
  const assertions = verdict.assertions.map((a) => ({ ...a, message: redactSecrets(a.message, secrets) }));
  return verdict.ok
    ? { ...verdict, assertions }
    : { ...verdict, message: redactSecrets(verdict.message, secrets), assertions };
}

/**
 * For a failed check, the response details an incident would keep. Built here because only here are the
 * secret header values in memory, so anything the target echoed back is masked before it is stored.
 */
function snapshotOf(result: ProbeResult, verdict: Verdict, secrets: string[]): IncidentSnapshot | null {
  if (verdict.ok) return null;
  return buildSnapshot(
    {
      reason: verdict.reason,
      message: verdict.message,
      statusCode: result.ok ? result.statusCode : null,
      headers: result.ok ? result.headers : null,
      body: result.ok ? result.body.bytes : null,
      bodyTruncated: result.ok ? result.body.truncated : false,
      remoteAddress: result.ok ? result.remoteAddress : null,
      finalUrl: result.ok ? result.finalUrl : null,
      timings: result.timings,
      tls: result.ok ? result.tls : null,
    },
    secrets,
  );
}

/**
 * Runs one HTTP check (section M5 step 4). Secret values are decrypted only here, for this request.
 * The probe runs inside a host slot taken without waiting: if the host is busy, the check returns
 * `hostBusy` and the caller gives the claim back, so no global slot is held while queuing for a host.
 * HEAD answered with 405 or 501 is retried once as GET, in the same slot, if the host rate allows.
 */
export async function runHttpCheck(deps: EngineDeps, m: ClaimedMonitor): Promise<CheckOutcome | { hostBusy: true }> {
  const startedAt = new Date();
  const config = storedConfig(m.config);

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
    const verdict = safeVerdict(result, config, null, []);
    return { startedAt, result, verdict, learnedHeadFallback: false, snapshot: snapshotOf(result, verdict, []) };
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
  let learnedHeadFallback = false;
  const probed = deps.hostLimiter.tryRun(host, async () => {
    const first = await probeHttp(request, deps.probe);
    const refusedHead = first.ok && request.method === 'HEAD' && (first.statusCode === 405 || first.statusCode === 501);
    // The retry is a second request to the host, so it needs its own token.
    if (refusedHead && deps.hostRate.tryTake(host).ok) {
      learnedHeadFallback = true;
      return probeHttp({ ...request, method: 'GET' }, deps.probe);
    }
    return first;
  });
  if (!probed) return { hostBusy: true };
  const result = await probed;
  const values = Object.values(secrets);
  const verdict = safeVerdict(result, config, m.slow_threshold_ms, values);
  return { startedAt, result, verdict, learnedHeadFallback, snapshot: snapshotOf(result, verdict, values) };
}
