import { toTelegramText } from '@watchdog/core';
import { postJson } from '@watchdog/probe';
import { retryAfterMs } from '../retry';
import { fromHttpStatus, fromProbeFailure, providerTimeoutMs, type Sender } from './types';

export type TelegramConfig = { chatId: string };

/** Telegram's 429 says how long to wait in `parameters.retry_after`, in seconds. */
function telegramRetryAfter(bytes: Buffer): number | undefined {
  try {
    const body = JSON.parse(bytes.toString('utf8')) as { parameters?: { retry_after?: unknown } };
    const seconds = body.parameters?.retry_after;
    return typeof seconds === 'number' ? retryAfterMs(String(seconds)) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Plain text without parse_mode, so markup in monitor names does nothing. A 403 ("bot was blocked by the
 * user") is final. The bot token is part of the URL, so neither the URL nor the response is ever logged.
 */
export const sendTelegram: Sender<TelegramConfig> = async (out, config, deps) => {
  if (!deps.telegram) return { ok: false, permanent: false, error: 'Telegram is not set up on this server' };
  const res = await postJson(
    `${deps.telegram.apiBase}/bot${deps.telegram.token}/sendMessage`,
    { chat_id: config.chatId, text: toTelegramText(out.message), disable_web_page_preview: true },
    { timeoutMs: providerTimeoutMs(deps) },
    deps.probe,
  );
  if (!res.ok) return fromProbeFailure(res);
  return fromHttpStatus(res.statusCode, telegramRetryAfter(res.body.bytes) ?? retryAfterMs(res.headers['retry-after']));
};
