// Installable, and the receiver of Web Push. No caching and no fetch handler, so every request
// still goes to the server and recordings are never served stale.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// The server sends the options of `showNotification` next to `title`, so one call shows it all.
self.addEventListener('push', (event) => {
    const message = event.data ? event.data.json() : {};

    event.waitUntil(self.registration.showNotification(message.title ?? 'Frigate Monitor', message));
});

// Open the event: reuse the window that is already open instead of stacking another.
self.addEventListener('notificationclick', (event) => {
    event.notification.close();

    const target = new URL(event.notification.data?.url ?? '/events', self.location.origin).href;

    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
            const open = windows.find((window) => new URL(window.url).origin === self.location.origin);

            if (open) {
                await open.focus();

                return 'navigate' in open ? open.navigate(target) : undefined;
            }

            return self.clients.openWindow(target);
        }),
    );
});
