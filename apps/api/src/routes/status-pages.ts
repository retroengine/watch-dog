import { createStatusPage, deleteStatusPage, getStatusPage, listStatusPages, updateStatusPage } from '@watchdog/core';
import { CreateStatusPage, UpdateStatusPage, type PublicStatusDto } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { userRateLimit } from '../middleware/rate-limit';
import { currentUser } from '../middleware/require-user';
import { parse } from '../middleware/validate';
import type { TtlCache } from '../public/ttl-cache';

/**
 * The owner's status pages (section M10 step 4). Owner-scoped: another user's page is 404. Every change
 * drops the page's public copy from the cache, so unpublishing takes effect at once, not 30 s later.
 */
export function statusPagesRouter(deps: AppDeps, publicCache: TtlCache<PublicStatusDto>): Router {
  const router = Router();

  router.get('/status-pages', async (req, res) => {
    res.json({ items: await listStatusPages(deps.db, currentUser(req).id), nextCursor: null });
  });

  router.post('/status-pages', userRateLimit({ perMinute: 20 }), async (req, res) => {
    const input = parse(CreateStatusPage, req.body);
    const page = await createStatusPage(deps.db, currentUser(req).id, input, String(req.id));
    publicCache.delete(page.slug);
    res.status(201).json(page);
  });

  router.get('/status-pages/:id', async (req, res) => {
    res.json(await getStatusPage(deps.db, currentUser(req).id, req.params.id));
  });

  router.patch('/status-pages/:id', async (req, res) => {
    const patch = parse(UpdateStatusPage, req.body);
    const { page, previousSlug } = await updateStatusPage(
      deps.db,
      currentUser(req).id,
      req.params.id,
      patch,
      String(req.id),
    );
    publicCache.delete(previousSlug);
    publicCache.delete(page.slug);
    res.json(page);
  });

  router.delete('/status-pages/:id', async (req, res) => {
    const slug = await deleteStatusPage(deps.db, currentUser(req).id, req.params.id, String(req.id));
    publicCache.delete(slug);
    res.status(204).end();
  });

  return router;
}
