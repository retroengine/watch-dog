import { looksLikeHeartbeatToken, PING_BODY_MAX_CHARS, recordHeartbeatPing } from '@watchdog/core';
import type { HeartbeatPingKind } from '@watchdog/shared';
import express, { Router, type Request, type RequestHandler, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { AppDeps } from '../app';
import { retryAfterSeconds } from '../middleware/rate-limit';

/** Cron jobs read these with `curl -fsS`, so answers are short plain text, never cached. */
function plain(res: Response, status: number, text: string): void {
  res.status(status).set('Cache-Control', 'no-store').type('text/plain').send(`${text}\n`);
}

function pingLimit(perMinute: number, keyGenerator?: (req: Request) => string): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit: perMinute,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    ...(keyGenerator ? { keyGenerator } : {}),
    handler: (req, res) => {
      res.setHeader('retry-after', String(retryAfterSeconds(req, 60_000)));
      plain(res, 429, `Too many pings: at most ${perMinute} a minute`);
    },
  });
}

/**
 * The ping endpoints of heartbeat monitors (section M13 A step 4): `GET`, `HEAD` or `POST` on
 * `/hb/:token`, `/hb/:token/start` and `/hb/:token/fail`. The token is the only credential, so there is
 * no session and no Origin check, and access logs redact it (log-url.ts). Unknown tokens get a plain 404
 * that says nothing more. Mounted before express.json(): a body of any type is kept as text, the first
 * 10,000 characters of it (the job's output, usually).
 */
export function heartbeatRouter(deps: AppDeps): Router {
  const router = Router();
  const perMinute = deps.heartbeatPingsPerMinute ?? 60;
  const perIp = pingLimit(perMinute);
  const perToken = pingLimit(perMinute, (req) => `token:${String(req.params.token)}`);
  // Malformed tokens are turned away before the per-token limiter, so junk can't fill its memory.
  const wellFormed: RequestHandler = (req, res, next) => {
    if (looksLikeHeartbeatToken(String(req.params.token))) next();
    else plain(res, 404, 'Not found');
  };
  const body = express.raw({ type: () => true, limit: '100kb' });

  const ping =
    (kind: HeartbeatPingKind): RequestHandler =>
    async (req, res) => {
      const raw: unknown = req.body;
      // PostgreSQL text can't hold NUL; invalid UTF-8 becomes U+FFFD.
      const text = Buffer.isBuffer(raw) ? raw.toString('utf8').replaceAll('\0', '') : '';
      const known = await recordHeartbeatPing(deps.db, {
        token: String(req.params.token),
        kind,
        body: text.trim() === '' ? null : text.slice(0, PING_BODY_MAX_CHARS),
        sourceIp: req.ip ?? null,
      });
      if (known) plain(res, 200, 'OK');
      else plain(res, 404, 'Not found');
    };

  const routes: [string, HeartbeatPingKind][] = [
    ['/:token', 'success'],
    ['/:token/start', 'start'],
    ['/:token/fail', 'fail'],
  ];
  for (const [path, kind] of routes) {
    // Express answers HEAD with the GET handler, without the body.
    const chain = [perIp, wellFormed, perToken, body, ping(kind)];
    router.route(path).get(chain).post(chain);
  }
  return router;
}
