import type { RequestHandler } from 'express';
import { collectDefaultMetrics, Gauge, Histogram, Registry } from 'prom-client';

/** Where app.ts mounts routers, longest first. A route label is one of these plus a route template. */
const MOUNTS = ['/api/v1', '/badge', '/hb', '/api', ''];
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

/** Longer paths get `unmatched` without being looked at: no route of ours is this deep. */
const MAX_SEGMENTS = 32;

/**
 * Whether path segments fit a template: `:param` (also `:id.svg`) is one segment, `*name` one or more.
 * Linear: a `*` only ever ends our templates, so it takes the rest; a `*` elsewhere takes exactly what the
 * segments after it leave over. (Trying every split made `/api/auth/a/a/…` cost the square of its length.)
 */
function fits(actual: readonly string[], template: readonly string[]): boolean {
  let i = 0;
  for (const [t, head] of template.entries()) {
    if (head.startsWith('*')) {
      const rest = template.length - t - 1;
      const take = actual.length - i - rest;
      if (take < 1) return false;
      i += take;
      continue;
    }
    const seg = actual[i];
    if (seg === undefined || (!head.includes(':') && head !== seg)) return false;
    i++;
  }
  return i === actual.length;
}

/**
 * The `route` label for a request (section M11 step 2): the matched template such as
 * `/api/v1/monitors/:id`, never the URL itself, so ids and slugs can't multiply the series. Express keeps
 * `req.route` but resets `req.baseUrl` when an error leaves a router, so the mount is found again by
 * fitting the path to the template under each known mount.
 */
export function routeLabel(originalUrl: string, routePath: unknown): string {
  if (typeof routePath !== 'string') return 'unmatched';
  const template = routePath.split('/').filter(Boolean);
  const actual = (originalUrl.split('?')[0] ?? '').split('/').filter(Boolean);
  if (actual.length > MAX_SEGMENTS) return 'unmatched';
  for (const mount of MOUNTS) {
    const prefix = mount.split('/').filter(Boolean);
    if (prefix.every((seg, i) => actual[i] === seg) && fits(actual.slice(prefix.length), template)) {
      return `${mount}/${template.join('/')}`;
    }
  }
  return 'unmatched';
}

export type ApiMetrics = { registry: Registry; middleware: RequestHandler };

/** pg.Pool's counters, for the database connections panel. */
export type PoolStats = { totalCount: number; idleCount: number; waitingCount: number };

export function createApiMetrics(pool?: PoolStats): ApiMetrics {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  new Gauge({
    name: 'watchdog_db_pool_connections',
    help: 'Database pool connections by state',
    labelNames: ['state'] as const,
    registers: [registry],
    collect() {
      if (!pool) return;
      this.set({ state: 'total' }, pool.totalCount);
      this.set({ state: 'idle' }, pool.idleCount);
      this.set({ state: 'waiting' }, pool.waitingCount);
    },
  });
  const duration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'API request duration by route template, method and status',
    labelNames: ['route', 'method', 'status'] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });
  const middleware: RequestHandler = (req, res, next) => {
    const started = performance.now();
    res.on('finish', () => {
      duration.observe(
        {
          route: routeLabel(req.originalUrl, (req.route as { path?: unknown } | undefined)?.path),
          method: METHODS.has(req.method) ? req.method : 'OTHER',
          status: String(res.statusCode),
        },
        (performance.now() - started) / 1000,
      );
    });
    next();
  };
  return { registry, middleware };
}
