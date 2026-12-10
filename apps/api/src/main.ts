import { createSmtpMailer, serveMetrics } from '@watchdog/core';
import { createDb } from '@watchdog/db';
import { createApp } from './app';
import { createAuth } from './auth';
import { loadEnv } from './env';
import { createEventsHub } from './live/events-hub';
import { listenForEvents } from './live/listen-events';
import { createLogger } from './logger';
import { createApiMetrics } from './metrics';
import { buildSecurity } from './security';

const env = loadEnv(process.env);
const logger = createLogger(env.LOG_LEVEL);
const { db, pool } = createDb(env.DATABASE_URL);
const mailer = createSmtpMailer({ smtpUrl: env.SMTP_URL, fromAccount: env.EMAIL_FROM_ACCOUNT });
const auth = createAuth({ pool, db, env, mailer, logger });
const { keys, targetPolicy } = buildSecurity(env);
const events = createEventsHub();
const listener = listenForEvents(env.DATABASE_URL, events, logger);

const metrics = env.API_METRICS_PORT > 0 ? createApiMetrics(pool) : undefined;
const metricsServer = metrics ? serveMetrics(metrics.registry, env.API_METRICS_PORT, env.METRICS_HOST) : null;
void metricsServer?.then(
  () => logger.info(`api metrics on ${env.METRICS_HOST}:${env.API_METRICS_PORT}`),
  (err: unknown) => logger.error({ err }, 'metrics server failed to start'),
);

const server = createApp({ db, env, logger, auth, mailer, keys, targetPolicy, events, metrics }).listen(env.PORT, () =>
  logger.info(`api listening on :${env.PORT}`),
);

let stopping = false;
function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'shutting down');
  // Open SSE streams never finish by themselves; end them so server.close() can complete.
  events.close();
  void listener.stop();
  void metricsServer?.then(
    (m) => m.close(),
    () => undefined,
  );
  // Stop accepting connections and let in-flight requests finish; force-close stragglers after 10 s.
  const force = setTimeout(() => server.closeAllConnections(), 10_000);
  force.unref();
  server.close(() => {
    void db.destroy().then(() => logger.info('stopped'));
  });
  server.closeIdleConnections();
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));

// A corrupted process is not worth saving; log and exit, Docker restarts it (section 13.3).
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled rejection');
  process.exit(1);
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception');
  process.exit(1);
});
