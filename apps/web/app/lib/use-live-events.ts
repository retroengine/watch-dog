import { useQueryClient } from '@tanstack/react-query';
import { MonitorEvent } from '@watchdog/shared';
import { useEffect } from 'react';
import { queryKeys } from './api';

/**
 * Live status changes (section M9 step 5). Events only say "this monitor changed"; the page refetches the
 * details, so an event can never show stale or partial data. EventSource reconnects by itself; after a
 * reconnect, or when the server says `resync`, we may have missed events, so everything is refetched.
 */
export function useLiveEvents() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const source = new EventSource('/api/v1/events');
    let opened = false;
    const refetchAll = () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.monitors });
      void queryClient.invalidateQueries({ queryKey: queryKeys.incidents });
      void queryClient.invalidateQueries({ queryKey: queryKeys.summary });
    };

    source.addEventListener('open', () => {
      if (opened) refetchAll(); // reconnected: the laptop slept, the API restarted, the Wi-Fi dropped
      opened = true;
    });
    source.addEventListener('resync', refetchAll);
    source.addEventListener('monitor', (e) => {
      let data: unknown;
      try {
        data = JSON.parse((e as MessageEvent<string>).data);
      } catch {
        return;
      }
      const event = MonitorEvent.safeParse(data);
      if (!event.success) return;
      void queryClient.invalidateQueries({ queryKey: queryKeys.monitors, exact: true });
      void queryClient.invalidateQueries({ queryKey: queryKeys.monitor(event.data.monitorId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.incidents });
      void queryClient.invalidateQueries({ queryKey: queryKeys.summary });
    });
    return () => source.close();
  }, [queryClient]);
}
