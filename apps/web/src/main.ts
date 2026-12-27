import { type App, boot } from "@pol/boot";
import { cachedCityLabel, crawlerGuardModule, isHealthStandalonePath, isReadOnlyCrawlerUa } from "@pol/bundle-page";
import { healthModules } from "@pol/bundle-page/health-modules";
import {
  type PluginCatalogPayload,
  type PluginDescriptor,
  parsePluginCatalog,
  type ShippedEntry,
  WEB_PLATFORM_ABI,
} from "@pol/contract/market";
import { setBootProgress } from "@pol/landing";
import { lang } from "@pol/locale/words";
import { profiles } from "@pol/profiles";
import {
  BootModuleError,
  breakOutOfStaleShell,
  createReleaseBridge,
  createStaleChunkRecovery,
  isDynamicImportError,
  isPageBusy,
  keepFresh,
  requireBootModule,
  type SoftwareAction,
} from "@pol/ui/fresh";
import type { PluginUpdatePayload } from "@pol/ui/release";
import type { Named, Running } from "@pol/ui-city/start";
import type { Context } from "cordis";
import {
  CITY,
  cityIndexFor,
  clearDirectoryReloadGuard,
  DEV,
  DIRECTORY,
  EXPLICIT_CITY_INDEX,
  HAS_EXPLICIT_ENV_DIRECTORY,
  HOST,
  LOCAL_HOST,
  rememberDirectory,
  resolveDirectory,
  syncAskedDirectory,
  USED_LOCAL_DEFAULT,
  validDirectoryUrl,
} from "./config.ts";

const standaloneHealth = isHealthStandalonePath(location.pathname);
const readOnlyCrawler = isReadOnlyCrawlerUa(typeof navigator === "undefined" ? undefined : navigator.userAgent);

setBootProgress(0.1);

const releaseId: string | undefined = JSON.parse(document.getElementById("boot-assets")?.textContent ?? "{}").release;
const sw = !DEV && !readOnlyCrawler && "serviceWorker" in navigator ? navigator.serviceWorker : undefined;
const workerPath = "/sw.js?files=2";
const registered = sw?.register(workerPath, { updateViaCache: "none" }).catch(() => undefined);
if (sw) {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void registered?.then((reg) => reg?.update()).catch(() => undefined);
  });
}
const sendWorkerMessage = async (
  message: Record<string, unknown>,
  options: { readonly allowMissing?: boolean; readonly controlOnly?: boolean } = {},
): Promise<void> => {
  if (DEV || readOnlyCrawler) return;
  if (!sw) {
    if (!options.allowMissing) throw new Error("Offline storage unavailable");
    return;
  }
  let port: MessagePort | undefined;
  let timeout: number | undefined;
  const pending = new AbortController();
  try {
    await new Promise<void>((resolve, reject) => {
      timeout = window.setTimeout(() => reject(new Error("Software storage did not respond")), 30000);
      let watched: ServiceWorker | undefined;
      const check = () => {
        if (pending.signal.aborted) return;
        if (!watched || watched.state === "redundant") {
          if (options.allowMissing) resolve();
          else reject(new Error("Offline storage unavailable"));
        } else if (watched.state === "activated") {
          if (options.controlOnly) return resolve();
          watched.removeEventListener("statechange", check);
          const channel = new MessageChannel();
          port = channel.port1;
          port.onmessage = ({ data }) => (data?.ok ? resolve() : reject(new Error(data?.error ?? "Software storage failed")));
          watched.postMessage(message, [channel.port2]);
        }
      };
      const watch = (worker?: ServiceWorker | null) => {
        if (worker && watched === worker) return;
        watched?.removeEventListener("statechange", check);
        port?.close();
        watched = worker ?? undefined;
        watched?.addEventListener("statechange", check, { signal: pending.signal });
        check();
      };
      sw.addEventListener("controllerchange", () => watch(sw.controller), { signal: pending.signal });
      if (sw.controller) return watch(sw.controller);
      void registered?.then((reg) => watch(sw.controller ?? reg?.active ?? reg?.installing ?? reg?.waiting)).catch(reject);
    });
  } finally {
    pending.abort();
    clearTimeout(timeout);
    port?.close();
  }
};

