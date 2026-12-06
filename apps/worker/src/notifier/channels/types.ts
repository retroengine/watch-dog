/**
 * What every channel adapter returns (section M7 step 4). Adapters only translate a message into one
 * provider's format and its answer into a SendResult; retries and channel health live in one place.
 */
export type SendResult = { ok: true } | { ok: false; permanent: boolean; retryAfterMs?: number; error: string };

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
