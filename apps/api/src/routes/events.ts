import { Router } from 'express';
import type { AppDeps } from '../app';
import type { LiveStream } from '../live/events-hub';
import { currentUser } from '../middleware/require-user';

/** A client this far behind is not reading; drop it and let EventSource reconnect and refetch. */
const MAX_BUFFERED_BYTES = 64 * 1024;

/**
 * Live status changes over Server-Sent Events (sections M9 step 1 and 11.6). Never compressed or buffered:
 * a proxy holding messages back would defeat the point. A comment line every 25 s keeps proxies from
 * closing an idle connection.
 */
export function eventsRouter(deps: AppDeps): Router {
  const router = Router();

  router.get('/events', (req, res) => {
    const user = currentUser(req);
    const stream: LiveStream = {
      send(event, data) {
        if (res.writableLength > MAX_BUFFERED_BYTES) {
          res.end();
          return;
        }
        res.write(`event: ${event}\ndata: ${data}\n\n`);
      },
      end: () => res.end(),
    };
    // Subscribe before writing anything, so a refused sixth stream is an ordinary 429 JSON error.
    const unsubscribe = deps.events.subscribe(user.id, stream);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    const ping = setInterval(() => res.write(': ping\n\n'), deps.livePingMs ?? 25_000);

    // `res` closes when the client goes away or we end it; either way, stop sending.
    res.on('close', () => {
      clearInterval(ping);
      unsubscribe();
    });
  });

  return router;
}
