import type { Db } from '@watchdog/db';
import express, { type Express } from 'express';
import { pinoHttp } from 'pino-http';
import type { Env } from './env';
import type { Logger } from './logger';
import { errorHandler, notFound } from './middleware/error-handler';
import { requestId } from './middleware/request-id';
import { healthRouter } from './routes/health';

export type AppDeps = { db: Db; env: Env; logger: Logger };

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
    }),
  );
  // M3 mounts Better Auth here, before express.json() (section 16.7).
  app.use(express.json({ limit: '100kb' }));

  app.use('/api', healthRouter(deps));

  app.use(notFound);
  app.use(errorHandler(deps.logger));
  return app;
}
