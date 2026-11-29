import { deleteAccount, getMe, updateMe } from '@watchdog/core';
import { DeleteMeInput, UpdateMeInput } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { currentUser } from '../middleware/require-user';
import { parse } from '../middleware/validate';

export function meRouter({ db }: AppDeps): Router {
  const router = Router();

  router.get('/me', async (req, res) => {
    res.json(await getMe(db, currentUser(req).id));
  });

  router.patch('/me', async (req, res) => {
    const input = parse(UpdateMeInput, req.body);
    res.json(await updateMe(db, currentUser(req).id, input));
  });

  router.delete('/me', async (req, res) => {
    parse(DeleteMeInput, req.body);
    await deleteAccount(db, currentUser(req).id, String(req.id));
    res.status(204).end();
  });

  return router;
}
