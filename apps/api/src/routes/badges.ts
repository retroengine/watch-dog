import { disableBadge, enableBadge, renderBadge } from '@watchdog/core';
import { BadgeQuery } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { ipRateLimit } from '../middleware/rate-limit';
import { currentUser } from '../middleware/require-user';
import { parse } from '../middleware/validate';

/** Turning a monitor's badge on and off (section M10 step 6). Owner-scoped. */
export function badgeSettingsRouter(deps: AppDeps): Router {
  const router = Router();

  router.post('/monitors/:id/badge', async (req, res) => {
    res.json(await enableBadge(deps.db, currentUser(req).id, req.params.id, String(req.id)));
  });

  router.delete('/monitors/:id/badge', async (req, res) => {
    res.json(await disableBadge(deps.db, currentUser(req).id, req.params.id, String(req.id)));
  });

  return router;
}

/**
 * `GET /badge/:publicId.svg` for READMEs (section M10 step 6). SVG is code, so besides escaping the text,
 * the CSP stops anything from running if someone opens the image directly, and nosniff stops a browser
 * from reading it as anything else. Cached publicly for 5 minutes; GitHub's image proxy respects that.
 */
export function badgeRouter(deps: AppDeps): Router {
  const router = Router();
  const limit = ipRateLimit({ limit: 300 });

  router.get('/:publicId.svg', limit, async (req, res) => {
    const { kind } = parse(BadgeQuery, req.query);
    const svg = await renderBadge(deps.db, String(req.params.publicId), kind, new Date());
    res
      .set({
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
        'X-Content-Type-Options': 'nosniff',
      })
      .send(svg);
  });

  return router;
}
