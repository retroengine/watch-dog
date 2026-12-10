import { AppError } from '@watchdog/shared';
import type { Request, RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { currentUser } from './require-user';

/**
 * Per-user limit for the app API (section M3 step 6). Runs after requireUser, so the key is the user,
 * not an IP that many users may share. The in-memory store is fine for one API instance (section 20).
 */
export function userRateLimit(options: { perMinute: number }): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit: options.perMinute,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => currentUser(req).id,
    handler: (req, res, next) => {
      res.setHeader('retry-after', String(retryAfterSeconds(req, 60_000)));
      next(new AppError('RATE_LIMITED', 'Too many requests, please slow down'));
    },
  });
}

/**
 * Per-client-IP limit for endpoints that work without a session (signed links, public pages, the contact
 * form). `trust proxy` is set to exactly one hop, so the IP is Caddy's view of the client, not a header the
 * client chose. `windowMs` defaults to a minute; the contact form uses an hour.
 */
export function ipRateLimit(options: { limit: number; windowMs?: number }): RequestHandler {
  const windowMs = options.windowMs ?? 60_000;
  return rateLimit({
    windowMs,
    limit: options.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res, next) => {
      res.setHeader('retry-after', String(retryAfterSeconds(req, windowMs)));
      next(new AppError('RATE_LIMITED', 'Too many requests, please slow down'));
    },
  });
}

export function retryAfterSeconds(req: Request, windowMs: number): number {
  const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
  return resetTime ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000)) : Math.ceil(windowMs / 1000);
}
