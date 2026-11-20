// The person's pages: make an identity, keep its keys, write and read
// records, and log in elsewhere (specs/login.md). These pages are plain DOM.
// An app whose view came with pol is drawn by the React layer instead
// (packages/ui, after DeepSeek Harness; zumind 0144): the shell only puts
// that layer's box on the page. The shell's own pages move there one at a time.
//
// The page locks itself down first (zumind 0132), then starts the device
// kernel and the interface kernel from the shipped page profile, with a layer
// for this page's own origin. Apps draw through slots; the settings page shows
// settings.pages.

// First: what must be evaluated before the page is locked down (hardenPage below).
import "@pol/ui/before-lockdown";
import { SITE_NAME } from "@pol/app-kit/views/garden";
import type { Standing } from "@pol/app-passport";
import { boot } from "@pol/boot";
import { hardenPage } from "@pol/boot/sandbox/page";
import { profiles } from "@pol/cli";
import {
  appId,
  type CityStanding,
  cityInPath,
  deviceModules,
  identityOf,
  isPicture,
  type PlacesService,
  type RecordClient,
  readCity,
  readCityName,
  redrawInto,
  renderView,
  v,
} from "@pol/device";
import { uiModules } from "@pol/ui/modules";
import { domain, onWords, appTitle as titleOf } from "@pol/ui/words";
import { listOld } from "@pol/upgrade/device";
import {
  type AuditEntry,
  authorize,
  confirmHandle,
  createGenesis,
  DidResolver,
  keyBelongs,
  keyMessage,
  newLoginCode,
  postSealed,
  publicKeyOf,
  READY,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  readKeyMessage,
  readLoginRequest,
  resolveHandle,
  rotationKey,
  secretKeySigner,
  submitOperation,
  toMultikey,
  waitForSealed,
} from "@pol/zu";
import type { Context } from "cordis";
import { ART_SPRITE, ART_STYLE, type ArtName } from "./art.ts";
import { clockOf, mountCityStatus } from "./city-status.ts";
import { CITY, CITY_INDEX, DEV, DIRECTORY, HOST, NOTE_TYPE } from "./config.ts";
import { SPRITE } from "./icons.ts";
import { keyFlow } from "./identity/key-flow.ts";
import { loadKit } from "./identity/kit.ts";
import { type GiveEnv, givePanel, linkPanel, receivePanel } from "./identity/link-pages.ts";
import { nameLine } from "./identity/me-name.ts";
import { recoverForm } from "./identity/recover-page.ts";
import { signOut, signOutRefusal } from "./identity/recovery.ts";
import { saveCard } from "./identity/save-card.ts";
import { identityApi } from "./identity/settings-api.ts";
import { upgradeSteps } from "./identity/wire.ts";
import { forget, type Held, load, save } from "./keys.ts";
import { listNotes, readNotes, writeNote } from "./notes.ts";
import { documentTitle, keepsInShell, legacyPath, pageFor, type Route, scrollOf } from "./routes.ts";
import { appAt, appBase, appTitle, leadOf, passportAt, V02_DEFAULTS } from "./shell/addresses.ts";
import { arriving, back, backTitle, leaving, cameFrom as openedFrom } from "./shell/back.ts";
import {
  cameFrom,
  cityAtSite,
  forgetCity,
  knownCities,
  originOf,
  readCityAbout,
  rememberCity,
  searchCities,
  switchTo,
} from "./shell/cities.ts";
import { markTile } from "./shell/desk.ts";
import { keepPageFresh, storageKeeper } from "./shell/installed.ts";
import { appComing, cameForApp, gone, type Kit, missing } from "./shell/pages.ts";
import { pathIn, pathOut, shownCity } from "./shell/place.ts";
import { failedLine, forSome, hasTile, type OnDesk, tileFor, tileMarks } from "./shell/tiles.ts";
import { workshopAt } from "./shell/workshop.ts";

// The person's words (packages/ui words.ts): V0.2's sentences in V0.2's domains, so its translations apply; pol's own in pol-*.
const tShell = domain("pol-shell");
const tId = domain("pol-identity");
const tOs = domain("os");
const tKernel = domain("kernel");
const tIdentity = domain("identity");
const tHall = domain("hall");
const tPassport = domain("passport");
const tLog = domain("log");
const tKiln = domain("kiln");

// How far the start has come, for the loading page (landing.ts): 0 to 1, or "failed".
const progress = (value: number | "failed"): void => {
  document.documentElement.dataset.polBoot = String(value);
};
progress(0.1);
hardenPage();
// The page's files are kept by its service worker (public/sw.js), so it opens with no network.
if (!DEV && "serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
keepPageFresh(DEV);
// The city this host runs and what it is called (pol-city). With no network, or a host that does
// not answer in time, it is the city this device saw last; before the first time, the city the page
// was built for. The host's word for the name is only what the page starts with: once the device is
// up, the name is read from the city's own signed record and checked (confirmCityName).
type Running = { did?: unknown; name?: unknown; about?: unknown };
const CITY_KEPT = "pol.city";
const asked = await Promise.race([
  fetch("/.well-known/pol-city")
    .then((r) => (r.ok ? (r.json() as Promise<Running>) : undefined))
    .catch(() => undefined),
  new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2500)),
]);
const lastSeen = (): Running | undefined => {
  try {
    const text = localStorage.getItem(CITY_KEPT);
    return text ? (JSON.parse(text) as Running) : undefined;
  } catch {
    return undefined;
  }
};
if (typeof asked?.did === "string") {
  try {
    localStorage.setItem(CITY_KEPT, JSON.stringify({ did: asked.did, name: asked.name, about: asked.about }));
  } catch {
    // no storage: the city is asked for again next time
  }
}
const running = typeof asked?.did === "string" ? asked : lastSeen();
/** The page's own city: the one whose host serves the page. */
const ownCity = typeof running?.did === "string" ? running.did : CITY;
// Another city the address names (zumind 0157): its pages carry it first, /zuchiangmai.com/… or /did:zu:…/. It is
// found through the did:zu directory, or as this device found it last; an address that names the page's own city,
// or one that cannot be found, shows the page's own city and loses the name.
const shown = await shownCity(location.pathname, ownCity, {
  directory: DIRECTORY,
  dev: DEV,
  storage: ((): Storage | undefined => {
    try {
      return globalThis.localStorage;
    } catch {
      return undefined;
    }
  })(),
});
{
  const named = shown ? undefined : cityInPath(location.pathname);
  if (named) history.replaceState(history.state, "", named.rest + location.search + location.hash);
}
/** The start of the shown city's page addresses; empty for the page's own city. */
const PREFIX = shown?.prefix ?? "";
/** The path as the shell's pages read it: without the shown city's prefix (shell/place.ts). */
const here = (): string => pathIn(PREFIX, location.pathname);
/** The city the page shows. */
const city = shown?.did ?? ownCity;
/** Where the shown city's host is: the page's own host, or another city's, as its DID document says. */
const cityHost = shown?.host ?? HOST;
const ownLabel = typeof running?.name === "string" && running.name !== "" ? running.name : "本城";
const cityLabel = shown ? shown.name || "本城" : ownLabel;
/** The name the shell shows: the host's word at first, the city's signed name once it is checked; empty while the city has none. */
let cityShown = cityLabel === "本城" ? "" : cityLabel;
/** The city's name as the shell says it, in the person's words when the city has no name. */
const cityName = (): string => cityShown || tShell("本城");
/** What the city says it is, from its card: the host's word at first, the signed card once it is read; empty when it says nothing. */
let cityAbout = shown ? (shown.about ?? "") : typeof running?.about === "string" ? running.about.trim() : "";
progress(0.3);
/** A moment of this opening, for 水钟 to read (V0.2's names: packages/ui/src/v02/lib/perf.js). Marked once. */
function moment(name: "boot" | "desk"): void {
  try {
    if (performance.getEntriesByName(`sibian:${name}`).length === 0) performance.mark(`sibian:${name}`);
  } catch {
    // A browser without marks: 水钟 shows a dash for this moment.
  }
}
moment("boot");

