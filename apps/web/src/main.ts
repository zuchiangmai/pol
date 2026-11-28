// The device's page starts here, and only starts: apps/web is the carrier
// (zumind 0131). Everything on the page is one React tree, after DeepSeek
// Harness (zumind 0144, 0160): the page profile's rows register into dsh's
// slots, the layout occupies the root (packages/client/ui-layout), and the
// shell's pages are rows of their own (packages/client: ui-desk,
// ui-identity, ui-notes, ui-city).
//
// The page locks itself down first (zumind 0132), finds the city it shows,
// then starts the page profile with a layer for this page's own origin and,
// as dsh's web start does last, mounts the renderer on <main id="app">.

// First: what must be evaluated before the page is locked down (hardenPage below).
import "@pol/ui/before-lockdown";
import { boot } from "@pol/boot";
import { hardenPage } from "@pol/boot/sandbox/page";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import { setBootProgress } from "@pol/landing";
import { domain } from "@pol/locale/words";
import { keepFresh } from "@pol/ui/fresh";
import { CITY_KEPT } from "@pol/ui-city";
import { bootCity, type Named, type Running } from "@pol/ui-city/start";
import { accountScope, activeAccount, DEVICE_DATA, readPodAnchor } from "@pol/ui-identity/start";
import { shownCity } from "@pol/ui-layout/place";
import type { Context } from "cordis";
import { CITY, CITY_INDEX, DEV, DIRECTORY, HOST } from "./config.ts";

const tShell = domain("pol-shell");

// How far the start has come, for the loading page (@pol/landing): 0 to 1, or "failed". The layout says 1 once the
// first page is drawn (packages/client/ui-layout client/index.ts).
setBootProgress(0.1);
// The page's files are kept by its service worker (public/sw.js), so it opens with no network. Registration waits
// until the first page is drawn (or a calm fallback), so precaching never competes with initial chunks, l10n, or sync.
let swRegistered = false;
const notifySwIdle = (): void => {
  if (DEV || !("serviceWorker" in navigator)) return;
  const host = globalThis as { requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number };
  const send = (): void => {
    void navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage({ type: "pol:idle" })).catch(() => undefined);
  };
  if (typeof host.requestIdleCallback === "function") host.requestIdleCallback(send, { timeout: 2500 });
  else setTimeout(send, 500);
};
const registerSw = (): void => {
  if (swRegistered || DEV || !("serviceWorker" in navigator)) return;
  swRegistered = true;
  void navigator.serviceWorker
    .register("/sw.js")
    .then(() => notifySwIdle())
    .catch(() => undefined);
};
/**
 * The start failed, at any step from here on: the loading page gets out of the way, and the page says what happened.
 * A step that throws outside this leaves the loading page up for good, saying the network is slow.
 */
const failed = (err: unknown): never => {
  setBootProgress("failed");
  registerSw();
  const main = document.getElementById("app");
  if (main) main.textContent = tShell("pol 没有启动起来：{why}", { why: err instanceof Error ? err.message : String(err) });
  throw err;
};
try {
  hardenPage();
  if (!DEV && "serviceWorker" in navigator) {
    keepFresh({ sw: navigator.serviceWorker, doc: document, reload: () => location.reload() });
  }
} catch (err) {
  failed(err);
}
// The city this host runs and what it is called (pol-city). When this device has seen the city before (or the build
// names VITE_CITY), boot starts immediately in 0 ms while pol-city refreshes in the background; before the first time
// with neither, it waits on the host until named (@pol/ui-city start.ts).
const askCity = (): Promise<Running | undefined> =>
  Promise.race([
    fetch("/.well-known/pol-city")
      .then((r) => (r.ok ? (r.json() as Promise<Running>) : undefined))
      .catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2500)),
  ]);
