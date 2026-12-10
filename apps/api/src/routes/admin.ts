import {
  blockHost,
  changePlan,
  disableUser,
  enableUser,
  getUserDetail,
  listAudit,
  listBlockedHosts,
  listFeedback,
  listPlans,
  normalizeBlockedHost,
  searchUsers,
  systemHealth,
  topTargets,
  unblockHost,
} from '@watchdog/core';
import {
  AdminUsersQuery,
  AuditQuery,
  BlockedHostName,
  BlockHostInput,
  ChangePlanInput,
  DisableUserInput,
} from '@watchdog/shared';
import { Router, type Request } from 'express';
import type { AppDeps } from '../app';
import { currentUser, requireAdmin } from '../middleware/require-user';
import { parse } from '../middleware/validate';

/**
 * The admin API (section M11 step 1). Everything under /admin needs the admin role, so a non-admin gets
 * 403 on every path, including ones that don't exist. Every write is one transaction plus one audit row,
 * done in core. Admin answers carry more detail than user ones, but never secrets.
 */
export function adminRouter(deps: AppDeps): Router {
  const router = Router();
  const adminDeps = { db: deps.db, mailer: deps.mailer, appUrl: deps.env.APP_URL, logger: deps.logger };
  const actor = (req: Request) => ({ id: currentUser(req).id, requestId: String(req.id) });
  router.use('/admin', requireAdmin);

  router.get('/admin/users', async (req, res) => {
    const { q } = parse(AdminUsersQuery, req.query);
    res.json({ items: await searchUsers(deps.db, q), nextCursor: null });
  });
  router.get('/admin/users/:id', async (req, res) => {
    res.json(await getUserDetail(deps.db, String(req.params.id)));
  });
  router.post('/admin/users/:id/disable', async (req, res) => {
    const { reason } = parse(DisableUserInput, req.body);
    res.json(await disableUser(adminDeps, actor(req), String(req.params.id), reason));
  });
  router.post('/admin/users/:id/enable', async (req, res) => {
    res.json(await enableUser(adminDeps, actor(req), String(req.params.id)));
  });
  router.post('/admin/users/:id/plan', async (req, res) => {
    const { planId } = parse(ChangePlanInput, req.body);
    res.json(await changePlan(adminDeps, actor(req), String(req.params.id), planId));
  });
  router.get('/admin/plans', async (_req, res) => {
    res.json({ items: await listPlans(deps.db), nextCursor: null });
  });

  router.get('/admin/blocked-hosts', async (_req, res) => {
    res.json({ items: await listBlockedHosts(deps.db), nextCursor: null });
  });
  router.post('/admin/blocked-hosts', async (req, res) => {
    const input = parse(BlockHostInput, req.body);
    const host = normalizeBlockedHost(input.host);
    res.status(201).json({ host, ...(await blockHost(deps.db, actor(req), host, input.reason)) });
  });
  router.delete('/admin/blocked-hosts/:host', async (req, res) => {
    const host = normalizeBlockedHost(parse(BlockedHostName, String(req.params.host)));
    res.json({ host, ...(await unblockHost(deps.db, actor(req), host)) });
  });
  router.get('/admin/top-targets', async (_req, res) => {
    res.json({ items: await topTargets(deps.db), nextCursor: null });
  });

  router.get('/admin/system', async (_req, res) => {
    res.json(await systemHealth(deps.db));
  });
  router.get('/admin/feedback', async (_req, res) => {
    res.json({ items: await listFeedback(deps.db), nextCursor: null });
  });
  router.get('/admin/audit', async (req, res) => {
    const filter = parse(AuditQuery, req.query);
    const items = await listAudit(deps.db, filter);
    res.json({ items, nextCursor: items.length === 100 ? String(items.at(-1)!.id) : null });
  });

  return router;
}
