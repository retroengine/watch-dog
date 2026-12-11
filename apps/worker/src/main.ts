import {
  assertKeyRingAllowedIn,
  buildTargetPolicy,
  createSmtpMailer,
  MAX_CHECKS_PER_MINUTE_PER_HOST,
  parseKeyRing,
  serveMetrics,
} from '@watchdog/core';
import { createDb } from '@watchdog/db';
import { createProbeDeps } from '@watchdog/probe';
import { once } from 'node:events';
import pino from 'pino';
import { serializeError } from './logging';
import { startCanaries } from './engine/canary';
import { startDeadMansSwitch } from './engine/dead-mans-switch';
import { startBlockedHosts } from './engine/blocked-hosts';
import { HostRateLimiter } from './engine/host-rate';
import { RedirectBudget } from './engine/redirect-budget';
import { HostLimiter, Limiter } from './engine/limiter';
import { runScheduler } from './engine/scheduler';
import { createTestRunner } from './engine/test-runner';
import { newStats } from './engine/types';
import { loadEnv } from './env';
import { schedule } from './jobs/cron';
import { doctorJob } from './jobs/doctor';
import { createDomainJob } from './jobs/domains';
import { ensurePartitions } from './jobs/partitions';
import { remindersJob } from './jobs/reminders';
import { retentionJob, testRunRetentionJob } from './jobs/retention';
import { dailyRollupJob, hourlyRollupJob } from './jobs/rollups';
import { securityScanJob } from './jobs/security-scans';
import { createWorkerMetrics } from './metrics';
import { createNotifier } from './notifier/notifier';
import { startTelegramLinker } from './notifier/telegram-linker';

const env = loadEnv(process.env);
const logger = pino({ level: env.LOG_LEVEL, serializers: { err: serializeError } });
const keys = parseKeyRing(env.ENCRYPTION_KEYS, env.ENCRYPTION_KEY_CURRENT);
assertKeyRingAllowedIn(env.NODE_ENV, keys);
const { db, pool } = createDb(env.DATABASE_URL);

// createProbeDeps refuses relaxed policies outside development and test.
const probe = createProbeDeps({
  policy: buildTargetPolicy({
    appUrl: env.APP_URL,
    allowPrivateTargets: env.ALLOW_PRIVATE_TARGETS,
    extraBlockedHosts: env.BLOCKED_TARGET_HOSTS,
  }),
  userAgent: env.PROBE_USER_AGENT,
  nodeEnv: env.NODE_ENV,
});

logger.info({ roles: env.WORKER_ROLES }, 'worker starting');
const running: { stop: () => Promise<void> }[] = [];
const mailer = createSmtpMailer({
  smtpUrl: env.SMTP_URL,
  fromAccount: env.EMAIL_FROM_ALERTS,
  fromAlerts: env.EMAIL_FROM_ALERTS,
});