const software = async (action: SoftwareAction, ids?: string[]): Promise<void> => {
  if (DEV || readOnlyCrawler) return;
  if (!sw || !releaseId) {
    if (action === "install") throw new Error("Offline storage unavailable");
    return;
  }
  await sendWorkerMessage(
    { type: `pol:${action}`, release: releaseId, ids },
    { allowMissing: action === "open", controlOnly: action === "control" },
  );
};

const updateSwPlugin = async (payload: PluginUpdatePayload): Promise<void> => {
  if (DEV || readOnlyCrawler || !sw) return;
  await sendWorkerMessage({ type: "pol:plugin-update", ...payload });
};

const fetchInitialPluginCatalog = async (): Promise<PluginCatalogPayload> => {
  try {
    const res = await fetch("/plugins/index.json", { cache: "no-cache" });
    if (!res.ok) return { abi: WEB_PLATFORM_ABI, plugins: [] };
    const copy = !DEV && !readOnlyCrawler && "caches" in globalThis ? res.clone() : undefined;
    const parsed = parsePluginCatalog(await res.json());
    if (!parsed || parsed.abi !== WEB_PLATFORM_ABI) return { abi: WEB_PLATFORM_ABI, plugins: [] };
    if (copy) {
      void globalThis.caches
        .open("pol-page-v2")
        .then((cache) => cache.put("/plugins/index.json", copy))
        .catch(() => undefined);
    }
    return parsed;
  } catch {
    return { abi: WEB_PLATFORM_ABI, plugins: [] };
  }
};

const pluginBootMaps = (plugins: readonly PluginDescriptor[]) => {
  const entries: Record<string, string> = {};
  const integrity: Record<string, string> = {};
  const external: Record<string, readonly string[]> = {};
  for (const plugin of plugins) {
    for (const [id, url] of Object.entries(plugin.entries)) entries[id] = url;
    for (const [path, info] of Object.entries(plugin.files)) integrity[path] = info.integrity;
    for (const [id, specs] of Object.entries(plugin.external)) external[id] = specs;
  }
  return { entries, integrity, external };
};

const mergeShippedEntries = (shellEntries: readonly ShippedEntry[], plugins: readonly PluginDescriptor[]): ShippedEntry[] => {
  const byName = new Map<string, ShippedEntry>();
  for (const entry of shellEntries) byName.set(entry.name, entry);
  for (const plugin of plugins) byName.set(plugin.shipped.name, plugin.shipped);
  return [...byName.values()];
};
const storage = ((): Storage | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
})();

const session = ((): Storage | undefined => {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
})();

breakOutOfStaleShell(location, sw, session);

let quietBoot: (() => void) | undefined;
const FRESH_TARGET_KEY = "pol.fresh-target";
const buildCommit = typeof __POL_COMMIT__ === "string" ? __POL_COMMIT__ : "";
const buildVersion = typeof __POL_VERSION__ === "string" ? __POL_VERSION__ : "dev";

const releaseBridge = createReleaseBridge({ sw, workerPath, doc: document, software });

const rollback = (ids?: string[]): void => {
  if (!sw || !releaseId) return;
  if (buildCommit) {
    try {
      session?.setItem(FRESH_TARGET_KEY, buildCommit);
    } catch {}
  }
  void software("failed", ids)
    .then(() => {
      quietBoot?.();
      location.reload();
    })
    .catch(() => undefined);
};

