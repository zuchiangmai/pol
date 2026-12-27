const KEPT = "pol-page-v2";
const ANY = { ignoreVary: true };
const NOT_OURS = ["/.pol-software/", "/.well-known/", "/plugins/entries/", "/directory/", "/health/whoop/app", "/legal/", "/@"];
const HASHED = /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/;
const CITY_ASSET = /^\/(?:favicon\.ico|apple-touch-icon(?:-precomposed)?\.png|icon-(?:180|192|512)\.png|manifest\.webmanifest)$/;
const PRECACHE_CONCURRENCY = 4;
const REFRESH_SHELL_MS = 10000;
const RELOAD_MS = 5000;
const STAGE_HEALTH_MS = 20000;
const FAILED_MS = 10 * 60 * 1000;
const TRIAL_MS = 60 * 1000;
const HEALTH = "@pol-view/health";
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

const RELEASE = self.__POL_RELEASE__;
const INDEX = "/.pol-software/index";
const PLUGINS_INDEX = "/.pol-software/plugin-overrides";
const shell = (id) => `/.pol-software/${id}`;
const health = self.__POL_HEALTH_ASSETS__ ?? {};
const manifest = {
  boot: self.__POL_BOOT_ASSETS__ ?? {},
  files: { ...self.__POL_MODULE_ASSETS__, ...health },
  modules: { ...self.__POL_MODULES__, ...(Object.keys(health).length ? { [HEALTH]: Object.keys(health) } : {}) },
  lazy: self.__POL_LAZY__ ?? [],
};

async function catalog(cache) {
  const stored = await cache.match(INDEX);
  return stored ? stored.json() : { versions: {} };
}

async function pluginOverrides(cache) {
  const stored = await cache.match(PLUGINS_INDEX);
  return stored ? stored.json() : { plugins: {} };
}

function retainPluginOverrides(overrides, garbage) {
  for (const plugin of Object.values(overrides.plugins ?? {})) {
    for (const path of Object.keys(plugin.files ?? {})) garbage.delete(path);
  }
}

let writing = Promise.resolve();

function update(change) {
  const result = writing.then(async () => {
    const cache = await caches.open(KEPT);
    const state = await catalog(cache);
    const garbage = new Set();
    const value = await change(cache, state, garbage);
    await cache.put(INDEX, Response.json(state));
    if (garbage.size) {
      retainPluginOverrides(await pluginOverrides(cache), garbage);
      for (const request of await cache.keys()) {
        if (garbage.has(new URL(request.url).pathname)) await cache.delete(request, ANY);
      }
    }
    return value;
  });
  writing = result.catch(() => undefined);
  return result;
}

function digest(version, path) {
  return version.boot[path] ?? version.files[path];
}

