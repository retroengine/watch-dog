import { isAllowedPushEndpoint } from '@watchdog/core';
import { createGuardedAgent } from '@watchdog/probe';
import { sendNotification, WebPushError } from 'web-push';
import { fromHttpStatus, providerTimeoutMs, type Sender } from './types';

export type PushConfig = { endpoint: string; keys: { p256dh: string; auth: string } };

/** What the service worker shows: a title, a few lines, and the page to open on click. */
function payloadOf(out: Parameters<Sender<PushConfig>>[0]): string {
  const m = out.message;
  return JSON.stringify({
    title: m.title.slice(0, 200),
    body: m.lines.join('\n').slice(0, 1000),
    url: m.links[0]?.url ?? null,
  });
}

/**
 * Web push (section M13 F step 5). The web-push library makes its own request, which is the documented
 * exception to "every request goes through the probe": the endpoint must be on a known push service
 * (checked again here, not only when subscribing), and the request's DNS goes through the safe lookup.
 * Down alerts are sent with high urgency. A 404 or 410 means the browser unsubscribed: the channel is
 * disabled rather than retried.
 */
export const sendPush: Sender<PushConfig> = async (out, config, deps) => {
  if (!deps.push) return { ok: false, permanent: true, error: 'Push notifications are not set up on this server' };
  if (!isAllowedPushEndpoint(config.endpoint, deps.push.testOrigin)) {
    return { ok: false, permanent: true, error: 'The push endpoint is not on a known push service' };
  }
  const timeoutMs = providerTimeoutMs(deps);
  try {
    await sendNotification({ endpoint: config.endpoint, keys: config.keys }, payloadOf(out), {
      vapidDetails: deps.push.vapid,
      urgency: out.webhook.event === 'monitor.down' ? 'high' : 'normal',
      TTL: 24 * 3600,
      timeout: timeoutMs,
      agent: createGuardedAgent(deps.probe, timeoutMs),
    });
    return { ok: true };
  } catch (error) {
    if (error instanceof WebPushError) {
      if (error.statusCode === 404 || error.statusCode === 410) {
        return { ok: false, permanent: true, disableChannel: true, error: 'This browser is no longer subscribed' };
      }
      return fromHttpStatus(error.statusCode);
    }
    return { ok: false, permanent: false, error: 'The push service could not be reached' };
  }
};