const failed = (err: unknown): void => {
  const missing = err instanceof BootModuleError;
  const loading = isDynamicImportError(err);
  const kind = missing || loading ? "files" : "unknown";
  const stage = missing ? err.stage : loading ? "modules" : "startup";
  const cause = missing && err.cause instanceof Error ? err.cause : err;
  const name = cause instanceof Error ? cause.name : "Error";
  window.dispatchEvent(new CustomEvent("pol:boot-error", { detail: { kind, stage, name, lang: lang() } }));
  setBootProgress("failed");
  rollback();
  if (DEV) console.error("Pol startup", err);
};
let acceptsRelease: ((served: { version: string; commit: string }) => boolean) | undefined;
let pendingLiveCommit = "";
const isCurrentRelease = async (): Promise<boolean> => {
  const res = await fetch("/version.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`version.json ${res.status}`);
  const live: unknown = await res.json();
  if (typeof live !== "object" || live === null) return true;
  const commit = "commit" in live ? live.commit : undefined;
  const dirty = "dirty" in live ? live.dirty : undefined;
  if (typeof commit !== "string" || commit === "" || dirty === true) return true;
  const version = "version" in live && typeof live.version === "string" ? live.version : buildVersion;
  const current = acceptsRelease?.({ version, commit }) ?? commit === buildCommit;
  if (current) {
    pendingLiveCommit = "";
    try {
      session?.removeItem(FRESH_TARGET_KEY);
    } catch {}
    return true;
  }
  try {
    if (session?.getItem(FRESH_TARGET_KEY) === commit) return true;
  } catch {}
  pendingLiveCommit = commit;
  return false;
};

if (sw) {
  keepFresh({
    sw,
    doc: document,
    reload: () => {
      if (pendingLiveCommit) {
        try {
          session?.setItem(FRESH_TARGET_KEY, pendingLiveCommit);
        } catch {}
      }
      quietBoot?.();
      location.reload();
    },
    ...(buildCommit ? { isCurrent: isCurrentRelease } : {}),
  });
}

const refreshShellCache = async (): Promise<void> => {
  await (await registered)?.update();
};

const staleChunks = createStaleChunkRecovery({
  buildId: DEV ? "" : buildCommit,
  isCurrent: isCurrentRelease,
  reload: () => location.reload(),
  refreshShell: refreshShellCache,
  session,
  win: globalThis,
  beforeReload: () => quietBoot?.(),
});

const markBootStart = (): void => {
  setBootProgress(0.3);
  try {
    if (performance.getEntriesByName("pol:boot").length === 0) performance.mark("pol:boot");
  } catch {}
};

const KEEP_HEALTH_MS = 5000;
const keepHealthOffline = (): void => {
  if (!sw) return;
  const keep = () => void software("install", ["@pol-view/health"]).catch(() => undefined);
  setTimeout(
    () => (typeof requestIdleCallback === "function" ? requestIdleCallback(keep, { timeout: KEEP_HEALTH_MS }) : keep()),
    KEEP_HEALTH_MS,
  );
};

const bootHealthPage = async (): Promise<App> => {
  const wrappedHealth = staleChunks.wrap(healthModules);
  for (const load of Object.values(wrappedHealth)) void load().catch(() => undefined);
  markBootStart();
  keepHealthOffline();
  return boot(
    profiles.health,
    [
      {
        source: "health-page",
        patches: [
          {
            op: "config",
            id: "ui-layout",
            config: {
              prefix: "",
              standalone: true,
              siteName: cachedCityLabel(storage),
            },
          },
        ],
      },
    ],
    { modules: wrappedHealth },
  );
};

type PolCity = Running & { readonly directory?: unknown };

const bootCityPage = async (): Promise<App> => {
  let latestAsked: PolCity | undefined;
  const fetchCity = (): Promise<PolCity | undefined> =>
    Promise.race([
      fetch("/.well-known/pol-city")
        .then((r) => (r.ok ? (r.json() as Promise<PolCity>) : undefined))
        .catch(() => undefined),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2500)),
    ]).then((res) => {
      if (res) latestAsked = res;
      return res;
    });

  let prefetchedCity: Promise<PolCity | undefined> | undefined = !CITY || !DIRECTORY ? fetchCity() : undefined;
  let inFlightCity: Promise<PolCity | undefined> | undefined = prefetchedCity;
  const askCity = (): Promise<PolCity | undefined> => {
    if (prefetchedCity) {
      const first = prefetchedCity;
      prefetchedCity = undefined;
      return first;
    }
    const next = fetchCity();
    inFlightCity = next;
    return next;
  };

  const initialCatalogPromise = fetchInitialPluginCatalog();

  const [
    { deviceShell, workshopPageModules, pageShell, specifiers },
    { createPageRelease },
    { CITY_KEPT },
    { bootCity },
    { accountScope, activeAccount, DEVICE_DATA, markQuietBoot, readBootAccount, readPodAnchor, writeKeyringHint },
    { shownCity },
    { default: shellShipped },
    initialCatalog,
  ] = await staleChunks.guard(() =>
    Promise.all([
      requireBootModule(import("virtual:pol-platform"), "city-kernel", "deviceShell", "workshopPageModules", "pageShell", "specifiers"),
      requireBootModule(import("@pol/ui/release"), "city-kernel", "createPageRelease"),
      requireBootModule(import("@pol/ui-city"), "city-shell", "CITY_KEPT"),
      requireBootModule(import("@pol/ui-city/start"), "city-shell", "bootCity"),
      requireBootModule(
        import("@pol/ui-identity/start"),
        "city-shell",
        "accountScope",
        "activeAccount",
        "DEVICE_DATA",
        "markQuietBoot",
        "readBootAccount",
        "readPodAnchor",
        "writeKeyringHint",
      ),
      requireBootModule(import("@pol/ui-layout/place"), "boot-shell", "shownCity"),
      requireBootModule(import("virtual:pol-shipped"), "city-shell", "default"),
      initialCatalogPromise,
    ]),
  );
  quietBoot = markQuietBoot;
  const { entries, integrity, external } = pluginBootMaps(initialCatalog.plugins);
  const shippedCatalog = mergeShippedEntries(shellShipped, initialCatalog.plugins);

  const lastSeen = (): Running | undefined => {
    try {
      const text = storage?.getItem(CITY_KEPT);
      return text ? (JSON.parse(text) as Running) : undefined;
    } catch {
      return undefined;
    }
  };

  const rememberSite = (site: unknown): void => {
    if (typeof site !== "string" || !/^https?:\/\/[^/?#\s]+$/.test(site)) return;
    try {
      storage?.setItem("sibian:site", JSON.stringify({ at: HOST, canonical: site, aliases: [] }));
    } catch {}
  };

  clearDirectoryReloadGuard(session, DIRECTORY);
  let activeDirectory: string | undefined = DIRECTORY;
  const keepAsked = (asked: Named, started: Named): void => {
    const askedDir = validDirectoryUrl((asked as PolCity).directory);
    try {
      storage?.setItem(
        CITY_KEPT,
        JSON.stringify({
          did: asked.did,
          name: asked.name,
          about: asked.about,
          ...(typeof asked.site === "string" ? { site: asked.site } : {}),
          ...(askedDir ? { directory: askedDir } : {}),
        }),
      );
    } catch {}
    rememberSite(asked.site);
    const directoryChanged = syncAskedDirectory({
      askedDirectory: askedDir,
      activeDirectory,
      hasExplicitEnvDirectory: HAS_EXPLICIT_ENV_DIRECTORY,
      storage,
      session,
    });
    if (asked.did !== started.did || directoryChanged) {
      markQuietBoot();
      location.reload();
    }
  };

  type KeysModule = typeof import("@pol/device/keys");
  const bootAccount = readBootAccount(storage);
  let bootKeyring: ReturnType<KeysModule["openKeyringKv"]> | undefined;
  let bindKeys: KeysModule["keyServiceWithKeyring"] | undefined;
  let keyringAdopted = false;
  const release = createPageRelease(
    { version: buildVersion, commit: buildCommit },
    { entries, integrity, external, specifiers, save: releaseBridge.save, updatePlugin: updateSwPlugin, failed: rollback },
  );
  acceptsRelease = release.accepts;
  try {
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const cityPromise = bootCity(askCity, lastSeen(), CITY, sleep, keepAsked);
    const accountPromise = bootAccount.resolved
      ? Promise.resolve(bootAccount.did)
      : import("@pol/device/keys").then(({ keyServiceWithKeyring, openKeyringKv }) => {
          bindKeys = keyServiceWithKeyring;
          bootKeyring = openKeyringKv("auto");
          return activeAccount({ storage, kv: bootKeyring });
        });
    const [{ asked, running }, account] = await Promise.all([cityPromise, accountPromise]);
    const resolvedDir = await resolveDirectory({
      initial: DIRECTORY,
      asked: (asked as PolCity | undefined) ?? latestAsked,
      inFlight: inFlightCity,
      fetchCity,
      allowLocalFallback: DEV || LOCAL_HOST,
      sleep,
    });
    const directory = resolvedDir.directory;
    const usedLocalDefault = USED_LOCAL_DEFAULT || resolvedDir.usedLocalDefault;
    activeDirectory = directory;
    clearDirectoryReloadGuard(session, directory);
    if (!usedLocalDefault) rememberDirectory(storage, directory);
    const cityIndex = cityIndexFor(directory, EXPLICIT_CITY_INDEX, DEV || usedLocalDefault);
    rememberSite(running.site);
    const ownCity = running.did;
    const shown = await shownCity(location.pathname, ownCity, {
      directory,
      dev: DEV,
      storage,
      placesKey: account ? `pol.places:${account}` : "",
      onMoved: () => {
        markQuietBoot();
        location.reload();
      },
    });

    const city = shown?.did ?? ownCity;
    const cityHost = shown?.host ?? HOST;
    const headSiteName = document.querySelector('meta[property="og:site_name"]')?.getAttribute("content")?.trim() ?? "";
    const ownLabel =
      typeof running?.name === "string" && running.name !== "" ? running.name : headSiteName !== "" ? headSiteName : "This city";
    const cityLabel = shown ? shown.name || "This city" : ownLabel;
    const cityAbout = shown ? (shown.about ?? "") : typeof running?.about === "string" ? running.about : "";
    const scope = accountScope(account, city, shown !== undefined);
    const rawSavedAnchor = account
      ? (() => {
          try {
            return storage?.getItem(`pol.pod.anchor:${account}`)?.trim();
          } catch {
            return undefined;
          }
        })()
      : undefined;
    const podAnchor = account ? (rawSavedAnchor === "none" ? "none" : (readPodAnchor(account, storage) ?? ownCity)) : "";
    if (sw && !sw.controller) await software("control").catch(() => undefined);
    markBootStart();

    const preopenedKeyring = bootKeyring;
    const bindKeyring = bindKeys;
    const liveModules: Record<string, () => Promise<unknown>> = staleChunks.wrap({
      ...(readOnlyCrawler ? { "@pol/web/crawler-guard": () => Promise.resolve(crawlerGuardModule) } : {}),
      ...deviceShell,
      ...pageShell,
      ...(preopenedKeyring && bindKeyring
        ? {
            "@pol/device/keys": () =>
              Promise.resolve(
                bindKeyring(preopenedKeyring, () => {
                  keyringAdopted = true;
                }),
              ),
          }
        : {}),
      ...release.modules,
      ...workshopPageModules(),
    });
    const device = await boot(
      profiles.page,
      [
        {
          source: "page",
          patches: [
            ...(readOnlyCrawler ? [{ op: "insert" as const, row: { id: "crawler-guard", name: "@pol/web/crawler-guard" } }] : []),
            { op: "config", id: "host", config: { origin: cityHost, city } },
            { op: "config", id: "link", config: { origin: cityHost } },
            { op: "config", id: "store", config: { directory, dev: DEV, ...scope.store } },
            { op: "config", id: "files", config: scope.files },
            { op: "config", id: "data", config: { space: "personal", ...scope.data } },
            { op: "config", id: "data-health", config: { space: "health", keep: "auto", name: DEVICE_DATA, attachToPod: false } },
            { op: "config", id: "city", config: { city, label: cityLabel } },
            { op: "config", id: "garden", config: { origin: cityHost, city, label: cityLabel } },
            { op: "config", id: "apps", config: { key: scope.appsKey, shipped: shippedCatalog } },
            { op: "config", id: "roster", config: { part: city } },
            {
              op: "config",
              id: "places",
              config: { home: ownCity, current: city, anchor: podAnchor, key: scope.placesKey, directory, dev: DEV },
            },
            { op: "config", id: "pod", config: { anchor: podAnchor } },
            {
              op: "config",
              id: "sync",
              config: readOnlyCrawler ? { city, live: false, bootKickMs: 60_000 } : { city, bootKickMs: 350 },
            },
            { op: "config", id: "app-workshop", config: { city, label: cityLabel } },
            { op: "config", id: "app-push", config: { city, label: cityLabel } },
            { op: "config", id: "app-passport", config: { city, label: cityLabel } },
            { op: "config", id: "ui-layout", config: { prefix: shown?.prefix ?? "" } },
            {
              op: "config",
              id: "ui-city",
              config: {
                city,
                own: ownCity,
                host: cityHost,
                label: cityLabel,
                about: cityAbout.trim(),
                other: shown !== undefined,
                index: cityIndex,
              },
            },
            { op: "config", id: "ui-identity", config: { directory, dev: DEV, host: HOST } },
          ],
        },
      ],
      { modules: liveModules },
    );
    device.ctx.effect(() => release.dispose, "page.modules");
    if (!DEV && !readOnlyCrawler) {
      const knownRevs = new Map<string, string>(initialCatalog.plugins.map((plugin) => [plugin.name, plugin.rev]));
      let pluginEtag = "";
      let lastPluginCheck = 0;
      let checkingPlugins = false;
      const syncLivePlugins = async (): Promise<void> => {
        if (checkingPlugins) return;
        const now = Date.now();
        if (now - lastPluginCheck < 60_000) return;
        checkingPlugins = true;
        lastPluginCheck = now;
        try {
          const res = await fetch("/.well-known/pol-head/plugins", {
            cache: "no-cache",
            ...(pluginEtag ? { headers: { "if-none-match": pluginEtag } } : {}),
          });
          if (res.status === 304 || !res.ok) return;
          const nextEtag = res.headers.get("etag");
          if (nextEtag) pluginEtag = nextEtag;
          const parsed = parsePluginCatalog(await res.json());
          if (!parsed || parsed.abi !== WEB_PLATFORM_ABI) return;
          let changed = parsed.plugins.length !== knownRevs.size;
          const nextNames = new Set(parsed.plugins.map((plugin) => plugin.name));
          for (const plugin of parsed.plugins) {
            if (knownRevs.get(plugin.name) === plugin.rev) continue;
            await release.applyPlugin({
              name: plugin.name,
              rev: plugin.rev,
              entries: plugin.entries,
              integrity: Object.fromEntries(Object.entries(plugin.files).map(([path, info]) => [path, info.integrity])),
              external: plugin.external,
              lazy: plugin.lazy,
              descriptor: plugin,
            });
            for (const [key, loader] of Object.entries(release.modules)) {
              if (!Object.hasOwn(liveModules, key)) liveModules[key] = () => staleChunks.guard(loader);
            }
            knownRevs.set(plugin.name, plugin.rev);
            changed = true;
          }
          for (const existing of [...knownRevs.keys()]) {
            if (!nextNames.has(existing)) {
              knownRevs.delete(existing);
              changed = true;
            }
          }
          if (changed) {
            const apps = device.ctx.get("apps");
            if (apps) {
              await apps.syncCatalog(mergeShippedEntries(shellShipped, parsed.plugins), {
                isBusy: () => isPageBusy(document),
              });
            }
          }
        } catch {
        } finally {
          checkingPlugins = false;
        }
      };
      const onVisibility = (): void => {
        if (document.visibilityState === "visible") void syncLivePlugins();
      };
      document.addEventListener("visibilitychange", onVisibility);
      const timer = window.setInterval(() => {
        if (document.visibilityState === "visible") void syncLivePlugins();
      }, 30 * 60_000);
      device.ctx.effect(
        () => () => {
          document.removeEventListener("visibilitychange", onVisibility);
          window.clearInterval(timer);
        },
        "page.plugins.sync",
      );
    }
    if (bootAccount.resolved && account !== undefined) {
      let reconciling = false;
      const reconcileLoadedDid = (loadedDid: string | undefined): void => {
        if (reconciling || loadedDid === undefined || loadedDid === account) return;
        reconciling = true;
        writeKeyringHint(storage, "active", loadedDid);
        markQuietBoot();
        location.reload();
      };
      const currentDid = device.ctx.get("keys")?.did();
      if (currentDid !== undefined && currentDid !== account) {
        reconcileLoadedDid(currentDid);
      } else {
        device.ctx.on("keys/loaded", () => {
          reconcileLoadedDid(device.ctx.get("keys")?.did());
        });
      }
    }
    return device;
  } catch (err) {
    await release.dispose();
    if (!keyringAdopted && bootKeyring) await bootKeyring.closeAsync();
    throw err;
  }
};

void (async () => {
  const device = await (standaloneHealth ? bootHealthPage() : bootCityPage());

  setBootProgress(0.9);
  if (DEV) Object.assign(globalThis, { polDevice: device });

  const app = document.getElementById("app") as HTMLElement;
  device.ctx.inject(["uiRenderer"], (ctx: Context) => {
    ctx.effect(() => ctx.uiRenderer.mount(app), "page.mount");
  });
  releaseBridge.observeReady();
})().catch(failed);