async function verify(res, path, expected) {
  if (!res || !(await usableReleaseFile(path, res))) return false;
  const hash = await crypto.subtle.digest("SHA-256", await res.clone().arrayBuffer());
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(hash)))}` === expected;
}

async function releaseFile(cache, request, integrity) {
  const path = new URL(request.url).pathname;
  const kept = await cache.match(request, ANY);
  if (await verify(kept, path, integrity).catch(() => false)) return kept;
  const key = request.url + integrity;
  let pending = inflightFiles.get(key);
  if (!pending) {
    const read = async (reload) => {
      const res = await fetch(request, { integrity, ...(reload ? { cache: "reload" } : {}) });
      return (await usableReleaseFile(path, res)) ? res : Response.error();
    };
    pending = (async () => {
      let res;
      if (kept || manifest.boot[path]) res = await read(Boolean(kept));
      else {
        res = await read(false).catch(() => Response.error());
        if (!res.ok) res = await read(true);
      }
      if (res.ok) await cache.put(request, res.clone());
      return res;
    })().finally(() => inflightFiles.delete(key));
    inflightFiles.set(key, pending);
  }
  return (await pending).clone();
}

function paths(version, pins) {
  const lazy = new Set(version.lazy);
  const files = new Set();
  for (const [id, full] of Object.entries(pins)) {
    const entries = version.modules[id];
    if (!Array.isArray(entries) || !entries.length) throw new Error(`Unknown module ${id}`);
    for (const path of entries) if (full || !lazy.has(path)) files.add(path);
  }
  return files;
}

async function ensure(cache, version, files) {
  const next = files.values();
  const batch = async () => {
    for (const path of next) {
      const integrity = digest(version, path);
      if (!integrity || !(await releaseFile(cache, new Request(path), integrity)).ok) throw new Error(`Missing asset ${path}`);
    }
  };
  const results = await Promise.allSettled(Array.from({ length: Math.min(files.size, PRECACHE_CONCURRENCY) }, batch));
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
}

function required(version) {
  const { [HEALTH]: _, ...pins } = version.pins;
  return new Set([...Object.keys(version.boot), ...paths(version, pins)]);
}

function healthFiles(version) {
  return version?.pins?.[HEALTH] ? paths(version, { [HEALTH]: true }) : new Set();
}

function blocked(state, release) {
  return state.failed === release && Date.now() - (state.failedAt ?? 0) < FAILED_MS;
}

function trying(state) {
  return Boolean(state.tried) && Date.now() - (state.triedAt ?? 0) < TRIAL_MS;
}

function markFailed(state, release) {
  state.failed = release;
  state.failedAt = Date.now();
}

async function offlineHealth(cache, state, first) {
  const present = new Set((await cache.keys()).map((key) => new URL(key.url).pathname));
  for (const id of [first, state.current, state.previous]) {
    const files = healthFiles(state.versions[id]);
    if (!files.size || ![...files].every((path) => present.has(path))) continue;
    const kept = await cache.match(shell(id), ANY);
    if (await isSharedShell(kept, id)) return kept;
  }
}

function inheritedPins(state, version) {
  const pins = state.versions[state.current]?.pins ?? {};
  return Object.fromEntries(Object.entries(pins).filter(([id]) => Object.hasOwn(version.modules, id)));
}

function collectUnused(state, garbage) {
  for (const other of Object.values(state.versions)) {
    for (const path of [...required(other), ...healthFiles(other)]) garbage.delete(path);
  }
}

async function stage() {
  const cache = await caches.open(KEPT);
  const res = await within(REFRESH_SHELL_MS, fetch(new Request("/", { cache: "reload" })));
  if (!RELEASE || !(await isSharedShell(res, RELEASE))) throw new Error("Mismatched release shell");
  const state = await catalog(cache);
  const pins = inheritedPins(state, manifest);
  const next = { ...manifest, pins, clients: [] };
  await ensure(cache, next, required(next));
  await within(STAGE_HEALTH_MS, ensure(cache, next, healthFiles(next))).catch(() => undefined);
  await cache.put(shell(RELEASE), res);
  await cache.put(`${shell(RELEASE)}/pins`, Response.json(pins));
  await self.skipWaiting();
}

async function activate(cache, state) {
  const pins = await (await cache.match(`${shell(RELEASE)}/pins`)).json();
  const clients = state.versions[RELEASE]?.clients ?? [];
  state.versions[RELEASE] = { ...manifest, pins, clients };
  state.candidate = RELEASE !== state.current ? RELEASE : undefined;
  state.tried = false;
}

async function prune(state, garbage) {
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const live = new Set(clients.map((client) => client.id));
  for (const [id, version] of Object.entries(state.versions)) {
    version.clients = version.clients.filter((client) => live.has(client));
    if (version.clients.length || [state.current, state.previous, state.candidate, RELEASE].includes(id)) continue;
    for (const path of [...Object.keys(version.boot), ...Object.keys(version.files), shell(id), `${shell(id)}/pins`]) garbage.add(path);
    delete state.versions[id];
  }
  const releases = Object.values(state.versions);
  for (const version of releases) {
    for (const path of garbage) if (digest(version, path)) garbage.delete(path);
  }
  if (clients.every((client) => releases.some((version) => version.clients.includes(client.id)))) {
    await caches.delete("pol-page-v1").catch(() => undefined);
  }
}

async function promote(cache, state, release) {
  const html = await cache.match(shell(release), ANY);
  if (!(await isSharedShell(html, release))) throw new Error("Missing release shell");
  await cache.put("/", html);
  state.current = release;
  delete state.candidate;
  if (state.failed === release) delete state.failed;
}

async function command({ type, release, ids }, client) {
  if (type === "pol:install" && Array.isArray(ids) && ids.includes(HEALTH)) {
    const cache = await caches.open(KEPT);
    const version = (await catalog(cache)).versions[release];
    if (version?.modules[HEALTH]) await ensure(cache, version, paths(version, { [HEALTH]: true }));
  }
  return update(async (cache, state, garbage) => {
    const version = state.versions[release];
    if (type === "pol:failed") {
      if (!release) throw new Error("Missing release");
      if (client && version && !version.clients.includes(client)) version.clients.push(client);
      const ahead = release === state.candidate || !version?.pins;
      const fallback = ahead ? state.current : release === state.current ? state.previous : undefined;
      if (!fallback) {
        if (!version?.pins) {
          markFailed(state, release);
          await cache.put(INDEX, Response.json(state));
        }
        throw new Error("No previous release");
      }
      const old = state.versions[fallback];
      if (ids && !ids.some((id) => Object.hasOwn(old.pins, id) && old.modules[id][0] !== version?.modules[id]?.[0])) {
        throw new Error("No previous plugin version");
      }
      markFailed(state, release);
      await ensure(cache, old, required(old));
      await promote(cache, state, fallback);
      if (state.previous === fallback) delete state.previous;
      return;
    }
    if (!version?.pins) throw new Error("Missing release");
    if (client && !version.clients.includes(client)) version.clients.push(client);
    if (type === "pol:ready") {
      if (release === state.candidate || (release === RELEASE && release !== state.current && !blocked(state, release))) {
        state.previous = state.current;
        await promote(cache, state, release);
      }
      if (release !== state.current && release !== state.previous) throw new Error("Inactive release");
      if (state.failed === release) delete state.failed;
      await prune(state, garbage);
    } else {
      if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== "string" || !Object.hasOwn(version.modules, id)))
        throw new Error("Unknown modules");
      const requested = Object.fromEntries(ids.map((id) => [id, type !== "pol:open"]));
      if (type === "pol:uninstall") {
        for (const id of ids) delete version.pins[id];
        for (const path of paths(version, requested)) garbage.add(path);
        collectUnused(state, garbage);
      } else {
        await ensure(cache, version, paths(version, requested));
        for (const id of ids) version.pins[id] ||= requested[id];
      }
    }
  });
}

function updatePluginOverride({ name, rev, modules, files, lazy, descriptor }) {
  return update(async (cache, state, garbage) => {
    if (typeof name !== "string" || !name || typeof rev !== "string" || !rev) throw new Error("Invalid plugin update");
    if (!modules || typeof modules !== "object" || !files || typeof files !== "object") throw new Error("Invalid plugin update");
    const filePaths = Object.keys(files);
    if (!filePaths.length) throw new Error("Empty plugin update");
    const nextLazy = Array.isArray(lazy) ? lazy.filter((item) => typeof item === "string") : [];
    const synthetic = { boot: {}, files, modules, lazy: nextLazy };
    await ensure(cache, synthetic, new Set(filePaths));
    const overrides = await pluginOverrides(cache);
    const previous = overrides.plugins?.[name];
    overrides.plugins = { ...(overrides.plugins ?? {}), [name]: { rev, modules, files, lazy: nextLazy } };
    await cache.put(PLUGINS_INDEX, Response.json(overrides));
    const activeVersion = state.current ? state.versions[state.current] : undefined;
    if (activeVersion) {
      const superseded = new Set(Object.keys(previous?.files ?? {}).filter((oldPath) => !Object.hasOwn(files, oldPath)));
      for (const oldPath of superseded) delete activeVersion.files[oldPath];
      activeVersion.modules = { ...activeVersion.modules, ...modules };
      activeVersion.files = { ...activeVersion.files, ...files };
      activeVersion.lazy = [...new Set([...(activeVersion.lazy ?? []).filter((item) => !superseded.has(item)), ...nextLazy])];
    }
    if (descriptor && typeof descriptor === "object" && descriptor.name === name) {
      const keptCatalog = await (await cache.match("/plugins/index.json", ANY))?.json().catch(() => undefined);
      const baseCatalog =
        keptCatalog && typeof keptCatalog === "object" && Array.isArray(keptCatalog.plugins)
          ? keptCatalog
          : { abi: typeof descriptor.abi === "number" ? descriptor.abi : 1, plugins: [] };
      const mergedPlugins = [...baseCatalog.plugins.filter((item) => item?.name !== name), descriptor].sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      );
      await cache.put("/plugins/index.json", Response.json({ ...baseCatalog, plugins: mergedPlugins }));
    }
    if (previous?.files) {
      for (const oldPath of Object.keys(previous.files)) {
        if (!Object.hasOwn(files, oldPath)) garbage.add(oldPath);
      }
      collectUnused(state, garbage);
    }
  });
}

self.addEventListener("install", (event) => event.waitUntil(stage()));

self.addEventListener("message", (event) => {
  const type = event.data?.type;
  if (type === "pol:refresh") {
    event.waitUntil(Promise.resolve(self.registration?.update?.()).catch(() => undefined));
    return;
  }
  if (type === "pol:plugin-update") {
    const reply = (ack) => event.ports?.[0]?.postMessage(ack);
    event.waitUntil(
      updatePluginOverride(event.data).then(
        () => reply({ ok: true }),
        (error) => reply({ ok: false, error: error.message }),
      ),
    );
    return;
  }
  if (!["pol:ready", "pol:failed", "pol:open", "pol:install", "pol:uninstall"].includes(type)) return;
  const reply = (ack) => event.ports?.[0]?.postMessage(ack);
  event.waitUntil(
    command(event.data, event.source?.id).then(
      () => reply({ ok: true }),
      (error) => reply({ ok: false, error: error.message }),
    ),
  );
});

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

function releaseOf(html) {
  const marker = /<script[^>]*id=["']boot-assets["'][^>]*>([^<]+)<\/script>/.exec(html);
  try {
    const release = marker ? JSON.parse(marker[1])?.release : undefined;
    return typeof release === "string" && release !== "" ? release : undefined;
  } catch {
    return undefined;
  }
}

function sameRelease(html, release) {
  return !release || releaseOf(html) === release;
}

async function isSharedShell(res, release) {
  const html = await readShellHtml(res);
  return (
    typeof html === "string" &&
    sameRelease(html, release) &&
    html.includes('id="app"') &&
    !html.includes('id="city-entry"') &&
    !html.includes("data-pol-ssr") &&
    !isRoutePreviewHtml(html)
  );
}

async function fetchAndCacheShell(cache, release) {
  try {
    const res = await within(REFRESH_SHELL_MS, fetch(new Request("/", { cache: "reload" })));
    if (await isSharedShell(res, release)) {
      await cache.put("/", res.clone());
    }
  } catch {}
}

function isStaticAssetPath(pathname) {
  return (
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/near/") ||
    /\.(?:webmanifest|json|css|js|mjs|wasm|png|svg|ico|pfb|ttf|bcmap)$/i.test(pathname)
  );
}

function isDirectDocumentPath(pathname) {
  return /\.(?:xml|md|txt)$/i.test(pathname) || /(?:^|\/)feed\.json$/i.test(pathname);
}

function isSameOriginResponse(res) {
  if (typeof res?.url !== "string" || res.url === "") return true;
  try {
    return new URL(res.url, self.location.origin).origin === self.location.origin;
  } catch {
    return false;
  }
}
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
      if (RELEASE) await update(activate);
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

async function cachedPage(cache, state) {
  if (state.candidate && !blocked(state, state.candidate) && (!trying(state) || !state.current)) {
    const next = await cache.match(shell(state.candidate), ANY);
    if (await isSharedShell(next, state.candidate)) {
      if (!state.current) return { kept: next, wonTrial: true };
      const trial = await update(async (store, latest, garbage) => {
        if (latest.candidate !== state.candidate || trying(latest)) return false;
        const candidate = latest.versions[latest.candidate];
        for (const path of paths(candidate, candidate.pins)) garbage.add(path);
        candidate.pins = inheritedPins(latest, candidate);
        await ensure(store, candidate, required(candidate));
        collectUnused(latest, garbage);
        latest.tried = true;
        latest.triedAt = Date.now();
        return true;
      }).catch(() => false);
      if (trial) return { kept: next, wonTrial: true };
    }
  }
  if (state.previous && state.current) {
    const current = state.versions[state.current];
    const present = new Set((await cache.keys()).map((key) => new URL(key.url).pathname));
    const missing = new Set(Object.keys(current.boot).filter((path) => !present.has(path)));
    if (missing.size) {
      try {
        await ensure(cache, current, missing);
      } catch {
        await command({ type: "pol:failed", release: state.current }).catch(() => undefined);
        return { kept: await cache.match("/", ANY), wonTrial: false };
      }
    }
  }
  const active = await cache.match("/", ANY);
  if (await isSharedShell(active, state.current)) return { kept: active, wonTrial: false };
  if (active) await cache.delete("/", ANY);
  for (const id of [state.current, state.previous]) {
    if (!id) continue;
    const backup = await cache.match(shell(id), ANY);
    if (await isSharedShell(backup, id)) return { kept: backup, wonTrial: false };
  }
  return { kept: undefined, wonTrial: false };
}

async function page(event) {
  const url = new URL(event.request.url);
  if (isDirectDocumentPath(url.pathname)) {
    return fetch(event.request);
  }
  const cache = await caches.open(KEPT);
  const state = await catalog(cache);
  const { kept, wonTrial } = isStaticAssetPath(url.pathname) ? { kept: undefined, wonTrial: false } : await cachedPage(cache, state);
  const isReload =
    event.request.isReloadNavigation === true ||
    event.request.cache === "no-cache" ||
    event.request.cache === "reload" ||
    event.request.cache === "no-store";
  const reading = /^\/archive\/(?:c\/[a-z0-9_-]+\/)?b\/[a-z0-9_-]+\/?$/.test(url.pathname);
  const liveRoute =
    reading ||
    url.pathname === "/health" ||
    url.pathname.startsWith("/health/") ||
    /^\/events\/[a-z0-9_-]+\/upload\/?$/.test(url.pathname) ||
    /^\/archive\/e\/[a-z0-9_-]+\/?$/.test(url.pathname);
  const preview = liveRoute || isReload;
  if (kept && !preview) return kept;
  const timeoutMs = reading ? 15000 : !kept ? 3000 : isReload ? RELOAD_MS : 1500;
  try {
    let res = await within(timeoutMs, fetch(event.request));
    if (reading && isSameOriginResponse(res) && res.headers.get("x-pol-article") === "1") return res;
    if (res.ok && !isHtml(res) && !isStaticAssetPath(url.pathname)) {
      res = await within(timeoutMs, fetch(new Request(event.request.url, { cache: "reload" })));
    }
    if (res.ok && !isHtml(res) && isStaticAssetPath(url.pathname)) return res;
    if ((res.status === 404 || res.status === 410) && isSameOriginResponse(res)) return res;
    const html = await readShellHtml(res);
    const activeRelease = state.current ?? RELEASE;
    const rel = html ? releaseOf(html) : undefined;
    if (!html?.includes('id="app"') || (activeRelease && !rel)) return kept ?? res;
    if ((rel && blocked(state, rel)) || (!isReload && rel && state.candidate === rel && !wonTrial)) {
      return kept ?? res;
    }
    if (rel && rel !== activeRelease) {
      event.waitUntil(Promise.resolve(self.registration?.update?.()).catch(() => undefined));
      return res;
    }
    if (await isSharedShell(res, activeRelease)) {
      event.waitUntil(cache.put("/", res.clone()));
    } else if (!kept) {
      event.waitUntil(fetchAndCacheShell(cache, activeRelease));
    }
    return res;
  } catch {
    const health = url.pathname === "/health" || url.pathname.startsWith("/health/");
    const whole =
      health && kept ? await offlineHealth(cache, state, wonTrial ? state.candidate : undefined).catch(() => undefined) : undefined;
    return whole ?? kept ?? Response.error();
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

async function pluginIndex(event) {
  const cache = await caches.open(KEPT);
  const usable = (res) => {
    const type = res?.headers?.get?.("content-type")?.toLowerCase();
    return Boolean(res?.ok && type?.includes("application/json"));
  };
  const fresh = await within(3000, fetch(event.request)).catch(() => undefined);
  if (usable(fresh)) {
    event.waitUntil(cache.put("/plugins/index.json", fresh.clone()).catch(() => undefined));
    return fresh;
  }
  const kept = await cache.match("/plugins/index.json", ANY);
  if (usable(kept)) return kept;
  return fresh ?? Response.error();
}

async function file(event) {
  const cache = await caches.open(KEPT);
  const url = new URL(event.request.url);
  let integrity = digest(manifest, url.pathname);
  if (!integrity && url.pathname.startsWith("/assets/")) {
    if (url.pathname.startsWith("/assets/plugins/")) {
      const { plugins } = await pluginOverrides(cache);
      for (const plugin of Object.values(plugins ?? {})) {
        integrity = plugin.files?.[url.pathname];
        if (integrity) break;
      }
    }
    if (!integrity) {
      const { versions } = await catalog(cache);
      for (const version of Object.values(versions)) {
        integrity = digest(version, url.pathname);
        if (integrity) break;
      }
    }
  }
  if (integrity) return releaseFile(cache, event.request, integrity);
  const kept = await cache.match(event.request, ANY);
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
  else if (url.pathname === "/plugins/index.json") event.respondWith(pluginIndex(event));
  else if (request.mode === "navigate") event.respondWith(page(event));
  else if (isDirectDocumentPath(url.pathname) && !url.pathname.startsWith("/assets/") && !url.pathname.startsWith("/near/")) return;
  else event.respondWith(file(event));
});
