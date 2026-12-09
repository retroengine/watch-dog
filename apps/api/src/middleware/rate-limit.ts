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
      const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
      const seconds = resetTime ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000)) : 60;
      res.setHeader('retry-after', String(seconds));
      next(new AppError('RATE_LIMITED', 'Too many requests, please slow down'));
    },
  });
}

/**
 * Per-client-IP limit for the few endpoints that work without a session (signed links). `trust proxy` is
 * set to exactly one hop, so the IP is Caddy's view of the client, not a header the client chose.
 */
export function ipRateLimit(options: { perMinute: number }): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit: options.perMinute,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res, next) => {
      res.setHeader('retry-after', '60');
      next(new AppError('RATE_LIMITED', 'Too many requests, please slow down'));
    },
  });
}
