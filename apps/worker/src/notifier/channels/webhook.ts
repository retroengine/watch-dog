import { createHmac } from 'node:crypto';
import { postJson } from '@watchdog/probe';
import { fromResponse, providerTimeoutMs, type Sender } from './types';

export type WebhookConfig = { url: string; secret: string };

/** `v1=` + hex HMAC-SHA256 of "<timestamp>.<raw body>" with the channel's secret (section 11.7). */
export function webhookSignature(secret: string, timestamp: number, rawBody: string): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`;
}

/**
 * A signed JSON event to the user's own URL, through the SSRF guard like any target. Receivers check the
 * signature and the timestamp, and ignore a deliveryId they have already seen (delivery is at-least-once).
 */
export const sendWebhook: Sender<WebhookConfig> = async (out, config, deps) => {
  const timestamp = Math.floor(Date.now() / 1000);
  const res = await postJson(
    config.url,
    out.webhook,
    {
      timeoutMs: providerTimeoutMs(deps),
      headers: (raw) => ({
        'x-watchdog-event': out.webhook.event,
        'x-watchdog-delivery': out.webhook.deliveryId,
        'x-watchdog-timestamp': String(timestamp),
        'x-watchdog-signature': webhookSignature(config.secret, timestamp, raw),
      }),
    },
    deps.probe,
  );
  return fromResponse(res);
};
