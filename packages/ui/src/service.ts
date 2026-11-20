// The device's React layer, `ctx.ui` (zumind 0144), drawn through DeepSeek
// Harness's slot registry and renderer on the root (`ctx.slots`,
// `ctx.uiRenderer`: the ui-renderer row, renderer.ts), with dsh's store for
// what the layer itself shows. Apps hand it what they show through pol's own
// door, `ctx.views` (packages/device views.ts).
//
// An app shows a view by name (ctx.views.show); when the app came with pol (a
// row of pol's own tree, or an installed app pol published), a view of that
// name that came with pol (src/views) is put into dsh's registry: the app's own page
// into the keyed slot city.app under the app's name, any other view into the
// place it names. It is taken out when the app unloads. The shell asks for
// the one box all of it is drawn in (`surface`) and puts that box on the page.
//
// A view is given `os` (os.ts): what V0.2's views asked of V0.2's handle,
// answered here from pol's kernel services.

// V0.2's base styles first, then what pol adds to them: a view's own styles come after both and win where they speak.
import "./v02/style.css";
import "./v02/v02.css";
import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import { asTypeOf, Cards, isStandIn, LINK_TYPE, NO_LINKS, oldIdOf, readV02, standIn, type V02Links } from "@pol/app-kit";
import type { AppsService, CityService, CityView, FileService, KeyService, RecordClient, ViewService } from "@pol/device";
import { type Context, Service } from "cordis";
import type { AppSignal, OsCity, OsCityWindow, OsRole, SheetMount, ViewOs } from "./os.ts";
import { shortName, signalled } from "./os.ts";
import { type Said, type Sayer, SheetHost, sayer, Toast } from "./overlay.tsx";
import { Root, type Shown } from "./root.tsx";
import { withSaid } from "./said/index.ts";
import { backdrop } from "./v02/lib/sheet-core.js";
import { VERSION } from "./version.ts";
import { VIEWS } from "./views/index.ts";
import type { ViewComponent } from "./views/types.ts";
import { appTitle } from "./words.ts";

declare module "cordis" {
  interface Context {
    ui: UiService;
  }
}

/** Where the shell put the view, and how the view moves from there. */
export interface Place {
  /** Where the app is within itself. */
  readonly path: string;
  /** Moves within the app. */
  go(path: string): void;
  /** Moves to another page of the shell. */
  to(path: string): void;
  /** Back to the desktop. */
  home(): void;
}

/** A view that came with pol, as it is put into dsh's registry: its place, the places it leaves, and its inject face. */
interface ViewRegistration {
  readonly name: string;
  readonly key?: string;
  readonly id?: string;
  readonly order?: number;
  readonly children?: Readonly<Record<string, { readonly kind: "list"; readonly scope: "root" }>>;
  readonly inject: () => object;
}

/** dsh's registry as the views that came with pol meet it: by names known only at run time. */
interface ViewRegistry {
  register(options: ViewRegistration, component: ViewComponent): () => void;
  inject(slot: string, callback: () => () => void): () => void;
}

interface Entry {
  readonly plugin: string;
  readonly view: string;
  readonly api: object;
  /** True for the app's own page (city.app); false for a view put into a place another view left open. */
  readonly page: boolean;
  /** For a view put into a place: the place's name. */
  readonly slot: string | undefined;
  readonly off: () => void;
}

/** The space a person keeps on the city's host (packages/garden), as far as a name goes. */
interface Spaces {
  of(did: string): Promise<{ readonly name: string | null }>;
}

/** The names on the city's cards: each DID's own, and those the city keeps from V0.2 by stand-in. */
interface Cardbook {
  readonly own: ReadonlyMap<string, string>;
  readonly old: ReadonlyMap<string, string>;
  readonly links: V02Links;
}
const NO_CARDS: Cardbook = { own: new Map(), old: new Map(), links: NO_LINKS };

async function readCardbook(store: RecordClient, city: string): Promise<Cardbook> {
  const [real, v02] = await Promise.all([Cards.list(store, { to: city, key: "card" }), readV02(store, city, ["site/card"])]);
  const own = new Map<string, string>();
  // Newest first: the first card of each DID is the one that stands.
  for (const c of real) if (!own.has(c.by) && c.body.name.trim() !== "") own.set(c.by, c.body.name.trim());
  const old = new Map<string, string>();
  for (const c of v02.of(Cards).sort((a, b) => b.at - a.at))
    if (!old.has(c.by) && c.body.name.trim() !== "") old.set(c.by, c.body.name.trim());
  return { own, old, links: v02.links };
}