const device = await boot(
  profiles.page,
  [
    {
      source: "page",
      patches: [
        { op: "config", id: "host", config: { origin: cityHost, city } },
        { op: "config", id: "link", config: { origin: cityHost } },
        { op: "config", id: "store", config: { directory: DIRECTORY, dev: DEV } },
        { op: "config", id: "city", config: { city, label: cityLabel } },
        { op: "config", id: "garden", config: { origin: cityHost, city, label: cityLabel } },
        // Each city has its own apps (zumind 0157); the page's own city keeps the roster it always had.
        { op: "config", id: "apps", config: { key: shown ? `pol.apps.${city}` : "pol.apps" } },
        { op: "config", id: "roster", config: { part: city } },
        { op: "config", id: "places", config: { home: ownCity, current: city, directory: DIRECTORY, dev: DEV } },
        // The page's sync keeps the shown city in line, told so at once: it may start before the city's row is up.
        { op: "config", id: "sync", config: { city } },
        // The market is read once a moment after the start, so the apps on this device take their publishers' new versions and pictures.
        { op: "config", id: "app-workshop", config: { city, label: cityLabel, catalog: "/market/index.json", followAfterMs: 2000 } },
        { op: "config", id: "app-push", config: { city, label: cityLabel } },
        { op: "config", id: "app-passport", config: { city, label: cityLabel } },
      ],
    },
  ],
  {
    modules: {
      ...deviceModules,
      ...uiModules,
      "@pol/app-services": () => import("@pol/app-services"),
      "@pol/app-log": () => import("@pol/app-log"),
      "@pol/app-hall": () => import("@pol/app-hall"),
      "@pol/app-workshop": () => import("@pol/app-workshop"),
      "@pol/app-push": () => import("@pol/app-push"),
      "@pol/app-passport": () => import("@pol/app-passport"),
      "@pol/garden/device": () => import("@pol/garden/device"),
      "@pol/upgrade/device": () => import("@pol/upgrade/device"),
    },
  },
).catch((err: unknown) => {
  // The loading page gets out of the way, and the page says what happened.
  progress("failed");
  const main = document.getElementById("app");
  if (main) main.textContent = tShell("pol 没有启动起来：{why}", { why: err instanceof Error ? err.message : String(err) });
  throw err;
});
progress(0.7);
document.body.insertAdjacentHTML("afterbegin", SPRITE);
// V0.2's pictures join the sprite, and each picture's class gets its tile's colours (art.ts).
document.body.insertAdjacentHTML("afterbegin", ART_SPRITE);
document.head.append(Object.assign(document.createElement("style"), { textContent: ART_STYLE }));
// How the page stands with the city's host is said beside the city's mark (city-status.ts).
const siteStorage = ((): Storage | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
})();
/**
 * How the person stands in this city as the passport last worked it out (`ctx.passport.standing`): whether a join of
 * theirs waits for a coordinator (待准入). Read again when the person or the city's governance records change.
 */
let standing: Standing | undefined;
/** The person has asked to join this city and is not admitted yet. */
const waitsHere = (): boolean => standing === "waiting" && device.ctx.get("city")?.now().resident !== true;
/** The cities this page keeps (ctx.places, zumind 0157). */
const places = (): PlacesService | undefined => device.ctx.get("places");
/** How the person stands in a city, in V0.2's words for its switcher. */
const standingWord = (s: CityStanding | undefined): string | undefined =>
  s === "coordinator"
    ? tOs("协调者")
    : s === "curator"
      ? tOs("策展人")
      : s === "resident"
        ? tOs("居民")
        : s === "waiting"
          ? tOs("待准入")
          : s === "visitor"
            ? tOs("参观")
            : undefined;
/** Shows another city: its pages on this site; the page loads again there and lands in it, as V0.2 replayed its landing. */
const showCity = (did: string): void => location.assign(places()?.addressOf(did, "/") ?? "/");
const cityStatus = mountCityStatus(
  device.ctx,
  { name: cityName, sigil: (size) => sigilOf(city, size), about: () => cityAbout },
  {
    here: () => city,
    // How the person stands here, in V0.2's words for its switcher; nothing with no identity on this device.
    role: () => {
      const view = device.ctx.get("city")?.now();
      if (!view?.me) return undefined;
      if (view.roles.includes("coordinator")) return tOs("协调者");
      if (view.roles.includes("curator")) return tOs("策展人");
      if (view.resident) return tOs("居民");
      return waitsHere() ? tOs("待准入") : tOs("参观");
    },
    visiting: () => {
      const view = device.ctx.get("city")?.now();
      return view?.me !== undefined && view.loaded && !view.resident;
    },
    waiting: waitsHere,
    known: () =>
      (places()?.list() ?? [])
        .filter((p) => !p.shown)
        .map((p) => {
          const role = standingWord(p.standing);
          return {
            did: p.did,
            name: p.name || p.handle || `…${p.did.slice(-6)}`,
            ...(role === undefined ? {} : { role }),
            fresh: p.fresh,
            member: p.own || (p.standing !== undefined && p.standing !== "visitor"),
          };
        }),
    fresh: () =>
      places()
        ?.list()
        .some((p) => p.fresh) ?? false,
    sigil: (did, size) => sigilOf(did, size),
    go: showCity,
    // A city by its site's address: the site says its DID (pol-city), the page keeps the city by it and shows it.
    add: async (address) => {
      const origin = originOf(address);
      if (origin === undefined) return false;
      if (origin === cityHost) return true;
      const there = await cityAtSite(origin);
      if (!there) return false;
      if (there.did !== city) {
        places()?.add({ did: there.did, host: origin, name: there.name });
        showCity(there.did);
      }
      return true;
    },
    // A city by its name: the city index beside the directory finds it (zumind 0153).
    search: (q) => searchCities(CITY_INDEX, q),
    pick: (found) => {
      if (found.did === city) return;
      places()?.add({ did: found.did, host: found.origin, name: found.name });
      showCity(found.did);
    },
    forget: (did) => void places()?.remove(did),
    // The passport signs the join, as its own 申请加入 does (packages/app-passport `ask`); with no passport, it is opened.
    apply: async () => {
      const passport = device.ctx.get("passport");
      if (!passport) return go("/passport");
      standing = await passport.ask();
      // The join is signed; the desktop's top reads the city again for the person's place in it, when it can.
      await device.ctx
        .get("city")
        ?.refresh()
        .catch(() => undefined);
      if (here() === "/") void route({ moved: false, y: window.scrollY });
    },
  },
);
/**
 * The offices the person holds in this city, as the desktop's tiles last went by them (some tiles are for an office,
 * shell/tiles.ts); undefined until first read.
 */
let offices: string | undefined;
/** The person's offices in this city in one word to compare; undefined with nobody signed in. */
async function readOffices(): Promise<string | undefined> {
  const did = device.ctx.get("keys")?.did();
  const store = device.ctx.get("store");
  if (did === undefined || !store) return undefined;
  const town = await readCity(store, city);
  return [...(town.state.roles.get(did) ?? [])].sort().join(" ");
}
/**
 * Reads how the person stands here again; the sheet and the desktop's top say it again when it changed, and the
 * desktop is drawn again when an office came or went, so the tiles for it come and go while it is open.
 */
async function readStanding(): Promise<void> {
  const [now, held] = await Promise.all([device.ctx.get("passport")?.standing(), readOffices()]);
  // The first reading is what the desktop was drawn by: its tiles read the city themselves (appTiles).
  const moved = offices !== undefined && held !== offices;
  offices = held;
  const view = device.ctx.get("city")?.now();
  if (view?.me !== undefined && view.loaded) {
    const kind: CityStanding = view.roles.includes("coordinator")
      ? "coordinator"
      : view.roles.includes("curator")
        ? "curator"
        : view.resident
          ? "resident"
          : now === "waiting"
            ? "waiting"
            : "visitor";
    places()?.note(city, { standing: kind });
  }
  if (now === standing && !moved) return;
  standing = now;
  cityStatus.refresh();
  if (here() === "/") void route({ moved: false, y: window.scrollY });
}
/** Once the records that are arriving together have arrived: a city's chain comes in many governance records at a time. */
let standingSoon: ReturnType<typeof setTimeout> | undefined;
const readStandingLater = (): void => {
  clearTimeout(standingSoon);
  standingSoon = setTimeout(() => void readStanding().catch((err: unknown) => device.ctx.logger("passport").debug(err)), 250);
};
device.ctx.on("keys/loaded", readStandingLater);
// A join, an admission or a departure signed here or arriving from the city.
device.ctx.on("store/changed", (header) => {
  if (header.to === city && header.type === ROLE_TYPE) readStandingLater();
});
// Arriving from another city's site (its sheet's switch says which): that city is listed here too, and the address
// loses the word.
{
  const from = cameFrom(location.search);
  if (from !== undefined && from !== location.origin) {
    const url = new URL(location.href);
    url.searchParams.delete("from");
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
    void cityAtSite(from).then((there) => {
      if (there && there.did !== city) places()?.add({ did: there.did, host: from, name: there.name });
    });
  }
}
// The cities an older page kept by their sites (shell/cities.ts, pol.cities) are kept by their DIDs from now on.
{
  const older = knownCities(siteStorage);
  for (const c of older) if (c.did !== city && !places()?.get(c.did)) places()?.add({ did: c.did, host: c.origin, name: c.name });
  if (older.length > 0) {
    try {
      siteStorage?.removeItem("pol.cities");
    } catch {
      // kept: carried again next time, which changes nothing
    }
  }
}
// 日志 is the shell's own page; it writes one type of record, through a plugin of its own that is granted that type.
let noteStore: RecordClient | undefined;
// In development the device can be looked at from the browser's console.
if (DEV) Object.assign(globalThis, { polDevice: device });

