import type { AlertMessage, Mailer } from '@watchdog/core';
import type { ProbeDeps, ProbeResult } from '@watchdog/probe';
import { retryAfterMs } from '../retry';

/**
 * What every channel adapter returns (section M7 step 4). Adapters only translate a message into one
 * provider's format and its answer into a SendResult; retries and channel health live in one place.
 */
export type SendResult =
  | { ok: true }
  | {
      ok: false;
      permanent: boolean;
      retryAfterMs?: number;
      error: string;
      /** The destination is gone for good (a push subscription answered 404 or 410): disable the channel. */
      disableChannel?: boolean;
    };

/**
 * 2xx is success. 429, 408 and 5xx are worth retrying; every other 4xx means "stop" (401, 403, 404: a bad
 * token or a deleted webhook), and retrying those wastes attempts and can get the bot or IP blocked.
 */
export function fromHttpStatus(status: number, retryAfterMs?: number): SendResult {
  if (status >= 200 && status < 300) return { ok: true };
  if (status === 429) return { ok: false, permanent: false, retryAfterMs, error: 'Rate limited by provider' };
  if (status === 408 || status >= 500) return { ok: false, permanent: false, error: `Provider error ${status}` };
  return { ok: false, permanent: true, error: `Rejected with ${status}` };
}

export type SenderDeps = {
  probe: ProbeDeps;
  mailer: Mailer;
  /** Null when no bot token is configured. */
  telegram: { apiBase: string; token: string } | null;
  /** Development and tests only: Discord and Slack go to this base (the mock target) instead of the real hosts. */
  fakeProvidersUrl?: string;
  /** How long a provider gets to answer; 10 seconds unless a test needs it shorter. */
  timeoutMs?: number;
  /** Web push (section M13 F); null when no VAPID keys are configured. */
  push?: {
    vapid: { subject: string; publicKey: string; privateKey: string };
    /** Integration tests only: the mock push service's origin. Nothing in the environment sets it. */
    testOrigin?: string;
  } | null;
};

/** The structured event a webhook receives (section 11.7); other channels get the rendered message. */
export type WebhookEvent = { event: string; deliveryId: string; occurredAt: string } & Record<string, unknown>;

export type Outgoing = { message: AlertMessage; webhook: WebhookEvent };

export type Sender<C> = (out: Outgoing, config: C, deps: SenderDeps) => Promise<SendResult>;

const PROVIDER_TIMEOUT_MS = 10_000;
export const providerTimeoutMs = (deps: SenderDeps): number => deps.timeoutMs ?? PROVIDER_TIMEOUT_MS;

/** A guarded request that never got an answer. Blocked targets are final: retrying can't fix them. */
export function fromProbeFailure(res: Extract<ProbeResult, { ok: false }>): SendResult {
  return { ok: false, permanent: res.reason === 'blocked_target', error: res.message.slice(0, 300) };
}

/** A provider's answer as a SendResult, with Retry-After from the header. */
export function fromResponse(res: ProbeResult): SendResult {
  if (!res.ok) return fromProbeFailure(res);
  return fromHttpStatus(res.statusCode, retryAfterMs(res.headers['retry-after']));
}
