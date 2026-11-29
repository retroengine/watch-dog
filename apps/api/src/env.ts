import { z } from 'zod';

const optional = z.preprocess((v) => (v === '' ? undefined : v), z.string().optional());

/** The placeholder in .env.example, so local setup is one `cp`. Refused in production. */
export const DEV_ONLY_AUTH_SECRET = 'dev-only-insecure-secret-not-for-production';

// Validated at startup; the API refuses to start if anything is wrong (section 12.6).
const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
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
    SMTP_URL: z.url(),
    EMAIL_FROM_ACCOUNT: z.string().min(3),
  })
  .refine((e) => !(e.NODE_ENV === 'production' && e.BETTER_AUTH_SECRET === DEV_ONLY_AUTH_SECRET), {
    path: ['BETTER_AUTH_SECRET'],
    message: 'The development placeholder is not allowed in production. Generate one with: openssl rand -base64 32',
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