await device.ctx.intercept("keys", { types: [NOTE_TYPE] }).plugin({
  name: "shell.notes",
  inject: ["store"],
  apply(ctx: Context) {
    noteStore = ctx.store;
  },
});
// 新建身份 takes the person's name in the city (garden/name) through a plugin of its own, granted that type alone.
const NAME_TYPE = "garden/name";
let nameStore: RecordClient | undefined;
await device.ctx.intercept("keys", { types: [NAME_TYPE] }).plugin({
  name: "shell.name",
  inject: ["store"],
  apply(ctx: Context) {
    nameStore = ctx.store;
  },
});
// The person on this device, for the kernel's keys service, whatever page opens first.
const unlocked = await load();
if (unlocked) device.ctx.get("keys")?.load(identityOf(unlocked.did, unlocked.secret));
// 设置's 身份 (packages/ui/src/views/identity): the shell holds the keys and hands the view only what it shows and what
// it may ask for (identity/settings-api.ts, zumind 0121), through a plugin of its own that fills V0.2's hall.section.
const person = identityApi({
  load,
  save,
  forget,
  name: async () => (await device.ctx.get("garden")?.mine())?.name ?? null,
  left: () => go("/"),
});
await device.ctx.plugin({
  name: "shell.identity",
  inject: ["views"],
  apply(ctx: Context) {
    ctx.views.show("identity.section", person);
  },
});
void person.refresh();
progress(0.9);

const app = document.getElementById("app") as HTMLElement;
const resolver = new DidResolver({ directory: DIRECTORY, dev: DEV, refreshMs: 0 });
// The upgrade from V0.2 (packages/upgrade model.ts) goes on from where it stopped, quietly: what waited for the city,
// for an office or for others to upgrade is done now, and again by itself when the city can be reached.
const upgrading = upgradeSteps(device.ctx, { city, directory: DIRECTORY, resolver, save });
void upgrading?.resume().catch((err: unknown) => device.ctx.logger("upgrade").debug(err));

type Child = Node | string | false | undefined;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  ...children: Child[]
) {
  const el = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) el.className = cls;
  Object.assign(el, rest);
  for (const c of children) if (c) el.append(c);
  return el;
}

/** An element whose only content is a picture, given a name a screen reader says. */
function labelled<E extends HTMLElement>(el: E, label: string): E {
  el.setAttribute("aria-label", label);
  return el;
}

/** Each route gets a number; a page that finishes after the person has moved on draws nothing. */
let current = 0;

function show(token: number, ...children: Child[]): void {
  if (token !== current) return;
  app.replaceChildren(...children.filter((c): c is Node | string => Boolean(c)));
  // A page is drawn: the loading page lands and fades.
  progress(1);
  document.documentElement.dataset.polReady = "1";
  moment("desk");
}

/** Moves to a page of the shell: a new history entry, drawn without loading the page again (routes.ts). */
function go(path: string): void {
  if (path !== here() + location.search) {
    // The page being left keeps where it was scrolled to, for going back to it.
    history.replaceState(leaving(history.state, window.scrollY), "");
    history.pushState(arriving(here() + location.search), "", pathOut(PREFIX, path));
  }
  void route({ moved: true, y: 0 });
}
/** What the page being left still holds open, such as a zu-live stream; closed on the next route. */
let leave: (() => void) | undefined;

