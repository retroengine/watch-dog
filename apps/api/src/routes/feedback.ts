import { createFeedback } from '@watchdog/core';
import { CreateFeedbackInput } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { currentUser } from '../middleware/require-user';
import { parse } from '../middleware/validate';

/** In-app feedback (section M11): a bug, an idea or anything else, with the page it was sent from. */
export function feedbackRouter(deps: AppDeps): Router {
  const router = Router();
  router.post('/feedback', async (req, res) => {
    const input = parse(CreateFeedbackInput, req.body);
    res.status(201).json(await createFeedback(deps.db, currentUser(req).id, input));
  });
  return router;
}
