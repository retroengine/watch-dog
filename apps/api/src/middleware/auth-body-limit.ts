import { AppError } from '@watchdog/shared';
import type { RequestHandler } from 'express';

/**
 * Caps request bodies on /api/auth before Better Auth reads them (it streams the raw body with no limit,
 * and express.json() runs only after it). Browsers always send Content-Length for these requests, so
 * a body without one (chunked) is refused rather than counted.
 */
export function authBodyLimit(maxBytes: number): RequestHandler {
  return (req, _res, next) => {
    const length = req.headers['content-length'];
    if (length === undefined) {
      if (req.headers['transfer-encoding']) {
        throw new AppError('PAYLOAD_TOO_LARGE', 'The body must be sent with a Content-Length');
      }
      return next();
    }
    if (!/^\d+$/.test(length) || Number(length) > maxBytes) {
      throw new AppError('PAYLOAD_TOO_LARGE', 'The body is too large');
    }
    next();
  };
}
