// Watchdog's service worker (section M13 F). It only shows alert notifications and opens the page an
// alert links to; it caches nothing, so it can never serve a stale app.
'use strict';

/** The payload the notifier sends: { title, body, url }. Anything else becomes a plain notification. */
function payloadOf(event) {
  try {
    return event.data ? event.data.json() : {};
  } catch {
    return { body: event.data ? event.data.text() : '' };
  }
}

self.addEventListener('push', (event) => {
  const data = payloadOf(event);
  const title = typeof data.title === 'string' && data.title ? data.title : 'Watchdog alert';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      icon: '/icon.svg',
      data: { url: typeof data.url === 'string' ? data.url : '/dashboard' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Only ever open one of our own pages, whatever the payload says.
  let target = new URL('/dashboard', self.location.origin);
  try {
    const url = new URL(event.notification.data && event.notification.data.url, self.location.origin);
    if (url.origin === self.location.origin) target = url;
  } catch {
    // keep the dashboard
  }
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      for (const w of windows) {
        if (w.url === target.href && 'focus' in w) return w.focus();
      }
      return self.clients.openWindow(target.href);
    }),
  );
});
