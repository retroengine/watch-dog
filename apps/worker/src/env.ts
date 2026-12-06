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
  })
  .refine((e) => !(e.NODE_ENV === 'production' && e.ALLOW_PRIVATE_TARGETS), {
    path: ['ALLOW_PRIVATE_TARGETS'],
    message: 'ALLOW_PRIVATE_TARGETS must never be true in production',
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
