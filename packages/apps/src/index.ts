// The roster of apps on this device (ARCHITECTURE.md "Kernel and default plugins": device-apps),
// `ctx.apps`: the city's default installs plus what the person installs and
// uninstalls (zumind 0123). Each app is a row named @app/<id>, its intercept
// what the person agreed to at install, and its code runs in its own SES
// compartment behind the facade (zumind 0132). An installed app follows its
// publisher's newer listing (0108) when what the person agreed to covers what
// the new version asks for (covers.ts); otherwise the version installed goes
// on running and the newer one waits for the person to agree. What goes wrong with an app is kept
// against it, to show where it happens (0127). The roster is kept on this
// device: in localStorage where there is one, in memory otherwise. What the
// person chose in it (installed, took off, turned off, agreed to) is kept
// beside it with when they chose, and follows them to their other devices,
// sealed (roster.ts, zumind 0163); `adopt` takes what they chose elsewhere.
// A default the person never touched is no choice, and is worked out on each
// device. An app pol published that pol's catalogue no longer lists goes
// from the device (`retire`), as no choice either. It also lists the rows
// that came with pol, for the workshop's 已装.
//
// The desktop draws the apps in the roster's order, which is the person's
// (zumind 0172): an app that is here keeps its place whatever the device does
// while it syncs (a newer version, a default read again), and a pass over the
// roster (follow, applyDefaults, adopt) is heard once, when it ends, so the
// tiles move once and not at every app. How the person arranged them is kept
// with their choices (`arranged`) and follows them as the choices do.
//
// An app pol published may have an interface plugin that came with the page
// (packages/ui/README.md: its package's `./client`). Beside the app's row the
// roster adds that plugin's row, which injects the app's model (`model.<name>`,
// packages/device views.ts): it comes up once the app hands its model, goes
// when the app goes, and its code is loaded only for an app installed here.
// DeepSeek Harness's roster lists the client plugins its host built; pol's
// apps are installed at run time, so the roster adds the row when it adds the
// app's. (The loader imports a row's module before it waits for the row's
// `inject`, vendor/cordis-loader entry.ts: a row kept in the page's bundle
// for every app would load every app's interface at each start.)

import { declareTypes, POL_TYPES, type TypeDecl } from "@pol/app-kit";
import type { PolLoader } from "@pol/boot";
import { field, fields } from "@pol/boot/config";
import { evaluateBundle, guarded } from "@pol/boot/sandbox";
import { type Audience, forPerson, type Listing, outdated, type Standing } from "@pol/contract/market";
import { v } from "@pol/contract/view";
import type {} from "@pol/device";
import { type Context, Service } from "cordis";
import { grantsBeyond, servicesBeyond } from "./covers.ts";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    apps: AppsService;
  }
  interface Events {
    /** A running event: the list of installed apps changed, or what one of them is called or drawn with. */
    "apps/changed"(): void;
    /**
     * Apps wait for their listings: what the person had on the desktop this one replaces was handed over
     * (AppsService.carry), or they installed one on another device (AppsService.adopt). The workshop reads its
     * listings again.
     */
    "apps/carried"(): void;
    /** The person chose on this device: installed, took off, turned on or off, or agreed to a newer version. */
    "apps/chosen"(): void;
  }
}

export interface Installed {
  readonly id: string;
  /** The city whose workshop it came from. */
  readonly city: string;
  readonly publisher: string;
  readonly name: string;
  readonly title: string;
  readonly version: string;
  /** The CID of the listing installed. */
  readonly listing: string;
  readonly code: string;
  /** What the person agreed to: the row's intercept. */
  readonly grants: Readonly<Record<string, unknown>>;
  /** The city services the version agreed to names; absent on what was installed before they were kept. */
  readonly services?: readonly string[];
  /** Installed because the city sets it as a default. */
  readonly byDefault: boolean;
  readonly icon: string;
  readonly color: string;
  /** Whom it is for, as its listing says (market.ts AUDIENCES); absent on what was installed before listings said it: everyone. */
  readonly for?: readonly Audience[];
  /** False when it has no tile, as its listing says; absent on what was installed before listings said it: a tile. */
  readonly desk?: boolean;
  /** Bundle URL when `code` was omitted from a precompiled catalogue. */
  readonly codeUrl?: string;
  /** Precompiled declared types from the catalogue when `code` was omitted. */
  readonly types?: readonly TypeDecl[];
  /** Non-`main` slot owners filled by this app's client interface plugin. */
  readonly fills?: readonly string[];
  /** Whether this app's model exposes a desktop `tile` signal. */
  readonly hasTile?: boolean;
  /** Off: installed, not running. */
  readonly enabled: boolean;
}

/**
 * What the person chose for one app, as it follows them to their other devices (roster.ts, zumind 0163). An app
 * that is here because the city sets it as a default, and that the person never touched, has none.
 */
export interface Choice {
  /** When the person chose, by the clock of the device they chose on. */
  readonly at: number;
  /** Installed, or taken off. */
  readonly on: boolean;
  /** False: installed and turned off. */
  readonly enabled?: boolean;
  /** The city whose workshop it came from. */
  readonly city?: string;
  /** The listing agreed to; absent: the listing as it is next seen, with what it asks for (carry). */
  readonly listing?: string;
  /** What the person agreed to, with `listing`. */
  readonly grants?: Readonly<Record<string, unknown>>;
  readonly services?: readonly string[];
}

/** Whether choice `a` stands over `b` for the same app: the later one; of two made in the same millisecond, always the same one. */
export function later(a: Choice, b: Choice): boolean {
  return a.at !== b.at ? a.at > b.at : JSON.stringify(a) > JSON.stringify(b);
}

/** For each app the later of the two choices: the same whichever side is given first, and however often. */
export function mergeChoices(a: Readonly<Record<string, Choice>>, b: Readonly<Record<string, Choice>>): Record<string, Choice> {
  const out: Record<string, Choice> = { ...a };
  for (const [id, choice] of Object.entries(b)) {
    const held = out[id];
    if (!held || later(choice, held)) out[id] = choice;
  }
  return out;
}

/**
 * How the person arranged the desktop of one city's page: the apps' IDs in the order their tiles stand, with when it
 * was last chosen (zumind 0172). It follows them to their other devices beside their choices (roster.ts); the later
 * arrangement stands as a whole. It may name apps this device does not have yet: they take their place when they come.
 */
export interface Arranged {
  readonly at: number;
  readonly order: readonly string[];
}

/** Whether arrangement `a` stands over `b`: the later one; of two made in the same millisecond, always the same one. */
export function laterArranged(a: Arranged, b: Arranged): boolean {
  return a.at !== b.at ? a.at > b.at : JSON.stringify(a.order) > JSON.stringify(b.order);
}

/**
 * The apps in the order `order` names, the ones it does not name after them in the order they stood: a stable sort,
 * so an arrangement that names every app, or none of them, moves nothing it need not.
 */
export function inOrder<T extends { readonly id: string }>(apps: readonly T[], order: readonly string[]): T[] {
  const place = new Map(order.map((id, i) => [id, i]));
  const at = (app: T): number => place.get(app.id) ?? order.length;
  return apps
    .map((app, i) => ({ app, i }))
    .sort((a, b) => at(a.app) - at(b.app) || a.i - b.i)
    .map(({ app }) => app);
}

