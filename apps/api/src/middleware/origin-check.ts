import { AppError } from '@watchdog/shared';
import type { RequestHandler } from 'express';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF protection for our own routes (section 11.1): state-changing requests must come from the app's
 * own origin. SameSite=Lax cookies stop most cross-site requests; this closes the rest. Better Auth
 * protects /api/auth with its trustedOrigins.
 */
export function originCheck(appUrl: string): RequestHandler {
  const allowed = new URL(appUrl).origin;
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method) || req.get('origin') === allowed) return next();
    throw new AppError('BAD_ORIGIN', 'Request origin not allowed');
  };
}
