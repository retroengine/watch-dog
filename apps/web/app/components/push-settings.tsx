import { useState } from 'react';
import { isApiError } from '~/lib/api';
import { usePushConfig, useSubscribePush } from '~/lib/queries';
import { Button, Card, Notice } from './ui';

/** The VAPID public key (base64url) as the bytes PushManager.subscribe expects. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(base64url.length / 4) * 4, '=');
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

const supported = () =>
  typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/**
 * "Enable notifications on this device" (section M13 F step 3): registers the service worker, asks for
 * permission, subscribes with the server's public VAPID key and registers the subscription as a push
 * channel. The browser makes the subscription; we only store it (encrypted).
 */
export function PushSettings() {
  const config = usePushConfig();
  const subscribe = useSubscribePush();
  const [state, setState] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);

  async function enable(publicKey: string) {
    setState(null);
    try {
      const registration = await navigator.serviceWorker.register('/sw.js');
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState({
          tone: 'warn',
          text: 'Notifications are blocked for this site. Allow them in your browser settings, then try again.',
        });
        return;
      }
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBytes(publicKey),
        }));
      const json = subscription.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) throw new Error('incomplete subscription');
      await subscribe.mutateAsync({
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
        label: 'This device',
      });
      setState({
        tone: 'ok',
        text: 'Notifications are on for this device. Tick "This device" under Alerts on each monitor that should use it.',
      });
    } catch (e) {
      setState({
        tone: 'error',
        text: isApiError(e) ? e.message : 'Could not turn on notifications in this browser.',
      });
    }
  }

  return (
    <Card>
      <h2 className="font-medium">Notifications on this device</h2>
      <p className="mt-1 text-sm text-muted">
        Alerts as browser notifications, even when Watchdog isn&apos;t open. On iPhone and iPad, first add Watchdog to
        your Home Screen (Share, then Add to Home Screen) and open it from there: iOS allows web push only for Home
        Screen apps, on iOS 16.4 and later.
      </p>
      <div className="mt-3 space-y-3">
        {config.data && !config.data.publicKey ? (
          <p className="text-sm text-muted">Browser notifications aren&apos;t set up on this server.</p>
        ) : !supported() ? (
          <p className="text-sm text-muted">This browser doesn&apos;t support web push.</p>
        ) : (
          <Button
            variant="primary"
            busy={subscribe.isPending || config.isPending}
            onClick={() => config.data?.publicKey && void enable(config.data.publicKey)}
          >
            Enable notifications on this device
          </Button>
        )}
        {state && <Notice tone={state.tone}>{state.text}</Notice>}
      </div>
    </Card>
  );
}
