import { declareTypes, POL_TYPES, type TypeDecl } from "@pol/app-kit";
import type { PolLoader } from "@pol/boot";
import { field, fields } from "@pol/boot/config";
import { guarded, prepareWorkerPlugin } from "@pol/boot/sandbox";
import { type Audience, codeCid, forPerson, type Listing, outdated, SHORT_NAME, type Standing } from "@pol/contract/market";
import type {} from "@pol/device";
import { Cid } from "@pol/zu";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    apps: AppsService;
  }
  interface Events {
    "apps/changed"(): void;
    "apps/carried"(): void;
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
  removed: string[];
  wanted: string[];
  chosen: Record<string, Choice>;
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
const POL = "pol";
const objectOf = (name: string): string => `@pol-market/${name}`;
const clientOf = (name: string): string => `@pol-market/${name}/client`;
const MARKET_MOD = /^@pol-market\/[a-z0-9-]+(?:\/client)?$/;

const FILLS_MAX = 64;

function fillsField(fills: unknown): { readonly fills?: readonly string[] } {
  if (!Array.isArray(fills)) return {};
  const names = fills.filter((name): name is string => typeof name === "string" && SHORT_NAME.test(name));
  const kept = [...new Set(names)].sort().slice(0, FILLS_MAX);
  return kept.length > 0 ? { fills: kept } : {};
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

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
  private readonly declaredTypes = new Map<string, readonly TypeDecl[]>();
  private readonly preparedWorkers = new Map<string, () => Promise<void>>();
  private readonly codeCache = new Map<string, string>();
  private readonly warmedClients = new Set<string>();
  private readonly fetchingCode = new Map<string, Promise<string>>();
  private readonly mounting = new Map<string, Promise<void>>();
  private tileTimer: ReturnType<typeof setTimeout> | undefined;
  private bundleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly companionTimers = new Set<ReturnType<typeof setTimeout>>();
  private idleCancel: (() => void) | undefined;
  private warmingBundles = false;
  private warmAgain = false;
  private disposed = false;
  private readonly waiting = new Map<string, { listing: Listing; more: Waiting }>();
  private loader: PolLoader | undefined;
  private passes = 0;
  private unheard = false;
  private holding: ReturnType<typeof setTimeout> | undefined;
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
      this.warmAgain = false;
      for (const stop of this.preparedWorkers.values()) void stop();
      this.preparedWorkers.clear();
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
      sub.on("keys/loaded", () => {
        this.scheduleTileWarm();
        this.scheduleBundleWarm();
      });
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
        const bootEntries = starting.map((app) => ({ app, withClient: !this.defersClientOnBoot(app) }));
        void Promise.all(bootEntries.map(({ app, withClient }) => this.add(app, withClient))).then(() =>
          loader.await().then(async () => {
            if (this.disposed) return;
            await Promise.all(bootEntries.map(({ app, withClient }) => this.collect(app, withClient)));
            if (!this.disposed && bootEntries.some(({ app }) => this.errors.has(app.id))) {
              this.changed();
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
      .filter((entry) => !entry.options.group && !entry.options.name.startsWith(PREFIX) && !MARKET_MOD.test(entry.options.name))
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
    if (app.publisher === POL) {
      const obj = objectOf(app.name);
      if (this.loader?.has(obj)) void this.loader.import(obj).catch(() => undefined);
      const client = clientOf(app.name);
      if (this.loader?.has(client)) void this.loader.import(client).catch(() => undefined);
      return;
    }
    if (app.code === "" && app.codeUrl) void this.loadCode(app).catch(() => undefined);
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
      ...fillsField(listing.fills),
      ...(listing.hasTile ? { hasTile: true } : {}),
      enabled,
    };
    const wasRow = Boolean(this.loader?.store[rowId(app.id)]);
    const wasClient = Boolean(this.loader?.store[clientRowId(app.id)]);
    if (this.installed(app.id)) await this.unmount(app.id);
    this.waiting.delete(app.id);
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

  private drop(id: string): boolean {
    const app = this.installed(id);
    if (!app) return false;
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

  private mark(id: string, on?: boolean): void {
    const app = this.roster.apps.find((a) => a.id === id);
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

  private keepArranged(at: number): void {
    const was = this.roster.arranged;
    const order = keepOrder(
      this.roster.apps.map((a) => a.id),
      was?.order ?? [],
      (id) => this.roster.chosen[id]?.on === false,
    );
    this.roster.arranged = { at: Math.max(at, (was?.at ?? 0) + 1), order };
  }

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
                ...fillsField(listing.fills),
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

  private takeAudience(listing: Listing): void {
    const app = this.roster.apps.find((a) => a.id === listing.id);
    if (!app) return;
    const fills = fillsField(listing.fills);
    if (
      sameList(app.for ?? [], listing.for ?? []) &&
      (app.desk !== false) === (listing.desk !== false) &&
      sameList(fillsField(app.fills).fills ?? [], fills.fills ?? [])
    )
      return;
    this.roster.apps = this.roster.apps.map((a) => {
      if (a.id !== app.id) return a;
      const { fills: _old, ...rest } = a;
      return { ...rest, for: listing.for, desk: listing.desk, ...fills };
    });
    this.write();
  }

  private async next(app: Installed, listing: Listing): Promise<void> {
    await this.put(listing, app.city, listing.grants, listing.services, app.byDefault, app.enabled);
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
    const ordered = [...listings].sort((a, b) => {
      const aNeed = this.routeNeeds({ id: a.id, name: a.name, fills: a.fills }) ? 0 : 1;
      const bNeed = this.routeNeeds({ id: b.id, name: b.name, fills: b.fills }) ? 0 : 1;
      return aNeed - bNeed;
    });
    for (const listing of ordered) {
      const wanted = this.roster.wanted.includes(listing.id);
      const choice = this.roster.chosen[listing.id];
      const existing = this.installed(listing.id);
      if (!existing) {
        if (choice?.on === true) await this.take(listing, city, choice, defaults.has(listing.id));
        else if (choice?.on === false) {
        } else if (wanted) await this.put(listing, city, listing.grants, listing.services, false, true);
        else if (defaults.has(listing.id) && !this.roster.removed.includes(listing.id))
          await this.install(listing, city, listing.grants, true);
      } else if (
        !existing.byDefault &&
        existing.publisher === POL &&
        defaults.has(listing.id) &&
        existing.city === city &&
        !this.roster.removed.includes(listing.id) &&
        choice?.on !== false
      ) {
        await this.put(listing, city, listing.grants, listing.services, true, existing.enabled);
      }
      if (wanted) {
        this.roster.wanted = this.roster.wanted.filter((id) => id !== listing.id);
        this.write();
      }
    }
    this.scheduleBundleWarm();
  }

  private async take(listing: Listing, city: string, choice: Choice, byDefault: boolean): Promise<void> {
    await this.put(listing, city, listing.grants, listing.services, byDefault, choice.enabled !== false);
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
    return app.publisher === POL && (Boolean(app.codeUrl) || Boolean(this.loader?.has(objectOf(app.name)))) && this.hasPageLayout();
  }

  private defersClientOnBoot(app: Installed): boolean {
    return app.publisher === POL && this.hasPageLayout() && !this.routeNeeds(app);
  }

  private routeNeeds(app: { readonly id: string; readonly name: string; readonly fills?: readonly string[] | undefined }): boolean {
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
    if (app.publisher !== POL) {
      return app.code === "" && Boolean(app.codeUrl) && !this.codeCache.has(app.listing);
    }
    if (!this.shouldWarmClients() || !this.hasPageLayout()) return false;
    const obj = objectOf(app.name);
    if (this.loader?.has(obj) && !this.warmedClients.has(obj) && !this.loader.store[rowId(app.id)]) return true;
    const client = clientOf(app.name);
    return Boolean(this.loader?.has(client)) && !this.warmedClients.has(client) && !this.loader?.store[clientRowId(app.id)];
  }

  private isPagePending(): boolean {
    if (!this.hasPageLayout() || typeof document === "undefined") return false;
    const root = document.documentElement;
    return Boolean(root.dataset.polBoot) && root.dataset.polReady !== "1";
  }

  private scheduleBundleWarm(delay = BUNDLE_WARM_MS): void {
    if (this.disposed || !bundleCaches()) return;
    const link = this.ctx.get("link", false) as LinkMirror | undefined;
    if (link?.state === "down") return;
    if (this.warmingBundles) {
      this.warmAgain = true;
      return;
    }
    if (this.bundleTimer !== undefined || this.idleCancel !== undefined) return;
    if (!this.roster.apps.some((app) => this.needsWarm(app))) return;
    this.bundleTimer = setTimeout(() => {
      this.bundleTimer = undefined;
      if (this.disposed) return;
      if (this.isPagePending()) {
        this.scheduleBundleWarm(BUNDLE_WARM_POLL_MS);
        return;
      }
      this.idleCancel = onIdle(() => {
        this.idleCancel = undefined;
        void this.runBundleWarm();
      });
    }, delay);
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
          if (current.publisher !== POL && current.code === "" && current.codeUrl && !this.codeCache.has(current.listing)) {
            await this.loadCode(current).catch(() => undefined);
          }
          if (this.disposed) return;
          if (this.shouldWarmClients() && this.hasPageLayout() && current.publisher === POL) {
            const obj = objectOf(current.name);
            if (this.loader?.has(obj) && !this.warmedClients.has(obj) && !this.loader.store[rowId(current.id)]) {
              this.warmedClients.add(obj);
              await this.loader.import(obj).catch(() => {
                this.warmedClients.delete(obj);
              });
            }
            const client = clientOf(current.name);
            if (this.loader?.has(client) && !this.warmedClients.has(client) && !this.loader.store[clientRowId(current.id)]) {
              this.warmedClients.add(client);
              await this.loader.import(client).catch(() => {
                this.warmedClients.delete(client);
              });
            }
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
      if (this.warmAgain && !this.disposed) {
        this.warmAgain = false;
        this.scheduleBundleWarm(0);
      }
    }
  }

  private async fetchBundleText(appName: string, url: string, init?: RequestInit): Promise<string> {
    const key = init?.cache ? `${init.cache}:${url}` : url;
    let inflight = this.fetchingCode.get(key);
    if (!inflight) {
      inflight = (init ? fetch(url, init) : fetch(url))
        .then(async (res) => {
          if (!res.ok) throw new AppsError(`failed to load ${appName} (${res.status})`);
          return res.text();
        })
        .finally(() => {
          this.fetchingCode.delete(key);
        });
      this.fetchingCode.set(key, inflight);
    }
    return inflight;
  }

  private async loadCode(app: Installed): Promise<string> {
    if (app.code !== "") return app.code;
    const expectedCid = isRealCid(app.listing) ? app.listing : undefined;
    const cached = this.codeCache.get(app.listing);
    if (cached !== undefined) {
      if (!expectedCid || codeCid(cached) === expectedCid) return cached;
      this.codeCache.delete(app.listing);
    }
    const stored = await readCachedBundle(app.listing);
    if (stored !== undefined && (!expectedCid || codeCid(stored) === expectedCid)) {
      this.codeCache.set(app.listing, stored);
      return stored;
    }
    const url = app.codeUrl ?? (app.publisher === POL ? `/market/${app.name}.js` : undefined);
    if (!url) throw new AppsError(`${app.name} has no bundle code`);
    let code = await this.fetchBundleText(app.name, url);
    if (expectedCid && codeCid(code) !== expectedCid) {
      const sep = url.includes("?") ? "&" : "?";
      const freshUrl = `${url}${sep}cid=${encodeURIComponent(expectedCid)}`;
      code = await this.fetchBundleText(app.name, freshUrl, { cache: "no-store" });
      if (codeCid(code) !== expectedCid) {
        throw new AppsError(`${app.name} bundle checksum mismatch`);
      }
    }
    this.codeCache.set(app.listing, code);
    void writeCachedBundle(app.listing, code);
    return code;
  }

  private async component(id: string): Promise<unknown> {
    const app = this.roster.apps.find((a) => a.id === id);
    if (!app) throw new AppsError(`no app ${id} is installed`);
    try {
      const print = (line: string): void => this.ctx.logger("apps").info(line);
      if (app.publisher !== POL) {
        const code = await this.loadCode(app);
        await this.preparedWorkers.get(id)?.();
        this.preparedWorkers.delete(id);
        const prepared = await prepareWorkerPlugin(app.name, code, {
          publisher: app.publisher,
          print,
          validateInject: (inject) => {
            const old = outdated(inject);
            if (old !== undefined) throw new AppsError(`${app.name} ${old}`);
          },
          onTypes: (types) => {
            const found = readDeclaredTypes({ types });
            if (found.length > 0) this.declaredTypes.set(id, found);
          },
        });
        this.preparedWorkers.set(id, () => prepared.dispose());
        return prepared.plugin;
      }
      const modName = objectOf(app.name);
      if (this.loader && this.loader.hasModuleTable && !this.loader.has(modName)) {
        throw new AppsError(`pol does not carry ${app.name}`);
      }
      const raw = await this.loader?.import(modName);
      const exports = raw !== null && typeof raw === "object" && "default" in raw ? (raw as { default: unknown }).default : raw;
      const old = outdated((exports as { inject?: unknown } | null)?.inject);
      if (old !== undefined) throw new AppsError(`${app.name} ${old}`);
      const found = readDeclaredTypes(exports);
      if (found.length > 0) this.declaredTypes.set(id, found);
      return guarded(exports, app.name);
    } catch (err) {
      this.errors.set(id, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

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
    const modelReady = Boolean(this.ctx.get(`model.${current.name}`, false));
    const clientBroken =
      withClient && hasClient && (!clientEntry?.outerFiber || (modelReady && !clientEntry?.innerFiber) || this.errors.has(current.id));
    const needsClient = withClient && current.publisher === POL && (this.loader?.has(client) ?? false) && (!hasClient || clientBroken);
    if (hasRow && !rowBroken && !needsClient) return;
    const run = (async () => {
      const prevError = this.errors.get(current.id);
      if (rowBroken || clientBroken) await this.unmount(current.id);
      const added = await this.add(current, withClient);
      if (!added.ok) {
        if (added.cleared || this.errors.get(current.id) !== prevError) this.changed();
        return;
      }
      await this.loader?.await();
      await this.collect(current, withClient);
      if (added.cleared || this.errors.get(current.id) !== prevError) this.changed();
    })();
    this.mounting.set(current.id, run);
    try {
      await run;
    } finally {
      if (this.mounting.get(current.id) === run) this.mounting.delete(current.id);
    }
  }

  private async mount(app: Installed): Promise<void> {
    const withClient = !this.isLazyCatalogApp(app) || this.routeNeeds(app);
    await this.ensureMounted(app, withClient);
  }

  private async add(app: Installed, withClient = true): Promise<{ ok: boolean; cleared: boolean }> {
    const loader = this.loader;
    if (!loader) return { ok: false, cleared: false };
    const cleared = this.errors.delete(app.id);
    try {
      const tasks: Promise<unknown>[] = [];
      if (!loader.store[rowId(app.id)]) {
        const row = { id: rowId(app.id), name: `${PREFIX}${app.id}`, intercept: { ...app.grants } };
        tasks.push(loader.create(row));
      }
      const client = clientOf(app.name);
      if (withClient && app.publisher === POL && loader.has(client) && !loader.store[clientRowId(app.id)]) {
        const ui = { id: clientRowId(app.id), name: client, inject: [`model.${app.name}`] };
        tasks.push(loader.import(client).then(() => loader.create(ui)));
      }
      if (tasks.length > 0) {
        const settled = await Promise.allSettled(tasks);
        const rejected = settled.find((item): item is PromiseRejectedResult => item.status === "rejected");
        if (rejected) throw rejected.reason;
      }
      return { ok: true, cleared };
    } catch (err) {
      this.errors.set(app.id, err instanceof Error ? err.message : String(err));
      return { ok: false, cleared };
    }
  }

  private async collect(app: Installed, withClient = false): Promise<void> {
    const entry = this.loader?.store[rowId(app.id)];
    const failed: unknown = await entry?.innerFiber?.await().then(
      () => undefined,
      (err: unknown) => err,
    );
    if (failed) {
      this.errors.set(app.id, failed instanceof Error ? failed.message : String(failed));
      return;
    }
    if (!entry?.innerFiber) {
      if (!this.errors.has(app.id)) this.errors.set(app.id, "did not load");
      return;
    }
    if (!withClient || app.publisher !== POL || !this.loader?.has(clientOf(app.name))) return;
    const clientEntry = this.loader.store[clientRowId(app.id)];
    const outerFailed: unknown = await clientEntry?.outerFiber?.await().then(
      () => undefined,
      (err: unknown) => err,
    );
    const innerFailed: unknown =
      outerFailed ??
      (await clientEntry?.innerFiber?.await().then(
        () => undefined,
        (err: unknown) => err,
      ));
    if (innerFailed) {
      this.errors.set(app.id, innerFailed instanceof Error ? innerFailed.message : String(innerFailed));
    } else if (!clientEntry?.outerFiber && !clientEntry?.innerFiber && !this.errors.has(app.id)) {
      this.errors.set(app.id, "did not load");
    }
  }

  private unmount(id: string): Promise<void> {
    this.declaredTypes.delete(id);
    const unloading: Promise<unknown>[] = [];
    const disposePrepared = this.preparedWorkers.get(id);
    if (disposePrepared) {
      this.preparedWorkers.delete(id);
      unloading.push(disposePrepared().catch(() => undefined));
    }
    const loader = this.loader;
    if (!loader) return Promise.all(unloading).then(() => undefined);
    for (const row of [rowId(id), clientRowId(id)]) {
      const entry = loader.store[row];
      if (!entry) continue;
      const fiber = entry.outerFiber ?? entry.innerFiber;
      loader.remove(row);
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
          } catch {}
        }
      }
    }
    this.changed();
  }

  private async pass(run: () => Promise<void>): Promise<void> {
    this.passes++;
    try {
      await run();
    } finally {
      this.passes--;
      if (this.passes === 0) this.hear();
    }
  }

  private changed(): void {
    if (this.passes === 0) {
      this.home.emit("apps/changed");
      return;
    }
    this.unheard = true;
    this.holding ??= setTimeout(() => this.hear(), HOLD);
  }

  private hear(): void {
    if (this.holding !== undefined) clearTimeout(this.holding);
    this.holding = undefined;
    if (!this.unheard) return;
    this.unheard = false;
    this.home.emit("apps/changed");
  }
}

const HOLD = 800;
const BUNDLE_WARM_MS = 1800;
const BUNDLE_WARM_POLL_MS = 500;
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

function isRealCid(cid: string): boolean {
  try {
    Cid.parse(cid);
    return true;
  } catch {
    return false;
  }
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
  } catch {}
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
