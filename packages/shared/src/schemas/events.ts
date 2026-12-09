import { z } from 'zod';
import { MONITOR_STATUSES } from './monitor';

/**
 * A live status change as the browser receives it (section 11.6): IDs and states only, never secrets.
 * The browser refetches the details after each event.
 */
export const MonitorEvent = z.object({
  monitorId: z.uuid(),
  status: z.enum(MONITOR_STATUSES),
  degraded: z.boolean(),
  incidentId: z.uuid().nullable(),
  at: z.iso.datetime(),
});
export type MonitorEvent = z.infer<typeof MonitorEvent>;

/** SSE event names on GET /api/v1/events. `resync` means events may have been missed: refetch everything. */
export const LIVE_EVENT_NAMES = ['monitor', 'resync'] as const;
export type LiveEventName = (typeof LIVE_EVENT_NAMES)[number];
