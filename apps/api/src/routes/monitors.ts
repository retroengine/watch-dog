import {
  createMonitor,
  deleteMonitor,
  getMonitor,
  getSiteChecks,
  listChecks,
  listHeartbeatPings,
  listMonitors,
  pauseMonitor,
  resumeMonitor,
  updateMonitor,
} from '@watchdog/core';
import { CreateMonitor, keepProvided, ListChecksQuery, UpdateMonitor } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { currentUser } from '../middleware/require-user';
import { parse } from '../middleware/validate';

/** Owner-scoped: every service call filters by the caller's id, so others' monitors are 404. */
export function monitorsRouter(deps: AppDeps): Router {
  const router = Router();
  const core = { db: deps.db, keys: deps.keys, targetPolicy: deps.targetPolicy };

  router.get('/monitors', async (req, res) => {
    // Bounded by the plan's monitor quota, so no cursor yet.
    res.json({ items: await listMonitors(deps.db, currentUser(req).id), nextCursor: null });
  });

  router.post('/monitors', async (req, res) => {
    const input = parse(CreateMonitor, req.body);
    res.status(201).json(await createMonitor(core, currentUser(req).id, input, String(req.id)));
  });

  router.get('/monitors/:id', async (req, res) => {
    res.json(await getMonitor(deps.db, currentUser(req).id, req.params.id));
  });

  router.patch('/monitors/:id', async (req, res) => {
    const patch = keepProvided(parse(UpdateMonitor, req.body), req.body);
    res.json(await updateMonitor(core, currentUser(req).id, req.params.id, patch, String(req.id)));
  });

  router.delete('/monitors/:id', async (req, res) => {
    await deleteMonitor(deps.db, currentUser(req).id, req.params.id, String(req.id));
    res.status(204).end();
  });

  router.post('/monitors/:id/pause', async (req, res) => {
    res.json(await pauseMonitor(deps.db, currentUser(req).id, req.params.id));
  });

  router.post('/monitors/:id/resume', async (req, res) => {
    res.json(await resumeMonitor(deps.db, currentUser(req).id, req.params.id));
  });

  router.get('/monitors/:id/checks', async (req, res) => {
    const page = parse(ListChecksQuery, req.query);
    res.json(await listChecks(deps.db, currentUser(req).id, req.params.id, page));
  });

  router.get('/monitors/:id/pings', async (req, res) => {
    res.json(await listHeartbeatPings(deps.db, currentUser(req).id, req.params.id));
  });

  router.get('/monitors/:id/site-checks', async (req, res) => {
    res.json(await getSiteChecks(deps.db, currentUser(req).id, req.params.id));
  });

  return router;
}
