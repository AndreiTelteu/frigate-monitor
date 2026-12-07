// Intentionally empty: it makes the app installable and nothing else. No caching and no fetch
// handler, so every request still goes to the server and recordings are never served stale.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
