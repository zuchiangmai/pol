// The page's service worker: with it, the page opens when there is no
// network. It keeps the page and its files; it never touches what the page
// asks of the city's host (/.well-known/) or of the directory. Those are the
// kernel's to send, and the kernel knows what to do when they fail
// (packages/device link.ts, sync.ts).
//
// On taking over it drops V0.2's release caches (V02_CACHE, below), so that
// they do not crowd this origin's storage, which a browser clears whole; and
// when it found them, the pages open at that moment are V0.2's, whose every
// request the host now answers 410 and which never reload by themselves while
// someone uses them: each is loaded again at once, as this release (owner
// 2026-11-21: 「切换后…让旧页面立刻刷新」). Only that once: a later release of
// this page finds no V0.2 cache, and the page's own keepFresh reloads it at a
// quiet moment instead.
//
// Four rules:
//   the page itself   from the network when it answers within three seconds, so a
//                     new release is seen at once; otherwise the page that was kept
//   the apps (/market/)  the same: the list of apps and their code are what a
//                     release offers, and a device follows them, so a kept copy
//                     is only for when the network does not answer
//   a file            the kept copy at once; names with a hash in them never
//                     change, the others are fetched again behind the answer
//   everything else   left to the browser
//
// /version.json, which says what commit the page is built from, is never
// kept and never answered here: the build leaves it out of the list.
//
// The build writes /precache.json, the list of every file of the release.
// They are all kept when the worker is installed and again when a new page is
// seen, so that a part of the page nobody has opened yet is there too; files
// no release lists any more are dropped. The language packs (/assets/l10n/)
// and the heavy parts of apps (ON_DEMAND below) are the exception: a device
// keeps only the ones it has asked for. Which file is which is the build's to
// say, by the folder it puts the file in (apps/web/vite.config.ts).

const KEPT = "pol-page-v1";
// A file is looked up by its address alone. A server may mark its answers "Vary: Origin"; the page's own
// scripts are asked for with an Origin and the worker's copies without, and they are the same files.
const ANY = { ignoreVary: true };
const NOT_OURS = ["/.well-known/", "/directory/", "/health/whoop/app"];
const HASHED = /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/;
const FRESH = ["/market/"];
// Kept only once a device has asked for them: the language packs (/assets/l10n/), the workshop's app code bundles
// (/market/*.js), 同网's iroh endpoint (/near/), and the heavy parts of apps under /assets/ondemand/: every worker but
// the record store's, every WebAssembly file but the record store's SQLite (健康's ONNX Runtime and 播客's noise model
// are 15 and 34 MB), QR scanning, and the PDF and slide readers with their fonts and character maps.
const ON_DEMAND = /^\/assets\/(?:l10n|ondemand)\/|^\/near\/|^\/market\/.+\.js$/;
// Non-initial route chunks (/assets/routes/): excluded from initial install and navigation checks so they never
// compete with first-screen boot or sync, then progressively cached in the background once the page signals idle.
const DEFERRED_ROUTE = /^\/assets\/routes\//;
const PRECACHE_CONCURRENCY = 4;
const IDLE_ROUTE_CONCURRENCY = 2;
const NAVIGATION_KEEP_DELAY_MS = 1200;
const REFRESH_SHELL_MS = 10000;
const inflightFiles = new Map();

async function addInBatches(cache, paths, concurrency = PRECACHE_CONCURRENCY) {
  let index = 0;
  const worker = async () => {
    while (index < paths.length) {
      const path = paths[index++];
      const href = new URL(path, self.location.origin).href;
      const active = inflightFiles.get(href);
      if (active) {
        const res = await active.catch(() => undefined);
        if (res?.ok) continue;
      }
      const init = HASHED.test(path) ? undefined : { cache: "reload" };
      await cache.add(init ? new Request(path, init) : new Request(path)).catch(() => undefined);
    }
  };
  const pool = [];
  const limit = Math.min(paths.length, concurrency);
  for (let i = 0; i < limit; i++) pool.push(worker());
  await Promise.all(pool);
}

let keeping = null;
let keepingRoutes = null;
let lastListedFiles = null;
let scheduledRelease = null;
let flushScheduledRelease = null;

function isHtml(res) {
  const type = res?.headers?.get?.("content-type");
  return typeof type === "string" ? type.toLowerCase().includes("text/html") : true;
}

function isStaticAssetPath(pathname) {
  return (
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/market/") ||
    pathname.startsWith("/near/") ||
    /\.(?:webmanifest|json|css|js|mjs|wasm|png|svg|ico|pfb|ttf|bcmap)$/i.test(pathname)
  );
}

