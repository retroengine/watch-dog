import type { ChannelConfig } from '@watchdog/core';
import { sendDiscord } from './discord';
import { sendEmail } from './email';
import { sendSlack } from './slack';
import { sendPush } from './push';
import { sendTelegram } from './telegram';
import type { Outgoing, SenderDeps, SendResult } from './types';
import { sendWebhook } from './webhook';

export * from './types';
export { webhookSignature } from './webhook';

/** Sends one message through one channel. Never throws: a bug in an adapter is a retryable failure. */
export async function sendTo(config: ChannelConfig, out: Outgoing, deps: SenderDeps): Promise<SendResult> {
  try {
    switch (config.type) {
      case 'email':
        return await sendEmail(out, config, deps);
      case 'telegram':
        return await sendTelegram(out, config, deps);
      case 'discord':
        return await sendDiscord(out, config, deps);
      case 'slack':
        return await sendSlack(out, config, deps);
      case 'webhook':
        return await sendWebhook(out, config, deps);
      case 'push':
        return await sendPush(out, config, deps);
    }
  } catch {
    return { ok: false, permanent: false, error: 'Sending failed unexpectedly' };
  }
}
