const KEPT = "pol-page-v1";
const ANY = { ignoreVary: true };
const NOT_OURS = ["/.well-known/", "/directory/", "/health/whoop/app", "/legal/"];
const HASHED = /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/;
const ON_DEMAND = /^\/assets\/(?:l10n|ondemand)\/|^\/near\//;
const DEFERRED_ROUTE = /^\/assets\/routes\//;
const CITY_ASSET = /^\/(?:favicon\.ico|apple-touch-icon(?:-precomposed)?\.png|icon-(?:180|192|512)\.png|manifest\.webmanifest)$/;
const PRECACHE_CONCURRENCY = 4;
const IDLE_ROUTE_CONCURRENCY = 2;
const NAVIGATION_KEEP_DELAY_MS = 1200;
const REFRESH_SHELL_MS = 10000;
const inflightFiles = new Map();

async function usableReleaseFile(path, res) {
  if (res.status !== 200 || res.redirected || !res.body) return false;
  const type = res.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (type === "text/html") return false;
  if (path.endsWith(".css") && type !== "text/css") return false;
  if (path.endsWith(".js") && !/^(text|application)\/(java|ecma)script$/.test(type)) return false;
  const size = res.headers.get("content-length");
  if (size !== null && !res.headers.has("content-encoding")) return Number(size) > 0;
  const reader = res.clone().body.getReader();
  try {
    const first = await reader.read();
    return !first.done && first.value.byteLength > 0;
  } catch {
    return false;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

function releaseIntegrity(path) {
  return self.__POL_BOOT_ASSETS__?.[path] ?? self.__POL_MODULE_ASSETS__?.[path];
}

async function matchesModule(path, response) {
  const expected = self.__POL_MODULE_ASSETS__?.[path];
  if (!expected) return true;
  const hash = await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer());
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(hash)))}` === expected;
}

function loadReleaseFile(cache, request, path, integrity, replace = false) {
  const active = inflightFiles.get(request.url);
  if (active) return active;
  const read = async (reload) => {
    const res = await fetch(request, { integrity, ...(reload ? { cache: "reload" } : {}) });
    return (await usableReleaseFile(path, res)) ? res : Response.error();
  };
  const pending = read(replace)
    .catch((error) => {
      if (replace || !self.__POL_MODULE_ASSETS__?.[path]) throw error;
      return Response.error();
    })
    .then(async (first) => {
      const res = !first.ok && !replace && self.__POL_MODULE_ASSETS__?.[path] ? await read(true) : first;
      if (!res.ok) return res;
      await cache.put(request, res.clone()).catch(() => undefined);
      return res;
    })
    .finally(() => inflightFiles.delete(request.url));
  inflightFiles.set(request.url, pending);
  return pending;
}

async function addInBatches(cache, paths, concurrency = PRECACHE_CONCURRENCY) {
  let index = 0;
  const worker = async () => {
    while (index < paths.length) {
      const path = paths[index++];
      const integrity = releaseIntegrity(path);
      if (integrity) {
        await loadReleaseFile(cache, new Request(path), path, integrity).catch(() => undefined);
        continue;
      }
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

async function readShellHtml(res) {
  if (!res?.ok || !isHtml(res)) return null;
  if (typeof res.url === "string" && res.url !== "") {
    try {
      if (new URL(res.url, self.location.origin).origin !== self.location.origin) return null;
    } catch {
      return null;
    }
  }
  if (typeof res.clone === "function") {
    const copy = res.clone();
    if (typeof copy?.text === "function") {
      return copy.text().catch(() => "");
    }
  }
  if (typeof res.body === "string") {
    return res.body;
  }
  return null;
}

function isRoutePreviewHtml(html) {
  if (/<meta\s+name=["']author["']\b/i.test(html)) return true;
  const canonical = /<link\s+[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/i.exec(html)?.[1];
  if (!canonical) return false;
  try {
    return new URL(canonical, self.location.origin).pathname !== "/";
  } catch {
    return true;
  }
}

async function isPolShell(res) {
  const html = await readShellHtml(res);
  return typeof html === "string" && html.includes('id="app"');
}

async function isSharedShell(res) {
  const html = await readShellHtml(res);
  return typeof html === "string" && html.includes('id="app"') && !html.includes("data-pol-ssr") && !isRoutePreviewHtml(html);
}

async function fetchAndCacheShell(cache) {
  try {
    const res = await within(REFRESH_SHELL_MS, fetch(new Request("/", { cache: "reload" })));
    if (await isSharedShell(res)) {
      await cache.put("/", res.clone());
    }
  } catch {}
}

async function keptShell(cache) {
  const kept = await cache.match("/", ANY);
  if (!kept) return undefined;
  if (await isSharedShell(kept)) return kept;
  if (typeof cache.delete === "function") {
    await Promise.resolve(cache.delete("/")).catch(() => undefined);
  }
  return undefined;
}

function isStaticAssetPath(pathname) {
  return (
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/near/") ||
    /\.(?:webmanifest|json|css|js|mjs|wasm|png|svg|ico|pfb|ttf|bcmap)$/i.test(pathname)
  );
}

async function readPrecacheList() {
  const listed = await fetch("/precache.json", { cache: "no-store" })
    .then((res) => (res.ok ? res.json() : []))
    .catch(() => []);
  const files = Array.isArray(listed) ? listed.filter((path) => typeof path === "string") : [];
  if (files.length > 0) lastListedFiles = files;
  return files;
}

async function runKeepRelease(pageFresh) {
  const cache = await caches.open(KEPT);
  const files = await readPrecacheList();
  if (!pageFresh) {
    await fetchAndCacheShell(cache);
  }
  const held = new Set((await cache.keys()).map((request) => request.url));
  const here = (path) => new URL(path, self.location.origin).href;
  const hasNewRelease = !pageFresh || files.some((path) => HASHED.test(path) && !held.has(here(path)));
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
  if (files.length === 0) return;
  const protectOpenPages = pageFresh || (await self.clients?.matchAll?.({ type: "window", includeUncontrolled: true }))?.length > 0;
  const wanted = new Set(["/", "/favicon.ico", ...files].map(here));
  for (const request of await cache.keys()) {
    if (wanted.has(request.url)) continue;
    if (protectOpenPages && HASHED.test(new URL(request.url, self.location.origin).pathname)) continue;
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
      .then((cache) => fetchAndCacheShell(cache))
      .then(() => keepRelease(true));
    if (typeof event.waitUntil === "function") event.waitUntil(work);
  }
});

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
  const url = new URL(request.url);
  if (url.pathname.startsWith("/@")) {
    await fetchAndCacheShell(cache);
    await scheduleKeepRelease();
    return undefined;
  }
  let res = await within(REFRESH_SHELL_MS, fetch(request));
  if (res.ok && !isHtml(res) && !isStaticAssetPath(url.pathname)) {
    res = await within(REFRESH_SHELL_MS, fetch(new Request(request.url, { cache: "reload" })));
  }
  if (await isSharedShell(res)) {
    await cache.put("/", res.clone());
    await scheduleKeepRelease();
    return res;
  }
  if (await isPolShell(res)) {
    await fetchAndCacheShell(cache);
    await scheduleKeepRelease();
  }
  return res;
}

async function page(event) {
  const cache = await caches.open(KEPT);
  const url = new URL(event.request.url);
  const personal = url.pathname.startsWith("/@");
  const forceNetwork = personal || event.request.cache === "reload" || event.request.cache === "no-store";
  const kept = forceNetwork ? undefined : await keptShell(cache);
  if (kept) {
    event.waitUntil(refreshShell(cache, event.request).catch(() => undefined));
    return kept;
  }
  try {
    let res = await within(3000, fetch(event.request));
    if (res.ok && !isHtml(res) && !isStaticAssetPath(url.pathname)) {
      res = await within(3000, fetch(new Request(event.request.url, { cache: "reload" })));
    }
    if (res.ok && !isHtml(res) && isStaticAssetPath(url.pathname)) {
      return res;
    }
    if (!res.ok || !(await isPolShell(res))) {
      return (await keptShell(cache)) ?? res;
    }
    if (await isSharedShell(res)) {
      event.waitUntil(cache.put("/", res.clone()));
    } else {
      event.waitUntil(keptShell(cache).then((clean) => (clean ? undefined : fetchAndCacheShell(cache))));
    }
    event.waitUntil(scheduleKeepRelease());
    return res;
  } catch {
    return (await keptShell(cache)) ?? Response.error();
  }
}

async function cityAsset(event, url) {
  const cache = await caches.open(KEPT);
  const path = url.pathname.startsWith("/apple-touch-icon") ? "/icon-180.png" : url.pathname;
  const key = url.origin + path;
  const usable = (res) => {
    const type = res?.headers?.get?.("content-type")?.toLowerCase();
    return res?.ok && (path === "/manifest.webmanifest" ? type?.startsWith("application/manifest+json") : type?.startsWith("image/"));
  };
  const fresh = await within(3000, fetch(event.request)).catch(() => undefined);
  if (usable(fresh)) {
    event.waitUntil(cache.put(key, fresh.clone()).catch(() => undefined));
    return fresh;
  }
  const kept = await cache.match(key, ANY);
  if (usable(kept)) return kept;
  return Response.error();
}

async function file(event) {
  const cache = await caches.open(KEPT);
  const url = new URL(event.request.url);
  const kept = await cache.match(event.request, ANY);
  const integrity = releaseIntegrity(url.pathname);
  if (integrity) {
    if (kept && (await usableReleaseFile(url.pathname, kept)) && (await matchesModule(url.pathname, kept).catch(() => false))) return kept;
    const res = await loadReleaseFile(cache, event.request, url.pathname, integrity, Boolean(kept));
    return res.clone();
  }
  if (kept && HASHED.test(url.pathname)) return kept;
  const isCaptiveAsset = (res) => {
    const type = res?.headers?.get?.("content-type");
    return isStaticAssetPath(url.pathname) && typeof type === "string" && type.toLowerCase().includes("text/html");
  };
  if (!kept && HASHED.test(url.pathname)) {
    let pending = inflightFiles.get(event.request.url);
    if (!pending) {
      const saving = fetch(event.request).then(async (res) => {
        if (res.ok && !isCaptiveAsset(res)) await cache.put(event.request, res.clone());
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
    if (res.ok && !isCaptiveAsset(res)) event.waitUntil(cache.put(event.request, res.clone()));
    return res;
  });
  if (!kept) return fresh;
  if (event.request.cache === "reload") {
    return fresh.then(
      (res) => (!res || res.status >= 500 || isCaptiveAsset(res) ? kept : res),
      () => kept,
    );
  }
  event.waitUntil(fresh.catch(() => undefined));
  return kept;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/assets/") && url.searchParams.has("pol-boot-repair")) return;
  if (NOT_OURS.some((prefix) => url.pathname.startsWith(prefix))) return;
  if (
    url.pathname === "/sw.js" ||
    url.pathname === "/precache.json" ||
    url.pathname === "/version.json" ||
    url.pathname === "/release-assets.json"
  )
    return;
  if (CITY_ASSET.test(url.pathname)) event.respondWith(cityAsset(event, url));
  else if (request.mode === "navigate") event.respondWith(page(event));
  else event.respondWith(file(event));
});