/** In development, handles under .localhost are served by the page's own server, on its port. */
function handleOrigin(handle: string): string {
  return DEV && handle.endsWith(".localhost") ? `http://${handle}:${location.port}` : `https://${handle}`;
}
const handleFetch: typeof fetch = (input, init) => {
  const url = String(input).replace(/^https?:\/\/([^/]+\.localhost)\//, (_m, host: string) => `${handleOrigin(host)}/`);
  return fetch(url, init);
};

// ------------------------------------------------------------------ pages

// ------------------------------------------------------------------ the desktop (V0.2's home; desk.css)

/** Markup the page itself holds (art.ts, the icon sprite) as a node; never anything a record or an app gave. */
function svgOf(markup: string): Element {
  const box = document.createElement("i");
  box.innerHTML = markup;
  return box.firstElementChild as Element;
}
const sprite = (name: string): Element => svgOf(`<svg aria-hidden="true"><use href="#${name}"/></svg>`);
/** The kernel's mark of an identity or a city, as the renderer draws it. */
const sigilOf = (value: string, size: number): Node => renderView(v("sigil", { value, size }), document);

/** A tile as V0.2 drew it: the app's picture on the ground it had there. `ground` names another ground for the same picture. */
function tile(name: string, art: ArtName, path: string, ground = ""): HTMLElement {
  return h("button", { class: `tile p-${art} ${ground}`.trim(), onclick: () => go(path) }, sprite(`p-${art}`), h("span", {}, name));
}
/** The seven colors a listing with a plain icon picks from (market.ts COLORS), as a tile's ground and ink. */
const APP_COLORS: Record<string, { c: string; l: string }> = {
  blue: { c: "#2e6fa6", l: "#eaf3fb" },
  ink: { c: "#14202b", l: "#dce3ea" },
  green: { c: "#3e7b3b", l: "#e4eccb" },
  violet: { c: "#4a3a7a", l: "#e4def5" },
  clay: { c: "#c8643c", l: "#fbe3d2" },
  teal: { c: "#1f6f6b", l: "#d2efea" },
  rose: { c: "#4e1f2b", l: "#f4d9df" },
};
/** The tiles of the apps installed from the workshop and running; each opens the app's own page. */
function appTiles(did: string | undefined): HTMLElement[] {
  const apps = device.ctx.get("apps")?.list() ?? [];
  const signals = device.ctx.get("ui")?.signals();
  // The tiles of apps for some people only (their listing's `for`, shell/tiles.ts) wait for the city to be read.
  const some: [HTMLElement, OnDesk][] = [];
  // An app that did not come up stays, marked 出错 as in V0.2; its page says why.
  const tiles = apps
    .filter((a) => a.enabled && hasTile(a))
    .map((a) => {
      const button = h(
        "button",
        { class: `tile ${markClass(a)}`, onclick: () => go(appBase(a, apps)) },
        markOf(a),
        h("span", {}, titleOf(a.name, a.title)),
      );
      colorInto(button, a);
      markTile(button, tileMarks(titleOf(a.name, a.title), a.error, signals?.get(a.name)));
      if (forSome(a)) {
        button.hidden = true;
        some.push([button, a]);
      }
      return button;
    });
  const store = device.ctx.get("store");
  // Nobody is signed in: nobody is anything in the city, and those tiles stay away.
  if (some.length > 0 && store && did !== undefined) {
    void readCity(store, city).then(
      (town) => {
        const here = { resident: town.state.residents.has(did), roles: new Set<string>(town.state.roles.get(did) ?? []) };
        for (const [button, a] of some) button.hidden = !tileFor(a, here);
      },
      () => {},
    );
  }
  return tiles;
}
const ICON_NAME = /^[aip]-[a-z]+$/;
type Marked = { readonly icon: string; readonly color: string };
/** An app's mark: one of the city's pictures, which has its own ground, or a plain icon on one of the seven colors. */
const markOf = (a: Marked): Element => sprite(ICON_NAME.test(a.icon) ? a.icon : "a-sheet");
const markClass = (a: Marked): string => (isPicture(a.icon) && ICON_NAME.test(a.icon) ? a.icon : "app");
function colorInto(el: HTMLElement, a: Marked): void {
  if (isPicture(a.icon)) return;
  const color = APP_COLORS[a.color] ?? APP_COLORS.blue;
  el.style.setProperty("--c", color?.c ?? "");
  el.style.setProperty("--l", color?.l ?? "");
}
const addTile = (): HTMLElement =>
  h(
    "button",
    { class: "tile add", title: tShell("在工坊里装应用"), onclick: () => go("/workshop") },
    sprite("i-plus"),
    h("span", {}, tOs("添加应用")),
  );

/** The desktop's top: the city in the middle (its visa is in the passport), the person on the right. */
function top(did: string | undefined): HTMLElement {
  // Beside the city's name, as in V0.2: 参观, or 待准入 once the person has asked to join.
  const visiting = h("span", { class: "city-visit" }, waitsHere() ? tOs("待准入") : tOs("参观"));
  visiting.hidden = true;
  const store = device.ctx.get("store");
  if (did && store) {
    void readCity(store, city).then(
      (town) => {
        visiting.hidden = town.state.residents.has(did);
      },
      () => {},
    );
  }
  return h(
    "header",
    { class: "top" },
    h(
      "button",
      { class: "city-btn", title: tShell("本城"), onclick: () => cityStatus.open() },
      h("i", { class: "city-sig" }, sigilOf(city, 28)),
      h("span", {}, cityName()),
      visiting,
      cityStatus.word(),
      h("i", { class: "chev" }, sprite("i-down")),
    ),
    h(
      "div",
      { class: "me-slot" },
      did && labelled(h("button", { class: "me-btn", title: tHall("身份"), onclick: () => meSheet(did) }, sigilOf(did, 44)), tHall("身份")),
    ),
  );
}

/** V0.2's card at the bottom of the desktop until the recovery key is saved (identity/save-card.ts). */
function saveRemind(held: Held): HTMLElement | undefined {
  return saveCard(held, async () => {
    const { rotation: _r, ...rest } = held;
    await save({ ...rest, saved: Date.now() });
    await person.refresh();
    await route({ moved: false, y: window.scrollY });
  });
}

/**
 * V0.2's sheet under the avatar (its city.me): the person, a word when the recovery key is not saved, 设置, and
 * 连接新设备 — the viewfinder (/give), for a home-screen app whose phone camera opens a browser that does not hold the
 * identity; called as 设置 → 身份 calls it.
 * This row is the desktop's only way to 设置: it has no tile, as V0.2's hall had none (its manifest's `desktop: false`).
 */
function meSheet(did: string): void {
  const wrap = h("div", { class: "me-sheet-wrap" });
  const close = (): void => {
    wrap.remove();
    removeEventListener("keydown", onKey);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") close();
  };
  const row = (icon: string, label: string, href: string): HTMLElement =>
    h("a", { class: "me-sheet-row", href, onclick: close }, sprite(icon), h("span", {}, label), h("i", {}, "›"));
  const name = person.me()?.name;
  const panel = h(
    "section",
    { class: "me-sheet" },
    h("i", { class: "grab" }),
    h(
      "a",
      { class: "me-sheet-card", href: "/settings/hall/me", onclick: close },
      sigilOf(did, 56),
      // No name yet: the last six of the DID, as @pol/ui's shortName says it (zumind 0156).
      h("span", {}, h("b", {}, name ?? `…${did.slice(-6)}`), h("span", {}, tId("找回方式、设备"))),
      h("i", {}, "›"),
    ),
    person.recovery() === "unsaved" &&
      h(
        "div",
        { class: "me-sheet-save" },
        h("b", {}, tId("恢复密钥还没保存")),
        h("p", {}, tId("设备丢失后，没有它就找不回身份。")),
        h("a", { class: "btn primary", href: "/settings/hall/me/key", onclick: close }, tId("保存恢复密钥")),
      ),
    h("div", { class: "me-sheet-rows" }, row("i-gear", tKiln("设置"), "/settings"), row("i-scan", tId("连接新设备"), "/give")),
  );
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", tHall("身份"));
  wrap.onclick = (e) => {
    if (e.target === wrap) close();
  };
  wrap.append(panel);
  document.body.append(wrap);
  addEventListener("keydown", onKey);
}

/** The small square with a picture in a page's bar. */
const dotOf = (art: ArtName, ground = ""): HTMLElement => h("span", { class: `dot p-${art} ${ground}`.trim() }, sprite(`p-${art}`));
/**
 * V0.2's bar at the top of a page: back to the desktop, the app's picture, its name. At its end, the city's mark,
 * with a word beside it when there is something to know about the way to the city; pressing it opens the city's sheet.
 * `named: false` is for a page that says its own name under the bar (工坊, 出品, 设置, an app's page): the picture
 * stands for the name there, so the name is not said twice.
 */
function bar(title: string, dot: HTMLElement, named = true): HTMLElement {
  if (!named) dot.title = title;
  return h(
    "div",
    { class: "v2bar" },
    labelled(
      h("button", { class: "sq dark", title: backTitle(history.state), onclick: () => back(go) }, sprite("i-left")),
      backTitle(history.state),
    ),
    dot,
    named && h("h1", {}, title),
    // The city's name is said in words a screen reader reads, beside the word on the link (an aria-label would hide that word).
    h(
      "button",
      { class: "city-mark", title: cityName(), onclick: () => cityStatus.open() },
      h("i", {}, sigilOf(city, 24)),
      h("span", { class: "visually-hidden" }, cityName()),
      cityStatus.word(),
    ),
  );
}
/** A page the desktop opens, under V0.2's bar. */
function v2page(title: string, art: ArtName, ...children: Child[]): HTMLElement {
  return h("div", { class: "v2page" }, bar(title, dotOf(art)), h("div", { class: "body" }, cityStatus.line(), ...children));
}

async function home(token: number): Promise<void> {
  const held = await load();
  if (!held) return welcome(token);
  device.ctx.get("keys")?.load(identityOf(held.did, held.secret));
  show(
    token,
    h(
      "div",
      { id: "desk" },
      top(held.did),
      // As in V0.2, the shell's own tile is the passport alone: 日志 is in 设置, and 出品 is reached from the
      // workshop's 发布应用, which only residents see (packages/app-workshop bar).
      h("div", { class: "grid" }, tile(tPassport("护照"), "passport", "/passport"), ...appTiles(held.did), addTile()),
      h("section", { class: "widgets" }, slotBox("home.apps", token)),
    ),
    saveRemind(held),
  );
}

/** No identity on this device: the desktop under V0.2's welcome, with the ways in. */
async function welcome(token: number): Promise<void> {
  const desk = h(
    "div",
    { id: "desk" },
    top(undefined),
    // The city's default apps are here before anyone signs in, as a first visit to V0.2 showed them: a visitor reads
    // the calendar and the archive without an identity.
    h("div", { class: "grid" }, tile(tPassport("护照"), "passport", "/passport"), ...appTiles(undefined), addTile()),
  );
  // Identities V0.2 left on this origin continue as the same people: the upgrade's own page (packages/upgrade
  // src/client) stands in the welcome's place. The address becomes its address, with no entry of its own, so going
  // back leaves it; someone who came back from that page gets the welcome below, with the other ways in. With the
  // upgrade row unloaded there is no such page, and the welcome below is all there is.
  const olds = await listOld().catch(() => []);
  if (olds.length > 0 && device.ctx.get("ui")?.has("upgrade") && openedFrom(history.state) !== "/upgrade") {
    history.replaceState(history.state, "", pathOut(PREFIX, "/upgrade"));
    return route({ moved: false, y: 0 });
  }
  show(
    token,
    desk,
    h(
      "div",
      { class: "welcome" },
      h(
        "div",
        { class: "inner" },
        h("div", { class: "mark" }, sprite("p-seal")),
        h("h2", {}, tShell("欢迎来到本城")),
        h("p", { class: "w-l" }, tShell("这台设备上还没有身份。")),
        h(
          "div",
          { class: "acts" },
          h("button", { class: "btn primary", onclick: () => go("/new") }, tKernel("新建身份")),
          h("button", { class: "btn", onclick: () => go("/receive") }, tKernel("登录")),
        ),
      ),
    ),
  );
}

/** 身份 is a section of 设置, as in V0.2's 市政厅 (packages/ui/src/views/identity): /me opens 设置 at it. */
const me = (token: number): Promise<void> => hallPage(token, "me");

/** The word on a record written here that the city has not kept yet: 未发送 with no way to the city, 正在发送 with one (city.css). */
const unsent = (): HTMLElement =>
  h("span", { class: "unsent" }, h("span", { class: "off" }, tShell("未发送")), h("span", { class: "on" }, tShell("正在发送")));

/**
 * What the person is typing in 日志, kept while the page is drawn again (the words arrive, the city's name is confirmed):
 * a page drawn again has a new field, and what was typed in the old one would be lost with nothing sent.
 */
let noteDraft = "";

/** 日志: notes this identity signs. They are kept on this device first and reach the city when it can be reached. */
async function notes(token: number): Promise<void> {
  const held = await load();
  if (!held || !noteStore) return go("/");
  const store: RecordClient = noteStore;
  const did = held.did;
  const list = h("ul", { class: "records" });
  // Someone who has written nothing sees that, not an empty heading (V0.2's 日志 said 暂无记录).
  const none = h("p", { class: "muted" }, tLog("暂无记录"));
  none.hidden = true;
  const status = h("p", { class: "muted" });
  const text = h("textarea", { rows: 3, placeholder: tShell("写点什么"), value: noteDraft });
  text.oninput = () => {
    noteDraft = text.value;
  };

  async function refresh(): Promise<void> {
    const records = await readNotes(store, NOTE_TYPE, did);
    listNotes(
      list,
      none,
      records.map((r) =>
        h(
          "li",
          {},
          h("div", {}, typeof r.body?.text === "string" ? r.body.text : tShell("（没有正文）")),
          // A note the city has says nothing more than its time; one that waits or was not kept says which, in a word.
          h(
            "div",
            { class: "muted meta" },
            h("span", {}, clockOf(Number(r.header.at), Date.now())),
            r.unkept ? h("span", { class: "unkept" }, tShell("被拒绝")) : r.pending && unsent(),
          ),
        ),
      ),
    );
  }

  const button = h("button", { class: "btn primary" }, tShell("发送"));
  button.onclick = async () => {
    button.disabled = true;
    try {
      if (await writeNote(store, NOTE_TYPE, city, text.value)) {
        noteDraft = "";
        text.value = "";
      }
      status.textContent = "";
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      button.disabled = false;
    }
    await refresh();
  };

  show(
    token,
    v2page(
      tLog("日志"),
      "stele",
      h("h2", {}, tShell("写一条")),
      text,
      h("div", { class: "acts" }, button),
      status,
      h("h2", {}, tShell("我写的")),
      list,
      none,
    ),
  );
  await refresh();
  // A note that arrives from another device of this person, or one that has just been delivered, shows by itself.
  const unwatch = store.watch({ by: did, type: NOTE_TYPE }, () => void refresh());
  // Drawn again meanwhile: the newer page watches for itself.
  if (token === current) leave = unwatch;
  else unwatch();
}

/** What the host said of a name the person asked for, in words that say what to do. */
const nameRefused = (err: unknown): string => {
  const word = (err as { word?: unknown } | null)?.word;
  if (word === "deny") return tId("这个句柄已被使用，请换一个。");
  if (word === "bad") return tId("这个句柄不能使用，请换一个。");
  return tId("没有取到句柄：{why}", { why: err instanceof Error ? err.message : String(err) });
};

/**
 * Waits until the city says the name is this person's. A new identity's records can be queued before its link to the
 * city is up, and then `write` returns before the host has its word; a name someone else took first is refused there.
 * Gives up waiting after a few seconds: the record is on its way, and the name shows once it arrives.
 */
async function nameHeld(name: string, did: string): Promise<void> {
  const garden = device.ctx.get("garden");
  if (!garden) return;
  for (let i = 0; i < 12; i++) {
    const holder = await garden.find(name).catch(() => undefined);
    if (holder === did) break;
    if (holder !== undefined) throw Object.assign(new Error(tId("这个句柄已被使用，请换一个。")), { word: "deny" });
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  // What garden read of this person while the name was on its way is from before.
  garden.forget(did);
}

/**
 * 新建身份: a handle, then the identity. The handle is the person's name in this city (garden/name, which anyone may
 * take, zumind 0161), so the identity is readable from its first moment; then the recovery key is saved (/key).
 * A device that already holds an identity with no name, left here part-way, only takes the name.
 */
async function create(token: number): Promise<void> {
  const held = await load();
  const named = held
    ? await device.ctx
        .get("garden")
        ?.mine()
        .catch(() => undefined)
    : undefined;
  if (held && named?.name) return go(person.recovery() === "unsaved" ? "/new/key" : "/");
  const input = h("input", {
    id: "new-handle",
    type: "text",
    name: "username",
    autocomplete: "username",
    autocapitalize: "off",
    spellcheck: false,
    placeholder: tId("例如 lin"),
  });
  input.setAttribute("aria-label", tId("句柄"));
  const hint = tId("别人可以用句柄找到你。");
  const say = h("p", { class: "muted" }, hint);
  say.setAttribute("aria-live", "polite");
  const button = h("button", { class: "btn primary net", type: "submit", disabled: true }, held ? tId("继续") : tIdentity("新建"));
  const free = new Set<string>();
  let asked = 0;
  let typing: ReturnType<typeof setTimeout> | undefined;
  const wanted = (): string => input.value.trim().toLowerCase();
  // Whether the name is free is the city's to say; while it cannot be asked, the host decides when it is taken.
  input.oninput = () => {
    clearTimeout(typing);
    const n = ++asked;
    const name = wanted();
    button.disabled = true;
    say.className = "muted";
    if (name !== "" && !SITE_NAME.test(name)) {
      say.textContent = tId("2 到 32 位：小写字母、数字、-");
      return;
    }
    say.textContent = hint;
    if (name === "") return;
    typing = setTimeout(async () => {
      const holder = await device.ctx
        .get("garden")
        ?.find(name)
        .catch(() => null);
      if (n !== asked) return;
      if (holder === null) return; // the city cannot be asked: the button says 要联网
      if (holder !== undefined && holder !== held?.did) {
        say.textContent = tId("这个句柄已被使用，请换一个。");
        return;
      }
      free.add(name);
      say.textContent = tId("可以使用");
      say.className = "id-ok";
      button.disabled = false;
    }, 350);
  };
  const form = h(
    "form",
    { class: "id-stack" },
    h("label", { htmlFor: "new-handle" }, tId("句柄")),
    h("div", { class: "id-name-field" }, h("span", {}, "@"), input),
    say,
    button,
  );
  form.onsubmit = async (e: Event) => {
    e.preventDefault();
    const name = wanted();
    if (!free.has(name)) return;
    button.disabled = true;
    input.disabled = true;
    say.className = "muted";
    say.textContent = tId("正在建立…");
    try {
      let me = await load();
      if (!me) {
        const secret = randomSecretKey();
        const rotationSecret = randomRotationSecret("p256");
        const devHandle = `${name}.localhost`;
        const { did, op } = await createGenesis({
          rotation: rotationKey("p256", rotationSecret),
          zuKeys: [toMultikey(publicKeyOf(secret))],
          handles: DEV ? [devHandle] : [],
        });
        await submitOperation(DIRECTORY, did, op);
        if (DEV) {
          // development only: the dev host lets a DID take a .localhost handle on its word
          const url = `${HOST}/.well-known/dev-handle`;
          await fetch(url, {
            method: "POST",
            body: devHandle,
            headers: { authorization: await authorize(did, url, secretKeySigner(secret)) },
          });
        }
        me = { did, secret, rotation: { curve: "p256", secret: rotationSecret } };
        await save(me);
        device.ctx.get("keys")?.load(identityOf(did, secret));
        await person.refresh();
      }
      if (!nameStore) throw new Error(tId("无法取句柄"));
      // The host's word is waited for: a name someone else took first is refused here, not later.
      await nameStore.write({ type: NAME_TYPE, key: name, to: city, body: {}, confirmed: true });
      await nameHeld(name, me.did);
      await person.refresh();
      go(person.recovery() === "unsaved" ? "/new/key" : "/");
    } catch (err) {
      const made = (await load()) !== undefined;
      say.className = "id-warn";
      say.textContent = made ? nameRefused(err) : tId("没有建成：{why}", { why: (err as Error).message });
      button.textContent = made ? tId("继续") : tIdentity("新建");
      input.disabled = false;
      free.delete(name);
      input.focus();
    }
  };
  show(token, v2page(tKernel("新建身份"), "seal", form));
}

/** /new/key: 保存恢复密钥 in three screens (identity/key-flow.ts); nothing to do once it is saved or held elsewhere. */
async function keyPage(token: number): Promise<void> {
  await person.refresh();
  const held = await load();
  // Opened by the upgrade's page for a did:zu made there: back to it afterwards, where the rest of the upgrade is.
  const after = openedFrom(history.state) === "/upgrade" ? "/upgrade" : "/";
  if (!held || person.recovery() !== "unsaved") return go(after);
  const name = await device.ctx
    .get("garden")
    ?.mine()
    .then((space) => space?.name ?? undefined)
    .catch(() => undefined);
  show(
    token,
    v2page(
      tKernel("恢复密钥"),
      "seal",
      keyFlow({
        key: () => person.recoveryKey(),
        account: name ?? held.did,
        confirm: (typed) => person.confirm(typed),
        done: () => go(after),
      }),
    ),
  );
}

/** Keeps a key that arrived, after the checks of login.md "Receiving the Key". */
async function receiveKey(bytes: Uint8Array, status: HTMLElement): Promise<void> {
  const msg = readKeyMessage(bytes);
  if (!msg || !(await keyBelongs(msg, (did, pub) => resolver.isCurrentKey(did, pub)))) {
    status.textContent = tId("无法登录：收到的信息无法验证。");
    return;
  }
  await save({ did: msg.did, secret: msg.key });
  go("/");
}

/**
 * 登录, as Signal's welcome asks it (我可以用旧手机 / 我无法用旧手机): with a device that holds the identity, which
 * stops no device, or with the recovery key, which stops the others. Both are on the page at once; 新建身份 at the foot.
 */
async function receive(token: number): Promise<void> {
  const choice = (title: string, line: string, path: string, net: boolean): HTMLElement =>
    h(
      "button",
      { class: net ? "id-choice net" : "id-choice", type: "button", onclick: () => go(path) },
      h("b", {}, title),
      h("span", {}, line),
    );
  show(
    token,
    v2page(
      tKernel("登录"),
      "seal",
      h(
        "div",
        { class: "id-choices" },
        choice(tId("我可以用已登录的设备"), tId("用已登录的设备扫描二维码，快速登录"), "/receive/scan", true),
        choice(tId("我无法用已登录的设备"), tKernel("使用恢复密钥登录"), "/recover", false),
        // The upgrade's way in for someone whose browser has no V0.2 keyring; there with the upgrade row, gone with it.
        device.ctx.get("ui")?.has("upgrade") && choice(tId("我有旧版的恢复密钥"), tId("从旧版迁移身份"), "/upgrade/key", false),
      ),
      h(
        "p",
        { class: "id-foot center" },
        tId("还没有身份？"),
        h("button", { class: "link", type: "button", onclick: () => go("/new") }, tKernel("新建身份")),
      ),
    ),
  );
}

/** 登录 with a device that holds the identity: this device's code, read by that one (identity/link-pages.ts). */
async function receiveScan(token: number): Promise<void> {
  const status = h("p", { class: "muted" });
  const panel = receivePanel({
    kit: loadKit,
    newCode: () => newLoginCode(HOST),
    wait: (roomUrl, signal) => waitForSealed(roomUrl, { signal }),
    accept: (bytes) => receiveKey(bytes, status),
    current: async () => (await load())?.did,
    city: cityName(),
  });
  leave = panel.stop;
  show(token, v2page(tKernel("登录"), "seal", panel.el, status));
}

/** 登录 with the recovery key, under Signal's words for the screen (EnterAepScreen). */
async function recoverPage(token: number): Promise<void> {
  show(
    token,
    v2page(
      tKernel("登录"),
      "seal",
      h("h2", {}, tId("输入你的恢复密钥")),
      h("p", { class: "muted" }, tId("恢复密钥是恢复身份的必要密钥。")),
      recoverPart(),
    ),
  );
}

/** The recovery-key half of 登录: a new signing key for this device, rotated in with the recovery key (identity/recovery.ts). */
function recoverPart(): HTMLElement {
  return recoverForm({
    log: async (did) => {
      const res = await fetch(`${DIRECTORY.replace(/\/$/, "")}/${did}/log/audit`);
      if (!res.ok) throw new Error(res.status === 404 ? tId("目录里没有这个身份") : tId("目录回答 {status}", { status: res.status }));
      return (await res.json()) as AuditEntry[];
    },
    submit: (did, op) => submitOperation(DIRECTORY, did, op),
    // A name with no dot is a name in this city (garden/name), as 保存恢复密钥 files the key under it; else a handle.
    resolveName: async (handle) =>
      handle.includes(".")
        ? resolveHandle(handle, { fetch: handleFetch, dev: DEV })
        : ((await device.ctx.get("garden")?.find(handle)) ?? undefined),
    keep: async (held) => {
      await save(held);
      device.ctx.get("keys")?.load(identityOf(held.did, held.secret));
    },
    go,
  });
}

/** What 交出 needs: the key, the person's name, the city of the site the key goes to, and where to go after. */
function giveEnv(held: Held): GiveEnv {
  return {
    did: held.did,
    secret: held.secret,
    post: (roomUrl, sealed) => postSealed(roomUrl, sealed),
    name: async () => (await device.ctx.get("garden")?.mine())?.name ?? undefined,
    cityOf: (origin) => (origin === HOST ? Promise.resolve(cityShown || undefined) : cityAt(origin)),
    done: () => go("/"),
  };
}

/** Another city's name, as its host's pol-city says it; undefined when it does not say in time. */
async function cityAt(origin: string): Promise<string | undefined> {
  const res = await fetch(`${origin}/.well-known/pol-city`, { signal: AbortSignal.timeout(3000) }).catch(() => undefined);
  const body = res?.ok ? ((await res.json().catch(() => undefined)) as Running | undefined) : undefined;
  return typeof body?.name === "string" && body.name !== "" ? body.name : undefined;
}

async function give(token: number): Promise<void> {
  const held = await load();
  if (!held) return go("/");
  // The viewfinder, for a phone whose own camera opens a browser that does not hold the identity (identity/link-pages.ts).
  const panel = givePanel({ kit: loadKit, ...giveEnv(held) });
  leave = panel.stop;
  show(token, v2page(tId("连接新设备"), "seal", panel.el));
}

/** /link: what a phone's own camera opens. The host sends the code's room address here, the code's key after the #. */
async function linkPage(token: number): Promise<void> {
  const room = new URLSearchParams(location.search).get("room") ?? "";
  const held = await load();
  const panel = linkPanel({
    code: `${HOST}/.well-known/zu-relay/${room}${location.hash}`,
    give: held ? giveEnv(held) : undefined,
    city: cityName(),
    appName: document.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute("content") || cityName(),
  });
  show(token, v2page(tId("连接新设备"), "seal", panel.el));
}

/** The login page, opened by a receiving page of another origin on this device (login.md "On the Same Device"). */
async function loginPage(token: number): Promise<void> {
  const opener = window.opener as Window | null;
  const held = await load();
  if (!opener) return show(token, v2page(tKernel("登录"), "seal", h("p", { class: "muted" }, tId("这一页由要登录的网站打开。"))));
  if (!held) return show(token, v2page(tKernel("登录"), "seal", h("p", { class: "muted" }, tId("这台设备上的这个网站没有身份。"))));
  window.addEventListener("message", (e: MessageEvent) => {
    if (e.source !== opener || !(e.data instanceof Uint8Array) || !readLoginRequest(e.data)) return;
    // the receiving origin is the one the browser reports, never one taken from a message
    const origin = e.origin;
    show(
      token,
      v2page(
        tKernel("登录"),
        "seal",
        h("p", {}, tId("把这个身份交给 {origin}？", { origin })),
        h("p", { class: "mono" }, held.did),
        h(
          "div",
          { class: "row" },
          h(
            "button",
            {
              onclick: () => {
                opener.postMessage(keyMessage(held.did, held.secret), origin);
                window.close();
              },
            },
            tId("交出"),
          ),
          h("button", { class: "btn", onclick: () => window.close() }, tId("不交")),
        ),
      ),
    );
  });
  show(token, v2page(tKernel("登录"), "seal", h("p", { class: "muted" }, tId("等待请求…"))));
  opener.postMessage(READY, "*");
}

/** The slot on the page shown now, drawn again after each click and whenever an app asks. */
let redrawSlot: (() => void) | undefined;
device.ctx.get("views")?.watch(() => redrawSlot?.());

/** A box that holds what apps draw into `slot`, for the page with this token. */
function slotBox(slot: string, token: number, props: () => Readonly<Record<string, unknown>> = () => ({})): HTMLElement {
  const box = h("div", {});
  const report = (err: unknown): void => device.ctx.logger(slot).warn(err);
  const draw = (): void => {
    if (token !== current) return;
    const drawn = device.ctx.get("views")?.draw(slot, props()) ?? [];
    redrawInto(
      box,
      drawn.map((d) => renderView(d.view, document, report, redraw)),
    );
  };
  const redraw = (): void => {
    draw();
    void device.ctx.get("services")?.settled().then(draw);
  };
  redrawSlot = draw;
  draw();
  return box;
}

function slotPage(
  slot: string,
  frame: (box: HTMLElement) => Child[],
  wide: boolean,
  props?: () => Readonly<Record<string, unknown>>,
): (token: number) => Promise<void> {
  return async (token) => {
    app.className = wide ? "wide" : "";
    show(token, ...frame(slotBox(slot, token, props)));
  };
}

/**
 * 设置: V0.2's 市政厅, drawn by the React layer for packages/app-hall, at /settings; a section at
 * /settings/hall/<section>. 身份 (the shell's) and 服务 (packages/app-services) come into its place hall.section.
 */
async function hallPage(token: number, path: string): Promise<void> {
  void person.refresh();
  const ui = device.ctx.get("ui");
  const within = (sub: string): void => go(`/settings/hall${sub ? `/${sub}` : ""}`);
  const surface = ui?.surface("app-hall", { path, go: within, to: go, home: () => go("/") });
  if (!surface) return missing(kit, here())(token);
  leave = () => ui?.leave();
  app.className = "wide";
  show(token, surface);
}
const settings = (token: number): Promise<void> => hallPage(token, "");
/**
 * 升级你的身份: the upgrade from V0.2, drawn by the React layer for packages/upgrade (its src/client), at /upgrade; the
 * old recovery key at /upgrade/key. With the upgrade row unloaded there is no such page.
 */
async function upgradePage(token: number): Promise<void> {
  const ui = device.ctx.get("ui");
  const within = (sub: string): void => go(`/upgrade${sub ? `/${sub}` : ""}`);
  const surface = ui?.surface("upgrade", { path: here().slice("/upgrade/".length), go: within, to: go, home: () => go("/") });
  if (!surface) return missing(kit, here())(token);
  leave = () => ui?.leave();
  app.className = "wide";
  show(token, surface);
}
/**
 * An installed app's own page, /<short name>/<path> or /app/<id>/<path>
 * (shell/addresses.ts appBase): the shell's bar (the way back, the app's
 * name) over what that one app put into app.page. The app is given where it
 * is (`path`) and a way to move within itself (`go`).
 */
async function appPage(token: number): Promise<void> {
  const apps = installedApps();
  const at = appAt(here(), apps);
  const installed = at?.app;
  const base = installed ? appBase(installed, apps) : `/app/${here().slice("/app/".length).split("/")[0] ?? ""}`;
  app.className = "wide";
  const box = h("div", { class: "kit" });
  const report = (err: unknown): void => device.ctx.logger("app.page").warn(err);
  const props = {
    path: (at?.rest ?? "").split("/").slice(1).map(decodeURIComponent).join("/"),
    go: (path: string): void => go(`${base}${path ? `/${path.split("/").map(encodeURIComponent).join("/")}` : ""}`),
  };
  // An app whose view came with pol: the React layer draws it, with its own bar and its own way back.
  const ui = device.ctx.get("ui");
  const surface = installed ? ui?.surface(installed.name, { ...props, to: go, home: () => go("/") }) : undefined;
  if (surface) {
    leave = () => ui?.leave();
    show(token, surface);
    return;
  }
  const draw = (): void => {
    if (token !== current) return;
    // The app's view arrived after this page was drawn (an app installed a moment ago): the page is the view's now.
    if (installed && ui?.has(installed.name)) return void route({ moved: false, y: window.scrollY });
    const view = installed ? device.ctx.get("views")?.drawOne("app.page", installed.name, props) : undefined;
    const why = installed?.error === undefined ? undefined : failedLine(installed.error);
    const shown = view === undefined ? (why ?? (installed ? tShell("这个应用没有页面。") : tShell("没有装这个应用。"))) : view;
    redrawInto(box, [renderView(shown, document, report, draw)]);
  };
  redrawSlot = draw;
  draw();
  // The bar's picture is the app's own mark, as on its tile.
  const dot = h(
    "span",
    { class: `dot ${installed ? markClass(installed) : "app"}` },
    markOf(installed ?? { icon: "a-sheet", color: "blue" }),
  );
  if (installed) colorInto(dot, installed);
  show(token, bar(installed ? titleOf(installed.name, installed.title) : tHall("应用"), dot, false), cityStatus.line(), box);
}

/** /settings/<name>/…: the page the plugin app-<name> shows through the React layer (日志, 语言与数据); 设置 when it shows none. */
async function settingsPage(token: number): Promise<void> {
  const [name = "", ...rest] = here().slice("/settings/".length).split("/");
  const ui = device.ctx.get("ui");
  const within = (path: string): void => go(`/settings/${name}${path ? `/${path}` : ""}`);
  const surface = ui?.surface(`app-${name}`, { path: rest.map(decodeURIComponent).join("/"), go: within, to: go, home: () => go("/") });
  if (!surface) return settings(token);
  leave = () => ui?.leave();
  app.className = "wide";
  show(token, surface);
}

/** A resident's page, /@name or /@name/<page>: what garden draws for that name. Read by anyone, signed in or not. */
async function personPage(token: number): Promise<void> {
  const [name = "", slug = ""] = here().slice(2).split("/").map(decodeURIComponent);
  app.className = "wide";
  // Where an app on this device draws residents' pages (园地's reader, V0.2's published garden), it draws this one.
  const ui = device.ctx.get("ui");
  const reader = ui?.person(slug === "" ? name : `${name}/${slug}`, {
    path: slug,
    go: (path) => go(`/@${encodeURIComponent(name)}${path ? `/${path.split("/").map(encodeURIComponent).join("/")}` : ""}`),
    to: go,
    home: () => go("/"),
  });
  if (reader) {
    leave = () => ui?.leave();
    show(token, reader);
    return;
  }
  const box = h("div", { class: "kit" });
  const report = (err: unknown): void => device.ctx.logger("person.page").warn(err);
  const draw = (): void => {
    if (token !== current) return;
    const drawn = device.ctx.get("views")?.draw("person.page", { name: name.toLowerCase(), slug }) ?? [];
    redrawInto(
      box,
      drawn.map((d) => renderView(d.view, document, report, draw)),
    );
  };
  redrawSlot = draw;
  draw();
  show(token, h("p", {}, h("a", { href: "/", className: "back" }, cityName())), box);
}

// 工坊 and 出品 are the two halves of V0.2's 工坊: both stand under its picture, on its ground.
// The workshop's pages have their own addresses under /workshop/ (shell/workshop.ts): it is told where it is, and moves with go.
const workshopPage = slotPage(
  "workshop.page",
  (box) => [bar(tKiln("工坊"), dotOf("stoa", "kiln"), false), cityStatus.line(), box],
  true,
  () => ({ ...workshopAt(here(), history.state, go) }),
);
/** Which of V0.2's apps an address of the shell leads to while that app is not on this device (shell/addresses.ts). */
const v02AppAt = (address: string): string | undefined => {
  const at = new URL(address, location.origin);
  const lead = leadOf(
    at,
    (path) => pageAt(path) !== undefined,
    (path) => device.ctx.get("ui")?.oldPath(path),
    device.ctx.get("apps")?.list(),
  );
  return lead.kind === "app" ? lead.name : undefined;
};
/** The workshop. Opened from the address of an app that is not here (shell/pages.ts appComing), it goes back there once that app is installed. */
const workshop = async (token: number): Promise<void> => {
  await workshopPage(token);
  const wanted = cameForApp(openedFrom(history.state), v02AppAt, kit.has);
  if (wanted === undefined || token !== current) return;
  leave = device.ctx.on("apps/changed", () => {
    if (kit.has(wanted) && token === current) history.back();
  });
};
const push = slotPage("push.page", (box) => [bar(tShell("出品"), dotOf("stoa", "kiln"), false), cityStatus.line(), box], true);
// The passport fills the window, as in V0.2, and has its own way home in its bar.
// At /passport/join/<city>#<code> and /passport/visit/<city> it is given the invitation or the city (shell/addresses.ts).
const passportPage = slotPage(
  "passport.page",
  (box) => [box],
  false,
  () => ({ ...passportAt(location) }),
);
// An invitation in the address is handed to the passport once (it holds it and turns to that city's page;
// it signs nothing by itself). The address then is the passport's own, so going back does not hand it over again.
const passport = async (token: number): Promise<void> => {
  if (passportAt(location).invite) {
    await device.ctx
      .get("passport")
      ?.joinWith(`${here()}${location.hash}`)
      .catch((err: unknown) => device.ctx.logger("passport").warn(err));
    history.replaceState(history.state, "", pathOut(PREFIX, "/passport"));
  }
  // The booklet is a view that came with pol (packages/ui/src/views/passport): the React layer draws it, with its own way home.
  const ui = device.ctx.get("ui");
  const surface = ui?.surface("app-passport", { path: "", go: () => go("/passport"), to: go, home: () => go("/") });
  if (surface) {
    leave = () => ui?.leave();
    app.className = "wide";
    show(token, surface);
    return;
  }
  await passportPage(token);
};

type Draw = (token: number) => Promise<void>;
/** A page's name, said in the person's words when the page is drawn. */
const named =
  (title: () => string): Route<Draw>["title"] =>
  () =>
    title();
const routes: Record<string, Route<Draw>> = {
  "/": { draw: home, title: () => undefined },
  "/me": { draw: me, title: named(() => tHall("身份")) },
  "/notes": { draw: notes, title: named(() => tLog("日志")) },
  "/new": { draw: create, title: named(() => tKernel("新建身份")) },
  "/receive": { draw: receive, title: named(() => tKernel("登录")) },
  "/give": { draw: give, title: named(() => tId("连接新设备")) },
  "/receive/scan": { draw: receiveScan, title: named(() => tKernel("登录")) },
  "/recover": { draw: recoverPage, title: named(() => tKernel("登录")) },
  "/new/key": { draw: keyPage, title: named(() => tKernel("恢复密钥")) },
  "/upgrade": { draw: upgradePage, title: named(() => tId("升级你的身份")) },
  "/upgrade/key": { draw: upgradePage, title: named(() => tKernel("登录")) },
  "/link": { draw: linkPage, title: named(() => tId("连接新设备")) },
  "/login": { draw: loginPage, title: named(() => tKernel("登录")) },
  "/settings": { draw: settings, title: named(() => tKiln("设置")) },
  "/workshop": { draw: workshop, title: named(() => tKiln("工坊")) },
  "/passport": { draw: passport, title: named(() => tPassport("护照")) },
  "/push": { draw: push, title: named(() => tShell("出品")) },
};
/** The apps on this device; none with no apps service. */
const installedApps = () => device.ctx.get("apps")?.list() ?? [];
/** An installed app's own page, at its short name or its ID. */
const appRoute: Route<Draw> = {
  draw: appPage,
  title: (path) => {
    const shown = appAt(path, installedApps())?.app;
    return shown ? titleOf(shown.name, shown.title) : tHall("应用");
  },
};
/** Routes under a page's own address: an app's page in the workshop, an installed app's own page, a resident's page. */
const prefixed: readonly (readonly [string, Route<Draw>])[] = [
  ["/workshop/", routes["/workshop"] as Route<Draw>],
  ["/passport/", routes["/passport"] as Route<Draw>],
  ["/app/", appRoute],
  ["/settings/", { draw: settingsPage, title: named(() => tKiln("设置")) }],
  ["/@", { draw: personPage, title: (path) => `@${decodeURIComponent(path.slice(2).split("/")[0] ?? "")}` }],
];
/** The page at a path: one of the shell's, else the page of the installed app whose short name it starts with. */
const pageAt = (path: string): Route<Draw> | undefined =>
  pageFor<Route<Draw> | undefined>(path, routes, prefixed, undefined) ?? (appAt(path, installedApps()) ? appRoute : undefined);

/** What the pages for addresses that lead nowhere yet are lent (shell/pages.ts). */
const kit: Kit = {
  show: (token, ...children) => show(token, ...children),
  page: (title, ...children) => v2page(title, "tholos", ...children),
  go,
  hold: (stop) => {
    leave = stop;
  },
  onApps: (listener) => device.ctx.on("apps/changed", listener),
  has: (name) => (device.ctx.get("apps")?.list() ?? []).some((a) => a.name === name),
  // Only a city default may still arrive by itself, and only on a device that has taken none of the city's defaults yet.
  coming: (name) => V02_DEFAULTS.has(name) && !(device.ctx.get("apps")?.list() ?? []).some((a) => a.byDefault),
  again: () => void route({ moved: false, y: window.scrollY }),
};
const keeper = storageKeeper();
// A count or a dot an app put on its tile shows on the desktop at once.
device.ctx.get("ui")?.onSignals(() => {
  if (here() === "/") void route({ moved: false, y: window.scrollY });
});

// Screen readers hear the new page's name (as Gatsby's route announcer does), and focus starts at
// the page, not on the link that was pressed, which a new page has replaced.
const announcer = h("p", { className: "visually-hidden", id: "route-announcer" });
announcer.setAttribute("aria-live", "polite");
announcer.setAttribute("aria-atomic", "true");
document.body.append(announcer);
app.tabIndex = -1;
history.scrollRestoration = "manual";

/**
 * Draws the page at the address. `moved`: the person moved here from another page of the shell,
 * so focus goes to the page and its name is said; `y`: where to scroll once it is drawn.
 */
async function route({ moved, y }: { moved: boolean; y: number }): Promise<void> {
  current += 1;
  const token = current;
  redrawSlot = undefined;
  app.className = "";
  leave?.();
  leave = undefined;
  // An address from before the paths (#/push) is the same page at its path (/push).
  const old = legacyPath(location.hash);
  if (old !== undefined) history.replaceState(history.state, "", pathOut(PREFIX, old));
  // A V0.2 address (/events/…, /join/<city>#<key>, /kiln/…) is the same thing at pol's address, with its # kept;
  // one that leads nowhere yet gets a page that says so (shell/addresses.ts, shell/pages.ts).
  const lead = leadOf(
    location,
    (path) => pageAt(path) !== undefined,
    (path) => device.ctx.get("ui")?.oldPath(path),
    // With no apps service there is nothing to install from: the app's page says it is not here.
    device.ctx.get("apps")?.list(),
  );
  if (lead.kind === "to") history.replaceState(history.state, "", pathOut(PREFIX, lead.address));
  const page: Route<Draw> =
    lead.kind === "app"
      ? { draw: appComing(kit, lead.name, appTitle(lead.name)), title: named(() => appTitle(lead.name)) }
      : lead.kind === "gone"
        ? { draw: gone(kit), title: named(() => tShell("旧版的地址")) }
        : (pageAt(here()) ?? {
            draw: missing(kit, here()),
            title: named(() => tShell("找不到这一页")),
          });
  const title = documentTitle(page.title(here()), cityName());
  document.title = title;
  await page.draw(token);
  if (token !== current) return;
  window.scrollTo(0, y);
  if (!keeper.asked()) void load().then((held) => keeper.held(held !== undefined));
  if (!moved) return;
  app.focus({ preventScroll: true });
  // Cleared first and set a moment later, so the same name twice in a row is said again
  // (a timer, not an animation frame: frames do not run in a tab in the background).
  announcer.textContent = "";
  setTimeout(() => {
    if (token === current) announcer.textContent = title;
  }, 100);
}
window.addEventListener("popstate", (event) => void route({ moved: true, y: scrollOf(event.state) }));
// A link to a page of the shell, in the shell or in what an app draws, moves without loading the page again.
document.addEventListener(
  "click",
  (event) => {
    const link = (event.target as Element | null)?.closest?.("a[href]");
    if (!(link instanceof HTMLAnchorElement) || event.defaultPrevented) return;
    const click = {
      button: event.button,
      modified: event.metaKey || event.ctrlKey || event.shiftKey || event.altKey,
      target: link.target,
      download: link.hasAttribute("download"),
    };
    const href = new URL(link.href);
    if (!keepsInShell(href, new URL(location.href), click)) return;
    // A page of another city opens that city: the page loads again there (zumind 0157).
    const named = cityInPath(href.pathname);
    if (named && `/${href.pathname.split("/")[1]}` !== PREFIX) return;
    event.preventDefault();
    // What follows the # goes along: an invitation's key is there (shell/addresses.ts).
    go(href.pathname + href.search + href.hash);
  },
  true,
);
void route({ moved: false, y: 0 });
// The words changed (the language packs arrived with other words than this device kept, or the person picked another
// language in 设置 → 语言): the page shown is drawn again in them, where it was scrolled to, with no reload.
onWords(() => void route({ moved: false, y: window.scrollY }));
// The desktop's tiles are the installed apps: when one is installed, removed, or takes a new name or picture, the desktop is drawn again.

device.ctx.on("apps/changed", () => {
  if (here() === "/") void route({ moved: false, y: window.scrollY });
});

/**
 * The city's name and description as the city signed them (pol/city), checked on this device. Where they are not
 * what the host said, the signed ones are what the shell shows from now on, and what this device keeps.
 */
async function confirmCityName(): Promise<void> {
  const store = device.ctx.get("store");
  if (!store) return;
  const [signed, said] = await Promise.all([readCityName(store, city), readCityAbout(store, city)]);
  const name = signed ?? cityShown;
  const about = said ?? cityAbout;
  if (name === cityShown && about === cityAbout) return;
  cityShown = name;
  cityAbout = about;
  // The page's cities keep what each one is called (zumind 0157); the page's own city is also kept for the next start.
  device.ctx.get("places")?.note(city, { ...(cityShown ? { name: cityShown } : {}), ...(cityAbout ? { about: cityAbout } : {}) });
  if (shown) return;
  try {
    localStorage.setItem(CITY_KEPT, JSON.stringify({ did: city, name: cityShown || undefined, about: cityAbout || undefined }));
  } catch {
    // no storage: read again next time
  }
  cityStatus.refresh();
  await route({ moved: false, y: window.scrollY });
}
void confirmCityName().catch((err: unknown) => device.ctx.logger("city").warn(err));
