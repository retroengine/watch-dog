import { sql } from 'kysely';
import { Router } from 'express';
import type { AppDeps } from '../app';

export function healthRouter({ db }: AppDeps): Router {
  const router = Router();
  // Liveness: the process is up. Never touches the database, so a DB outage doesn't restart the API.
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  // Readiness: can serve requests. A failed query becomes 503 SERVICE_UNAVAILABLE in the error handler.
  router.get('/ready', async (_req, res) => {
    await sql`SELECT 1`.execute(db);
    res.json({ status: 'ready' });
  });
  return router;
}
