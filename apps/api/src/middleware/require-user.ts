import { createAccountEmailChannel, ensureProfile } from '@watchdog/core';
import { AppError } from '@watchdog/shared';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request, RequestHandler } from 'express';
import type { AppDeps } from '../app';
import type { CurrentUser } from '../types/express';

/**
 * Knows who is calling, from the session cookie only (section M3 step 4). Identity never comes from the
 * body or query. Runs on every request, so disabling an account takes effect on the next request.
 */
export function requireUser({ auth, db, keys }: Pick<AppDeps, 'auth' | 'db' | 'keys'>): RequestHandler {
  return async (req, _res, next) => {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) throw new AppError('UNAUTHENTICATED', 'Please sign in');
    // Sign-in already refuses unverified emails; this guards any other path to a session.
    if (!session.user.emailVerified) throw new AppError('UNAUTHENTICATED', 'Please verify your email first');

    // A new account starts with one working alert channel: its own, already verified, email address.
    const { id, email } = session.user;
    const profile = await ensureProfile(db, id, (trx) => createAccountEmailChannel(trx, keys, id, email));
    if (profile.disabledAt) throw new AppError('ACCOUNT_DISABLED', 'This account has been disabled');

    req.user = {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
      role: profile.role,
      planId: profile.planId,
      timezone: profile.timezone,
    };
    next();
  };
}

/** Runs after requireUser. */
export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (currentUser(req).role !== 'admin') throw new AppError('FORBIDDEN', 'Admins only');
  next();
};

/** The only way route handlers read the caller. */
export function currentUser(req: Request): CurrentUser {
  if (!req.user) throw new AppError('UNAUTHENTICATED', 'Please sign in');
  return req.user;
}