// Prometheus metrics on the internal port (section M11 step 2).
const metrics = env.WORKER_METRICS_PORT > 0 ? createWorkerMetrics(db, { pool }) : undefined;
if (metrics) {
  serveMetrics(metrics.registry, env.WORKER_METRICS_PORT, env.METRICS_HOST).then(
    (server) => {
      logger.info(`worker metrics on ${env.METRICS_HOST}:${env.WORKER_METRICS_PORT}`);
      running.push({ stop: () => new Promise((resolve) => server.close(() => resolve())) });
    },
    (err: unknown) => logger.error({ err }, 'metrics server failed to start'),
  );
}
// Scheduled checks get the full per-host rate; test runs a separate, smaller one, so "Test now" can never
// use up the budget that other users' scheduled checks depend on. The in-flight limit is shared.
// Redirect hops to a new host spend that host's redirect bucket: separate, so redirect traffic (which no
// admission check approved) can't use up the budget admitted checks rely on (section M11).
const hostRate = new HostRateLimiter(MAX_CHECKS_PER_MINUTE_PER_HOST);
const redirectRate = new RedirectBudget(MAX_CHECKS_PER_MINUTE_PER_HOST);
const testRunHostRate = new HostRateLimiter(5);
const hostLimiter = new HostLimiter(2);
if (env.WORKER_ROLES.includes('engine')) {
  const blockedHosts = startBlockedHosts(db, logger);
  running.push({ stop: async () => blockedHosts.stop() });
  running.push(
    createTestRunner({ db, keys, probe, logger, hostRate: testRunHostRate, hostLimiter, blockedHosts }).start(
      env.DATABASE_URL,
    ),
  );
  if (env.CANARY_URLS.length === 0 && env.NODE_ENV === 'production') {
    logger.warn('CANARY_URLS is empty: a network outage here would count as every monitor failing');
  }
  const health = startCanaries({ urls: env.CANARY_URLS, probe, logger });
  running.push({ stop: async () => health.stop() });
  const limiter = new Limiter(env.ENGINE_CONCURRENCY);
  const stats = newStats();
  if (metrics) {
    metrics.sources.inFlight = () => limiter.max - limiter.available;
    metrics.sources.concurrency = () => limiter.max;
    metrics.sources.canaryHealthy = () => health.isHealthy();
  }
  const abort = new AbortController();
  // The first claim waits for the blocked-host list, so no check follows a redirect to a blocked host.
  const engine = (async () => {
    await Promise.race([blockedHosts.ready, once(abort.signal, 'abort')]);
    if (abort.signal.aborted) return;
    await runScheduler(
      {
        db,
        keys,
        probe,
        limiter,
        hostLimiter,
        hostRate,
        redirectRate,
        blockedHosts,
        logger,
        region: env.ENGINE_REGION,
        stats,
        metrics: metrics?.engine,
        health,
      },
      abort.signal,
    );
  })();
  // The dead man's switch (section M11 step 5): the outside service alerts when these pings stop.
  if (env.EXTERNAL_HEARTBEAT_URL) {
    const heartbeat = startDeadMansSwitch({ url: env.EXTERNAL_HEARTBEAT_URL, stats, logger });
    running.push({ stop: async () => heartbeat.stop() });
  } else if (env.NODE_ENV === 'production') {
    logger.warn('EXTERNAL_HEARTBEAT_URL is empty: nobody will notice if this worker stops');
  }
  running.push({
    stop: async () => {
      abort.abort();
      await engine;
    },
  });
}
if (env.WORKER_ROLES.includes('jobs')) {
  // Hourly and at startup: keep today plus seven days of check partitions ready.
  const partitions = schedule('0 * * * *', 'partitions', { db, logger }, (trx) => ensurePartitions(trx), {
    runNow: true,
  });
  const reminders = schedule('* * * * *', 'reminders', { db, logger }, remindersJob);
  // Rollups at five past the hour (late checks are in by then), the day's sum at 00:15, retention after it.
  const hourly = schedule('5 * * * *', 'rollup-hourly', { db, logger }, (trx, d) => hourlyRollupJob(trx, d));
  const daily = schedule('15 0 * * *', 'rollup-daily', { db, logger }, dailyRollupJob);
  const retention = schedule('30 0 * * *', 'retention', { db, logger }, (conn, d) => retentionJob(conn, d), {
    session: true,
  });
  const testRuns = schedule(
    '20 * * * *',
    'test-run-retention',
    { db, logger },
    (conn, d) => testRunRetentionJob(conn, d),
    {
      session: true,
    },
  );
  // Every 10 minutes, without a transaction: it may email the admins (section M11 step 4).
  const doctor = schedule(
    '*/10 * * * *',
    'doctor',
    { db, logger },
    async (conn, d) => {
      await doctorJob(conn, { ...d, mailer, appUrl: env.APP_URL });
    },
    { session: true },
  );
  // Site checks (section M13 D and E): hourly for whatever wasn't checked in the last day, so each site is
  // checked daily and a new monitor within the hour. Network first, then short writes: no transaction.
  const scans = schedule(
    '40 * * * *',
    'security-scans',
    { db, logger },
    async (conn, d) => {
      await securityScanJob(conn, { ...d, probe });
    },
    { session: true },
  );
  const domainJob = createDomainJob({ db, logger, probe, bootstrapUrl: env.RDAP_BOOTSTRAP_URL });
  const domains = schedule(
    '50 * * * *',
    'domain-expiry',
    { db, logger },
    async (conn) => {
      await domainJob(conn);
    },
    { session: true },
  );
  running.push(
    ...[partitions, reminders, hourly, daily, retention, testRuns, doctor, scans, domains].map((cron) => ({
      stop: async () => cron.stop(),
    })),
  );
}
if (env.WORKER_ROLES.includes('notifier')) {
  const telegram = env.TELEGRAM_BOT_TOKEN ? { apiBase: env.TELEGRAM_API_BASE, token: env.TELEGRAM_BOT_TOKEN } : null;
  // Every request to a provider or a user's webhook goes through the probe's guard (section M7 step 4).
  const notifier = createNotifier({
    db,
    keys,
    logger,
    appUrl: env.APP_URL,
    signingSecret: env.SIGNING_SECRET,
    metrics: metrics?.notifier,
    senders: {
      probe,
      mailer,
      telegram,
      fakeProvidersUrl: env.FAKE_PROVIDERS_URL,
      push:
        env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT
          ? {
              vapid: { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY },
            }
          : null,
    },
  });
  running.push(notifier.start(env.DATABASE_URL));
  if (telegram) {
    running.push(startTelegramLinker({ db, databaseUrl: env.DATABASE_URL, keys, probe, logger, telegram }));
  } else {
    logger.warn('TELEGRAM_BOT_TOKEN is empty: Telegram alerts and linking are off');
  }
}

let stopping = false;
function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'shutting down');
  void Promise.all(running.map((r) => r.stop()))
    .then(() => db.destroy())
    .then(() => logger.info('stopped'));
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled rejection');
  process.exit(1);
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception');
  process.exit(1);
});
