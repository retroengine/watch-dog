import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { ADMIN_DATABASE_URL, API_PORT, API_URL, DATABASE_URL, E2E_DB, MAILPIT_URL, MOCK_URL, WEB_PORT, WEB_URL } from './config';

/**
 * Starts the whole system for the end-to-end test (section M9 step 11): mock target, API, worker and web,
 * on a fresh database, with Postgres and Mailpit from `docker compose up -d`. Every setting is passed
 * explicitly, so a developer's .env never leaks in and the test never reaches a real third-party site.
 */

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const LOGS = fileURLToPath(new URL('../test-results/logs/', import.meta.url));

const shared = {
  NODE_ENV: 'development',
  APP_URL: WEB_URL,
  DATABASE_URL,
  ENCRYPTION_KEYS: `e2e:${Buffer.alloc(32, 9).toString('base64')}`,
  ENCRYPTION_KEY_CURRENT: 'e2e',
  SIGNING_SECRET: 'e2e-signing-secret-that-is-at-least-32-chars',
  SMTP_URL: 'smtp://localhost:1025',
  ALLOW_PRIVATE_TARGETS: 'true', // the monitor targets the mock target on localhost
  LOG_LEVEL: 'info',
};

const apiEnv = {
  ...shared,
  PORT: String(API_PORT),
  BETTER_AUTH_SECRET: 'e2e-auth-secret-that-is-at-least-32-characters',
  BETTER_AUTH_URL: WEB_URL,
  EMAIL_FROM_ACCOUNT: 'Watchdog <account@e2e.example>',
  TELEGRAM_BOT_USERNAME: 'watchdog_e2e_bot',
};

const workerEnv = {
  ...shared,
  WORKER_ROLES: 'engine,notifier,jobs',
  ENGINE_REGION: 'bangalore',
  EMAIL_FROM_ALERTS: 'Watchdog Alerts <alerts@e2e.example>',
  TELEGRAM_BOT_TOKEN: 'e2e-bot-token-0123456789abcdef',
  TELEGRAM_API_BASE: `${MOCK_URL}/fake/telegram`,
  FAKE_PROVIDERS_URL: `${MOCK_URL}/fake`,
  CANARY_URLS: '', // no connectivity gate: it would call real sites
};

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(true));
  });
}

async function waitFor(url: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error(`${url} did not come up within ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

function start(name: string, args: string[], env: Record<string, string>): ChildProcess {
  const log = createWriteStream(`${LOGS}${name}.log`);
  // A process group of its own, so teardown can stop pnpm and everything it started.
  const child = spawn('pnpm', args, { cwd: ROOT, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env }, detached: true });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  return child;
}

async function run(args: string[], env: Record<string, string>) {
  const child = spawn('pnpm', args, { cwd: ROOT, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env }, stdio: 'inherit' });
  const code = await new Promise<number | null>((resolve) => child.on('exit', resolve));
  if (code !== 0) throw new Error(`pnpm ${args.join(' ')} exited with ${code}`);
}

async function freshDatabase() {
  const admin = new pg.Client({ connectionString: ADMIN_DATABASE_URL });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${E2E_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${E2E_DB}`);
  } finally {
    await admin.end();
  }
  await run(['--filter', '@watchdog/db', 'exec', 'tsx', 'src/cli/migrate.ts'], { DATABASE_URL });
}

/**
 * Starts mock target, API, worker and web. `fresh` drops and recreates the database (the test); without it
 * the database is kept and the API and worker restart on code changes (`pnpm preview`, for looking around).
 */
export async function startStack({ fresh }: { fresh: boolean }): Promise<() => void> {
  for (const port of [API_PORT, 4000, 4001, WEB_PORT]) {
    if (!(await portFree(port))) {
      throw new Error(`Port ${port} is in use. The mock target needs 4000 and 4001: stop "pnpm dev" first.`);
    }
  }
  await waitFor(`${MAILPIT_URL}/api/v1/info`, 10_000).catch(() => {
    throw new Error('Mailpit is not running. Start it with: docker compose up -d');
  });
  mkdirSync(LOGS, { recursive: true });
  if (fresh) await freshDatabase();
  else await ensureDatabase();

  const tsx = fresh ? ['tsx'] : ['tsx', 'watch'];
  const children = [
    start('mock-target', ['--filter', '@watchdog/mock-target', 'exec', 'tsx', 'src/main.ts'], {}),
    start('api', ['--filter', '@watchdog/api', 'exec', ...tsx, 'src/main.ts'], apiEnv),
    start('worker', ['--filter', '@watchdog/worker', 'exec', ...tsx, 'src/main.ts'], workerEnv),
    start('web', ['--filter', '@watchdog/web', 'exec', 'react-router', 'dev', '--port', String(WEB_PORT), '--strictPort'], {
      API_ORIGIN: API_URL,
      // Public build settings (M10), passed through when set: VITE_STATUS_SLUG shows the landing widget.
      ...Object.fromEntries(
        ['VITE_STATUS_SLUG', 'VITE_SITE_URL'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])),
      ),
    }),
  ];
  const stop = () => {
    for (const child of children) {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGTERM');
      } catch {
        // already gone
      }
    }
  };
  try {
    await waitFor(`${MOCK_URL}/ok`, 30_000);
    await waitFor(`${API_URL}/api/ready`, 60_000);
    await waitFor(`${WEB_URL}/sign-in`, 60_000);
  } catch (err) {
    stop();
    throw err;
  }
  return stop;
}

/** Creates the database if it is missing and runs any new migrations; keeps the data. */
async function ensureDatabase() {
  const admin = new pg.Client({ connectionString: ADMIN_DATABASE_URL });
  await admin.connect();
  try {
    const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [E2E_DB]);
    if (rowCount === 0) await admin.query(`CREATE DATABASE ${E2E_DB}`);
  } finally {
    await admin.end();
  }
  await run(['--filter', '@watchdog/db', 'exec', 'tsx', 'src/cli/migrate.ts'], { DATABASE_URL });
}

// Playwright's global setup: returns the teardown.
export default function globalSetup() {
  return startStack({ fresh: true });
}
