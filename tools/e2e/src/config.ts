// Where the end-to-end stack listens: its own web and API ports, so it can run beside `pnpm dev`.
// Postgres and Mailpit come from compose.yaml; the mock target's ports are fixed in its main.ts.
export const WEB_PORT = 5174;
export const API_PORT = 3100;
export const WEB_URL = `http://localhost:${WEB_PORT}`;
export const API_URL = `http://localhost:${API_PORT}`;
// 127.0.0.1, not localhost: localhost is APP_URL's host, which the SSRF guard always treats as Watchdog itself.
export const MOCK_URL = 'http://127.0.0.1:4000';
export const MAILPIT_URL = 'http://localhost:8025';
export const E2E_DB = 'watchdog_e2e';
export const ADMIN_DATABASE_URL = 'postgres://watchdog:watchdog@localhost:5432/watchdog';
export const DATABASE_URL = `postgres://watchdog:watchdog@localhost:5432/${E2E_DB}`;