async function readPrecacheList() {
  const listed = await fetch("/precache.json", { cache: "no-store" }).then(
    (res) => (res.ok ? res.json() : []),
    () => [],
  );
  const files = Array.isArray(listed) ? listed.filter((path) => typeof path === "string") : [];
  if (files.length > 0) lastListedFiles = files;
  return files;
}

async function runKeepRelease(pageFresh) {
  const cache = await caches.open(KEPT);
  const files = await readPrecacheList();
  if (!pageFresh) {
    await cache.add(new Request("/", { cache: "reload" })).catch(() => undefined);
  }
  const held = new Set((await cache.keys()).map((request) => request.url));
  const here = (path) => new URL(path, self.location.origin).href;
  const hasNewRelease = !pageFresh || files.some((path) => HASHED.test(path) && !held.has(here(path)));
  if (hasNewRelease) {
    for (const request of await cache.keys()) {
      const { pathname } = new URL(request.url, self.location.origin);
      if (/^\/market\/.+\.js$/.test(pathname)) await cache.delete(request);
    }
  }
  const eager = files.filter(
    (path) => !ON_DEMAND.test(path) && !DEFERRED_ROUTE.test(path) && (!held.has(here(path)) || (hasNewRelease && !HASHED.test(path))),
  );
  await addInBatches(cache, eager, PRECACHE_CONCURRENCY);
  if (pageFresh && hasNewRelease && self.clients?.matchAll) {
    for (const client of await self.clients.matchAll({ type: "window" })) {
      try {
        client.postMessage?.({ type: "pol:stale" });
      } catch {}
    }
  }
  if (files.length === 0) return; // the list could not be read: nothing is dropped on that account
  const wanted = new Set(["/", ...files].map(here));
  for (const request of await cache.keys()) {
    if (wanted.has(request.url)) continue;
    if (pageFresh && HASHED.test(new URL(request.url, self.location.origin).pathname)) continue;
    await cache.delete(request);
  }
}

async function runKeepDeferredRoutes() {
  if (keeping) await keeping.catch(() => undefined);
  const cache = await caches.open(KEPT);
  const files = lastListedFiles ?? (await readPrecacheList());
  if (files.length === 0) return;
  const held = new Set((await cache.keys()).map((request) => request.url));
  const here = (path) => new URL(path, self.location.origin).href;
  const deferred = files.filter((path) => DEFERRED_ROUTE.test(path) && !ON_DEMAND.test(path) && !held.has(here(path)));
  if (deferred.length === 0) return;
  await addInBatches(cache, deferred, IDLE_ROUTE_CONCURRENCY);
}

function keepRelease(pageFresh = false) {
  if (!keeping) {
    keeping = runKeepRelease(pageFresh).finally(() => {
      keeping = null;
    });
  }
  return keeping;
}

function scheduleKeepRelease() {
  if (keeping) return keeping;
  if (!scheduledRelease) {
    let timer = null;
    const wait = new Promise((resolve) => {
      flushScheduledRelease = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        flushScheduledRelease = null;
        resolve();
      };
      timer = setTimeout(() => {
        timer = null;
        flushScheduledRelease = null;
        resolve();
      }, NAVIGATION_KEEP_DELAY_MS);
    });
    scheduledRelease = wait
      .then(() => keepRelease(true))
      .finally(() => {
        scheduledRelease = null;
      });
  }
  return scheduledRelease;
}

function keepDeferredRoutes() {
  if (!keepingRoutes) {
    keepingRoutes = runKeepDeferredRoutes().finally(() => {
      keepingRoutes = null;
    });
  }
  return keepingRoutes;
}

self.addEventListener("install", (event) => {
  event.waitUntil(keepRelease().then(() => self.skipWaiting()));
});

self.addEventListener("message", (event) => {
  if (event?.data?.type === "pol:idle") {
    if (flushScheduledRelease) flushScheduledRelease();
    const releaseWork = scheduledRelease ?? keeping;
    const work = releaseWork ? releaseWork.catch(() => undefined).then(() => keepDeferredRoutes()) : keepDeferredRoutes();
    if (typeof event.waitUntil === "function") event.waitUntil(work);
    return;
  }
  if (event?.data?.type === "pol:refresh") {
    const work = caches
      .open(KEPT)
      .then((cache) => cache.add(new Request("/", { cache: "reload" })).catch(() => undefined))
      .then(() => keepRelease(true));
    if (typeof event.waitUntil === "function") event.waitUntil(work);
  }
});

