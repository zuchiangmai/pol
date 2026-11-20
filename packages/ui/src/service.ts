// The device's React layer, `ctx.ui` (zumind 0144), drawn through DeepSeek
// Harness's slot registry and renderer on the root (`ctx.slots`,
// `ctx.uiRenderer`: the ui-renderer row, renderer.ts), with dsh's store for
// what the layer itself shows. The root is the layout's (packages/client
// ui-layout); this layer fills its places with what apps show through pol's
// own door, `ctx.views` (packages/device views.ts), until they register their
// own interface plugins (packages/ui README.md).
//
// An app shows a view by name (ctx.views.show); when the app came with pol (a
// row of pol's own tree, or an installed app pol published), a view of that
// name that came with pol (src/views) is put into dsh's registry: the app's
// own page into `main` under the app's name, in V0.2's box (.ui-root.v02) and
// drawn afresh when the words change, as V0.2 drew it; any other view into
// the place it names. It is taken out when the app unloads. The shell's pages
// these views and the apps' data trees draw are registered here too
// (pages/index.tsx).
//
// A view is given `os` (os.ts): what V0.2's views asked of V0.2's handle,
// answered here from pol's kernel services; its sheets lie over the page in
// `shell.overlay` (sheet-host.tsx).

// V0.2's base styles first, then what pol adds to them: a view's own styles come after both and win where they speak.
import "./v02/style.css";
import "./v02/v02.css";
import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import { cell, isModel, type Source, type Tile } from "@pol/app-kit";
import type { AppsService, CityService, CityView, FileService, KeyService, NameService, RecordClient, ViewService } from "@pol/device";
import type {} from "@pol/ui-layout";
import { type Context, Service } from "cordis";
import { createElement, Fragment, type ReactNode } from "react";
import type { SourceHook } from "./dsh.ts";
import type { AppSignal, OsCity, OsCityWindow, OsRole, SheetMount, ViewOs } from "./os.ts";
import { shortName, signalled } from "./os.ts";
import { registerPages } from "./pages/index.tsx";
import { withSaid } from "./said/index.ts";
import { SheetHost } from "./sheet-host.tsx";
import { filesOf, namesOf, standardSources } from "./standard.ts";
import { backdrop } from "./v02/lib/sheet-core.js";
import { VERSION } from "./version.ts";
import { VIEWS } from "./views/index.ts";
import type { ViewComponent, ViewProps } from "./views/types.ts";
import { appTitle } from "./words.ts";

declare module "cordis" {
  interface Context {
    ui: UiService;
  }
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

/**
 * An app's own page as V0.2 drew it: in V0.2's box (.ui-root.v02, the base styles it counts on, laid over the page),
 * drawn afresh when the words change, as V0.2 drew its views (they take their words when they are drawn).
 */
function inV02Box(View: ViewComponent): ViewComponent {
  return function V02Page(props: ViewProps<never>): ReactNode {
    const words = (props as unknown as { readonly useWords: SourceHook<number> }).useWords((n) => n);
    return createElement("div", { className: "ui-root v02" }, createElement(Fragment, { key: words }, createElement(View, props)));
  };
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
  /** True for the app's own page (in main); false for a view put into a place another view left open. */
  readonly page: boolean;
  /** For a view put into a place: the place's name. */
  readonly slot: string | undefined;
  readonly off: () => void;
}

/** How long a sheet takes to slide away (V0.2's style.css). */
const SHEET_MS = 220;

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
  static readonly inject = ["slots", "views", "layout"];
  static readonly about = { title: "界面", summary: "用 React 画随 pol 来的视图，照 DeepSeek Harness 的插槽与渲染器", version: VERSION };

  // What changes is kept in one object: a service reached through another
  // plugin's ctx is an object derived from this one, and a field set there would not be set here.
  private readonly m: {
    readonly entries: Map<string, Entry>;
    /** What each app (by its name) told the desktop through os.waiting and os.unread. */
    readonly signals: ReturnType<typeof createSnapshotStore<ReadonlyMap<string, AppSignal>>>;
    /** One source for each app whose tile is asked for (useTile), the same while the layer lives. */
    readonly tiles: Map<string, Source<AppSignal | undefined>>;
  };

