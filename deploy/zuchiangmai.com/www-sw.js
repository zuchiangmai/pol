// The service worker www.<site> answers with (handles.conf), in place of V0.2's.
//
// V0.2 also ran at www. A browser that opened it there still has V0.2's worker
// for that origin, which answers every page from its cache, so the page it
// shows is V0.2's and can reach nothing. The browser asks /sw.js for a new
// worker, and a worker script that comes through a redirect is refused, so
// www answers this file itself. Installed, this worker drops V0.2's release
// caches, takes the open pages, removes itself and loads each page again:
// with no worker left, www sends them to the same path on the site.
//
// V0.2's IndexedDB at www (its keys and records) is not touched.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith("sibian-") || name === "versions-v1") await caches.delete(name);
      }
      await self.clients.claim();
      await self.registration.unregister();
      for (const client of await self.clients.matchAll({ type: "window" })) {
        await Promise.resolve(client.navigate?.(client.url)).catch(() => undefined);
      }
    })(),
  );
});
