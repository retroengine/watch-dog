import { contactEmail, getPublicStatus, saveContactMessage } from '@watchdog/core';
import { AppError, ContactMessage, STATUS_PAGE_SLUG, type PublicStatusDto } from '@watchdog/shared';
import { Router } from 'express';
import type { AppDeps } from '../app';
import { ipRateLimit } from '../middleware/rate-limit';
import { parse } from '../middleware/validate';
import type { TtlCache } from '../public/ttl-cache';

/**
 * Endpoints anyone may call (section M10 steps 2 and 5). Limits are per IP, set on each route, never on
 * the router: this router sits in front of the signed-in API and must not throttle it.
 */
export function publicRouter(deps: AppDeps, statusCache: TtlCache<PublicStatusDto>): Router {
  const router = Router();
  const statusLimit = ipRateLimit({ limit: 120 });
  const contactLimit = ipRateLimit({ limit: deps.contactLimitPerHour ?? 5, windowMs: 3600_000 });

  // Cached by slug only, never by user: the response is the same for everyone (section 16 Beware).
  router.get('/public/status/:slug', statusLimit, async (req, res) => {
    const slug = String(req.params.slug);
    if (!STATUS_PAGE_SLUG.test(slug)) throw new AppError('NOT_FOUND', 'Status page not found');
    const status = await statusCache.get(slug, () => getPublicStatus(deps.db, slug, new Date()));
    res.set('Cache-Control', 'public, max-age=30').json(status);
  });

  // The limit runs before the honeypot, so a bot filling it in still uses up its five an hour.
  router.post('/contact', contactLimit, async (req, res) => {
    const message = parse(ContactMessage, req.body);
    if (message.website !== '') {
      req.log.info('contact message dropped by the honeypot');
      res.status(204).end(); // the same answer a person gets, so a bot learns nothing
      return;
    }
    await saveContactMessage(deps.db, message, req.ip ?? null);
    const inbox = deps.env.CONTACT_INBOX;
    if (inbox) {
      const { subject, content } = contactEmail(message);
      // Not awaited: the message is already stored, and the visitor shouldn't wait on our mail server.
      void deps.mailer
        .sendAccountEmail(inbox, subject, content)
        .catch((err: unknown) => deps.logger.error({ err }, 'contact email failed'));
    }
    res.status(204).end();
  });

  return router;
}