const NOWHERE: Shown = { plugin: "", path: "", person: "", words: 0 };
/** How long a sheet takes to slide away (V0.2's style.css). */
const SHEET_MS = 220;
/** V0.2's pages that are the shell's own pages in pol. */
const SHELL_PAGES: Readonly<Record<string, string>> = {
  "": "/",
  kiln: "/workshop",
  passport: "/passport",
  hall: "/settings",
  identity: "/me",
  log: "/settings/log",
};
/** The first part of the shell's own addresses: such a path is pol's already. */
const POL_PAGES: ReadonlySet<string> = new Set([
  ...["app", "me", "notes", "new", "receive", "give", "recover", "login", "settings", "workshop", "push"],
  // The upgrade's own page (packages/upgrade), which the shell draws at /upgrade.
  "upgrade",
]);
/** The publisher of the apps that come with pol (packages/app-workshop POL). A resident's listing is published under their DID. */
const POL = "pol";

/** pol's view of the city in V0.2's shape (os.ts). */
function cityOf(view: CityView): OsCity | null {
  if (view.did === "") return null;
  const coordinator = view.roles.includes("coordinator");
  const role: OsRole = coordinator ? "coord" : view.roles.includes("curator") ? "curator" : view.resident ? "member" : "";
  return {
    id: view.did,
    name: view.label,
    about: "",
    founder: "",
    at: 0,
    home: globalThis.location?.origin ?? "",
    logo: "",
    members: new Set(view.residents),
    count: view.residents.length,
    pending: 0,
    founded: false,
    steward: coordinator,
    visa: view.resident,
    inviter: view.roles.includes("inviter"),
    applied: false,
    declined: null,
    member: view.resident,
    visiting: !view.resident,
    role,
    manages: coordinator,
    delisted: new Set(),
    featured: "",
    defaults: [],
    pins: new Map(),
    apps: new Map(),
  };
}

export class UiService extends Service {
  static readonly inject = ["slots", "uiRenderer", "views"];
  static readonly about = { title: "界面", summary: "用 React 画随 pol 来的视图，照 DeepSeek Harness 的插槽与渲染器", version: VERSION };

  // What changes is kept in one object: a service reached through another
  // plugin's ctx is an object derived from this one, and a field set there would not be set here.
  private readonly m: {
    /** Draws the root slot into a node; what it returns takes it away. */
    readonly mount: (container: HTMLElement) => () => void;
    readonly shown: ReturnType<typeof createSnapshotStore<Shown>>;
    readonly entries: Map<string, Entry>;
    /** What each app (by its name) told the desktop through os.waiting and os.unread. */
    readonly signals: ReturnType<typeof createSnapshotStore<ReadonlyMap<string, AppSignal>>>;
    /** Where a V0.2 address leads on this device; undefined when the address is pol's own or nothing here answers to it. */
    address: (path: string) => string | undefined;
    place: Place | undefined;
    /** The line at the foot of the page (overlay.tsx). */
    readonly said: Sayer;
    /** The page last drawn in the box (an app's place or a resident's page): drawing another is a move. */
    at: string | undefined;
    root: HTMLElement | undefined;
    portals: HTMLElement | undefined;
    unmount: (() => void) | undefined;
  };

