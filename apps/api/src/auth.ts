import { recordAudit, resetPasswordEmail, verifyEmail, type Mailer } from '@watchdog/core';
import type { Db } from '@watchdog/db';
import { betterAuth } from 'better-auth';
import type { Pool } from 'pg';
import type { Env } from './env';
import type { Logger } from './logger';

export type AuthDeps = { pool: Pool; db: Db; env: Env; mailer: Mailer; logger: Logger };

/**
 * Better Auth on our own PostgreSQL (section M3 step 1): email and password with verification and reset,
 * optional Google and GitHub, database-backed rate limiting.
 */
export function createAuth({ pool, db, env, mailer, logger }: AuthDeps) {
  // Started, never awaited: if the response waited for the email provider, its timing would reveal
  // whether an address has an account (section 16.8).
  const send = (to: string, subject: string, content: ReturnType<typeof verifyEmail>, what: string) => {
    void mailer
      .sendAccountEmail(to, subject, content)
      .catch((err: unknown) => logger.error({ err }, `${what} email failed`));
  };

  return betterAuth({
    database: pool,
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.APP_URL],
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 10,
      sendResetPassword: async ({ user, url }) => {
        send(user.email, 'Reset your Watchdog password', resetPasswordEmail(url), 'reset');
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        send(user.email, 'Verify your email for Watchdog', verifyEmail(url), 'verification');
      },
    },
    socialProviders: {
      ...(env.GOOGLE_CLIENT_ID &&
        env.GOOGLE_CLIENT_SECRET && {
          google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
        }),
      ...(env.GITHUB_CLIENT_ID &&
        env.GITHUB_CLIENT_SECRET && {
          github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET },
        }),
    },
    rateLimit: { enabled: true, storage: 'database' },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await recordAudit(db, { actorId: user.id, action: 'user.sign_up', targetType: 'user', targetId: user.id });
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
