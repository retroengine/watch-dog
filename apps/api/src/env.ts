import { DEV_ONLY_SIGNING_SECRET, smtpUrlProblem } from '@watchdog/core';
import { z } from 'zod';

const optional = z.preprocess((v) => (v === '' ? undefined : v), z.string().optional());

/** The placeholder in .env.example, so local setup is one `cp`. Refused in production. */
export const DEV_ONLY_AUTH_SECRET = 'dev-only-insecure-secret-not-for-production';

// Validated at startup; the API refuses to start if anything is wrong (section 12.6).
const EnvSchema = z
  .object({
    // No default: a missing NODE_ENV must never quietly mean "development" (the guards fail closed).
    NODE_ENV: z.enum(['development', 'test', 'production']),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    APP_URL: z.url(),
    DATABASE_URL: z.url(),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    BETTER_AUTH_SECRET: z.string().min(32, 'Generate one with: openssl rand -base64 32'),
    BETTER_AUTH_URL: z.url(),
    GOOGLE_CLIENT_ID: optional,
    GOOGLE_CLIENT_SECRET: optional,
    GITHUB_CLIENT_ID: optional,
    GITHUB_CLIENT_SECRET: optional,
    ENCRYPTION_KEYS: z.string().min(1),
    ENCRYPTION_KEY_CURRENT: z.string().min(1),
    // Development and tests only: lets monitors target private addresses and any port (the mock target).
    ALLOW_PRIVATE_TARGETS: z.stringbool().default(false),
    // Extra hosts monitors may never target, e.g. the apex or marketing domain. Comma-separated.
    BLOCKED_TARGET_HOSTS: z
      .string()
      .default('')
      .transform((s) =>
        s
          .split(',')
          .map((h) => h.trim())
          .filter(Boolean),
      ),
    SMTP_URL: z.url(),
    EMAIL_FROM_ACCOUNT: z.string().min(3),
    // HMAC key for links in alerts (channel verification, feedback), section M7 step 7.
    SIGNING_SECRET: z.string().min(32, 'Generate one with: openssl rand -base64 32'),
    // The bot's @username without the @, for t.me links. Empty: Telegram channels are unavailable.
    TELEGRAM_BOT_USERNAME: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z
        .string()
        .regex(/^[A-Za-z0-9_]{5,32}$/)
        .optional(),
    ),
    // Where contact-form messages are emailed (section M10 step 2). Empty: they are only stored.
    CONTACT_INBOX: z.preprocess((v) => (v === '' ? undefined : v), z.email().optional()),
    // Web push (section M13 F): the public half of the VAPID key pair, which browsers subscribe with. The
    // worker holds the private half. Empty: "Enable notifications on this device" is unavailable.
    VAPID_PUBLIC_KEY: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z
        .string()
        .regex(/^[A-Za-z0-9_-]{80,100}$/, 'Generate a pair with: npx web-push generate-vapid-keys')
        .optional(),
    ),
    // Prometheus metrics on an internal port (section M11 step 2); 0 turns them off. Compose sets
    // METRICS_HOST=0.0.0.0 so Prometheus can reach it on the internal network; the port is never published.
    API_METRICS_PORT: z.coerce.number().int().min(0).max(65535).default(9464),
    METRICS_HOST: z.string().min(1).default('127.0.0.1'),
    // Set by the Docker images (section M12). Never set it yourself.
    WATCHDOG_IMAGE: z.stringbool().default(false),
  })
  .superRefine((e, ctx) => {
    // development and test relax the SSRF and key guards, so a deployed image refuses them even if
    // .env.production says otherwise.
    if (e.WATCHDOG_IMAGE && e.NODE_ENV !== 'production') {
      ctx.addIssue({ code: 'custom', path: ['NODE_ENV'], message: 'Must be production in a Docker image' });
    }
    if (e.NODE_ENV !== 'production') return;
    const smtp = smtpUrlProblem(e.SMTP_URL);
    if (smtp) ctx.addIssue({ code: 'custom', path: ['SMTP_URL'], message: smtp });
    if (e.SIGNING_SECRET === DEV_ONLY_SIGNING_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['SIGNING_SECRET'],
        message: 'The development placeholder is not allowed in production. Generate one with: openssl rand -base64 32',
      });
    }
    if (e.BETTER_AUTH_SECRET === DEV_ONLY_AUTH_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['BETTER_AUTH_SECRET'],
        message: 'The development placeholder is not allowed in production. Generate one with: openssl rand -base64 32',
      });
    }
    // URL.parse, not new URL: a malformed value already has an issue from z.url(), and the TypeError
    // from new URL would carry the value itself into the startup crash.
    // Session cookies are Secure only when the auth URL is https; email links are built from it.
    for (const key of ['APP_URL', 'BETTER_AUTH_URL'] as const) {
      if (URL.parse(e[key])?.protocol !== 'https:') {
        ctx.addIssue({ code: 'custom', path: [key], message: 'Must be https:// in production' });
      }
    }
    if (e.ALLOW_PRIVATE_TARGETS) {
      ctx.addIssue({ code: 'custom', path: ['ALLOW_PRIVATE_TARGETS'], message: 'Must never be true in production' });
    }
    if (URL.parse(e.APP_URL)?.origin !== URL.parse(e.BETTER_AUTH_URL)?.origin) {
      ctx.addIssue({ code: 'custom', path: ['BETTER_AUTH_URL'], message: 'Must have the same origin as APP_URL' });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: Record<string, string | undefined>): Env {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment: ${problems}`);
  }
  return result.data;
}