const storage = ((): Storage | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
})();
const lastSeen = (): Running | undefined => {
  try {
    const text = storage?.getItem(CITY_KEPT);
    return text ? (JSON.parse(text) as Running) : undefined;
  } catch {
    return undefined;
  }
};
const keepAsked = (asked: Named, started: Named): void => {
  try {
    storage?.setItem(CITY_KEPT, JSON.stringify({ did: asked.did, name: asked.name, about: asked.about }));
  } catch {
    // no storage: the city is asked for again next time
  }
  if (asked.did !== started.did) {
    try {
      sessionStorage.setItem("pol:quiet-boot", "1");
    } catch {
      // ignore unavailable sessionStorage
    }
    location.reload();
  }
};
const { running } = await bootCity(askCity, lastSeen(), CITY, (ms) => new Promise((r) => setTimeout(r, ms)), keepAsked).catch(failed);
/** The page's own city: the one whose host serves the page. */
const ownCity = running.did;
/** Active person's DID from this origin's keyring (undefined while signed out, when the page boots a fresh visitor view). */
const account = await activeAccount({ storage }).catch(failed);
// Another city the address names (zumind 0157): its pages carry it first, /zuchiangmai.com/… or /did:zu:…/. It is
// found through the did:zu directory, or as this device found it last; an address that names the page's own city,
// or one that cannot be found, shows the page's own city and loses the name.
const shown = await shownCity(location.pathname, ownCity, {
  directory: DIRECTORY,
  dev: DEV,
  storage,
  placesKey: account ? `pol.places:${account}` : "",
  onMoved: () => {
    try {
      sessionStorage.setItem("pol:quiet-boot", "1");
    } catch {
      // ignore unavailable sessionStorage
    }
    location.reload();
  },
}).catch(failed);
/** The city the page shows, and where its host is: the page's own, or another city's, as its DID document says. */
const city = shown?.did ?? ownCity;
const cityHost = shown?.host ?? HOST;
const ownLabel = typeof running?.name === "string" && running.name !== "" ? running.name : "本城";
const cityLabel = shown ? shown.name || "本城" : ownLabel;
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
setBootProgress(0.3);
// A moment of this opening, for 水钟 to read (V0.2's names: market/clock/src/client/perf.ts).
try {
  if (performance.getEntriesByName("pol:boot").length === 0) performance.mark("pol:boot");
} catch {
  // A browser without marks: 水钟 shows a dash for this moment.
}

const device = await boot(
  profiles.page,
  [
    {
      source: "page",
      patches: [
        { op: "config", id: "host", config: { origin: cityHost, city } },
        { op: "config", id: "link", config: { origin: cityHost } },
        { op: "config", id: "store", config: { directory: DIRECTORY, dev: DEV, ...scope.store } },
        { op: "config", id: "files", config: scope.files },
        { op: "config", id: "data", config: { space: "personal", ...scope.data } },
        // Health keeps its own cryptographic account and encrypted database per device, completely isolated outside Zu / @pol/pod.
        { op: "config", id: "data-health", config: { space: "health", keep: "auto", name: DEVICE_DATA, attachToPod: false } },
        { op: "config", id: "city", config: { city, label: cityLabel } },
        { op: "config", id: "garden", config: { origin: cityHost, city, label: cityLabel } },
        // Each account owns its own Personal Pod, app roster, and kept cities; while signed out, visitor state stays in memory.
        { op: "config", id: "apps", config: { key: scope.appsKey } },
        { op: "config", id: "roster", config: { part: city } },
        {
          op: "config",
          id: "places",
          config: { home: ownCity, current: city, anchor: podAnchor, key: scope.placesKey, directory: DIRECTORY, dev: DEV },
        },
        { op: "config", id: "pod", config: { anchor: podAnchor } },
        // The page's sync keeps the shown city in line, told so at once: it may start before the city's row is up.
        { op: "config", id: "sync", config: { city, bootKickMs: 350 } },
        // The market is read once a moment after the start, so the apps on this device take their publishers' new versions and pictures.
        { op: "config", id: "app-workshop", config: { city, label: cityLabel, catalog: "/market/index.json", followAfterMs: 2000 } },
        { op: "config", id: "app-push", config: { city, label: cityLabel } },
        { op: "config", id: "app-passport", config: { city, label: cityLabel } },
        // The page's addresses and the moves between them; another city's carry its prefix (zumind 0157).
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
            index: CITY_INDEX,
          },
        },
        { op: "config", id: "ui-identity", config: { directory: DIRECTORY, dev: DEV, host: HOST } },
      ],
    },
  ],
  {
    modules: {
      ...deviceModules,
      ...pageModules,
      "@pol/app-services": () => import("@pol/app-services"),
      "@pol/app-log": () => import("@pol/app-log"),
      "@pol/app-vault": () => import("@pol/app-vault"),
      "@pol/app-hall": () => import("@pol/app-hall"),
      "@pol/app-workshop": () => import("@pol/app-workshop"),
      "@pol/app-push": () => import("@pol/app-push"),
      "@pol/app-passport": () => import("@pol/app-passport"),
      "@pol/garden/device": () => import("@pol/garden/device"),
      "@pol/upgrade/device": () => import("@pol/upgrade/device"),
    },
  },
).catch(failed);
setBootProgress(0.9);
// In development the device can be looked at from the browser's console.
if (DEV) Object.assign(globalThis, { polDevice: device });

// The last step, as dsh's: the renderer draws the root (the layout's frame) into the page, for as long as it is up.
const app = document.getElementById("app") as HTMLElement;
device.ctx.inject(["uiRenderer"], (ctx: Context) => {
  ctx.effect(() => ctx.uiRenderer.mount(app), "page.mount");
});
setTimeout(registerSw, 1500);
