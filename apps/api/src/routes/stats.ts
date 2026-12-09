import { getMonitorStats, getUptimeSummary } from '@watchdog/core';
import { StatsQuery } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { currentUser } from '../middleware/require-user';
import { parse } from '../middleware/validate';

/** Stats (sections M8 step 7 and M9 step 8). Owner-scoped: another user's monitor is 404. Cached privately for 30 s. */
export function statsRouter(deps: AppDeps): Router {
  const router = Router();

  router.get('/monitors/:id/stats', async (req, res) => {
    const query = parse(StatsQuery, req.query);
    const stats = await getMonitorStats(deps.db, currentUser(req).id, req.params.id, query, new Date());
    res.set('Cache-Control', 'private, max-age=30').json(stats);
  });

  // Overall uptime across all the user's monitors, for the dashboard's summary cards. Not cached by the
  // browser: the dashboard refetches it after every live status change, and a cached copy would be stale.
  router.get('/stats/summary', async (req, res) => {
    const summary = await getUptimeSummary(deps.db, currentUser(req).id, new Date());
    res.set('Cache-Control', 'private, no-cache').json(summary);
  });

  return router;
}
