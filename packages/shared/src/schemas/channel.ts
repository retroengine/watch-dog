import { z } from 'zod';

/** Every channel type the data model knows (section 10.8). */
export const CHANNEL_TYPES = ['email', 'telegram', 'discord', 'slack', 'webhook', 'push'] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

/** Section M7 step 1. Only these exact provider URLs are accepted, so the URL can't point anywhere else. */
export const DISCORD_WEBHOOK_PATTERN = /^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[\w-]+$/;
export const SLACK_WEBHOOK_PATTERN = /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+$/;

const Label = z.string().trim().min(1, 'Give the channel a name').max(60);

/** Telegram channels are created only by the linking flow, never from a request body. */
export const CreateChannel = z.discriminatedUnion('type', [
  z.object({ type: z.literal('email'), label: Label, address: z.email().max(254) }).strict(),
  z
    .object({
      type: z.literal('discord'),
      label: Label,
      webhookUrl: z.string().max(500).regex(DISCORD_WEBHOOK_PATTERN, 'Paste the webhook URL Discord gave you'),
    })
    .strict(),
  z
    .object({
      type: z.literal('slack'),
      label: Label,
      webhookUrl: z.string().max(500).regex(SLACK_WEBHOOK_PATTERN, 'Paste the webhook URL Slack gave you'),
    })
    .strict(),
  z.object({ type: z.literal('webhook'), label: Label, url: z.url({ protocol: /^https?$/ }).max(2048) }).strict(),
]);
export type CreateChannelInput = z.infer<typeof CreateChannel>;

export const UpdateChannel = z
  .object({ label: Label.optional(), enabled: z.boolean().optional() })
  .strict()
  .refine((v) => v.label !== undefined || v.enabled !== undefined, 'Nothing to change');
export type UpdateChannelInput = z.infer<typeof UpdateChannel>;

export const SetMonitorChannels = z.object({ channelIds: z.array(z.uuid()).max(20) }).strict();

const Base64Url = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+={0,2}$/, 'Invalid key');

/**
 * A browser's push subscription (section M13 F step 3), as PushSubscription.toJSON() gives it. Whether the
 * endpoint is on a known push service is checked by the service: the browser supplies it, so it could be
 * any URL.
 */
export const PushSubscriptionRequest = z
  .object({
    endpoint: z.url({ protocol: /^https$/ }).max(1000),
    keys: z.object({ p256dh: Base64Url(80, 100), auth: Base64Url(16, 30) }),
    label: Label.default('This device'),
  })
  .strict();
export type PushSubscriptionInput = z.infer<typeof PushSubscriptionRequest>;

/** What the settings page needs to subscribe: the public VAPID key, or null when push is off. */
export type PushConfigDto = { publicKey: string | null };

export const TelegramLinkRequest = z.object({ label: Label.default('Telegram') }).strict();

/** The body a link page POSTs (section M7 step 7): the signed token from the link. */
export const LinkToken = z.string().min(10).max(1000);
export const VerifyChannelRequest = z.object({ token: LinkToken }).strict();
export const AlertFeedbackRequest = z.object({ token: LinkToken, useful: z.boolean() }).strict();
export const AlertFeedbackQuery = z.object({ token: LinkToken }).strict();

export type ChannelHealth = 'ok' | 'broken';

export type ChannelDto = {
  id: string;
  type: ChannelType;
  label: string;
  /** Masked, safe to show: "s…@example.com", "Discord …/a91f". Never the full config. */
  display: string;
  verifiedAt: string | null;
  enabled: boolean;
  health: ChannelHealth;
  consecutiveFailures: number;
  lastError: string | null;
  createdAt: string;
};

/** Returned once, when a webhook channel is created: the signing secret is never shown again. */
export type CreatedChannelDto = ChannelDto & { secret?: string };

export type TelegramLinkDto = { url: string; code: string; expiresAt: string };

export type AlertFeedbackInfoDto = { kind: string; monitorName: string; useful: boolean | null };