// What V0.2 (sibian-os) kept at this origin: its release caches and its list of them. V0.2's pictures
// (media-v1) stay until the upgrade has said whether it reads them; IndexedDB is never touched here: the
// upgrade reads V0.2's keys and records there (deploy/zuchiangmai.com/README.md, "V0.2 设备上的 service worker").
const V02_CACHE = (name) => name.startsWith("sibian-") || name === "versions-v1";

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      let v02 = false;
      for (const name of await caches.keys()) {
        if (!V02_CACHE(name)) continue;
        v02 = true;
        await caches.delete(name);
      }
      await self.clients.claim();
      if (!v02) return;
      for (const client of await self.clients.matchAll({ type: "window" })) {
        await Promise.resolve(client.navigate?.(client.url)).catch(() => undefined);
      }
    })(),
  );
});

function within(ms, work) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("too slow")), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function refreshShell(cache, request) {
  let res = await within(REFRESH_SHELL_MS, fetch(request));
  const url = new URL(request.url);
  if (res.ok && !isHtml(res) && !isStaticAssetPath(url.pathname)) {
    res = await within(REFRESH_SHELL_MS, fetch(new Request(request.url, { cache: "reload" })));
  }
  if (res.ok && isHtml(res)) {
    await cache.put("/", res.clone());
    await scheduleKeepRelease();
    return res;
  }
  return res;
}

async function page(event) {
  const cache = await caches.open(KEPT);
  const forceNetwork = event.request.cache === "reload" || event.request.cache === "no-store";
  const kept = forceNetwork ? undefined : await cache.match("/", ANY);
  if (kept) {
    event.waitUntil(refreshShell(cache, event.request).catch(() => undefined));
    return kept;
  }
  const url = new URL(event.request.url);
  try {
    let res = await within(3000, fetch(event.request));
    if (res.ok && !isHtml(res) && !isStaticAssetPath(url.pathname)) {
      res = await within(3000, fetch(new Request(event.request.url, { cache: "reload" })));
      if (!res.ok || !isHtml(res)) {
        return (await cache.match("/", ANY)) ?? res;
      }
    }
    if (!res.ok) {
      return (await cache.match("/", ANY)) ?? res;
    }
    if (isHtml(res)) {
      event.waitUntil(cache.put("/", res.clone()));
      event.waitUntil(scheduleKeepRelease());
    }
    return res;
  } catch {
    return (await cache.match("/", ANY)) ?? Response.error();
  }
}

async function fresh(event) {
  const cache = await caches.open(KEPT);
  const url = new URL(event.request.url);
  const bypass = event.request.cache === "no-store" || event.request.cache === "reload" || url.searchParams.has("cid");
  const kept = bypass ? undefined : await cache.match(event.request, ANY);
  if (kept) {
    event.waitUntil(
      within(3000, fetch(event.request))
        .then((res) => {
          if (res.ok) return cache.put(event.request, res.clone());
          return undefined;
        })
        .catch(() => undefined),
    );
    return kept;
  }
  try {
    const res = await within(3000, fetch(event.request));
    if (res.ok) {
      const cacheKey = url.searchParams.has("cid") ? new Request(url.origin + url.pathname) : event.request;
      event.waitUntil(cache.put(cacheKey, res.clone()));
      return res;
    }
    return (await cache.match(event.request, ANY)) ?? res;
  } catch {
    return (await cache.match(event.request, ANY)) ?? Response.error();
  }
}

async function file(event) {
  const cache = await caches.open(KEPT);
  const url = new URL(event.request.url);
  const kept = await cache.match(event.request, ANY);
  if (kept && HASHED.test(url.pathname)) return kept;
  if (!kept && HASHED.test(url.pathname)) {
    let pending = inflightFiles.get(event.request.url);
    if (!pending) {
      const saving = fetch(event.request).then(async (res) => {
        if (res.ok) await cache.put(event.request, res.clone());
        return res;
      });
      pending = saving.finally(() => {
        inflightFiles.delete(event.request.url);
      });
      inflightFiles.set(event.request.url, pending);
      event.waitUntil(pending.catch(() => undefined));
    }
    return pending.then((res) => (typeof res?.clone === "function" ? res.clone() : res));
  }
  const fresh = fetch(event.request).then((res) => {
    if (res.ok) event.waitUntil(cache.put(event.request, res.clone()));
    return res;
  });
  if (!kept) return fresh;
  event.waitUntil(fresh.catch(() => undefined));
  return kept;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (NOT_OURS.some((prefix) => url.pathname.startsWith(prefix))) return;
  // /version.json says which release answers now (scripts/version.ts): a kept copy would say which one answered once.
  if (url.pathname === "/sw.js" || url.pathname === "/precache.json" || url.pathname === "/version.json") return;
  if (request.mode === "navigate") event.respondWith(page(event));
  else if (FRESH.some((prefix) => url.pathname.startsWith(prefix))) event.respondWith(fresh(event));
  else event.respondWith(file(event));
});
