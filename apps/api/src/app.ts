import type { KeyRing, Mailer, TargetPolicy } from '@watchdog/core';
import type { Db } from '@watchdog/db';
import type { PublicStatusDto } from '@watchdog/shared';
import { toNodeHandler } from 'better-auth/node';
import express, { type Express } from 'express';
import { pinoHttp } from 'pino-http';
import type { Auth } from './auth';
import type { Env } from './env';
import type { EventsHub } from './live/events-hub';
import type { Logger } from './logger';
import { authBodyLimit } from './middleware/auth-body-limit';
import { forwardClientIp } from './middleware/client-ip';
import { safeLogReq } from './middleware/log-url';
import { errorHandler, notFound } from './middleware/error-handler';
import { originCheck } from './middleware/origin-check';
import { userRateLimit } from './middleware/rate-limit';
import { requestId } from './middleware/request-id';
import { requireUser } from './middleware/require-user';
import { createTtlCache } from './public/ttl-cache';
import type { ApiMetrics } from './metrics';
import { adminRouter } from './routes/admin';
import { badgeRouter, badgeSettingsRouter } from './routes/badges';
import { channelsRouter } from './routes/channels';
import { eventsRouter } from './routes/events';
import { feedbackRouter } from './routes/feedback';
import { healthRouter } from './routes/health';
import { heartbeatRouter } from './routes/heartbeats';
import { incidentsRouter } from './routes/incidents';
import { linksRouter } from './routes/links';
import { maintenanceRouter } from './routes/maintenance';
import { meRouter } from './routes/me';
import { monitorsRouter } from './routes/monitors';
import { publicRouter } from './routes/public';
import { statsRouter } from './routes/stats';
import { statusPagesRouter } from './routes/status-pages';
import { testRunsRouter } from './routes/test-runs';

export type AppDeps = {
  db: Db;
  env: Env;
  logger: Logger;
  auth: Auth;
  mailer: Mailer;
  keys: KeyRing;
  targetPolicy: TargetPolicy;
  /** Live updates: fed by one LISTEN connection in main.ts (section M9 step 1). */
  events: EventsHub;
  /** SSE keep-alive comment interval (default 25 s); tests shorten it. */
  livePingMs?: number;
  /** Per-user requests per minute on /api/v1 (default 300); tests lower it. */
  rateLimitPerMinute?: number;
  /** Per-IP requests per minute on the signed-link endpoints (default 30). */
  linkRateLimitPerMinute?: number;
  /** Per-IP contact form messages per hour (default 5). */
  contactLimitPerHour?: number;
  /** How long a public status page is cached (default 30 s). */
  publicStatusTtlMs?: number;
  /** Request metrics (section M11 step 2); main.ts serves them on the internal metrics port. */
  metrics?: ApiMetrics;
  /** Heartbeat pings per minute, per token and per IP (default 60). */
  heartbeatPingsPerMinute?: number;
  /** Tests only: a fake push service's origin, accepted besides the real push services. */
  pushTestOrigin?: string;
};

/** Builds the app from its dependencies. Never reads process.env or opens connections (main.ts does). */
export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // exactly one proxy (Caddy) in front; `true` would let clients fake their IP

  app.use(
    pinoHttp({
      logger: deps.logger,
      genReqId: requestId,
      // Health probes every few seconds would drown the logs.
      autoLogging: { ignore: (req) => req.url === '/api/health' || req.url === '/api/ready' },
      // So would successful heartbeat pings (like successful checks, section 13.6); failed ones are logged.
      customLogLevel: (req, res) =>
        res.statusCode < 400 && req.url?.toLowerCase().startsWith('/hb/') ? 'silent' : 'info',
      serializers: {
        req: safeLogReq,
      },
    }),
  );

  if (deps.metrics) app.use(deps.metrics.middleware);

  // Better Auth reads the raw body itself, so it must come before express.json() (section 16.7).
  // Express 5 wildcards need a name.
  app.all('/api/auth/*splat', authBodyLimit(16 * 1024), forwardClientIp, toNodeHandler(deps.auth));

  // Heartbeat pings keep their raw body (any content type) as text, so they come before the JSON parser.
  app.use('/hb', heartbeatRouter(deps));

  app.use(express.json({ limit: '100kb' }));

  // One per process; owner edits drop a page from it at once (section M10 step 5).
  const statusCache = createTtlCache<PublicStatusDto>({ ttlMs: deps.publicStatusTtlMs ?? 30_000, maxEntries: 1000 });

  app.use('/api', healthRouter(deps));
  app.use('/badge', badgeRouter(deps));
  // Signed-link and public endpoints answer without a session; anything they don't match falls through.
  app.use('/api/v1', originCheck(deps.env.APP_URL), linksRouter(deps), publicRouter(deps, statusCache));
  app.use(
    '/api/v1',
    originCheck(deps.env.APP_URL),
    requireUser(deps),
    userRateLimit({ perMinute: deps.rateLimitPerMinute ?? 300 }),
    meRouter(deps),
    monitorsRouter(deps),
    incidentsRouter(deps),
    statsRouter(deps),
    channelsRouter(deps),
    maintenanceRouter(deps),
    statusPagesRouter(deps, statusCache),
    badgeSettingsRouter(deps),
    testRunsRouter(deps),
    eventsRouter(deps),
    feedbackRouter(deps),
    adminRouter(deps),
  );

  app.use(notFound);
  app.use(errorHandler(deps.logger));
  return app;
}
