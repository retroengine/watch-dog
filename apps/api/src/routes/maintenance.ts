import {
  createMaintenanceWindow,
  deleteMaintenanceWindow,
  listMaintenanceWindows,
  updateMaintenanceWindow,
} from '@watchdog/core';
import { CreateMaintenanceWindow, UpdateMaintenanceWindow } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { userRateLimit } from '../middleware/rate-limit';
import { currentUser } from '../middleware/require-user';
import { parse } from '../middleware/validate';

/** Maintenance windows (section M10 step 3). Owner-scoped: another user's window is 404. */
export function maintenanceRouter(deps: AppDeps): Router {
  const router = Router();

  router.get('/maintenance-windows', async (req, res) => {
    res.json({ items: await listMaintenanceWindows(deps.db, currentUser(req).id, new Date()), nextCursor: null });
  });

  router.post('/maintenance-windows', userRateLimit({ perMinute: 30 }), async (req, res) => {
    const input = parse(CreateMaintenanceWindow, req.body);
    const window = await createMaintenanceWindow(deps.db, currentUser(req).id, input, new Date(), String(req.id));
    res.status(201).json(window);
  });

  router.patch('/maintenance-windows/:id', async (req, res) => {
    const patch = parse(UpdateMaintenanceWindow, req.body);
    res.json(
      await updateMaintenanceWindow(deps.db, currentUser(req).id, req.params.id, patch, new Date(), String(req.id)),
    );
  });

  router.delete('/maintenance-windows/:id', async (req, res) => {
    await deleteMaintenanceWindow(deps.db, currentUser(req).id, req.params.id, String(req.id));
    res.status(204).end();
  });

  return router;
}
