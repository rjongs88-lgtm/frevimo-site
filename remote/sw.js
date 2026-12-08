// frevimo-remote v1.0.125
// Installability-only service worker: never intercepts requests and never caches files,
// so updated versions of the remote page always load directly from the network.
self.addEventListener('install', () => {
  self.skipWaiting()
})
self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim())
})
