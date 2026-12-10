import { DISCORD_WEBHOOK_PATTERN, SLACK_WEBHOOK_PATTERN, type ChannelType } from '@watchdog/shared';
import { z } from 'zod';
import { open, seal, type KeyRing } from '../crypto';

/** What each channel type stores, encrypted whole (section M7 step 1). */
export type ChannelConfig =
  | { type: 'email'; address: string }
  | { type: 'telegram'; chatId: string }
  | { type: 'discord'; webhookUrl: string }
  | { type: 'slack'; webhookUrl: string }
  | { type: 'webhook'; url: string; secret: string }
  | { type: 'push'; endpoint: string; keys: { p256dh: string; auth: string } };

// Decrypted configs are still parsed: a row written by an older version, or by hand, must fail loudly here
// rather than send somewhere unexpected.
const StoredConfig = z.discriminatedUnion('type', [
  z.object({ type: z.literal('email'), address: z.email() }),
  z.object({ type: z.literal('telegram'), chatId: z.string().regex(/^-?\d{1,20}$/) }),
  z.object({ type: z.literal('discord'), webhookUrl: z.string().regex(DISCORD_WEBHOOK_PATTERN) }),
  z.object({ type: z.literal('slack'), webhookUrl: z.string().regex(SLACK_WEBHOOK_PATTERN) }),
  z.object({ type: z.literal('webhook'), url: z.url({ protocol: /^https?$/ }), secret: z.string().min(20) }),
  z.object({
    type: z.literal('push'),
    endpoint: z.url({ protocol: /^https$/ }),
    keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
  }),
]);

/** The authenticated-encryption context: binds the ciphertext to this channel's config field. */
export const channelConfigContext = (channelId: string) => `channel:${channelId}:config`;

export function sealChannelConfig(keys: KeyRing, channelId: string, config: ChannelConfig): string {
  return seal(keys, JSON.stringify(config), channelConfigContext(channelId));
}

/** Decrypts and validates a stored config. Throws if it can't be read or doesn't match the channel type. */
export function openChannelConfig(
  keys: KeyRing,
  channel: { id: string; type: string; config_encrypted: string },
): ChannelConfig {
  const parsed = StoredConfig.parse(JSON.parse(open(keys, channel.config_encrypted, channelConfigContext(channel.id))));
  if (parsed.type !== channel.type) throw new Error('Channel config does not match its type');
  return parsed;
}

/**
 * The masked summary the UI shows. Webhook URLs often carry a token in their path, so only the end of a
 * provider URL and only the host of a custom webhook are shown.
 */
export function displayFor(config: ChannelConfig): string {
  switch (config.type) {
    case 'email': {
      const at = config.address.lastIndexOf('@');
      return `${config.address.slice(0, 1)}…${config.address.slice(at)}`;
    }
    case 'telegram':
      return `Telegram chat …${config.chatId.slice(-4)}`;
    case 'discord':
      return `Discord …/${config.webhookUrl.slice(-4)}`;
    case 'slack':
      return `Slack …/${config.webhookUrl.slice(-4)}`;
    case 'webhook':
      return `${new URL(config.url).host}/…`;
    case 'push':
      return `Browser push (${new URL(config.endpoint).hostname})`;
  }
}

export const isChannelType = (value: string): value is ChannelType =>
  ['email', 'telegram', 'discord', 'slack', 'webhook', 'push'].includes(value);