  constructor(ctx: Context) {
    super(ctx, "ui");
    const registry = ctx.slots;
    const shown = createSnapshotStore<Shown>(NOWHERE, { flush: "sync" });
    const said = createSnapshotStore<Said>({ text: "", bad: false, show: false }, { flush: "sync" });
    const signals = createSnapshotStore<ReadonlyMap<string, AppSignal>>(new Map(), { flush: "sync" });
    const line = sayer(said);
    const signal = (plugin: string, said: Parameters<typeof signalled>[1]): void => {
      const now = signals.getSnapshot();
      const next = signalled(now.get(plugin), said);
      const was = now.get(plugin);
      if (was && was.waiting === next.waiting && was.label === next.label && was.unread === next.unread) return;
      signals.set(new Map(now).set(plugin, next));
    };
    const m: UiService["m"] = {
      mount: (container) => ctx.uiRenderer.mount(container),
      shown,
      entries: new Map(),
      signals,
      address: () => undefined,
      place: undefined,
      said: line,
      at: undefined,
      root: undefined,
      portals: undefined,
      unmount: undefined,
    };
    this.m = m;
    const warn = (err: unknown): void => ctx.logger("ui").warn(err);

    registry.register(
      {
        name: "root",
        children: {
          "city.app": { kind: "keyed", scope: "root" },
          "city.overlay": { kind: "list", scope: "root" },
          // A resident's public page (/@name): whichever app shows a reader for it (园地's garden.read).
          "shell.person": { kind: "list", scope: "root" },
        },
        inject: () => ({ hooks: { shown } }),
      },
      Root,
    );
    registry.inject("city.overlay", () =>
      registry.register({ name: "city.overlay", id: "toast", order: 1000, inject: () => ({ hooks: { said } }) }, Toast),
    );

    // The words (the locale row loads V0.2's language packs, locale.ts): when they arrive, or the language changes,
    // what is on the page is drawn afresh.
    const reworded = (): void => shown.set({ ...shown.getSnapshot(), words: shown.getSnapshot().words + 1 });
    globalThis.addEventListener?.("sibian:l10n", reworded);

    const toast = (text: string, bad = false): void => line.say(text, bad);

    // Sheets, as V0.2's overlay made them: the opener's HTML in a node kept here, one entry in city.overlay each.
    const sheets = new Map<string, Set<() => void>>();
    let sheetCount = 0;
    const sheetFor =
      (plugin: string) =>
      (html: string, onMount?: SheetMount, opts: { keep?: boolean } = {}): (() => void) => {
        sheetCount += 1;
        const id = `sheet:${sheetCount}`;
        const wrap = document.createElement("div");
        wrap.className = "sheet-wrap";
        wrap.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
        let stop: unknown;
        let closing = false;
        let mounted = false;
        const halt = (): void => {
          const then = stop;
          stop = undefined;
          if (typeof then !== "function") return;
          try {
            then();
          } catch (err) {
            warn(err);
          }
        };
        const first = (): void => {
          if (mounted) return;
          mounted = true;
          requestAnimationFrame(() => wrap.classList.add("on"));
          if (onMount) stop = onMount(wrap.firstElementChild as HTMLElement, close);
        };
        const face = { node: wrap, first };
        const off = registry.inject("city.overlay", () =>
          registry.register({ name: "city.overlay", id, order: 100 + sheetCount, inject: () => face }, SheetHost),
        );
        const dispose = (): void => {
          sheets.get(plugin)?.delete(dispose);
          off();
          halt();
        };
        const mine = sheets.get(plugin) ?? new Set();
        sheets.set(plugin, mine);
        mine.add(dispose);
        function close(): void {
          if (closing) return;
          closing = true;
          wrap.classList.remove("on");
          halt();
          setTimeout(dispose, SHEET_MS);
        }
        backdrop(wrap, close, opts);
        return close;
      };

    // Records changed: one count for all types, and everyone who asked is told.
    let version = 0;
    const changed = new Set<() => void>();
    const tell = (listeners: Iterable<() => void>): void => {
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch (err) {
          warn(err);
        }
      }
    };
    const onChange = (listener: () => void): (() => void) => {
      changed.add(listener);
      return () => changed.delete(listener);
    };
    let unwatch: (() => void) | undefined;
    const watchRecords = (): void => {
      if (unwatch) return;
      unwatch = (ctx.get("store") as RecordClient | undefined)?.watch({}, () => {
        version += 1;
        tell(changed);
      });
    };