/**
 * The order to keep after a choice made here: the apps as they stand on this device, and, where they stood before, the
 * apps the last arrangement named that are not here yet (chosen on another device, waiting for their listing), so
 * that this device does not take their places from them. One the person took off (`gone`) is left out.
 */
export function keepOrder(here: readonly string[], before: readonly string[], gone: (id: string) => boolean): string[] {
  const out = [...here];
  const has = new Set(here);
  let after = -1;
  for (const id of before) {
    const i = out.indexOf(id);
    if (i >= 0) {
      after = i;
      continue;
    }
    if (has.has(id) || gone(id)) continue;
    out.splice(after + 1, 0, id);
    has.add(id);
    after += 1;
  }
  return out;
}

export interface AppStatus extends Installed {
  /** What went wrong when it last loaded; undefined when it runs. */
  readonly error: string | undefined;
  /** A newer version that asks for more than the person agreed to; undefined when there is none. */
  readonly waiting: Waiting | undefined;
  /**
   * Whether pol carries this app's interface plugin (its `./client`, a row beside the app's that waits for the app's
   * model): its page is drawn by that plugin once the app hands a model in the new shape.
   */
  readonly client: boolean;
}

/** A newer version that waits for the person to agree: the installed one goes on running meanwhile. */
export interface Waiting {
  readonly version: string;
  /** The listing's CID. */
  readonly listing: string;
  /** Only what it asks for beyond what was agreed to, in the shape of a row's intercept. */
  readonly grants: Readonly<Record<string, unknown>>;
  /** The city services it names that the version agreed to did not. */
  readonly services: readonly string[];
}

/** A row of this device's tree that is no installed app: it came with pol. */
export interface Shipped {
  readonly id: string;
  /** The package the row names. */
  readonly name: string;
  /** Its name as people say it; the package's name when the plugin gave none. */
  readonly title: string;
  readonly summary: string;
  /** Its package's version; empty when the plugin gave none. */
  readonly version: string;
  /** Where its page is, when it has one. */
  readonly home: string | undefined;
  /** The services it injects. */
  readonly uses: readonly string[];
  /** What the row's intercept grants it. */
  readonly grants: Readonly<Record<string, unknown>>;
  readonly running: boolean;
}

/** One declared type in the device's runtime table (zumind 0168): pol's own, or an installed app's. */
export interface KnownType extends TypeDecl {
  readonly appId?: string;
  readonly appTitle: string;
  readonly appName?: string;
}

function readDeclaredTypes(exports: unknown): readonly TypeDecl[] {
  const raw = (exports as { types?: unknown } | null)?.types;
  if (!Array.isArray(raw)) return [];
  const valid: TypeDecl[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.type === "string" &&
      typeof rec.word === "string" &&
      (rec.reach === "public" || rec.reach === "self" || rec.reach === "device") &&
      (rec.growth === "state" || rec.growth === "event")
    ) {
      valid.push({
        type: rec.type,
        word: rec.word,
        reach: rec.reach,
        growth: rec.growth,
        ...(rec.sign === "host" || rec.sign === "office" || rec.sign === "city" ? { sign: rec.sign } : {}),
        ...(typeof rec.key === "string" ? { key: rec.key } : {}),
      });
    }
  }
  try {
    return declareTypes(valid);
  } catch {
    return [];
  }
}

interface Roster {
  apps: Installed[];
  /** Default installs the person uninstalled: not installed again. */
  removed: string[];
  /** Apps the person had on the desktop this one replaces (carry): installed when their listing is next seen. */
  wanted: string[];
  /** What the person chose, by app (Choice); absent in a roster kept before choices were. */
  chosen: Record<string, Choice>;
  /** How the person arranged the desktop (Arranged); absent until they chose anything. `apps` stands in its order. */
  arranged?: Arranged;
}

export interface AppsConfig {
  /** Where the roster is kept in localStorage. */
  readonly key: string;
}

export class AppsError extends Error {
  override name = "AppsError";
}

const PREFIX = "@app/";
/** The publisher of the apps that come with pol (packages/app-workshop POL). */
const POL = "pol";
/** The interface plugin of an app pol published, as its package exports it (packages/ui/README.md). */
const clientOf = (name: string): string => `@pol-market/${name}/client`;
const CLIENT = /^@pol-market\/[a-z0-9-]+\/client$/;

/** The modules every app may import. */
const SHARED = { "@pol/view": { v } };
const TILE_WARM_MS = 400;

interface LayoutSnapshot {
  readonly activePanelId: string | null;
  readonly app: string | null;
  readonly path: string;
}

interface LayoutMirror {
  readonly panelInfo: {
    getSnapshot(): LayoutSnapshot;
    subscribe(listener: () => void): () => void;
  };
}

interface KeysMirror {
  did(): string | undefined;
}

interface LinkMirror {
  readonly state: "up" | "down" | "connecting";
}

interface CityMirror {
  now(): {
    readonly loaded: boolean;
    readonly me?: string;
    readonly resident: boolean;
    readonly roles: readonly string[];
  };
}

export class AppsService extends Service {
  static readonly about = { title: "应用名册", summary: "本机装了哪些应用", version: VERSION };

  static readonly Config = fields<AppsConfig>({ key: field.string("pol.apps") });

  private readonly key: string;
  private roster: Roster = { apps: [], removed: [], wanted: [], chosen: {} };
  private readonly errors = new Map<string, string>();
  /** Declared record and device-local types extracted when an app's bundle is evaluated. */
  private readonly declaredTypes = new Map<string, readonly TypeDecl[]>();
  /** Fetched bundle code by listing CID so precompiled catalog apps keep `localStorage` small. */
  private readonly codeCache = new Map<string, string>();
  private readonly warmedClients = new Set<string>();
  private readonly fetchingCode = new Map<string, Promise<string>>();
  private readonly mounting = new Map<string, Promise<void>>();
  private tileTimer: ReturnType<typeof setTimeout> | undefined;
  private bundleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly companionTimers = new Set<ReturnType<typeof setTimeout>>();
  private idleCancel: (() => void) | undefined;
  private warmingBundles = false;
  private disposed = false;
  /** Newer listings that ask for more, by app: read again at every follow, not kept across starts. */
  private readonly waiting = new Map<string, { listing: Listing; more: Waiting }>();
  private loader: PolLoader | undefined;
  /**
   * How many passes over the roster are running (follow, applyDefaults, adopt, carry, retire), and whether one of them
   * changed it: the desktop hears once when the last pass ends, not once for each app a pass touched, so that its
   * tiles move once while the device syncs rather than at every app (`changed`). A pass that takes longer than HOLD
   * (an app that is slow to come up) is heard at HOLD all the same, so nothing waits on it.
   */
  private passes = 0;
  private unheard = false;
  private holding: ReturnType<typeof setTimeout> | undefined;
  /** The context this service was made in: its events belong to it, not to a caller. */
  private readonly home: Context;