  constructor(ctx: Context) {
    super(ctx, "ui");
    const registry = ctx.slots;
    const signals = createSnapshotStore<ReadonlyMap<string, AppSignal>>(new Map(), { flush: "sync" });
    const signal = (plugin: string, said: Parameters<typeof signalled>[1]): void => {
      const now = signals.getSnapshot();
      const next = signalled(now.get(plugin), said);
      const was = now.get(plugin);
      if (was && was.waiting === next.waiting && was.label === next.label && was.unread === next.unread) return;
      signals.set(new Map(now).set(plugin, next));
    };
    // The page's addresses and the line at its foot are the layout's (packages/client/ui-layout): V0.2's views link
    // by V0.2's addresses, which it turns into pol's.
    const layout = ctx.layout;
    const m: UiService["m"] = { entries: new Map(), signals, tiles: new Map() };
    this.m = m;
    const warn = (err: unknown): void => ctx.logger("ui").warn(err);

    // The words: a view that came with pol is drawn afresh when they change (inV02Box).
    const words = cell(0);
    ctx.on("locale/change", (revision) => words.set(revision));

    // Popovers and dialogs of V0.2's widgets open in a box of their own on the body, which carries V0.2's base
    // styles too (@pol/ui-kit host.ts).
    ctx.effect(() => {
      if (typeof document === "undefined") return () => {};
      const portals = document.createElement("div");
      portals.className = "ui-portals v02";
      document.body.append(portals);
      return () => portals.remove();
    }, "ui.portals");

    const toast = (text: string, bad = false): void => layout.toast(text, bad);

    // The standard kit every component is given (dsh.ts GlobalStandardProps): the kernel's readings as sources
    // (standard.ts), and what each app says on its tile (useTile). The city is ui-city's; moving to an address (`go`)
    // and saying a line (`toast`) are ui-layout's.
    registry.provideRoot({
      hooks: standardSources(ctx),
      keyedHooks: { name: namesOf(ctx), file: filesOf(ctx), tile: (name) => this.tile(name) },
    });

    // Sheets, as V0.2's overlay made them: the opener's HTML in a node kept here, one entry in shell.overlay each.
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
        const off = registry.inject("shell.overlay", () =>
          registry.register({ name: "shell.overlay", id, order: 100 + sheetCount, inject: () => face }, SheetHost),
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

    // Names are the kernel's (ctx.names, packages/device names.ts): known, or the short form of the DID meanwhile.
    const nameOf = (did: string, fallback?: string): string =>
      // An empty fallback (a card with no name on it) says nothing: the short form of the DID, as for no fallback.
      (ctx.get("names") as NameService | undefined)?.of(did) ?? (fallback || shortName(did));

    const apps = (): AppsService | undefined => ctx.get("apps") as AppsService | undefined;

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
      // An address nothing answers to is an app that is not installed, and leads to the workshop (ctx.layout addressOf).
      go: (path) => layout.go(layout.addressOf(path)),
      sheet: sheetFor(plugin),
      onBatch: (_patterns, listener) => {
        watchRecords();
        return onChange(listener);
      },
      versionOf: () => version,
      file: async (cid, type) => (ctx.get("files") as FileService | undefined)?.show(cid, type),
      city: cityWindow,
      circle: { on: (listener) => ctx.on("names/changed", () => listener()) },
      // An app whose model has a tile says on it what the model says: what a view of its says through os is not heard.
      waiting: (n, label) => {
        if (!tiles.has(plugin)) signal(plugin, { waiting: n, ...(label === undefined ? {} : { label }) });
      },
      unread: (on) => {
        if (!tiles.has(plugin)) signal(plugin, { unread: on });
      },
    });