    // Names, in this order: the name on the person's own card (site/card, key "card"); the name on the card the
    // city keeps from their V0.2 identity (kinds/v02.ts: a stand-in's own, or the one the city's v02/link says a DID continues);
    // the name of their space in the city; else the short form. Asked once for each person and kept until a card,
    // the city's reading of a V0.2 card (v02-site/card), a link or a garden name changes; then every name is asked
    // again and the views are told through os.circle.on.
    const names = new Map<string, string | null>();
    const named = new Set<() => void>();
    let cards: Promise<Cardbook> | undefined;
    let cardsFor = "";
    let unwatchNames: (() => void) | undefined;
    const forget = (): void => {
      cards = undefined;
      if (names.size === 0) return;
      names.clear();
      tell(named);
    };
    const cardbook = (): Promise<Cardbook> => {
      const store = ctx.get("store") as RecordClient | undefined;
      const city = cityView()?.did ?? "";
      if (!store || city === "") return Promise.resolve(NO_CARDS);
      if (!unwatchNames) {
        const offs = ["site/card", asTypeOf("site/card"), LINK_TYPE, "garden/name"].map((type) => store.watch({ type }, forget));
        unwatchNames = () => {
          for (const off of offs) off();
        };
      }
      if (cards && cardsFor === city) return cards;
      cardsFor = city;
      cards = readCardbook(store, city).catch(() => NO_CARDS);
      return cards;
    };
    const lookUp = async (did: string): Promise<string | null> => {
      const book = await cardbook();
      const now = book.links.did(did);
      const own = book.own.get(now) ?? book.own.get(did);
      if (own) return own;
      const old = oldIdOf(did) ?? book.links.old(did);
      const kept = old === undefined ? undefined : book.old.get(standIn(old));
      if (kept) return kept;
      if (isStandIn(now)) return null;
      const spaces = ctx.get("garden") as Spaces | undefined;
      return (await spaces?.of(now))?.name ?? null;
    };
    const nameOf = (did: string, fallback?: string): string => {
      // The city signs too (an admission in an open city, its appointments, what it took in from elsewhere): it is
      // called by its name, not by the tail of its DID.
      const here = cityView();
      if (here && did !== "" && did === here.did && here.label !== "") return here.label;
      if (!names.has(did)) {
        names.set(did, null);
        lookUp(did).then(
          (name) => {
            if (!name || names.get(did) === name) return;
            names.set(did, name);
            tell(named);
          },
          () => names.delete(did),
        );
      }
      // An empty fallback (a card with no name on it) says nothing: the short form of the DID, as for no fallback.
      return names.get(did) ?? (fallback || shortName(did));
    };
    ctx.effect(() => () => unwatchNames?.(), "ui.names");

