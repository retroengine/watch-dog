import { alertFeedbackInfo, recordAlertFeedback, verifyChannelByToken } from '@watchdog/core';
import { AlertFeedbackQuery, AlertFeedbackRequest, VerifyChannelRequest } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { parse } from '../middleware/validate';

/**
 * Endpoints behind links in alert messages (section M7 step 7). No session: the signed token is the proof.
 * GETs only describe; changes need a POST from the app's link page (the origin check runs before this
 * router), because email security scanners and link previews open every link in a message.
 */
export function linksRouter(deps: AppDeps): Router {
  const router = Router();
  const secret = deps.env.SIGNING_SECRET;

  router.get('/alerts/feedback', async (req, res) => {
    const { token } = parse(AlertFeedbackQuery, req.query);
    res.json(await alertFeedbackInfo(deps.db, secret, token));
  });

  router.post('/alerts/feedback', async (req, res) => {
    const input = parse(AlertFeedbackRequest, req.body);
    await recordAlertFeedback(deps.db, secret, input.token, input.useful);
    res.status(204).end();
  });

  router.post('/channels/verify', async (req, res) => {
    const input = parse(VerifyChannelRequest, req.body);
    res.json(await verifyChannelByToken(deps.db, secret, input.token));
  });

  return router;
}
