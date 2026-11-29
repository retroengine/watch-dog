import { assertKeyRingAllowedIn, hostOf, parseKeyRing } from '@watchdog/core';
import { createDb } from '@watchdog/db';
import { createProbeDeps } from '@watchdog/probe';
import pino from 'pino';
import { createTestRunner } from './engine/test-runner';
import { loadEnv } from './env';

const env = loadEnv(process.env);
const logger = pino({ level: env.LOG_LEVEL });
const keys = parseKeyRing(env.ENCRYPTION_KEYS, env.ENCRYPTION_KEY_CURRENT);
assertKeyRingAllowedIn(env.NODE_ENV, keys);
const { db } = createDb(env.DATABASE_URL);

// createProbeDeps refuses relaxed policies outside development and test.
const probe = createProbeDeps({
  policy: {
    allowPrivateTargets: env.ALLOW_PRIVATE_TARGETS,
    allowAnyPort: env.ALLOW_PRIVATE_TARGETS,
    blockedHosts: new Set([hostOf(new URL(env.APP_URL))]),
  },
  userAgent: env.PROBE_USER_AGENT,
  nodeEnv: env.NODE_ENV,
});

logger.info({ roles: env.WORKER_ROLES }, 'worker starting');
const running: { stop: () => Promise<void> }[] = [];
if (env.WORKER_ROLES.includes('engine')) {
  running.push(createTestRunner({ db, keys, probe, logger }).start(env.DATABASE_URL));
  // The scheduler and check loop arrive in M5.
}
// The notifier role arrives in M7, the jobs role in M8.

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