    // Follows what apps show. A view's code loads when the app shows it; once loaded it goes into dsh's registry:
    // the app's own page into `main` under the app's name, any other into the place it names. It comes out with the app.
    // A view's place and the places it leaves are named in its folder's index.ts, and its props are V0.2's (views/
    // types.ts, checked under the views' own settings): names and props the registry's checks cannot see, so the
    // views reach it through this one face, unchecked.
    const views = registry as unknown as ViewRegistry;
    const pol = ctx.views as ViewService;
    const keyOf = (plugin: string, view: string): string => `${plugin}\u0000${view}`;
    // Only a row of pol's own tree or an app pol published hands anything to the page: the door refuses the rest
    // (packages/device views.ts show).
    const sync = (): void => {
      const now = new Map(pol.shown().map((s) => [keyOf(s.plugin, s.view), s]));
      for (const [key, entry] of m.entries) {
        if (now.get(key)?.api === entry.api) continue;
        entry.off();
        m.entries.delete(key);
        // An app that shows nothing here any more has nothing to say on its tile.
        if (![...m.entries.values()].some((e) => e.plugin === entry.plugin) && signals.getSnapshot().has(entry.plugin)) {
          const left = new Map(signals.getSnapshot());
          left.delete(entry.plugin);
          signals.set(left);
        }
      }
      for (const [key, s] of now) {
        const view = VIEWS.get(s.view);
        if (m.entries.has(key) || !view) continue;
        const page = view.slot === undefined;
        if (page && [...m.entries.values()].some((e) => e.page && e.plugin === s.plugin)) {
          ctx.logger("ui").warn(`${s.plugin} shows ${s.view} as its page, and has a page already`);
          continue;
        }
        // The app's side of the view is its inject face, as in dsh: the view gets `os` and `api` as props. What the
        // api's methods throw is said in the person's words (said/index.ts).
        const face = { os: osFor(s.plugin), api: withSaid(s.api, s.plugin), ...(page ? { hooks: { words } } : {}) };
        const children = Object.fromEntries((view.places ?? []).map((name) => [name, { kind: "list", scope: "root" }] as const));
        const options: ViewRegistration = {
          ...(page ? { name: "main", key: s.plugin } : { name: view.slot as string, id: key, order: view.order ?? 0 }),
          ...(view.places?.length ? { children } : {}),
          inject: () => face,
        };
        let registered: (() => void) | undefined;
        let gone = false;
        view.load().then((component) => {
          if (!gone) registered = views.inject(options.name, () => views.register(options, page ? inV02Box(component) : component));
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

    // A model's tile (app-kit Model.tile): what it says goes on the app's desktop tile, as what an old view said
    // through os.waiting and os.unread did. It is read for as long as the app hands its model.
    const tiles = new Map<string, { readonly tile: Source<Tile>; readonly off: () => void }>();
    const onTile = (plugin: string, said: Tile): void => {
      signal(plugin, { waiting: said.waiting ?? 0, ...(said.label === undefined ? {} : { label: said.label }) });
      signal(plugin, { unread: said.unread === true });
    };
    const syncTiles = (): void => {
      const now = new Map<string, Source<Tile>>();
      for (const s of pol.shown()) if (isModel(s.api) && s.api.tile) now.set(s.plugin, s.api.tile);
      for (const [plugin, held] of tiles) {
        if (now.get(plugin) === held.tile) continue;
        held.off();
        tiles.delete(plugin);
        const left = new Map(signals.getSnapshot());
        if (left.delete(plugin)) signals.set(left);
      }
      for (const [plugin, tile] of now) {
        if (tiles.has(plugin)) continue;
        onTile(plugin, tile.getSnapshot());
        tiles.set(plugin, { tile, off: tile.subscribe(() => onTile(plugin, tile.getSnapshot())) });
      }
    };
    syncTiles();
    pol.watch(syncTiles);

    ctx.effect(
      () => () => {
        unwatch?.();
        for (const entry of m.entries.values()) entry.off();
        for (const held of tiles.values()) held.off();
      },
      "ui.views",
    );

    // The shell's pages these views and the apps' data trees draw: whether a reader of residents' pages is here
    // is one of the things they read.
    const readers = cell(false);
    const readersNow = (): void => readers.set([...m.entries.values()].some((entry) => entry.slot === "shell.person"));
    pol.watch(readersNow);
    readersNow();
    registerPages(ctx, readers);
  }

  /** Whether this app has a page here: its own entry in `main`, or a view that came with pol. */
  has(plugin: string): boolean {
    if (this.ctx.slots.entriesOfSlot("main").some((entry) => entry.options.key === plugin)) return true;
    return [...this.m.entries.values()].some((entry) => entry.page && entry.plugin === plugin);
  }

  /**
   * What the app `name` says on its desktop tile (the root's useTile): how many things wait, the tile's line, whether
   * something is unseen; undefined while it says nothing. Its snapshot stays the same object while that app says
   * nothing new, whatever the others say.
   */
  tile(name: string): Source<AppSignal | undefined> {
    const { signals, tiles } = this.m;
    let source = tiles.get(name);
    if (!source) {
      source = { getSnapshot: () => signals.getSnapshot().get(name), subscribe: (listener) => signals.subscribe(listener) };
      tiles.set(name, source);
    }
    return source;
  }
}
