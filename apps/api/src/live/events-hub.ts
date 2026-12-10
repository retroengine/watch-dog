import { AppError, MonitorEvent, type LiveEventName } from '@watchdog/shared';
import { z } from 'zod';

/** One open SSE response, as the hub sees it. */
export type LiveStream = {
  send(event: LiveEventName, data: string): void;
  end(): void;
};

export type EventsHub = ReturnType<typeof createEventsHub>;

/** What the worker NOTIFYs on `monitor_events`: the browser's event plus whose monitor it is. */
const Notification = MonitorEvent.extend({ userId: z.string().min(1) });

/** What disabling an account NOTIFYs (section M11 step 1): its sessions ended, so its streams end too. */
const SignedOut = z.object({ userId: z.string().min(1), signedOut: z.literal(true) }).strict();

/**
 * Fans the single LISTEN connection out to each user's open streams (section M9 step 1). The hub holds no
 * database connection itself: `listenForEvents` feeds it, and tests can feed it directly.
 */
export function createEventsHub(options: { maxStreamsPerUser?: number } = {}) {
  const max = options.maxStreamsPerUser ?? 5;
  const subscribers = new Map<string, Set<LiveStream>>();
  let closed = false;

  return {
    /** Registers a stream; returns the unsubscribe function. A sixth stream for one user is refused. */
    subscribe(userId: string, stream: LiveStream): () => void {
      if (closed) throw new AppError('SERVICE_UNAVAILABLE', 'Shutting down');
      const set = subscribers.get(userId) ?? new Set<LiveStream>();
      if (set.size >= max) throw new AppError('RATE_LIMITED', 'Too many open live connections');
      set.add(stream);
      subscribers.set(userId, set);
      return () => {
        set.delete(stream);
        if (set.size === 0 && subscribers.get(userId) === set) subscribers.delete(userId);
      };
    },

    /** A NOTIFY payload. Anything malformed is dropped; the userId routes the event and is never sent on. */
    publish(payload: string): void {
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload);
      } catch {
        return;
      }
      const signedOut = SignedOut.safeParse(parsed);
      if (signedOut.success) {
        const set = subscribers.get(signedOut.data.userId);
        subscribers.delete(signedOut.data.userId);
        for (const stream of set ?? []) stream.end();
        return;
      }
      const result = Notification.safeParse(parsed);
      if (!result.success) return;
      const { userId, ...event } = result.data;
      const data = JSON.stringify(event);
      for (const stream of subscribers.get(userId) ?? []) stream.send('monitor', data);
    },

    /** Tells every open stream it may have missed events (the LISTEN connection was down). */
    resync(): void {
      for (const set of subscribers.values()) for (const stream of set) stream.send('resync', '{}');
    },

    /** Ends every open stream so the server can close, and refuses new ones. */
    close(): void {
      closed = true;
      const all = [...subscribers.values()].flatMap((set) => [...set]);
      subscribers.clear();
      for (const stream of all) stream.end();
    },

    /** Open streams for one user (tests and metrics). */
    streamCount(userId: string): number {
      return subscribers.get(userId)?.size ?? 0;
    },
  };
}
