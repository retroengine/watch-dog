import { recordAudit, resetPasswordEmail, verifyEmail, type Mailer } from '@watchdog/core';
import type { Db } from '@watchdog/db';
import { UserName } from '@watchdog/shared';
import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { sql } from 'kysely';
import type { Pool } from 'pg';
import type { Env } from './env';
import type { Logger } from './logger';

export type AuthDeps = { pool: Pool; db: Db; env: Env; mailer: Mailer; logger: Logger };

/** Applies the same name rule as PATCH /me to names set through Better Auth (sign-up, update-user). */
function checkedName(name: unknown): string {
  const result = UserName.safeParse(name);
  if (!result.success)
    throw new APIError('BAD_REQUEST', { message: result.error.issues[0]?.message ?? 'Invalid name' });
  return result.data;
}

/**
 * Better Auth on our own PostgreSQL (section M3 step 1): email and password with verification and reset,
 * optional Google and GitHub, database-backed rate limiting.
 */
export function createAuth({ pool, db, env, mailer, logger }: AuthDeps) {
  /** Waits for an admin's disable in progress (FOR SHARE against its row lock), then reads the outcome. */
  const isDisabled = async (userId: string) => {
    const profile = await db
      .selectFrom('profiles')
      .select('disabled_at')
      .where('user_id', '=', userId)
      .forShare()
      .executeTakeFirst();
    return Boolean(profile?.disabled_at);
  };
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
    trustedOrigins: [new URL(env.APP_URL).origin],
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 10,
      // A reset ends every other session, so a stolen session dies when the owner resets.
      revokeSessionsOnPasswordReset: true,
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
    // We only use OAuth to sign in; a database dump shouldn't hand out users' provider tokens.
    account: { encryptOAuthTokens: true },
    rateLimit: { enabled: true, storage: 'database' },
    advanced: {
      // Better Auth skips these checks whenever NODE_ENV=test or a TEST variable is set. Pin them on, so
      // tests run the production behaviour and a stray TEST=1 can't switch CSRF protection off.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      useSecureCookies: env.NODE_ENV === 'production',
    },
    // Its own logger prints plain text to the console, sometimes with raw database errors holding emails.
    // Keep only the message and an error code, as JSON through pino.
    logger: {
      level: 'warn',
      log: (level, message, ...args) => {
        const code = args.find((a): a is { code: string } => typeof a === 'object' && a !== null && 'code' in a)?.code;
        logger[level === 'debug' ? 'debug' : level]({ component: 'better-auth', code }, message);
      },
    },
    databaseHooks: {
      session: {
        create: {
          // A disabled account can't start a session at all, so it can't use /api/auth (change its email
          // or password, list sessions) either; /api/v1 already refuses it on every request (M11 step 1).
          before: async (session) => {
            if (await isDisabled(session.userId)) {
              throw new APIError('FORBIDDEN', { message: 'This account has been disabled', code: 'ACCOUNT_DISABLED' });
            }
          },
          // A disable that commits between the check above and this session's insert would miss the new
          // session in its DELETE. Better Auth runs this after the insert has committed; FOR SHARE waits
          // for a disable still in progress (it holds the profile row lock), so one of the two always wins.
          after: async (session) => {
            if (await isDisabled(session.userId)) {
              await sql`DELETE FROM session WHERE id = ${session.id}`.execute(db);
            }
          },
        },
      },
      user: {
        create: {
          // We never show avatars from sign-up, so `image` is dropped rather than stored unchecked.
          before: async (user) => ({ data: { ...user, name: checkedName(user.name), image: null } }),
          after: async (user) => {
            await recordAudit(db, { actorId: user.id, action: 'user.sign_up', targetType: 'user', targetId: user.id });
          },
        },
        update: {
          before: async (user) => {
            const { image: _image, ...rest } = user;
            return { data: rest.name === undefined ? rest : { ...rest, name: checkedName(rest.name) } };
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
