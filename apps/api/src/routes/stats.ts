import { getMonitorStats } from '@watchdog/core';
import { StatsQuery } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { currentUser } from '../middleware/require-user';
import { parse } from '../middleware/validate';

/** Stats (section M8 step 7). Owner-scoped: another user's monitor is 404. Cached privately for 30 seconds. */
export function statsRouter(deps: AppDeps): Router {
  const router = Router();

  router.get('/monitors/:id/stats', async (req, res) => {
    const query = parse(StatsQuery, req.query);
    const stats = await getMonitorStats(deps.db, currentUser(req).id, req.params.id, query, new Date());
    res.set('Cache-Control', 'private, max-age=30').json(stats);
  });

  return router;
}
