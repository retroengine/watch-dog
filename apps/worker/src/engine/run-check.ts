import {
  buildSnapshot,
  evaluateHttp,
  tcpPortOf,
  openHeaders,
  parseStoredSecrets,
  redactSecrets,
  storedConfig,
  type IncidentSnapshot,
  type Verdict,
} from '@watchdog/core';
import { probeHttp, probeTcp, type ProbeRequest, type ProbeResult } from '@watchdog/probe';
import { FAILURE_REASON_TEXT, type HttpConfig } from '@watchdog/shared';
import { blockedHopMessage, busyHopMessage } from './blocked-hosts';
import { NO_FACTS, type CheckFacts, type CheckOutcome, type ClaimedMonitor, type EngineDeps } from './types';

/** An HTTP probe result as the facts a check row records. */
export function factsOf(result: ProbeResult): CheckFacts {
  return {
    statusCode: result.ok ? result.statusCode : null,
    timings: result.timings,
    wireBytes: result.ok ? result.body.wireBytes : null,
    redirectCount: result.redirects.length,
    remoteAddress: result.ok ? result.remoteAddress : null,
    tls: result.ok ? result.tls : null,
  };
}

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

/** How many intervals a monitor may go without a result while its redirect host has no budget. */
export const REDIRECT_DEFER_INTERVALS = 2;

/**
 * After a redirect hop was refused for lack of budget (section M11, ADR 0014): when to try again, or null
 * to record the refusal now. Retries wait at least half an interval, so a deferred monitor never spins
 * (re-sending its first request every couple of seconds). Once the monitor has gone two intervals without
 * a result (`updated_at` moves with every recorded check, edit or resume, but not with a deferral) the
 * refusal is recorded as `redirect_not_followed`, which never counts toward going down: the monitor shows
 * why it wasn't fully checked instead of going silent, and other accounts' traffic can't page its owner.
 * Pure.
 */
export function redirectRetryDelay(
  m: Pick<ClaimedMonitor, 'interval_seconds' | 'updated_at'>,
  retryAfterMs: number,
  now: number,
  random: () => number,
): number | null {
  const intervalMs = m.interval_seconds * 1000;
  if (now - new Date(m.updated_at).getTime() >= REDIRECT_DEFER_INTERVALS * intervalMs) return null;
  return Math.max(retryAfterMs, intervalMs / 2) * (1 + 0.25 * random());
}

/**
 * Runs one HTTP check (section M5 step 4). Secret values are decrypted only here, for this request.
 * The probe runs inside a host slot taken without waiting: if the host is busy, the check returns
 * `hostBusy` and the caller gives the claim back, so no global slot is held while queuing for a host.
 * HEAD answered with 405 or 501 is retried once as GET, in the same slot, if the host rate allows.
 */
export async function runHttpCheck(
  deps: EngineDeps,
  m: ClaimedMonitor,
): Promise<CheckOutcome | { hostBusy: true } | { redirectDeferMs: number }> {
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
    return {
      startedAt,
      facts: factsOf(result),
      verdict,
      learnedHeadFallback: false,
      snapshot: snapshotOf(result, verdict, []),
    };
  }

  const method = config.method === 'HEAD' && usesHeadFallback(m) ? 'GET' : config.method;
  let redirectRetryAfterMs: number | null = null;
  const request: ProbeRequest = {
    url: m.url ?? '',
    method,
    headers: { ...Object.fromEntries(config.headers.map((h) => [h.name, h.value])), ...secrets },
    body: config.body ?? undefined,
    timeoutMs: m.timeout_ms,
    followRedirects: config.followRedirects,
    maxRedirects: config.maxRedirects,
    // A redirect to another host is a request to that host, so it spends a budget for that host too.
    // Without this, many monitors on different sites could all redirect to one victim, each charged only
    // to its own host. Blocked hosts are refused here as well (section M11, abuse protection).
    beforeNewHost: (hopHost) => {
      if (deps.blockedHosts?.isBlocked(hopHost)) {
        return { ok: false, reason: 'blocked_target', message: blockedHopMessage(hopHost) };
      }
      const take = deps.redirectRate.tryTake(m.user_id, hopHost);
      if (take.ok) return take;
      redirectRetryAfterMs = Math.max(redirectRetryAfterMs ?? 0, take.retryAfterMs);
      return { ok: false, reason: 'redirect_not_followed', message: busyHopMessage(hopHost) };
    },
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
  if (redirectRetryAfterMs !== null) {
    // Not the target's fault: give the claim back, without a result, until that host has budget again,
    // unless the monitor has waited too long already; then the refusal below is recorded as the result.
    const delay = redirectRetryDelay(m, redirectRetryAfterMs, Date.now(), deps.random ?? Math.random);
    if (delay !== null) return { redirectDeferMs: delay };
  }
  const values = Object.values(secrets);
  const verdict = safeVerdict(result, config, m.slow_threshold_ms, values);
  return {
    startedAt,
    facts: factsOf(result),
    verdict,
    learnedHeadFallback,
    snapshot: snapshotOf(result, verdict, values),
  };
}

/**
 * Runs one TCP port check (section M13 B): can a connection be opened, and how long did it take? It takes
 * a host slot like an HTTP check, so two checks never hit one host at once. Slow is judged on connect time.
 */
export async function runTcpCheck(deps: EngineDeps, m: ClaimedMonitor): Promise<CheckOutcome | { hostBusy: true }> {
  const startedAt = new Date();
  const port = tcpPortOf(m);
  const probed = deps.hostLimiter.tryRun(m.target_host ?? '', () =>
    probeTcp(m.target_host ?? '', port, m.timeout_ms, deps.probe),
  );
  if (!probed) return { hostBusy: true };
  const r = await probed;
  const facts: CheckFacts = { ...NO_FACTS, timings: r.timings, remoteAddress: r.ok ? r.remoteAddress : null };
  const verdict: Verdict = r.ok
    ? {
        ok: true,
        slow: m.slow_threshold_ms !== null && r.timings.totalMs > m.slow_threshold_ms,
        assertions: [{ name: 'connect', ok: true, message: `Port ${port} accepted a connection` }],
      }
    : { ok: false, reason: r.reason, message: r.message, assertions: [] };
  return { startedAt, facts, verdict, learnedHeadFallback: false, snapshot: null };
}

/**
 * A heartbeat monitor the engine claimed: its deadline passed without a ping (section M13 A step 3). No
 * network call; a ping that arrives meanwhile clears the claim, and this verdict is then discarded as stale.
 */
export function heartbeatMissed(): CheckOutcome {
  return {
    startedAt: new Date(),
    facts: NO_FACTS,
    verdict: { ok: false, reason: 'heartbeat_missed', message: FAILURE_REASON_TEXT.heartbeat_missed, assertions: [] },
    learnedHeadFallback: false,
    snapshot: null,
  };
}
