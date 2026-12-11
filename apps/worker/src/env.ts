import { DEV_ONLY_SIGNING_SECRET, smtpUrlProblem } from '@watchdog/core';
import { z } from 'zod';

export const WORKER_ROLES = ['engine', 'notifier', 'jobs'] as const;
export type WorkerRole = (typeof WORKER_ROLES)[number];

// Validated at startup; the worker refuses to start if anything is wrong (section 12.6).
// NODE_ENV has no default: a missing value must never quietly mean "development".
const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']),
    APP_URL: z.url(),
    DATABASE_URL: z.url(),
    WORKER_ROLES: z
      .string()
      .default('engine,notifier,jobs')
      .transform((s) =>
        s
          .split(',')
          .map((r) => r.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.enum(WORKER_ROLES)).min(1)),
    ENCRYPTION_KEYS: z.string().min(1),
    ENCRYPTION_KEY_CURRENT: z.string().min(1),
    ALLOW_PRIVATE_TARGETS: z.stringbool().default(false),
    BLOCKED_TARGET_HOSTS: z
      .string()
      .default('')
      .transform((s) =>
        s
          .split(',')
          .map((h) => h.trim())
          .filter(Boolean),
      ),
    ENGINE_CONCURRENCY: z.coerce.number().int().min(1).max(1000).default(100),
    ENGINE_REGION: z.string().min(1).max(32).default('primary'),
    PROBE_USER_AGENT: z.string().min(1).default('WatchdogBot/1.0'),
    // Connectivity-check URLs for the engine health gate (section M6 step 7). Empty: no gate.
    CANARY_URLS: z
      .string()
      .default('')
      .transform((s) =>
        s
          .split(',')
          .map((u) => u.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url({ protocol: /^https?$/ })).max(5)),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    // The notifier (section M7). Links in alerts are signed with SIGNING_SECRET, the same key as the API's.
    SIGNING_SECRET: z.string().min(32, 'Generate one with: openssl rand -base64 32'),
    SMTP_URL: z.url(),
    EMAIL_FROM_ALERTS: z.string().min(3),
    TELEGRAM_BOT_TOKEN: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(20).optional()),
    TELEGRAM_API_BASE: z.url({ protocol: /^https?$/ }).default('https://api.telegram.org'),
    // Development and tests only: send Discord and Slack messages to the mock target, e.g. http://localhost:4000/fake.
    FAKE_PROVIDERS_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url({ protocol: /^https?$/ }).optional()),
    // Prometheus metrics on an internal port (section M11 step 2); 0 turns them off.
    WORKER_METRICS_PORT: z.coerce.number().int().min(0).max(65535).default(9465),
    METRICS_HOST: z.string().min(1).default('127.0.0.1'),
    // The dead man's switch (section M11 step 5): pinged every minute while the engine is healthy.
    // No user:password@ in it: fetch refuses such URLs and puts the whole URL, secrets and all, in its error.
    EXTERNAL_HEARTBEAT_URL: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z
        .url({ protocol: /^https?$/ })
        .refine((u) => {
          // URL.parse, not new URL: Zod still runs this after z.url() fails, and the TypeError would carry
          // the token into the startup crash. Malformed values are already reported by z.url().
          const url = URL.parse(u);
          return url === null || (url.username === '' && url.password === '');
        }, 'Put the token in the path, not as user:password@')
        .optional(),
    ),
    // Web push (section M13 F). Both keys or neither; generate the pair with `npx web-push generate-vapid-keys`.
    // The public key is also given to the API (VAPID_PUBLIC_KEY there). The subject is a mailto: or
    // https: contact the push services can use if our pushes misbehave.
    VAPID_PUBLIC_KEY: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z
        .string()
        .regex(/^[A-Za-z0-9_-]{80,100}$/)
        .optional(),
    ),
    VAPID_PRIVATE_KEY: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z
        .string()
        .regex(/^[A-Za-z0-9_-]{40,50}$/)
        .optional(),
    ),
    VAPID_SUBJECT: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z
        .string()
        .regex(/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/, 'Use mailto:you@example.com or an https:// URL')
        .optional(),
    ),
    // Domain expiry (section M13 E): IANA's list of RDAP servers. Tests point it at the mock target.
    RDAP_BOOTSTRAP_URL: z.url({ protocol: /^https?$/ }).default('https://data.iana.org/rdap/dns.json'),
    // Set by the Docker images (section M12). Never set it yourself.
    WATCHDOG_IMAGE: z.stringbool().default(false),
  })
  .superRefine((e, ctx) => {
    const refuse = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    // development and test relax the SSRF and key guards, so a deployed image refuses them even if
    // .env.production says otherwise.
    if (e.WATCHDOG_IMAGE && e.NODE_ENV !== 'production') refuse('NODE_ENV', 'Must be production in a Docker image');
    const vapidKeys = [e.VAPID_PUBLIC_KEY, e.VAPID_PRIVATE_KEY].filter(Boolean).length;
    if (vapidKeys === 1) refuse('VAPID_PRIVATE_KEY', 'Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY together, or neither');
    if (vapidKeys === 2 && !e.VAPID_SUBJECT) {
      refuse('VAPID_SUBJECT', 'Required with VAPID keys: mailto:you@example.com or an https:// URL');
    }
    if (e.NODE_ENV !== 'production') return;
    const smtp = smtpUrlProblem(e.SMTP_URL);
    if (smtp) refuse('SMTP_URL', smtp);
    if (e.ALLOW_PRIVATE_TARGETS)
      refuse('ALLOW_PRIVATE_TARGETS', 'ALLOW_PRIVATE_TARGETS must never be true in production');
    if (e.SIGNING_SECRET === DEV_ONLY_SIGNING_SECRET) {
      refuse('SIGNING_SECRET', 'The development placeholder is not allowed in production');
    }
    if (e.FAKE_PROVIDERS_URL) refuse('FAKE_PROVIDERS_URL', 'Must not be set in production');
    const isHttps = (u: string) => URL.parse(u)?.protocol === 'https:';
    if (e.EXTERNAL_HEARTBEAT_URL && !isHttps(e.EXTERNAL_HEARTBEAT_URL))
      refuse('EXTERNAL_HEARTBEAT_URL', 'Must be https:// in production');
    // Links in alerts (feedback, channel verification) are built from APP_URL and carry signed tokens.
    if (!isHttps(e.APP_URL)) refuse('APP_URL', 'Must be https:// in production');
    if (!isHttps(e.TELEGRAM_API_BASE)) refuse('TELEGRAM_API_BASE', 'Must be https:// in production');
    if (!isHttps(e.RDAP_BOOTSTRAP_URL)) refuse('RDAP_BOOTSTRAP_URL', 'Must be https:// in production');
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
