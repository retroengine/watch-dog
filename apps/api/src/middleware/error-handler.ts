import { AppError, ERROR_STATUS, type ErrorBody } from '@watchdog/shared';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from '../logger';

// The database is unreachable or restarting: socket errors, PostgreSQL's shutdown codes
// (57P01 admin_shutdown, 57P02 crash_shutdown, 57P03 cannot_connect_now) and too_many_connections.
const UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EPIPE',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  '57P01',
  '57P02',
  '57P03',
  '53300',
]);

function isDatabaseUnavailable(code: unknown, message: unknown): boolean {
  if (typeof code === 'string' && (UNAVAILABLE_CODES.has(code) || code.startsWith('08'))) return true; // 08xxx: connection exception
  // pg reports a dropped connection without a code.
  return typeof message === 'string' && message.startsWith('Connection terminated');
}

export const notFound: RequestHandler = (_req, _res, next) => {
  next(new AppError('NOT_FOUND', 'Not found'));
};

/** The only place error responses are built (section 13.3). Unknown errors never leak details. */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, req, res, _next) => {
    const appError = toAppError(err);
    if (appError.code === 'INTERNAL_ERROR' || appError.code === 'SERVICE_UNAVAILABLE') {
      logger.error({ err, requestId: req.id }, 'request failed');
    }
    const body: ErrorBody = {
      error: { code: appError.code, message: appError.message, fields: appError.fields, requestId: String(req.id) },
    };
    res.status(ERROR_STATUS[appError.code]).json(body);
  };
}

export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const e = (typeof err === 'object' && err !== null ? err : {}) as {
    type?: unknown;
    code?: unknown;
    message?: unknown;
  };
  if (e.type === 'entity.parse.failed') return new AppError('VALIDATION_FAILED', 'The body is not valid JSON');
  if (e.type === 'entity.too.large') return new AppError('PAYLOAD_TOO_LARGE', 'The body is too large');
  // body-parser's other client errors (an unknown Content-Encoding, an aborted upload) are the client's.
  if (typeof e.type === 'string' && /^(encoding|charset|request)\./.test(e.type)) {
    return new AppError('VALIDATION_FAILED', 'The body could not be read');
  }
  if (isDatabaseUnavailable(e.code, e.message)) {
    return new AppError('SERVICE_UNAVAILABLE', 'Temporarily unavailable, please retry');
  }
  return new AppError('INTERNAL_ERROR', 'Something went wrong');
}
