import { getTestRun, queueTestRun } from '@watchdog/core';
import { TestRunRequest } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { userRateLimit } from '../middleware/rate-limit';
import { currentUser } from '../middleware/require-user';
import { parse } from '../middleware/validate';

/** "Test now": queued for the worker, which alone contacts the target (section 11.4). */
export function testRunsRouter(deps: AppDeps): Router {
  const router = Router();
  const core = { db: deps.db, keys: deps.keys, targetPolicy: deps.targetPolicy };

  router.post('/test-runs', userRateLimit({ perMinute: 10 }), async (req, res) => {
    const input = parse(TestRunRequest, req.body);
    res.status(202).json(await queueTestRun(core, currentUser(req).id, input));
  });

  router.get('/test-runs/:id', async (req, res) => {
    res.json(await getTestRun(deps.db, currentUser(req).id, req.params.id));
  });

  return router;
}
