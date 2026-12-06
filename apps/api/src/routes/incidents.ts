import { acknowledgeIncident, getIncident, listIncidents } from '@watchdog/core';
import { ListIncidentsQuery } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { currentUser } from '../middleware/require-user';
import { parse } from '../middleware/validate';

/** Incidents (section M6 step 9). Owner-scoped: another user's incident or monitor is 404. */
export function incidentsRouter(deps: AppDeps): Router {
  const router = Router();

  router.get('/incidents', async (req, res) => {
    const page = parse(ListIncidentsQuery, req.query);
    res.json(await listIncidents(deps.db, currentUser(req).id, {}, page));
  });

  router.get('/monitors/:id/incidents', async (req, res) => {
    const page = parse(ListIncidentsQuery, req.query);
    res.json(await listIncidents(deps.db, currentUser(req).id, { monitorId: req.params.id }, page));
  });

  router.get('/incidents/:id', async (req, res) => {
    res.json(await getIncident(deps.db, currentUser(req).id, req.params.id));
  });

  router.post('/incidents/:id/acknowledge', async (req, res) => {
    res.json(await acknowledgeIncident(deps.db, currentUser(req).id, req.params.id));
  });

  return router;
}
