import {
  createChannel,
  createTelegramLink,
  deleteChannel,
  listChannels,
  setMonitorChannels,
  updateChannel,
} from '@watchdog/core';
import { AppError, CreateChannel, SetMonitorChannels, TelegramLinkRequest, UpdateChannel } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { userRateLimit } from '../middleware/rate-limit';
import { currentUser } from '../middleware/require-user';
import { parse } from '../middleware/validate';

/** Alert channels (section M7). Owner-scoped: others' channels are 404. Configs never leave unmasked. */
export function channelsRouter(deps: AppDeps): Router {
  const router = Router();
  const core = { db: deps.db, keys: deps.keys, targetPolicy: deps.targetPolicy };

  router.get('/channels', async (req, res) => {
    res.json({ items: await listChannels(deps.db, currentUser(req).id), nextCursor: null });
  });

  router.post('/channels', userRateLimit({ perMinute: 20 }), async (req, res) => {
    const input = parse(CreateChannel, req.body);
    const user = currentUser(req);
    res.status(201).json(await createChannel(core, user.id, user.email, input, String(req.id)));
  });

  // Before /channels/:id, so "telegram" is never taken for an id.
  router.post('/channels/telegram/link', userRateLimit({ perMinute: 10 }), async (req, res) => {
    const input = parse(TelegramLinkRequest, req.body ?? {});
    const botUsername = deps.env.TELEGRAM_BOT_USERNAME;
    if (!botUsername) throw new AppError('SERVICE_UNAVAILABLE', 'Telegram alerts are not set up on this server.');
    res.status(201).json(await createTelegramLink(deps.db, currentUser(req).id, { label: input.label, botUsername }));
  });

  router.patch('/channels/:id', async (req, res) => {
    const patch = parse(UpdateChannel, req.body);
    res.json(await updateChannel(deps.db, currentUser(req).id, req.params.id, patch, String(req.id)));
  });

  router.delete('/channels/:id', async (req, res) => {
    await deleteChannel(deps.db, currentUser(req).id, req.params.id, String(req.id));
    res.status(204).end();
  });

  router.put('/monitors/:id/channels', async (req, res) => {
    const input = parse(SetMonitorChannels, req.body);
    res.json(await setMonitorChannels(deps.db, currentUser(req).id, req.params.id, input.channelIds));
  });

  return router;
}