    const apps = (): AppsService | undefined => ctx.get("apps") as AppsService | undefined;
    // A V0.2 address ("events/abc") on this device: the installed app of that name, or one of the shell's own
    // pages. Undefined for an address that is pol's already (/app/…, /@name) and for a name nothing here answers to.
    const moved = (path: string): string | undefined => {
      const [name = "", ...rest] = path.replace(/^\/+/, "").split("/");
      const tail = rest.length > 0 ? `/${rest.join("/")}` : "";
      const [bare = "", query = ""] = name.split(/(?=[?#])/);
      if (bare.startsWith("@") || POL_PAGES.has(bare)) return undefined;
      const page = SHELL_PAGES[bare];
      if (page !== undefined) return page === "/" ? `/${query}` : `${page}${tail}${query}`;
      const app = apps()
        ?.list()
        .find((a) => a.name === bare);
      return app ? `/app/${app.id}${tail}${query}` : undefined;
    };
    m.address = moved;
    // For os.go: an address nothing answers to is an app that is not installed, and leads to the workshop.
    const addressOf = (path: string): string => {
      const clean = `/${path.replace(/^\/+/, "")}`;
      const [bare = ""] = clean.slice(1).split(/[/?#]/);
      return moved(path) ?? (bare.startsWith("@") || POL_PAGES.has(bare) ? clean : "/workshop");
    };

    const cityNow = (): OsCity | null => {
      const city = ctx.get("city") as CityService | undefined;
      return city ? cityOf(city.now()) : null;
    };
    const cityView = (): CityView | undefined => (ctx.get("city") as CityService | undefined)?.now();
    const roleOf = (who: string): OsRole => {
      const view = cityView();
      if (!view) return "";
      if (view.holders.coordinator.includes(who)) return "coord";
      if (view.holders.curator.includes(who)) return "curator";
      return view.residents.includes(who) ? "member" : "";
    };
    const cityWindow: OsCityWindow = {
      now: cityNow,
      list: () => {
        const city = cityNow();
        return city ? [city] : [];
      },
      go: () => {},
      ready: () => cityView()?.loaded ?? true,
      watch: () => () => {},
      on: (listener) => {
        watchRecords();
        return onChange(listener);
      },
      get: cityNow,
      role: roleOf,
      can: (what, who) => {
        const role = roleOf(who);
        return what === "review" ? role === "coord" || role === "curator" : role === "coord";
      },
      members: () => [...(cityView()?.residents ?? [])],
      count: () => cityView()?.residents.length ?? 0,
      seats: () => [],
      all: () => {
        const city = cityNow();
        return new Map(city ? [[city.id, city]] : []);
      },
      programs: () => [],
      host: cityNow,
      tag: () => cityView()?.did ?? "",
      key: () => null,
      keyNow: async () => null,
      recheck: async () => null,
      differ: () => {},
    };

    // What a view asks of the shell (os.ts). Records are the app's side.
    const osFor = (plugin: string): ViewOs => ({
      app: plugin,
      manifest: { id: plugin, name: plugin, reads: [], frame: "own" },
      me: () => {
        const did = (ctx.get("keys") as KeyService | undefined)?.did() ?? "";
        return { id: did, name: did === "" ? "" : nameOf(did) };
      },
      name: nameOf,
      who: (did) => did,
      seat: () => null,
      title: () => {
        const app = apps()
          ?.list()
          .find((a) => a.name === plugin);
        return app ? appTitle(plugin, app.title) : plugin;
      },
      toast,
      go: (path) => m.place?.to(addressOf(path)),
      sheet: sheetFor(plugin),
      onBatch: (_patterns, listener) => {
        watchRecords();
        return onChange(listener);
      },
      versionOf: () => version,
      file: async (cid, type) => (ctx.get("files") as FileService | undefined)?.show(cid, type),
      city: cityWindow,
      circle: {
        on: (listener) => {
          named.add(listener);
          return () => named.delete(listener);
        },
      },
      waiting: (n, label) => signal(plugin, { waiting: n, ...(label === undefined ? {} : { label }) }),
      unread: (on) => signal(plugin, { unread: on }),
    });

    // Follows what apps show. A view's code loads when the app shows it; once loaded it goes into dsh's registry:
    // the app's own page into city.app under the app's name, any other into the place it names. It comes out with the app.
    // A view's place and the places it leaves are named in its folder's index.ts, and its props are V0.2's (views/
    // types.ts, checked under the views' own settings): names and props the registry's checks cannot see, so the
    // views reach it through this one face, unchecked.
    const views = registry as unknown as ViewRegistry;
    const pol = ctx.views as ViewService;
    const keyOf = (plugin: string, view: string): string => `${plugin}\u0000${view}`;
    // A view that came with pol is drawn only for an app that came with pol: a row of pol's own tree (no installed
    // app goes by the plugin's name), or an installed app pol published (packages/device apps.ts Installed.publisher,
    // market.ts appId). A plugin is known here by its name only, the short name of an installed app, which apps by
    // other publishers may share: when any running app of that name is not pol's, the view is not drawn with its api,
    // whatever view it names, and the shell draws the app's own page.
    const ours = (plugin: string): boolean =>
      (apps()?.list() ?? []).filter((a) => a.name === plugin && a.enabled !== false).every((a) => a.publisher === POL);
    const sync = (): void => {
      const now = new Map(pol.shown().map((s) => [keyOf(s.plugin, s.view), s]));
      for (const [key, entry] of m.entries) {
        if (now.get(key)?.api === entry.api) continue;
        entry.off();
        m.entries.delete(key);
        if (entry.page && shown.getSnapshot().plugin === entry.plugin) shown.set({ ...shown.getSnapshot(), plugin: "", path: "" });
        // An app that shows nothing here any more has nothing to say on its tile.
        if (![...m.entries.values()].some((e) => e.plugin === entry.plugin) && signals.getSnapshot().has(entry.plugin)) {
          const left = new Map(signals.getSnapshot());
          left.delete(entry.plugin);
          signals.set(left);
        }
      }
      for (const [key, s] of now) {
        const view = VIEWS.get(s.view);
        if (m.entries.has(key) || !view || !ours(s.plugin)) continue;
        const page = view.slot === undefined;
        if (page && [...m.entries.values()].some((e) => e.page && e.plugin === s.plugin)) {
          ctx.logger("ui").warn(`${s.plugin} shows ${s.view} as its page, and has a page already`);
          continue;
        }
        // The app's side of the view is its inject face, as in dsh: the view gets `os` and `api` as props. What the
        // api's methods throw is said in the person's words (said/index.ts).
        const face = { os: osFor(s.plugin), api: withSaid(s.api, s.plugin) };
        const children = Object.fromEntries((view.places ?? []).map((name) => [name, { kind: "list", scope: "root" }] as const));
        const options: ViewRegistration = {
          ...(page ? { name: "city.app", key: s.plugin } : { name: view.slot as string, id: key, order: view.order ?? 0 }),
          ...(view.places?.length ? { children } : {}),
          inject: () => face,
        };
        let registered: (() => void) | undefined;
        let gone = false;
        view.load().then((component) => {
          if (!gone) registered = views.inject(options.name, () => views.register(options, component));
        }, warn);
        const off = (): void => {
          gone = true;
          registered?.();
          for (const dispose of [...(sheets.get(s.plugin) ?? [])]) dispose();
        };
        m.entries.set(key, { plugin: s.plugin, view: s.view, api: s.api, page, slot: view.slot, off });
      }
    };
    sync();
    pol.watch(sync);

    ctx.effect(
      () => () => {
        line.stop();
        globalThis.removeEventListener?.("sibian:l10n", reworded);
        unwatch?.();
        for (const entry of m.entries.values()) entry.off();
        m.unmount?.();
        m.root?.remove();
        m.portals?.remove();
      },
      "ui.root",
    );
  }

  /** Whether this app's page is a view that came with pol. */
  has(plugin: string): boolean {
    return [...this.m.entries.values()].some((entry) => entry.page && entry.plugin === plugin);
  }

  /**
   * The box the React layer is drawn in, showing this app's view at `place`;
   * undefined when the app has no view here. The box is one and the same each
   * time: the shell puts it on the page that shows the app.
   */
  surface(plugin: string, place: Place): HTMLElement | undefined {
    const { m } = this;
    if (!this.has(plugin)) return undefined;
    m.place = place;
    this.arrive(`${plugin}\u0000${place.path}`);
    m.shown.set({ ...m.shown.getSnapshot(), plugin, path: place.path, person: "" });
    return this.root();
  }

  /** Whether an app that came up on this device draws residents' public pages (a view in the place shell.person). */
  hasPerson(): boolean {
    return [...this.m.entries.values()].some((entry) => entry.slot === "shell.person");
  }

  /**
   * The same box, showing a resident's public page: `sub` is their name and
   * the page within their site ("name" or "name/page"). Undefined when no app
   * here draws such pages; the shell then draws what it always drew.
   */
  person(sub: string, place: Place): HTMLElement | undefined {
    const { m } = this;
    if (!this.hasPerson()) return undefined;
    m.place = place;
    this.arrive(`@${sub}`);
    m.shown.set({ ...m.shown.getSnapshot(), plugin: "", path: "", person: sub });
    return this.root();
  }

  /**
   * The box is to show `page`. Another page than the last one drawn is a move, and the line at the foot of the page
   * is told. The shell leaves (leave) and draws the same page again on a redraw: that is not a move.
   */
  private arrive(page: string): void {
    const { m } = this;
    if (m.at === page) return;
    m.at = page;
    m.said.moved();
  }

  /** The one box, made and mounted the first time it is asked for. */
  private root(): HTMLElement {
    const { m } = this;
    if (!m.root) {
      const root = document.createElement("div");
      root.className = "ui-root v02";
      // V0.2's views mark their way back with data-home, and link to each other by V0.2's addresses.
      root.addEventListener("click", (event) => {
        if (!(event.target instanceof Element)) return;
        if (event.target.closest("[data-home]")) {
          event.preventDefault();
          m.place?.home();
          return;
        }
        const link = event.target.closest("a[href]");
        if (!(link instanceof HTMLAnchorElement) || link.target !== "" || link.hasAttribute("download")) return;
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const url = new URL(link.href, location.href);
        if (url.origin !== location.origin) return;
        const path = `${url.pathname}${url.search}${url.hash}`;
        event.preventDefault();
        m.place?.to(m.address(path) ?? path);
      });
      // Popovers and dialogs open in a box of their own on the body, which carries V0.2's base styles too (v02/ui/host.ts).
      const portals = document.createElement("div");
      portals.className = "ui-portals v02";
      document.body.append(portals);
      m.unmount = m.mount(root);
      m.root = root;
      m.portals = portals;
    }
    return m.root as HTMLElement;
  }

  /** What each app, by its name, told the desktop: how many things wait, the tile's line, whether something is unseen. */
  signals(): ReadonlyMap<string, AppSignal> {
    return this.m.signals.getSnapshot();
  }

  /** Calls `listener` when an app's signal changes; what it returns stops it. */
  onSignals(listener: () => void): () => void {
    return this.m.signals.subscribe(listener);
  }

  /** The shell shows another page: no app's view is on it. */
  leave(): void {
    this.m.shown.set({ ...this.m.shown.getSnapshot(), plugin: "", path: "", person: "" });
  }

  /**
   * Where a V0.2 address leads on this device. V0.2's views and the links
   * people kept point at its paths (/events/…): such a path is the installed
   * app of that name, or the shell's own page for it. Undefined for an
   * address that is pol's already, and for one nothing here answers to.
   */
  oldPath(path: string): string | undefined {
    return this.m.address(path);
  }
}