  constructor(ctx: Context, config: AppsConfig) {
    super(ctx, "apps");
    this.home = ctx;
    this.key = config.key;
  }

  async *[Service.init](): AsyncGenerator<() => void, void, unknown> {
    const loader = this.ctx.get("loader") as PolLoader | undefined;
    if (!loader) throw new AppsError("the apps service runs in a tree started by a profile");
    this.loader = loader;
    yield loader.provideModules(PREFIX, async (id) => this.component(id));
    yield () => {
      this.disposed = true;
      if (this.tileTimer !== undefined) clearTimeout(this.tileTimer);
      this.tileTimer = undefined;
      if (this.bundleTimer !== undefined) clearTimeout(this.bundleTimer);
      this.bundleTimer = undefined;
      for (const timer of this.companionTimers) clearTimeout(timer);
      this.companionTimers.clear();
      this.idleCancel?.();
      this.idleCancel = undefined;
    };
    this.roster = this.read();
    this.ctx.on("city/changed", () => this.scheduleBundleWarm());
    this.ctx.inject(["layout"], (sub) => {
      sub.effect(() => {
        const layout = sub.get("layout") as LayoutMirror | undefined;
        const off = layout?.panelInfo.subscribe(() => {
          void this.syncRoute();
          this.scheduleTileWarm();
          this.scheduleBundleWarm();
        });
        void this.syncRoute();
        this.scheduleTileWarm();
        this.scheduleBundleWarm();
        return () => off?.();
      }, "apps.route");
      sub.on("keys/loaded", () => this.scheduleTileWarm());
      sub.on("link/state", (state) => {
        if (state === "up") {
          void this.syncRoute();
          this.scheduleBundleWarm();
        }
      });
    });
    this.scheduleBundleWarm();
    const starting = this.roster.apps.filter((app) => app.enabled !== false && !this.isLazyCatalogApp(app));
    if (starting.length > 0) {
      this.ctx.inject(["apps"], () => {
        void Promise.all(starting.map((app) => this.add(app, !this.defersClientOnBoot(app)))).then(() =>
          loader.await().then(() => {
            if (!this.disposed) {
              for (const app of starting) void this.collect(app);
            }
          }),
        );
      });
    }
  }

  list(): AppStatus[] {
    return this.roster.apps.map((app) => ({
      ...app,
      error: this.errors.get(app.id),
      waiting: this.waiting.get(app.id)?.more,
      client: app.publisher === POL && (this.loader?.has(clientOf(app.name)) ?? false),
    }));
  }

