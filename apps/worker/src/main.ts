import {
  assertKeyRingAllowedIn,
  buildTargetPolicy,
  createSmtpMailer,
  MAX_CHECKS_PER_MINUTE_PER_HOST,
  parseKeyRing,
} from '@watchdog/core';
import { createDb } from '@watchdog/db';
import { createProbeDeps } from '@watchdog/probe';
import pino from 'pino';
import { serializeError } from './logging';
import { startCanaries } from './engine/canary';
import { HostRateLimiter } from './engine/host-rate';
import { HostLimiter, Limiter } from './engine/limiter';
import { runScheduler } from './engine/scheduler';
import { createTestRunner } from './engine/test-runner';
import { newStats } from './engine/types';
import { loadEnv } from './env';
import { schedule } from './jobs/cron';
import { ensurePartitions } from './jobs/partitions';
import { remindersJob } from './jobs/reminders';
import { retentionJob, testRunRetentionJob } from './jobs/retention';
import { dailyRollupJob, hourlyRollupJob } from './jobs/rollups';
import { createNotifier } from './notifier/notifier';
import { startTelegramLinker } from './notifier/telegram-linker';

const env = loadEnv(process.env);
const logger = pino({ level: env.LOG_LEVEL, serializers: { err: serializeError } });
const keys = parseKeyRing(env.ENCRYPTION_KEYS, env.ENCRYPTION_KEY_CURRENT);
assertKeyRingAllowedIn(env.NODE_ENV, keys);
const { db } = createDb(env.DATABASE_URL);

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
// Scheduled checks get the full per-host rate; test runs a separate, smaller one, so "Test now" can never
// use up the budget that other users' scheduled checks depend on. The in-flight limit is shared.
const hostRate = new HostRateLimiter(MAX_CHECKS_PER_MINUTE_PER_HOST);
const testRunHostRate = new HostRateLimiter(5);
const hostLimiter = new HostLimiter(2);
if (env.WORKER_ROLES.includes('engine')) {
  running.push(
    createTestRunner({ db, keys, probe, logger, hostRate: testRunHostRate, hostLimiter }).start(env.DATABASE_URL),
  );
  if (env.CANARY_URLS.length === 0 && env.NODE_ENV === 'production') {
    logger.warn('CANARY_URLS is empty: a network outage here would count as every monitor failing');
  }
  const health = startCanaries({ urls: env.CANARY_URLS, probe, logger });
  running.push({ stop: async () => health.stop() });
  const abort = new AbortController();
  const engine = runScheduler(
    {
      db,
      keys,
      probe,
      limiter: new Limiter(env.ENGINE_CONCURRENCY),
      hostLimiter,
      hostRate,
      logger,
      region: env.ENGINE_REGION,
      stats: newStats(),
      health,
    },
    abort.signal,
  );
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
  running.push(
    ...[partitions, reminders, hourly, daily, retention, testRuns].map((cron) => ({ stop: async () => cron.stop() })),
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
    senders: {
      probe,
      mailer: createSmtpMailer({
        smtpUrl: env.SMTP_URL,
        fromAccount: env.EMAIL_FROM_ALERTS,
        fromAlerts: env.EMAIL_FROM_ALERTS,
      }),
      telegram,
      fakeProvidersUrl: env.FAKE_PROVIDERS_URL,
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
