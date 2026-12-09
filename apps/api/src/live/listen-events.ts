import { MONITOR_EVENTS_CHANNEL } from '@watchdog/core';
import { listen, type ListenLogger } from '@watchdog/db';
import type { EventsHub } from './events-hub';

/**
 * The API's one LISTEN connection, feeding the hub (section M9 step 1). NOTIFYs sent while it was down are
 * lost, so after every reconnect each open stream gets a `resync` and the browser refetches.
 */
export function listenForEvents(
  databaseUrl: string,
  hub: EventsHub,
  logger: ListenLogger,
  options: { onConnected?: () => void; baseDelayMs?: number } = {},
) {
  let connectedBefore = false;
  return listen(databaseUrl, [MONITOR_EVENTS_CHANNEL], (_channel, payload) => hub.publish(payload), logger, {
    baseDelayMs: options.baseDelayMs,
    onConnected: () => {
      if (connectedBefore) hub.resync();
      connectedBefore = true;
      options.onConnected?.();
    },
  });
}