  /** The rows that came with pol, kernel services and boot-group apps, in the tree's order: to read, not to change. */
  shipped(): Shipped[] {
    return Object.values(this.loader?.store ?? {})
      .filter((entry) => !entry.options.group && !entry.options.name.startsWith(PREFIX) && !CLIENT.test(entry.options.name))
      .map((entry) => {
        const said = this.loader?.describe(entry.options.name);
        return {
          id: entry.options.id,
          name: entry.options.name,
          title: said?.about?.title ?? entry.options.name.replace(/^@pol\//, ""),
          summary: said?.about?.summary ?? "",
          version: said?.about?.version ?? "",
          home: said?.about?.home,
          uses: said?.inject ?? [],
          grants: { ...(entry.options.intercept ?? {}) },
          running: entry.innerFiber !== undefined,
        };
      });
  }

  installed(id: string): AppStatus | undefined {
    return this.list().find((app) => app.id === id);
  }

  /** Runtime table of all known record and local data types: pol's own plus every evaluated installed app's (zumind 0168). */
  types(): ReadonlyMap<string, KnownType> {
    const out = new Map<string, KnownType>();
    for (const decl of POL_TYPES) {
      out.set(decl.type, { ...decl, appTitle: "Pol" });
    }
    for (const app of this.roster.apps) {
      const list = this.declaredTypes.get(app.id) ?? app.types ?? [];
      for (const decl of list) {
        if (out.has(decl.type)) continue;
        out.set(decl.type, {
          ...decl,
          appId: app.id,
          appTitle: app.title,
          ...(app.publisher === POL ? { appName: app.name } : {}),
        });
      }
    }
    return out;
  }

  /** Pre-fetches bundle code and client UI module for an installed app on pointer hover or focus. */
  warm(id: string): void {
    const app = this.roster.apps.find((a) => a.id === id && a.enabled !== false);
    if (!app) return;
    if (app.code === "" && app.codeUrl) void this.loadCode(app).catch(() => undefined);
    const client = clientOf(app.name);
    if (app.publisher === POL && this.loader?.has(client)) void this.loader.import(client).catch(() => undefined);
  }

  /** Pre-fetches bundle code and client UI module by short name. */
  warmByName(name: string): void {
    const app = this.roster.apps.find((a) => a.name === name && a.enabled !== false);
    if (app) this.warm(app.id);
  }

  /** Ensures an installed enabled app (and any enabled slot companions) is mounted in the loader. */
  async activate(id: string): Promise<void> {
    const app = this.roster.apps.find((a) => a.id === id && a.enabled !== false);
    if (!app) return;
    await this.ensureMounted(app, true);
    const companions = this.roster.apps.filter((a) => a.enabled !== false && a.id !== app.id && (a.fills?.includes(app.name) ?? false));
    this.scheduleCompanions(companions);
  }

  private scheduleCompanions(companions: readonly Installed[]): void {
    if (this.disposed || companions.length === 0) return;
    const timer = setTimeout(() => {
      this.companionTimers.delete(timer);
      if (this.disposed) return;
      void (async () => {
        for (const companion of companions) {
          if (this.disposed) return;
          await this.ensureMounted(companion, true).catch(() => undefined);
        }
      })();
    }, 0);
    this.companionTimers.add(timer);
  }

  /** Installs a listing with the grants the person agreed to; installing it again replaces it. */
  async install(listing: Listing, city: string, grants: Readonly<Record<string, unknown>>, byDefault = false): Promise<void> {
    await this.put(listing, city, grants, listing.services, byDefault, true, !byDefault);
  }

  /** Takes the newer version that waits for the person, with what it asks for: the person agreed, on the workshop's page. */
  async update(id: string): Promise<void> {
    const app = this.roster.apps.find((a) => a.id === id);
    const waiting = this.waiting.get(id);
    if (!app || !waiting) return;
    await this.put(waiting.listing, app.city, waiting.listing.grants, waiting.listing.services, app.byDefault, app.enabled, true);
  }

  /** Installs or replaces an app; an app that is off stays off. `chosen`: the person did it, on this device, now. */
  private async put(
    listing: Listing,
    city: string,
    grants: Readonly<Record<string, unknown>>,
    services: readonly string[],
    byDefault: boolean,
    enabled: boolean,
    chosen = false,
  ): Promise<void> {
    const types = listing.types ? readDeclaredTypes({ types: listing.types }) : undefined;
    const app: Installed = {
      id: listing.id,
      city,
      publisher: listing.publisher,
      name: listing.name,
      title: listing.title,
      version: listing.version,
      listing: listing.cid,
      code: listing.code,
      grants,
      services: [...services],
      byDefault,
      icon: listing.icon,
      color: listing.color,
      for: listing.for,
      desk: listing.desk,
      ...(listing.codeUrl ? { codeUrl: listing.codeUrl } : {}),
      ...(types && types.length > 0 ? { types } : {}),
      ...(listing.fills && listing.fills.length > 0 ? { fills: [...listing.fills] } : {}),
      ...(listing.hasTile ? { hasTile: true } : {}),
      enabled,
    };
    const wasRow = Boolean(this.loader?.store[rowId(app.id)]);
    const wasClient = Boolean(this.loader?.store[clientRowId(app.id)]);
    if (this.installed(app.id)) await this.unmount(app.id);
    this.waiting.delete(app.id);
    // An app that is here keeps its place (a newer version, a default read again); a new one takes the place the
    // person's arrangement keeps for it, else the end. Moving it to the end would move the desktop's tiles each time
    // the device, syncing, reads a newer version of one.
    const at = this.roster.apps.findIndex((a) => a.id === app.id);
    if (at >= 0) this.roster.apps = this.roster.apps.map((a, i) => (i === at ? app : a));
    else this.roster.apps = this.arranged([...this.roster.apps, app]);
    this.roster.removed = this.roster.removed.filter((id) => id !== app.id);
    if (chosen) this.mark(app.id);
    this.write();
    if (chosen) this.home.emit("apps/chosen");
    if (enabled) {
      const full = !this.isLazyCatalogApp(app) || chosen || wasClient || this.routeNeeds(app);
      if (full || wasRow) await this.ensureMounted(app, full);
      else {
        this.scheduleTileWarm();
        this.scheduleBundleWarm();
      }
    }
  }

  /**
   * Turns an installed app on or off; off keeps it installed and stops it. `chosen` is false when it is not the
   * person who turns it off but the city taking the app down: each device works that out, and it is no choice.
   */
  async setEnabled(id: string, enabled: boolean, chosen = true): Promise<void> {
    const app = this.roster.apps.find((a) => a.id === id);
    if (!app || app.enabled === enabled) return;
    this.roster.apps = this.roster.apps.map((a) => (a.id === id ? { ...a, enabled } : a));
    if (chosen) this.mark(id);
    this.write();
    if (chosen) this.home.emit("apps/chosen");
    if (enabled) {
      await this.mount({ ...app, enabled });
      this.scheduleBundleWarm();
    } else await this.unmount(id);
  }

  async uninstall(id: string): Promise<void> {
    if (!this.drop(id)) return;
    this.mark(id);
    this.write();
    this.home.emit("apps/chosen");
  }

  /** Takes an app off this device; false when it was not here. */
  private drop(id: string): boolean {
    const app = this.installed(id);
    if (!app) return false;
    // Nothing starts it again here: what is gone goes on unloading by itself.
    void this.unmount(id);
    this.roster.apps = this.roster.apps.filter((a) => a.id !== id);
    if (app.byDefault && !this.roster.removed.includes(id)) this.roster.removed.push(id);
    this.errors.delete(id);
    this.waiting.delete(id);
    return true;
  }

  /** What the person chose, by app: what follows them to their other devices (roster.ts). */
  choices(): Readonly<Record<string, Choice>> {
    return this.roster.chosen;
  }

  /** Keeps what the person just chose for an app, as it stands here now, with the time. `on` is for an app that is not here. */
  private mark(id: string, on?: boolean): void {
    const app = this.roster.apps.find((a) => a.id === id);
    // Later than the choice it replaces, whatever this device's clock says.
    const at = Math.max(Date.now(), (this.roster.chosen[id]?.at ?? 0) + 1);
    const choice: Choice = app
      ? {
          at,
          on: true,
          enabled: app.enabled,
          city: app.city,
          listing: app.listing,
          grants: app.grants,
          services: [...(app.services ?? [])],
        }
      : { at, on: on ?? false };
    this.roster.chosen = { ...this.roster.chosen, [id]: choice };
    this.keepArranged(at);
  }

  /**
   * Keeps the desktop as it stands here as the person's arrangement, at `at`: a choice made here says where their tiles
   * stand too, so that a device they set up next shows them in the same order rather than in the order its apps came
   * in. The apps the last arrangement named that are not here yet keep their places (keepOrder).
   */
  private keepArranged(at: number): void {
    const was = this.roster.arranged;
    const order = keepOrder(
      this.roster.apps.map((a) => a.id),
      was?.order ?? [],
      (id) => this.roster.chosen[id]?.on === false,
    );
    this.roster.arranged = { at: Math.max(at, (was?.at ?? 0) + 1), order };
  }

  /** The apps in the order the person's arrangement says; as they are when there is none. */
  private arranged(apps: readonly Installed[]): Installed[] {
    const order = this.roster.arranged?.order;
    return order ? inOrder(apps, order) : [...apps];
  }

  /** How the person arranged the desktop, to follow them to their other devices (roster.ts); undefined until they chose. */
  arrangement(): Arranged | undefined {
    return this.roster.arranged;
  }

  /**
   * The person put their tiles in this order, on this device: the apps it names stand in it, the others after them as
   * they stood. It is their choice, and goes to their other devices.
   */
  arrange(order: readonly string[]): void {
    const apps = inOrder(this.roster.apps, order);
    this.roster.apps = apps;
    const at = Math.max(Date.now(), (this.roster.arranged?.at ?? 0) + 1);
    this.roster.arranged = {
      at,
      order: keepOrder(
        apps.map((a) => a.id),
        this.roster.arranged?.order ?? [],
        (id) => this.roster.chosen[id]?.on === false,
      ),
    };
    this.write();
    this.home.emit("apps/chosen");
  }

  /**
   * Takes what the person chose on their other devices (roster.ts): for each app the later choice stands. One
   * they took off is taken off here; one they turned off or agreed more to is so here; one they installed is
   * installed when its listing is next seen (applyDefaults). Nothing here is a choice made on this device, so
   * nothing is said to the other devices again. Their arrangement of the desktop (`arranged`), when it is later than
   * the one here, puts the tiles here in its order.
   */
  adopt(theirs: Readonly<Record<string, Choice>>, arranged?: Arranged): Promise<void> {
    return this.pass(() => this.adoptAll(theirs, arranged));
  }

  private async adoptAll(theirs: Readonly<Record<string, Choice>>, arranged: Arranged | undefined): Promise<void> {
    let changed = false;
    let waits = false;
    const held = this.roster.arranged;
    if (arranged && (!held || laterArranged(arranged, held))) {
      this.roster.arranged = arranged;
      this.roster.apps = inOrder(this.roster.apps, arranged.order);
      changed = true;
    }
    for (const [id, choice] of Object.entries(theirs)) {
      const mine = this.roster.chosen[id];
      if (mine && !later(choice, mine)) continue;
      this.roster.chosen = { ...this.roster.chosen, [id]: choice };
      changed = true;
      if (!choice.on) {
        this.drop(id);
        this.roster.wanted = this.roster.wanted.filter((x) => x !== id);
        continue;
      }
      const here = this.roster.apps.find((a) => a.id === id);
      if (!here) {
        waits = true;
        continue;
      }
      // A city default goes on taking what each version asks for (next); any other runs with what the person agreed to.
      const next: Installed = {
        ...here,
        ...(here.byDefault ? {} : { grants: choice.grants ?? here.grants, ...(choice.services ? { services: [...choice.services] } : {}) }),
        enabled: choice.enabled !== false,
      };
      if (JSON.stringify(next) === JSON.stringify(here)) continue;
      await this.unmount(id);
      this.roster.apps = this.roster.apps.map((a) => (a.id === id ? next : a));
      if (next.enabled) await this.mount(next);
    }
    if (!changed) return;
    this.write();
    this.scheduleBundleWarm();
    if (waits) this.home.emit("apps/carried");
  }

  /**
   * Follows the publisher (0108). An installed app whose listing changed takes the new version when what the person
   * agreed to covers what it asks for (record types, data, files, city services), keeping what was agreed to; a city
   * default takes it with what it asks for, as it was installed. Otherwise the installed version goes on running and
   * the new one waits, its status saying what more it asks for; nothing is asked here (0142). One whose code is the
   * same and whose name, version or picture changed takes those, and goes on running. Whom it is for and whether it
   * has a tile are taken from the newest listing in every case, a version that waits included: they are the
   * publisher's word about the app, not about one version, and an app installed before listings said them takes them here.
   */
  follow(listings: readonly Listing[]): Promise<void> {
    return this.pass(() => this.followAll(listings));
  }

  private async followAll(listings: readonly Listing[]): Promise<void> {
    for (const listing of listings) {
      if (!this.roster.apps.some((a) => a.id === listing.id)) continue;
      this.takeAudience(listing);
      const app = this.roster.apps.find((a) => a.id === listing.id) as Installed;
      if (app.listing !== listing.cid) {
        await this.next(app, listing);
        continue;
      }
      // The publisher went back to the version installed: nothing waits any more.
      if (this.waiting.delete(app.id)) this.changed();
      const slimmed = listing.code === "" && Boolean(listing.codeUrl) && (app.code !== "" || app.codeUrl !== listing.codeUrl);
      if (
        slimmed ||
        app.title !== listing.title ||
        app.version !== listing.version ||
        app.icon !== listing.icon ||
        app.color !== listing.color
      ) {
        const { title, version, icon, color } = listing;
        const types = listing.types ? readDeclaredTypes({ types: listing.types }) : app.types;
        this.roster.apps = this.roster.apps.map((a) =>
          a.id === app.id
            ? {
                ...a,
                title,
                version,
                icon,
                color,
                ...(listing.codeUrl ? { code: "", codeUrl: listing.codeUrl } : {}),
                ...(types && types.length > 0 ? { types } : {}),
                ...(listing.fills && listing.fills.length > 0 ? { fills: [...listing.fills] } : {}),
                ...(listing.hasTile ? { hasTile: true } : {}),
              }
            : a,
        );
        this.write();
        if (slimmed) this.scheduleBundleWarm();
      }
    }
  }

  /**
   * Takes off this device each app pol published that pol's catalogue, as the page serves it now, does not list
   * (`listed`, by ID; packages/app-workshop reads the catalogue): pol no longer ships it (zumind 0168), so this page
   * has nothing to draw it with, and its tile would open onto nothing. It goes as a takedown stops an app: it is no
   * choice of the person's, so nothing is kept for it and nothing is said to their other devices, each of which reads
   * its own page's catalogue. What they chose stays, and a default is not marked as taken off: should a catalogue
   * list the app again, it comes back as it was.
   */
  retire(listed: ReadonlySet<string>): void {
    const gone = new Set(this.roster.apps.filter((a) => a.publisher === POL && !listed.has(a.id)).map((a) => a.id));
    if (gone.size === 0) return;
    for (const id of gone) {
      this.unmount(id);
      this.errors.delete(id);
      this.waiting.delete(id);
    }
    this.roster.apps = this.roster.apps.filter((a) => !gone.has(a.id));
    this.write();
  }

  /** An installed app takes whom its newest listing says it is for, and whether it has a tile, when they differ. */
  private takeAudience(listing: Listing): void {
    const said = (x: { readonly for?: readonly Audience[]; readonly desk?: boolean }): string =>
      `${(x.for ?? []).join(" ")}|${x.desk !== false}`;
    const app = this.roster.apps.find((a) => a.id === listing.id);
    if (!app || said(app) === said(listing)) return;
    this.roster.apps = this.roster.apps.map((a) => (a.id === app.id ? { ...a, for: listing.for, desk: listing.desk } : a));
    this.write();
  }

  /** One installed app and its publisher's newer listing. */
  private async next(app: Installed, listing: Listing): Promise<void> {
    if (app.byDefault) {
      await this.put(listing, app.city, listing.grants, listing.services, true, app.enabled);
      return;
    }
    const grants = grantsBeyond(app.grants, listing.grants);
    // What was installed before the services agreed to were kept: they were shown at install, and are not asked again.
    const services = app.services ? servicesBeyond(app.services, listing.services) : [];
    if (Object.keys(grants).length === 0 && services.length === 0) {
      await this.put(listing, app.city, app.grants, app.services ?? listing.services, false, app.enabled);
      return;
    }
    if (this.waiting.get(app.id)?.listing.cid === listing.cid) return;
    this.waiting.set(app.id, { listing, more: { version: listing.version, listing: listing.cid, grants, services } });
    this.changed();
  }

  /**
   * The apps the person chose that are not here yet (on another device, adopt; or on the desktop this one
   * replaces, carry), and the city's default installs that are not here and that the person did not take off.
   * One chosen with a listing gets what the person agreed to; the others get what they ask for.
   */
  applyDefaults(city: string, listings: readonly Listing[], defaults: ReadonlySet<string>): Promise<void> {
    return this.pass(() => this.applyAll(city, listings, defaults));
  }

  private async applyAll(city: string, listings: readonly Listing[], defaults: ReadonlySet<string>): Promise<void> {
    for (const listing of listings) {
      const wanted = this.roster.wanted.includes(listing.id);
      const choice = this.roster.chosen[listing.id];
      if (!this.installed(listing.id)) {
        if (choice?.on === true) await this.take(listing, city, choice, defaults.has(listing.id));
        else if (choice?.on === false) {
          // taken off by the person, here or on another device: a default is not installed again
        } else if (wanted) await this.put(listing, city, listing.grants, listing.services, false, true);
        else if (defaults.has(listing.id) && !this.roster.removed.includes(listing.id))
          await this.install(listing, city, listing.grants, true);
      }
      if (wanted) {
        this.roster.wanted = this.roster.wanted.filter((id) => id !== listing.id);
        this.write();
      }
    }
    this.scheduleBundleWarm();
  }

  /**
   * Installs an app the person chose elsewhere. The version they agreed to, or a newer one that asks for no more,
   * runs with what they agreed to. A newer one that asks for more is not installed here: nobody agreed to it, and
   * it waits on the device that has the app until the person agrees there, which is a choice that comes here too.
   * A choice that names no listing (carried from V0.2) takes the listing with what it asks for, as a default does;
   * so does a city default the person turned off, which stays a default.
   */
  private async take(listing: Listing, city: string, choice: Choice, byDefault: boolean): Promise<void> {
    if (byDefault) {
      await this.put(listing, city, listing.grants, listing.services, true, choice.enabled !== false);
      return;
    }
    const grants = choice.grants ?? listing.grants;
    const services = choice.services ?? listing.services;
    if (choice.listing !== undefined && choice.listing !== listing.cid) {
      if (Object.keys(grantsBeyond(grants, listing.grants)).length > 0 || servicesBeyond(services, listing.services).length > 0) return;
    }
    await this.put(listing, choice.city ?? city, grants, services, false, choice.enabled !== false);
  }

  /**
   * What the person had on the desktop this one replaces (V0.2, read by the upgrade from their own install and
   * uninstall records), by app id: the apps they installed are installed when their listing is next seen, with
   * what they ask for, as a default install is; the ones they took off are not installed as defaults, and one
   * that came as a default already is taken off again.
   */
  async carry(kept: readonly string[], removed: readonly string[]): Promise<void> {
    let chose = false;
    for (const id of removed) {
      if (kept.includes(id)) continue;
      const here = this.installed(id);
      if (here?.byDefault) this.drop(id);
      else if (!here && !this.roster.removed.includes(id)) this.roster.removed.push(id);
      // What they chose in V0.2 is their choice here too, unless they installed it again since.
      if ((!here || here.byDefault) && this.roster.chosen[id]?.on !== false) {
        this.mark(id, false);
        chose = true;
      }
    }
    for (const id of kept) {
      if (this.installed(id)) continue;
      if (!this.roster.wanted.includes(id)) this.roster.wanted.push(id);
      if (this.roster.chosen[id]?.on !== true) {
        this.mark(id, true);
        chose = true;
      }
    }
    this.write();
    this.home.emit("apps/carried");
    if (chose) this.home.emit("apps/chosen");
  }

  private hasPageLayout(): boolean {
    if (this.ctx.get("layout", false)) return true;
    return Object.values(this.loader?.store ?? {}).some((entry) => entry.options.name === "@pol/ui-layout/client");
  }

  private isLazyCatalogApp(app: Installed): boolean {
    return app.publisher === POL && Boolean(app.codeUrl) && this.hasPageLayout();
  }

  private defersClientOnBoot(app: Installed): boolean {
    return app.publisher === POL && this.hasPageLayout() && !this.routeNeeds(app);
  }

  private routeNeeds(app: Installed): boolean {
    const layout = this.ctx.get("layout", false) as LayoutMirror | undefined;
    if (!layout) return false;
    const info = layout.panelInfo.getSnapshot();
    if (info.app === app.id) return true;
    const owner = (info.activePanelId ?? "").split(".")[0] ?? "";
    if (owner !== "" && (app.name === owner || (app.fills?.includes(owner) ?? false))) return true;
    const first = info.path.replace(/^\/+/, "").split(/[/?#]/)[0] ?? "";
    if (first === app.name || (first === "app" && info.path.startsWith(`/app/${app.id}`))) return true;
    if (first.startsWith("@") && (app.fills?.includes("garden") ?? false)) return true;
    return false;
  }

  private isRoutePrimary(app: Installed): boolean {
    const layout = this.ctx.get("layout", false) as LayoutMirror | undefined;
    if (!layout) return false;
    const info = layout.panelInfo.getSnapshot();
    if (info.app === app.id) return true;
    const owner = (info.activePanelId ?? "").split(".")[0] ?? "";
    if (owner !== "" && app.name === owner) return true;
    const first = info.path.replace(/^\/+/, "").split(/[/?#]/)[0] ?? "";
    return first === app.name || (first === "app" && info.path.startsWith(`/app/${app.id}`));
  }

  private async syncRoute(): Promise<void> {
    const needed = this.roster.apps.filter((app) => app.enabled !== false && this.routeNeeds(app));
    if (needed.length === 0) return;
    const primary = needed.filter((app) => this.isRoutePrimary(app));
    if (primary.length === 0) {
      await Promise.all(needed.map((app) => this.ensureMounted(app, true)));
      return;
    }
    const primaryIds = new Set(primary.map((app) => app.id));
    const companions = needed.filter((app) => !primaryIds.has(app.id));
    await Promise.all(primary.map((app) => this.ensureMounted(app, true)));
    this.scheduleCompanions(companions);
  }

  /** On the desktop when signed in, warms only the object layer of tile-producing apps after boot settles. */
  private scheduleTileWarm(): void {
    if (this.tileTimer !== undefined) return;
    const layout = this.ctx.get("layout", false) as LayoutMirror | undefined;
    const keys = this.ctx.get("keys", false) as KeysMirror | undefined;
    if (!layout || !keys?.did()) return;
    if (layout.panelInfo.getSnapshot().activePanelId !== "shell.home") return;
    const pending = this.roster.apps.some((app) => app.enabled !== false && app.hasTile === true && !this.loader?.store[rowId(app.id)]);
    if (!pending) return;
    this.tileTimer = setTimeout(() => {
      this.tileTimer = undefined;
      const nowKeys = this.ctx.get("keys", false) as KeysMirror | undefined;
      const nowLayout = this.ctx.get("layout", false) as LayoutMirror | undefined;
      if (!nowKeys?.did() || nowLayout?.panelInfo.getSnapshot().activePanelId !== "shell.home") return;
      for (const app of this.roster.apps) {
        if (app.enabled !== false && app.hasTile === true && !this.loader?.store[rowId(app.id)]) {
          void this.ensureMounted(app, false);
        }
      }
    }, TILE_WARM_MS);
  }

  private standingHere(): Standing | undefined {
    const view = (this.ctx.get("city", false) as CityMirror | undefined)?.now();
    if (!view?.loaded || !view.me) return undefined;
    return { resident: view.resident, roles: new Set(view.roles) };
  }

  private shouldWarmClients(): boolean {
    const swControlling = Boolean(globalThis.navigator?.serviceWorker?.controller);
    const layout = this.ctx.get("layout", false) as LayoutMirror | undefined;
    const onDesk = (layout?.panelInfo.getSnapshot().app ?? null) === null;
    return !swControlling && onDesk;
  }

  private needsWarm(app: Installed): boolean {
    if (app.enabled === false) return false;
    if (app.byDefault && !forPerson(app.for ?? [], this.standingHere())) return false;
    const needsCode = app.code === "" && Boolean(app.codeUrl) && !this.codeCache.has(app.listing);
    if (needsCode) return true;
    if (!this.shouldWarmClients()) return false;
    const client = clientOf(app.name);
    return (
      this.hasPageLayout() &&
      app.publisher === POL &&
      Boolean(this.loader?.has(client)) &&
      !this.warmedClients.has(client) &&
      !this.loader?.store[clientRowId(app.id)]
    );
  }

  /**
   * After first paint settles and the browser is idle, quietly pre-caches bundle code (`/market/<name>.js` by CID) and
   * client UI modules (only on first-visit desktop without an active Service Worker controller) for enabled visible apps.
   */
  private scheduleBundleWarm(): void {
    if (this.disposed || this.bundleTimer !== undefined || this.idleCancel !== undefined || this.warmingBundles || !bundleCaches()) return;
    const link = this.ctx.get("link", false) as LinkMirror | undefined;
    if (link?.state === "down") return;
    if (!this.roster.apps.some((app) => this.needsWarm(app))) return;
    this.bundleTimer = setTimeout(() => {
      this.bundleTimer = undefined;
      if (this.disposed) return;
      this.idleCancel = onIdle(() => {
        this.idleCancel = undefined;
        void this.runBundleWarm();
      });
    }, BUNDLE_WARM_MS);
  }

  private async runBundleWarm(): Promise<void> {
    if (this.disposed || this.warmingBundles || !bundleCaches()) return;
    const queue = this.roster.apps.filter((app) => this.needsWarm(app));
    if (queue.length === 0) return;
    this.warmingBundles = true;
    try {
      let index = 0;
      const worker = async (): Promise<void> => {
        while (index < queue.length && !this.disposed) {
          const link = this.ctx.get("link", false) as LinkMirror | undefined;
          if (link?.state === "down") return;
          const app = queue[index++];
          if (!app) continue;
          const current = this.roster.apps.find((a) => a.id === app.id);
          if (!current || !this.needsWarm(current)) continue;
          if (current.code === "" && current.codeUrl && !this.codeCache.has(current.listing)) {
            await this.loadCode(current).catch(() => undefined);
          }
          if (this.disposed) return;
          const client = clientOf(current.name);
          if (
            this.shouldWarmClients() &&
            this.hasPageLayout() &&
            current.publisher === POL &&
            this.loader?.has(client) &&
            !this.warmedClients.has(client) &&
            !this.loader.store[clientRowId(current.id)]
          ) {
            this.warmedClients.add(client);
            await this.loader.import(client).catch(() => {
              this.warmedClients.delete(client);
            });
          }
          await waitIdle();
        }
      };
      const count = Math.min(queue.length, BUNDLE_WARM_CONCURRENCY);
      const pool: Promise<void>[] = [];
      for (let i = 0; i < count; i++) pool.push(worker());
      await Promise.all(pool);
    } finally {
      this.warmingBundles = false;
    }
  }

  private async loadCode(app: Installed): Promise<string> {
    if (app.code !== "") return app.code;
    const cached = this.codeCache.get(app.listing);
    if (cached !== undefined) return cached;
    const stored = await readCachedBundle(app.listing);
    if (stored !== undefined) {
      this.codeCache.set(app.listing, stored);
      return stored;
    }
    const url = app.codeUrl ?? (app.publisher === POL ? `/market/${app.name}.js` : undefined);
    if (!url) throw new AppsError(`${app.name} has no bundle code`);
    let inflight = this.fetchingCode.get(url);
    if (!inflight) {
      inflight = fetch(url)
        .then(async (res) => {
          if (!res.ok) throw new AppsError(`failed to load ${app.name} (${res.status})`);
          return res.text();
        })
        .finally(() => {
          this.fetchingCode.delete(url);
        });
      this.fetchingCode.set(url, inflight);
    }
    const code = await inflight;
    this.codeCache.set(app.listing, code);
    void writeCachedBundle(app.listing, code);
    return code;
  }

  private async component(id: string): Promise<unknown> {
    const app = this.roster.apps.find((a) => a.id === id);
    if (!app) throw new AppsError(`no app ${id} is installed`);
    try {
      const code = await this.loadCode(app);
      const exports = evaluateBundle(app.name, code, { shared: SHARED, print: (line) => this.ctx.logger("apps").info(line) });
      // An app built for an older pol is refused here, saying so, rather than left waiting for a service that never comes.
      const old = outdated((exports as { inject?: unknown } | null)?.inject);
      if (old !== undefined) throw new AppsError(`${app.name} ${old}`);
      const found = readDeclaredTypes(exports);
      if (found.length > 0) this.declaredTypes.set(id, found);
      return guarded(exports, app.name);
    } catch (err) {
      // Kept for the app's own line (0127); the loader only logs it.
      this.errors.set(id, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  /** Serializes mounting for one app, retries broken rows, and upgrades an object-only mount with its client row when needed. */
  private async ensureMounted(app: Installed, withClient: boolean): Promise<void> {
    const existing = this.mounting.get(app.id);
    if (existing) await existing;
    const current = this.roster.apps.find((a) => a.id === app.id);
    if (!current || current.enabled === false) return;
    const rowEntry = this.loader?.store[rowId(current.id)];
    const hasRow = Boolean(rowEntry);
    const rowBroken = hasRow && (!rowEntry?.innerFiber || this.errors.has(current.id));
    const client = clientOf(current.name);
    const clientEntry = this.loader?.store[clientRowId(current.id)];
    const hasClient = Boolean(clientEntry);
    const clientBroken = withClient && hasClient && !clientEntry?.innerFiber;
    const needsClient = withClient && current.publisher === POL && (this.loader?.has(client) ?? false) && (!hasClient || clientBroken);
    if (hasRow && !rowBroken && !needsClient) return;
    const run = (async () => {
      const prevError = this.errors.get(current.id);
      if (rowBroken || clientBroken) await this.unmount(current.id);
      if (!(await this.add(current, withClient))) {
        if (this.errors.get(current.id) !== prevError) this.changed();
        return;
      }
      await this.loader?.await();
      await this.collect(current);
      if (this.errors.get(current.id) !== prevError) this.changed();
    })();
    this.mounting.set(current.id, run);
    try {
      await run;
    } finally {
      if (this.mounting.get(current.id) === run) this.mounting.delete(current.id);
    }
  }

  /** Adds an app's row and waits for the tree to settle; then reads how it came up. */
  private async mount(app: Installed): Promise<void> {
    const withClient = !this.isLazyCatalogApp(app) || this.routeNeeds(app);
    await this.ensureMounted(app, withClient);
  }

  /** Adds the app's row (and optionally its client row) to the loader concurrently; false when that fails. */
  private async add(app: Installed, withClient = true): Promise<boolean> {
    const loader = this.loader;
    if (!loader) return false;
    this.errors.delete(app.id);
    try {
      const creating: Promise<unknown>[] = [];
      // The loader keeps a given id (ensureId); its type leaves id out.
      if (!loader.store[rowId(app.id)]) {
        const row = { id: rowId(app.id), name: `${PREFIX}${app.id}`, intercept: { ...app.grants } };
        creating.push(loader.create(row));
      }
      // Its interface, when pol published it and this tree has one for it: start importing the client chunk in parallel
      // with the SES compartment bundle; Cordis still waits for `model.<name>` before calling `apply`.
      const client = clientOf(app.name);
      if (withClient && app.publisher === POL && loader.has(client) && !loader.store[clientRowId(app.id)]) {
        const ui = { id: clientRowId(app.id), name: client, inject: [`model.${app.name}`] };
        creating.push(loader.create(ui));
      }
      if (creating.length > 0) await Promise.all(creating);
      return true;
    } catch (err) {
      this.errors.set(app.id, err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  /** Keeps what went wrong when the app came up (0127): its own error, or that it did not load. */
  private async collect(app: Installed): Promise<void> {
    const entry = this.loader?.store[rowId(app.id)];
    const failed: unknown = await entry?.innerFiber?.await().then(
      () => undefined,
      (err: unknown) => err,
    );
    if (failed) this.errors.set(app.id, failed instanceof Error ? failed.message : String(failed));
    else if (!entry?.innerFiber && !this.errors.has(app.id)) this.errors.set(app.id, "did not load");
  }

  /**
   * Takes the app's row away, and then its interface's. The loader takes a row out at once and leaves its plugins to
   * unload; what this returns settles once they have. A newer version's rows have the same plugin names: started
   * before the older ones are gone, the newer app would show its view while the older one still does (the door lets a
   * plugin show a view once) and provide its model beside the older one's. So whatever starts the app again waits.
   */
  private unmount(id: string): Promise<void> {
    this.declaredTypes.delete(id);
    const loader = this.loader;
    if (!loader) return Promise.resolve();
    const unloading: Promise<unknown>[] = [];
    for (const row of [rowId(id), clientRowId(id)]) {
      const entry = loader.store[row];
      if (!entry) continue;
      // The plugin the loader disposes: the row's outer fiber when it has one (a grant), which takes the inner one with it.
      const fiber = entry.outerFiber ?? entry.innerFiber;
      loader.remove(row);
      // A plugin that failed has nothing more to unload; what it threw was kept when it came up (collect).
      if (fiber) unloading.push(fiber.await().catch(() => undefined));
    }
    return Promise.all(unloading).then(() => undefined);
  }

  private read(): Roster {
    if (this.key === "") return this.roster;
    const text = storage()?.getItem(this.key);
    if (!text) return this.roster;
    const parsed = JSON.parse(text) as Partial<Roster>;
    const apps: Installed[] = Array.isArray(parsed.apps) ? parsed.apps : [];
    const removed: string[] = Array.isArray(parsed.removed) ? parsed.removed : [];
    const wanted: string[] = Array.isArray(parsed.wanted) ? parsed.wanted : [];
    if (parsed.chosen !== null && typeof parsed.chosen === "object" && !Array.isArray(parsed.chosen)) {
      const arranged = arrangedOf(parsed.arranged);
      return { apps, removed, wanted, chosen: parsed.chosen, ...(arranged ? { arranged } : {}) };
    }
    // A roster kept before choices were: what it shows the person chose counts as chosen at the earliest time, so
    // that anything they chose since, on any device, stands over it.
    const chosen: Record<string, Choice> = {};
    for (const id of [...removed]) chosen[id] = { at: 1, on: false };
    for (const id of wanted) chosen[id] = { at: 1, on: true };
    for (const a of apps) {
      if (a.byDefault) continue;
      chosen[a.id] = {
        at: 1,
        on: true,
        enabled: a.enabled,
        city: a.city,
        listing: a.listing,
        grants: a.grants,
        services: [...(a.services ?? [])],
      };
    }
    return { apps, removed, wanted, chosen };
  }

  private write(): void {
    if (this.key !== "") {
      const store = storage();
      if (store) {
        try {
          store.setItem(this.key, JSON.stringify(this.roster));
        } catch {
          for (const a of this.roster.apps) {
            if (a.code !== "" && a.codeUrl) {
              this.codeCache.set(a.listing, a.code);
              void writeCachedBundle(a.listing, a.code);
            }
          }
          const slimmed: Roster = {
            ...this.roster,
            apps: this.roster.apps.map((a) => (a.code !== "" && a.codeUrl ? { ...a, code: "" } : a)),
          };
          this.roster = slimmed;
          try {
            store.setItem(this.key, JSON.stringify(slimmed));
          } catch {
            // Storage remains full or blocked: keep running from in-memory roster without aborting mount.
          }
        }
      }
    }
    this.changed();
  }

  /** Runs one pass over the roster: what it changes is heard once, when the last pass running ends (`passes`). */
  private async pass(run: () => Promise<void>): Promise<void> {
    this.passes++;
    try {
      await run();
    } finally {
      this.passes--;
      if (this.passes === 0) this.hear();
    }
  }

  /** The list of apps changed, or how one is drawn: said now, or when the passes running end. */
  private changed(): void {
    if (this.passes === 0) {
      this.home.emit("apps/changed");
      return;
    }
    this.unheard = true;
    this.holding ??= setTimeout(() => this.hear(), HOLD);
  }

  /** Says what the passes changed, once. */
  private hear(): void {
    if (this.holding !== undefined) clearTimeout(this.holding);
    this.holding = undefined;
    if (!this.unheard) return;
    this.unheard = false;
    this.home.emit("apps/changed");
  }
}

/** The longest the desktop waits for a pass over the roster before it hears what changed (AppsService.passes). */
const HOLD = 800;
const BUNDLE_WARM_MS = 1800;
const BUNDLE_WARM_CONCURRENCY = 1;
const BUNDLE_CACHE = "pol-app-code-v1";

interface IdleHost {
  readonly requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
  readonly cancelIdleCallback?: (id: number) => void;
}

function onIdle(cb: () => void): () => void {
  const host = globalThis as IdleHost;
  if (typeof host.requestIdleCallback === "function") {
    const id = host.requestIdleCallback(cb, { timeout: 2_000 });
    return () => host.cancelIdleCallback?.(id);
  }
  const timer = setTimeout(cb, 50);
  return () => clearTimeout(timer);
}

function waitIdle(): Promise<void> {
  return new Promise((resolve) => {
    onIdle(resolve);
  });
}

function bundleCaches(): CacheStorage | undefined {
  return typeof caches === "object" && caches !== null ? caches : undefined;
}

function bundleCacheUrl(cid: string): string {
  return `https://pol.bundle/${encodeURIComponent(cid)}`;
}

async function readCachedBundle(cid: string): Promise<string | undefined> {
  if (!cid) return undefined;
  try {
    const store = await bundleCaches()?.open(BUNDLE_CACHE);
    const res = await store?.match(bundleCacheUrl(cid));
    return res?.ok ? await res.text() : undefined;
  } catch {
    return undefined;
  }
}

async function writeCachedBundle(cid: string, code: string): Promise<void> {
  if (!cid || !code) return;
  try {
    const store = await bundleCaches()?.open(BUNDLE_CACHE);
    await store?.put(bundleCacheUrl(cid), new Response(code, { headers: { "content-type": "text/javascript; charset=utf-8" } }));
  } catch {
    // Cache Storage unavailable or full: in-memory cache still holds it.
  }
}

/** An arrangement as the roster kept it, or as a sealed version says it; undefined when it is not one. */
export function arrangedOf(v: unknown): Arranged | undefined {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
  const { at: raw, order } = v as { at?: unknown; order?: unknown };
  const at = typeof raw === "bigint" ? Number(raw) : raw;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) return undefined;
  if (!Array.isArray(order) || !order.every((id) => typeof id === "string")) return undefined;
  return { at, order: [...(order as string[])] };
}

function rowId(id: string): string {
  return `app-${id}`;
}

function clientRowId(id: string): string {
  return `app-${id}-ui`;
}

function storage(): Storage | undefined {
  return (globalThis as { localStorage?: Storage }).localStorage;
}
