import { getTestRun, queueChannelTest, queueTestRun } from '@watchdog/core';
import { TestRunRequest } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { userRateLimit } from '../middleware/rate-limit';
import { currentUser } from '../middleware/require-user';
import { parse } from '../middleware/validate';

/** "Test now" for monitors and channels: queued for the worker, which alone contacts targets (section 11.4). */
export function testRunsRouter(deps: AppDeps): Router {
  const router = Router();
  const core = { db: deps.db, keys: deps.keys, targetPolicy: deps.targetPolicy };

  router.post('/test-runs', userRateLimit({ perMinute: 10 }), async (req, res) => {
    const input = parse(TestRunRequest, req.body);
    const userId = currentUser(req).id;
    res
      .status(202)
      .json(
        input.kind === 'channel'
          ? await queueChannelTest(deps.db, userId, input.channelId)
          : await queueTestRun(core, userId, input),
      );
  });

  router.get('/test-runs/:id', async (req, res) => {
    res.json(await getTestRun(deps.db, currentUser(req).id, req.params.id));
  });

  return router;
}
