import { clockNow, declareTypes, POL_TYPES, type TypeDecl } from "@pol/app-kit";
import type { PolLoader } from "@pol/boot";
import { ConfigIssue, type Field, field, fields } from "@pol/boot/config";
import {
  guarded,
  inspectBundleInWorker,
  type PreparedWorkerPlugin,
  prepareWorkerPlugin,
  type WorkerCommandDescriptor,
} from "@pol/boot/sandbox";
import type { AppCommandBus } from "@pol/contract/app";
import {
  type Audience,
  appId,
  audienceOf,
  boardAccess,
  forPerson,
  isCityBoard,
  type Listing,
  manifestFromExports,
  outdated,
  RESERVED_NAMES,
  SHORT_NAME,
  type ShippedCatalog,
  type ShippedEntry,
  type Standing,
  shippedCatalogOf,
} from "@pol/contract/market";
import { cityInPath } from "@pol/contract/places";
import type {} from "@pol/device";
import { type Context, Service } from "cordis";
import {
  type Arranged,
  arrangedOf,
  type Choice,
  type HomeLayout,
  type HomePage,
  inOrder,
  keepOrder,
  later,
  laterArranged,
  mergeChoices,
} from "./choices.ts";
import { clientPlugin } from "./client.ts";
import { DeviceCommandBus, workerCommands } from "./command-bus.ts";
import { grantsBeyond, grantsCover, servicesBeyond } from "./covers.ts";
import { VERSION } from "./version.ts";

export { type Arranged, arrangedOf, type Choice, type HomeLayout, type HomePage, inOrder, keepOrder, later, laterArranged, mergeChoices };

const homeIn = (arranged: Arranged | undefined): { readonly home?: HomeLayout } => (arranged?.home ? { home: arranged.home } : {});

declare module "cordis" {
  interface Context {
    apps: AppsService;
    commandBus: AppCommandBus;
  }
  interface Events {
    "apps/changed"(): void;
    "apps/catalog"(): void;
    "apps/model"(id: string): void;
    "apps/carried"(): void;
    "apps/chosen"(): void;
  }
}

export interface Installed {
  readonly id: string;
  readonly city: string;
  readonly publisher: string;
  readonly name: string;
  readonly title: string;
  readonly version: string;
  readonly listing: string;
  readonly code: string;
  readonly bundleCid?: string;
  readonly chunkCids?: Readonly<Record<string, string>>;
  readonly grants: Readonly<Record<string, unknown>>;
  readonly services?: readonly string[];
  readonly byDefault: boolean;
  readonly icon: string;
  readonly color: string;
  readonly for?: readonly Audience[];
  readonly desk?: boolean;
  readonly types?: readonly TypeDecl[];
  readonly fills?: readonly string[];
  readonly hasTile?: boolean;
  readonly enabled: boolean;
}

export interface AppStatus extends Installed {
  readonly downloadable?: boolean;
  readonly uiKey?: string;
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
  readonly key: string;
  readonly shipped: readonly ShippedEntry[];
  readonly target: string;
  readonly lazy: boolean;
  readonly workerTimeoutMs?: number;
}

export interface ActivateTargetOptions {
  readonly withClient?: boolean;
  readonly includeOptionalDomains?: boolean;
  readonly city?: string;
  readonly handleResolver?: (handle: string) => string | undefined;
}

function parseShippedEntry(raw: unknown, index: number): ShippedEntry {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigIssue(`shipped[${index}] must be an object`);
  }
  const x = raw as Record<string, unknown>;
  const reqStr = (k: string): string => {
    const v = x[k];
    if (typeof v !== "string") throw new ConfigIssue(`shipped[${index}].${k} must be a string`);
    return v;
  };
  const name = reqStr("name");
  if (!SHORT_NAME.test(name)) throw new ConfigIssue(`shipped[${index}].name is invalid`);
  const cid = reqStr("cid");
  if (cid === "") throw new ConfigIssue(`shipped[${index}].cid must be non-empty`);
  const grants = x.grants;
  if (grants === null || typeof grants !== "object" || Array.isArray(grants)) {
    throw new ConfigIssue(`shipped[${index}].grants must be an object`);
  }
  const strList = (k: string, required: boolean): string[] => {
    const v = x[k];
    if (v === undefined && !required) return [];
    if (!Array.isArray(v) || !v.every((item) => typeof item === "string")) {
      throw new ConfigIssue(`shipped[${index}].${k} must be a list of strings`);
    }
    return [...(v as string[])];
  };
  const services = strList("services", true);
  const optional = strList("optional", false);
  const fills = strList("fills", false);
  const types = readDeclaredTypes({ types: x.types });
  return {
    name,
    title: reqStr("title"),
    summary: reqStr("summary"),
    version: reqStr("version"),
    category: reqStr("category"),
    icon: reqStr("icon"),
    color: reqStr("color"),
    default: x.default === true,
    for: audienceOf(x.for),
    desk: x.desk !== false,
    cid,
    grants: grants as ShippedEntry["grants"],
    services,
    ...(optional.length > 0 ? { optional } : {}),
    ...(types.length > 0 ? { types } : {}),
    ...(fills.length > 0 ? { fills } : {}),
    ...(x.hasTile === true ? { hasTile: true } : {}),
  };
}

const shippedField: Field<readonly ShippedEntry[]> = (value) => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ConfigIssue("must be a list of shipped app entries");
  return value.map((item, i) => parseShippedEntry(item, i));
};

export class AppsError extends Error {
  override name = "AppsError";
}

export class AppsPermissionError extends AppsError {
  readonly code: "forbidden" | "needs_approval" | "conflict";
  readonly app: AppStatus | undefined;

  constructor(code: "forbidden" | "needs_approval" | "conflict", message: string, app?: AppStatus) {
    super(message);
    this.name = "AppsPermissionError";
    this.code = code;
    this.app = app;
  }
}

export interface MountedWorkerCommands {
  readonly app: AppStatus;
  readonly commands: () => Readonly<Record<string, WorkerCommandDescriptor>>;
  invokeCommand(command: string, args?: unknown): Promise<unknown>;
}

export type ThirdPartyResolution =
  | { readonly kind: "ok"; readonly app: AppStatus }
  | { readonly kind: "disabled"; readonly app: AppStatus }
  | { readonly kind: "needs_approval"; readonly app: AppStatus }
  | { readonly kind: "ambiguous"; readonly matches: readonly AppStatus[] }
  | { readonly kind: "not_found" };

function classify(found: AppStatus): ThirdPartyResolution {
  if (found.enabled === false) return { kind: "disabled", app: found };
  if (found.waiting !== undefined) return { kind: "needs_approval", app: found };
  return { kind: "ok", app: found };
}

const SYSTEM_APP_NAMES: ReadonlySet<string> = new Set([
  "hall",
  "identity",
  "log",
  "notes",
  "passport",
  "push",
  "services",
  "upgrade",
  "vault",
  "workshop",
]);

const PREFIX = "@app/";
const POL = "pol";
const FILES = "@pol/apps/files";
const objectOf = (name: string): string => `@pol-market/${name}`;

interface AppFiles {
  prefetch(name: string): Promise<void>;
  remove(name: string): Promise<void>;
  failed?(name: string): void;
}

function isAppFiles(value: unknown): value is AppFiles {
  return (
    !!value &&
    typeof value === "object" &&
    "prefetch" in value &&
    typeof value.prefetch === "function" &&
    "remove" in value &&
    typeof value.remove === "function" &&
    (!("failed" in value) || typeof value.failed === "function")
  );
}

interface AppModules {
  readonly object: string;
  readonly client?: string;
}

function validIdentity(app: Pick<Installed, "id" | "publisher" | "name">): boolean {
  return SHORT_NAME.test(app.name) && app.id === appId(app.publisher, app.name);
}

function checkPinnedModule(app: Installed, plugin: unknown, client: boolean): void {
  if (
    !plugin ||
    typeof plugin !== "object" ||
    !("name" in plugin) ||
    !("version" in plugin) ||
    plugin.name !== app.name ||
    plugin.version !== app.version
  ) {
    throw new AppsError(`The module does not match ${app.name} ${app.version}`);
  }
  const declared = manifestFromExports(
    client && "inject" in plugin && Array.isArray(plugin.inject)
      ? { ...plugin, inject: plugin.inject.filter((key) => key !== "slots") }
      : plugin,
  );
  if (!grantsCover(app.grants, declared.grants) || servicesBeyond(app.services ?? [], declared.services).length > 0) {
    throw new AppsError(`${app.name} requests more access than its approved listing`);
  }
}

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
const DESK_PLACES = "desk";

interface AppMount {
  readonly current: () => boolean;
  pending?: Promise<void>;
  reported?: boolean;
}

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
    readonly did?: string;
    readonly loaded: boolean;
    readonly me?: string;
    readonly resident: boolean;
    readonly roles: readonly string[];
  };
}

interface NamesMirror {
  didOfHandle?(handle: string): string | undefined;
}

export class AppsService extends Service {
  static readonly about = { title: "App list", summary: "The apps installed on this device", version: VERSION };

  static readonly Config = fields<AppsConfig>({
    key: field.string("pol.apps"),
    shipped: shippedField,
    target: field.string(""),
    lazy: field.boolean(false),
    workerTimeoutMs: field.integer(0, 600_000, 0),
  });

  private readonly key: string;
  private readonly target: string;
  private readonly lazy: boolean;
  private readonly workerTimeoutMs: number;
  private shippedEntries: ShippedCatalog;
  private roster: Roster = { apps: [], removed: [], wanted: [], chosen: {} };
  private readonly scopedApps = new Map<string, Installed>();
  private readonly errors = new Map<string, string>();
  private readonly declaredTypes = new Map<string, readonly TypeDecl[]>();
  private readonly preparedWorkers = new Map<string, PreparedWorkerPlugin>();
  private files: AppFiles | undefined;
  private readonly mounts = new Map<string, AppMount>();
  private readonly opEpoch = new Map<string, symbol>();
  private readonly unmounting = new Map<string, Promise<void>>();
  private readonly rowOwners = new Map<string, AppMount>();
  private readonly pendingHotSwaps = new Map<string, { readonly previous: Installed; readonly wasClient: boolean }>();
  private readonly hotSwapping = new Set<string>();
  private tileTimer: ReturnType<typeof setTimeout> | undefined;
  private bundleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly companionTimers = new Set<ReturnType<typeof setTimeout>>();
  private warmingBundles = false;
  private warmAgain = false;
  private zuPostReady = false;
  private zuPostWaking = false;
  private disposed = false;
  private readonly waiting = new Map<string, { listing: Listing; more: Waiting }>();
  private loader: PolLoader | undefined;
  private passes = 0;
  private unheard = false;
  private holding: ReturnType<typeof setTimeout> | undefined;
  private readonly home: Context;
  private readonly commandBus: DeviceCommandBus;
  private readonly modules = new WeakMap<Installed, AppModules | null>();

  constructor(ctx: Context, config: AppsConfig) {
    super(ctx, "apps");
    this.home = ctx;
    this.key = config.key;
    this.target = config.target.trim();
    this.lazy = config.lazy;
    this.workerTimeoutMs = config.workerTimeoutMs ?? 0;
    this.shippedEntries = shippedCatalogOf(config.shipped);
    this.commandBus = new DeviceCommandBus(ctx, this);
  }

  /** Precompiled built-in app catalogue carried by this build. */
  catalog(): ShippedCatalog {
    return this.shippedEntries;
  }

  /** Updates the built-in catalog at runtime and hot-swaps mounted plugins whose CID changed, deferring foreground busy routes. */
  async syncCatalog(entries: readonly ShippedEntry[], options?: { readonly isBusy?: () => boolean }): Promise<readonly string[]> {
    if (this.disposed) return [];
    const nextCatalog = shippedCatalogOf(entries);
    this.shippedEntries = nextCatalog;
    const byId = new Map(nextCatalog.listings.map((l) => [l.id, l]));
    const retiredIds: string[] = [];
    const toSwap: { readonly updated: Installed; readonly previous: Installed; readonly wasClient: boolean }[] = [];
    let rosterChanged = false;
    const nextApps: Installed[] = [];

    for (const app of this.roster.apps) {
      if (app.publisher !== POL) {
        nextApps.push(app);
        continue;
      }
      if (entries.length > 0 && !nextCatalog.catalogued.has(app.id)) {
        retiredIds.push(app.id);
        rosterChanged = true;
        continue;
      }
      const listing = byId.get(app.id);
      if (!listing) {
        nextApps.push(app);
        continue;
      }
      const types = listing.types ? readDeclaredTypes({ types: listing.types }) : undefined;
      const fills = fillsField(listing.fills);
      const updated: Installed = {
        id: app.id,
        city: app.city,
        publisher: POL,
        name: listing.name,
        title: listing.title,
        version: listing.version,
        listing: listing.cid,
        code: "",
        grants: listing.grants,
        services: [...listing.services],
        byDefault: app.byDefault,
        icon: listing.icon,
        color: listing.color,
        for: listing.for,
        desk: listing.desk,
        ...(types && types.length > 0 ? { types } : {}),
        ...fills,
        ...(listing.hasTile ? { hasTile: true } : {}),
        enabled: app.enabled,
      };
      if (JSON.stringify(updated) !== JSON.stringify(app)) rosterChanged = true;
      nextApps.push(updated);
      this.modules.delete(app);
      if (app.listing !== updated.listing && updated.enabled !== false) {
        const mounted = this.mounts.has(app.id) || Boolean(this.loader?.store[rowId(app.id)]);
        if (mounted) {
          const existingPending = this.pendingHotSwaps.get(app.id);
          const wasClient = existingPending?.wasClient ?? Boolean(this.loader?.store[clientRowId(app.id)]);
          const rollbackTarget = existingPending?.previous ?? app;
          if (this.routeNeeds(updated) && options?.isBusy?.() === true) {
            this.pendingHotSwaps.set(app.id, { previous: rollbackTarget, wasClient });
          } else {
            this.pendingHotSwaps.delete(app.id);
            toSwap.push({ updated, previous: rollbackTarget, wasClient });
          }
        }
      }
    }

    if (rosterChanged) {
      this.roster = { ...this.roster, apps: nextApps };
      this.write();
    }

    for (const id of retiredIds) {
      this.pendingHotSwaps.delete(id);
      this.nextEpoch(id);
      await this.unmount(id);
      this.errors.delete(id);
      this.waiting.delete(id);
    }

    const swapped: string[] = [];
    for (const item of toSwap) {
      if (await this.hotSwapApp(item.updated, item.previous, item.wasClient)) {
        swapped.push(item.updated.name);
      }
    }
    if (!this.disposed) {
      if (!rosterChanged) this.changed();
      this.home.emit("apps/catalog");
    }
    return swapped;
  }

  /** Attempts to apply any hot-swaps previously deferred while their foreground route was busy. */
  async flushHotSwaps(options?: { readonly isBusy?: () => boolean }): Promise<readonly string[]> {
    if (this.disposed || this.pendingHotSwaps.size === 0) return [];
    const swapped: string[] = [];
    for (const [id, pending] of [...this.pendingHotSwaps.entries()]) {
      const current = this.roster.apps.find((a) => a.id === id);
      if (!current || current.enabled === false || (!this.mounts.has(id) && !this.loader?.store[rowId(id)])) {
        this.pendingHotSwaps.delete(id);
        continue;
      }
      if (this.routeNeeds(current) && options?.isBusy?.() === true) continue;
      this.pendingHotSwaps.delete(id);
      if (await this.hotSwapApp(current, pending.previous, pending.wasClient)) {
        swapped.push(current.name);
      }
    }
    return swapped;
  }

  private async hotSwapApp(updated: Installed, previous: Installed, wasClient: boolean): Promise<boolean> {
    if (this.disposed) return false;
    this.modules.delete(previous);
    this.modules.delete(updated);
    this.hotSwapping.add(updated.id);
    try {
      await this.unmount(updated.id);
      if (this.disposed) return false;
      await this.ensureMounted(updated, wasClient);
      if (this.disposed) return false;
      if (!this.errors.has(updated.id)) return true;
      await this.unmount(updated.id);
      this.roster = {
        ...this.roster,
        apps: this.roster.apps.map((a) => (a.id === updated.id ? previous : a)),
      };
      this.errors.delete(updated.id);
      this.modules.delete(previous);
      await this.ensureMounted(previous, wasClient);
      this.write();
      return false;
    } finally {
      this.hotSwapping.delete(updated.id);
    }
  }

  private reconcileShipped(): boolean {
    const { listings, catalogued } = this.shippedEntries;
    if (listings.length === 0) return false;
    const byId = new Map(listings.map((l) => [l.id, l]));
    let changed = false;
    const nextApps: Installed[] = [];
    for (const app of this.roster.apps) {
      if (app.publisher !== POL) {
        nextApps.push(app);
        continue;
      }
      if (!catalogued.has(app.id)) {
        changed = true;
        continue;
      }
      const listing = byId.get(app.id);
      if (!listing) {
        nextApps.push(app);
        continue;
      }
      const types = listing.types ? readDeclaredTypes({ types: listing.types }) : undefined;
      const fills = fillsField(listing.fills);
      const updated: Installed = {
        id: app.id,
        city: app.city,
        publisher: POL,
        name: listing.name,
        title: listing.title,
        version: listing.version,
        listing: listing.cid,
        code: "",
        grants: listing.grants,
        services: [...listing.services],
        byDefault: app.byDefault,
        icon: listing.icon,
        color: listing.color,
        for: listing.for,
        desk: listing.desk,
        ...(types && types.length > 0 ? { types } : {}),
        ...fills,
        ...(listing.hasTile ? { hasTile: true } : {}),
        enabled: app.enabled,
      };
      if (JSON.stringify(updated) !== JSON.stringify(app)) changed = true;
      nextApps.push(updated);
    }
    if (!changed) return false;
    this.roster = { ...this.roster, apps: nextApps };
    return true;
  }

  async *[Service.init](): AsyncGenerator<() => void, void, unknown> {
    const loader = this.ctx.get("loader") as PolLoader | undefined;
    if (!loader) throw new AppsError("the apps service runs in a tree started by a profile");
    this.loader = loader;
    if (loader.has(FILES)) {
      const files = await loader.import(FILES);
      if (!isAppFiles(files)) throw new AppsError("Invalid application file provider");
      this.files = files;
    }
    this.roster = this.read();
    if (this.reconcileShipped()) this.write();
    yield loader.provideModules(PREFIX, async (id) => this.component(id));
    yield this.ctx.provide("commandBus", this.commandBus);
    yield async () => {
      this.disposed = true;
      this.commandBus.dispose();
      const mounted = [...new Set([...this.mounts.keys(), ...this.unmounting.keys()])];
      this.mounts.clear();
      this.scopedApps.clear();
      this.rowOwners.clear();
      this.pendingHotSwaps.clear();
      this.hotSwapping.clear();
      this.warmAgain = false;
      if (this.holding !== undefined) clearTimeout(this.holding);
      this.holding = undefined;
      if (this.tileTimer !== undefined) clearTimeout(this.tileTimer);
      this.tileTimer = undefined;
      if (this.bundleTimer !== undefined) clearTimeout(this.bundleTimer);
      this.bundleTimer = undefined;
      for (const timer of this.companionTimers) clearTimeout(timer);
      this.companionTimers.clear();
      await Promise.all(mounted.map((id) => this.clearEntries(id)));
    };
    let boardVisible = this.canExpose("board");
    this.ctx.on("city/changed", () => {
      const visible = this.canExpose("board");
      if (boardVisible === visible) return;
      boardVisible = visible;
      if (!visible) void this.unmount(appId(POL, "board"));
      else if (!this.lazy) void this.syncRoute();
      this.changed();
    });
    if (this.target !== "" || this.lazy) {
      if (this.target !== "") {
        this.ctx.inject(["apps"], () => {
          void this.activateTarget(this.target).catch(() => undefined);
        });
      }
      return;
    }
    this.ctx.on("city/changed", () => {
      this.maybeMountZuPostBridge();
      this.scheduleBundleWarm();
    });
    this.ctx.inject(["layout"], (sub) => {
      sub.effect(() => {
        const layout = sub.get("layout") as LayoutMirror | undefined;
        let detail = this.detailRoute();
        const off = layout?.panelInfo.subscribe(() => {
          const wasDetail = detail;
          detail = this.detailRoute();
          if (wasDetail && !detail && Object.entries(this.roster.chosen).some(([id, choice]) => choice.on && !this.findApp(id))) {
            this.home.emit("apps/carried");
          }
          void this.syncRoute();
          if (this.pendingHotSwaps.size > 0) void this.flushHotSwaps();
          this.scheduleTileWarm();
          this.scheduleBundleWarm();
        });
        void this.syncRoute();
        this.scheduleTileWarm();
        this.scheduleBundleWarm();
        return () => off?.();
      }, "apps.route");
      sub.on("keys/loaded", () => {
        this.maybeMountZuPostBridge();
        this.scheduleTileWarm();
        this.scheduleBundleWarm();
      });
      sub.on("link/state", (state) => {
        if (state === "up") {
          void this.syncRoute();
          this.maybeMountZuPostBridge();
          this.scheduleBundleWarm();
        }
      });
    });
    this.ctx.inject(["apps", "layout"], (sub) => {
      sub.effect(() => this.watchZuPostBridge(), "apps.zupost");
    });
    this.scheduleBundleWarm();
    const page = this.hasPageLayout();
    const starting = this.roster.apps.filter((app) => app.enabled !== false && this.visible(app) && (!page || this.routeNeeds(app, true)));
    if (starting.length === 0) return;
    if (!page) {
      this.ctx.inject(["apps"], () => {
        for (const app of starting) void this.ensureMounted(app, true);
      });
      return;
    }
    const entries = starting.map((app) => ({ app, mount: this.mountFor(app.id) }));
    await Promise.all(entries.map(({ app, mount }) => this.add(app, true, mount)));
    this.ctx.inject(["apps"], () => {
      void Promise.all(
        entries.map(async ({ app, mount }) => {
          await this.awaitAppEntries(app, true);
          if (!mount.current()) return;
          await this.collect(app, true, mount);
          if (mount.current()) this.home.emit("apps/model", app.id);
        }),
      ).then(() => {
        if (!this.disposed && starting.some((app) => this.errors.has(app.id))) this.changed();
      });
    });
  }

  private canExpose(nameOrId: string): boolean {
    return !isCityBoard(nameOrId) || boardAccess((this.ctx.get("city", false) as CityMirror | undefined)?.now());
  }

  private visible(app: Installed): boolean {
    return app.publisher !== POL || !isCityBoard(app.name) || (this.canExpose(app.name) && (!app.city || app.city === this.scopeCity()));
  }

  list(): AppStatus[] {
    return this.roster.apps.filter((app) => this.visible(app)).map((app) => this.statusOf(app));
  }

  private modulesOf(app: Installed): AppModules | undefined {
    const cached = this.modules.get(app);
    if (cached !== undefined) return cached ?? undefined;
    const loader = this.loader;
    if (!loader || !validIdentity(app)) return undefined;
    const pinned = `@pol-market/${app.id}/${app.listing}`;
    const bundled = objectOf(app.name);
    let modules: AppModules | undefined;
    const object = loader.has(pinned)
      ? pinned
      : app.id === appId(POL, app.name) && (!loader.hasModuleTable || loader.has(bundled))
        ? bundled
        : undefined;
    if (object) {
      const client = `${object}/client`;
      modules = { object, ...(loader.has(client) ? { client } : {}) };
    }
    this.modules.set(app, modules ?? null);
    return modules;
  }

  hasModuleFor(id: string): boolean {
    const app = this.findApp(id);
    return !!app && this.modulesOf(app) !== undefined;
  }

  modelOf(id: string): unknown {
    const app = this.findApp(id);
    if (!app?.enabled || !this.visible(app) || !this.mounts.has(id)) return undefined;
    const fiber = this.loader?.store[rowId(id)]?.innerFiber;
    return fiber?.isReady ? fiber.ctx.get(`model.${app.name}`, false) : undefined;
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

  private scopeCity(city?: string): string {
    const explicit = city?.trim() ?? "";
    if (explicit !== "") return explicit;
    return ((this.ctx.get("city", false) as CityMirror | undefined)?.now().did ?? "").trim();
  }

  installedThirdPartyApps(city?: string): readonly AppStatus[] {
    const active = this.scopeCity(city);
    return this.list().filter((app) => app.publisher !== POL && (active === "" || app.city === active));
  }

  isReservedAppName(name: string): boolean {
    return (
      RESERVED_NAMES.has(name) ||
      SYSTEM_APP_NAMES.has(name) ||
      this.loader?.store[`app-${name}`]?.options.name === `@pol/app-${name}` ||
      this.ctx.get(`model.${name}`, false) !== undefined ||
      this.shippedEntries.listings.some((l) => l.name === name) ||
      Boolean(this.loader?.has(objectOf(name))) ||
      this.roster.apps.some((a) => a.publisher === POL && a.name === name)
    );
  }

  resolveCommandApp(idOrName: string): ThirdPartyResolution {
    if (!this.canExpose(idOrName)) return { kind: "not_found" };
    const bundled = this.roster.apps.find((app) => app.publisher === POL && (app.id === idOrName || app.name === idOrName));
    return bundled ? classify(this.statusOf(bundled)) : this.resolveThirdPartyApp(idOrName);
  }

  resolveThirdPartyApp(idOrName: string, handleResolver?: (handle: string) => string | undefined, city?: string): ThirdPartyResolution {
    const q = idOrName.trim();
    if (q === "") return { kind: "not_found" };
    const thirdParty = this.installedThirdPartyApps(city);
    const byId = thirdParty.find((a) => a.id === q);
    if (byId) return classify(byId);
    if (q.startsWith("@") && q.includes("/")) {
      const slash = q.indexOf("/");
      const handle = q.slice(1, slash).trim().toLowerCase();
      const short = q.slice(slash + 1).trim();
      if (handle === "" || short === "") return { kind: "not_found" };
      const did = handleResolver?.(handle) ?? (this.ctx.get("names", false) as NamesMirror | undefined)?.didOfHandle?.(handle);
      if (!did) return { kind: "not_found" };
      const found = thirdParty.find((a) => a.publisher === did && a.name === short);
      return found ? classify(found) : { kind: "not_found" };
    }
    if (q.includes("/")) {
      const slash = q.indexOf("/");
      const pub = q.slice(0, slash).trim();
      const short = q.slice(slash + 1).trim();
      if (pub === "" || pub === POL || short === "") return { kind: "not_found" };
      const targetId = appId(pub, short);
      const found = thirdParty.find((a) => a.id === targetId || (a.publisher === pub && a.name === short));
      return found ? classify(found) : { kind: "not_found" };
    }
    if (!SHORT_NAME.test(q) || this.isReservedAppName(q)) return { kind: "not_found" };
    const enabledMatches = thirdParty.filter((a) => a.name === q && a.enabled !== false);
    if (enabledMatches.length > 1) return { kind: "ambiguous", matches: enabledMatches };
    if (enabledMatches.length === 1) return classify(enabledMatches[0] as AppStatus);
    const disabledMatches = thirdParty.filter((a) => a.name === q && a.enabled === false);
    if (disabledMatches.length === 1) return { kind: "disabled", app: disabledMatches[0] as AppStatus };
    if (disabledMatches.length > 1) return { kind: "ambiguous", matches: disabledMatches };
    return { kind: "not_found" };
  }

  workerCommandsOf(idOrName: string, handleResolver?: (handle: string) => string | undefined): MountedWorkerCommands | undefined {
    const resolved = this.resolveThirdPartyApp(idOrName, handleResolver);
    if (resolved.kind === "not_found") return undefined;
    if (resolved.kind === "disabled") {
      throw new AppsPermissionError("forbidden", `App "${resolved.app.name}" is disabled.`, resolved.app);
    }
    if (resolved.kind === "needs_approval") {
      throw new AppsPermissionError(
        "needs_approval",
        `App "${resolved.app.name}" has unapproved permission changes waiting (${resolved.app.waiting?.version ?? "update"}).`,
        resolved.app,
      );
    }
    if (resolved.kind === "ambiguous") {
      throw new AppsPermissionError(
        "conflict",
        `Multiple third-party apps share the name "${idOrName.trim()}". Use <publisher>/<name> or app ID.`,
      );
    }
    const prepared = this.preparedWorkers.get(resolved.app.id);
    if (!prepared) return undefined;
    return {
      app: resolved.app,
      commands: () => prepared.commands(),
      invokeCommand: (command: string, args: unknown = {}) => prepared.invokeCommand(command, args),
    };
  }

  holdUpdate(listing: Listing): Waiting | undefined {
    if (!validIdentity(listing)) throw new AppsError("Invalid app identity");
    if (listing.publisher === POL) return undefined;
    const app = this.roster.apps.find((a) => a.id === listing.id);
    if (!app) return undefined;
    if (app.listing === listing.cid) {
      if (this.waiting.delete(app.id)) this.changed();
      return undefined;
    }
    if (app.byDefault) return undefined;
    const grants = grantsBeyond(app.grants, listing.grants);
    const services = servicesBeyond(app.services ?? [], listing.services);
    if (Object.keys(grants).length === 0 && services.length === 0) return undefined;
    const more: Waiting = { version: listing.version, listing: listing.cid, grants, services };
    if (this.waiting.get(app.id)?.listing.cid !== listing.cid) {
      this.waiting.set(app.id, { listing, more });
      this.changed();
    }
    return more;
  }

  async unmountWorker(id: string): Promise<void> {
    await this.unmount(id);
  }

  hydrateRoster(text: string): void {
    this.roster = this.parseRosterText(text);
    this.waiting.clear();
    try {
      const raw = JSON.parse(text) as { waiting?: unknown };
      if (raw.waiting !== null && typeof raw.waiting === "object" && !Array.isArray(raw.waiting)) {
        for (const [id, entry] of Object.entries(raw.waiting as Record<string, unknown>)) {
          if (entry !== null && typeof entry === "object" && "listing" in entry && "more" in entry) {
            const typed = entry as { listing: Listing; more: Waiting };
            if (typed.listing && typed.more && typeof typed.more.version === "string") {
              this.waiting.set(id, typed);
            }
          }
        }
      }
    } catch {}
    for (const app of this.roster.apps) {
      this.scopedApps.delete(app.id);
      if (app.enabled === false && this.mounts.has(app.id)) void this.unmount(app.id);
    }
    if (this.reconcileShipped()) this.write();
    else this.changed();
    this.maybeMountZuPostBridge();
  }

  serializeRoster(): string {
    if (this.waiting.size === 0) return JSON.stringify(this.roster);
    return JSON.stringify({
      ...this.roster,
      waiting: Object.fromEntries(this.waiting),
    });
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

  private filesFor(app: Installed): AppFiles | undefined {
    if (!this.files || /^health(?:-|$)/.test(app.name)) return;
    return this.modulesOf(app)?.object === objectOf(app.name) ? this.files : undefined;
  }

  private blobFileReader(): { read(cid: string): Promise<Uint8Array | undefined> } | undefined {
    const svc = this.ctx.get("files", false) as { read?: unknown } | undefined;
    return svc && typeof svc.read === "function" ? (svc as { read(cid: string): Promise<Uint8Array | undefined> }) : undefined;
  }

  private hasBlobBundle(app: Installed): boolean {
    return Boolean((app.bundleCid || (app.chunkCids && Object.keys(app.chunkCids).length > 0)) && this.blobFileReader());
  }

  private async resolveAppBundle(app: Installed): Promise<{ readonly code: string; readonly chunks?: Readonly<Record<string, string>> }> {
    const reader = this.blobFileReader();
    const dec = new TextDecoder();
    let code = app.code;
    if (code === "" && app.bundleCid) {
      const bytes = await reader?.read(app.bundleCid);
      if (!bytes) throw new AppsError("App files are unavailable on this device.");
      code = dec.decode(bytes);
    }
    if (code === "") throw new AppsError(`pol does not carry ${app.name}`);
    const chunkEntries = app.chunkCids ? Object.entries(app.chunkCids) : [];
    if (chunkEntries.length === 0) return { code };
    const decoded = await Promise.all(
      chunkEntries.map(async ([path, cid]) => {
        const bytes = await reader?.read(cid);
        if (!bytes) throw new AppsError("App files are unavailable on this device.");
        return [path, dec.decode(bytes)] as const;
      }),
    );
    return { code, chunks: Object.fromEntries(decoded) };
  }

  private async prefetchBlobBundle(app: Installed): Promise<boolean> {
    const reader = this.hasBlobBundle(app) ? this.blobFileReader() : undefined;
    if (!reader) return false;
    const cids = [...(app.bundleCid ? [app.bundleCid] : []), ...Object.values(app.chunkCids ?? {})];
    const results = await Promise.all(cids.map((cid) => reader.read(cid)));
    return results.every((bytes) => bytes !== undefined);
  }

  async download(id: string): Promise<void> {
    const app = this.roster.apps.find((entry) => entry.id === id && this.visible(entry));
    const files = app && this.filesFor(app);
    if (app && files) {
      await files.prefetch(app.name);
      return;
    }
    if (!app || !this.hasBlobBundle(app) || !(await this.prefetchBlobBundle(app))) {
      throw new AppsError("App files are unavailable on this device.");
    }
  }

  warm(id: string): void {
    const app = this.roster.apps.find((a) => a.id === id && a.enabled !== false);
    if (app && this.visible(app))
      void this.filesFor(app)
        ?.prefetch(app.name)
        .catch(() => undefined);
  }

  warmByName(name: string): void {
    const app = this.roster.apps.find((a) => a.name === name && a.enabled !== false);
    if (app) this.warm(app.id);
  }

  /** Ensures an installed enabled app (and any enabled slot companions) is mounted in the loader. */
  async activate(id: string): Promise<void> {
    const app = this.roster.apps.find((a) => a.id === id && a.enabled !== false);
    if (!app) return;
    await this.ensureMounted(app, true);
    const detail = app.name === "events" && this.detailRoute();
    const companions = this.roster.apps.filter(
      (a) => a.enabled !== false && a.id !== app.id && a.fills?.includes(app.name) && (!detail || a.name === "archive"),
    );
    this.scheduleCompanions(companions);
  }

  /** Ensures an installed enabled app (and any enabled slot companions) is mounted in the loader by short name. */
  async activateByName(name: string): Promise<void> {
    const app = this.roster.apps.find((a) => a.name === name && a.enabled !== false);
    if (app) await this.activate(app.id);
  }

  /**
   * Activates a single target app (plus its `domain.*` dependencies) without loading unrelated apps.
   * Resolves from installed roster first, then shipped catalog or bundled `@pol-market/<name>` modules.
   */
  async activateTarget(nameOrId: string, options: ActivateTargetOptions = {}): Promise<AppStatus | undefined> {
    return this.activateTargetInternal(nameOrId.trim(), options, new Set());
  }

  private statusOf(app: Installed): AppStatus {
    return {
      ...app,
      ...(this.filesFor(app) || this.hasBlobBundle(app) ? { downloadable: true } : {}),
      uiKey: this.modulesOf(app)?.object === objectOf(app.name) ? app.name : app.id,
      error: this.errors.get(app.id),
      waiting: this.waiting.get(app.id)?.more,
      client: this.modulesOf(app)?.client !== undefined,
    };
  }

  private findApp(id: string): Installed | undefined {
    return this.roster.apps.find((a) => a.id === id) ?? this.scopedApps.get(id);
  }

  private async resolveTargetApp(
    nameOrId: string,
    city: string,
    handleResolver?: (handle: string) => string | undefined,
  ): Promise<Installed | undefined> {
    if (nameOrId === "") return undefined;
    const installedFirstParty = this.roster.apps.find((a) => a.publisher === POL && (a.id === nameOrId || a.name === nameOrId));
    if (installedFirstParty) return installedFirstParty.enabled === false ? undefined : installedFirstParty;
    const id = SHORT_NAME.test(nameOrId) ? appId(POL, nameOrId) : nameOrId;
    if (this.roster.chosen[id]?.on === false || this.roster.chosen[nameOrId]?.on === false) return;
    const existingScoped =
      this.scopedApps.get(nameOrId) ?? [...this.scopedApps.values()].find((a) => a.name === nameOrId && a.enabled !== false);
    if (existingScoped) return existingScoped;
    const listed = this.shippedEntries.listings.find((l) => l.name === nameOrId || l.id === nameOrId);
    if (listed) {
      const types = listed.types ? readDeclaredTypes({ types: listed.types }) : undefined;
      const fills = fillsField(listed.fills);
      const app: Installed = {
        id: listed.id,
        city,
        publisher: POL,
        name: listed.name,
        title: listed.title,
        version: listed.version,
        listing: listed.cid,
        code: "",
        grants: listed.grants,
        services: [...listed.services],
        byDefault: false,
        icon: listed.icon,
        color: listed.color,
        for: listed.for,
        desk: listed.desk,
        ...(types && types.length > 0 ? { types } : {}),
        ...fills,
        ...(listed.hasTile ? { hasTile: true } : {}),
        enabled: true,
      };
      this.scopedApps.set(app.id, app);
      return app;
    }
    if (SHORT_NAME.test(nameOrId) && this.loader?.has(objectOf(nameOrId))) {
      const modName = objectOf(nameOrId);
      const raw = await this.loader.import(modName);
      const exports = raw !== null && typeof raw === "object" && "default" in raw ? (raw as { default: unknown }).default : raw;
      const manifest = manifestFromExports(exports);
      const types = readDeclaredTypes(exports);
      const app: Installed = {
        id,
        city,
        publisher: POL,
        name: nameOrId,
        title: nameOrId,
        version: "0.0.0",
        listing: "",
        code: "",
        grants: manifest.grants,
        services: manifest.services,
        byDefault: false,
        icon: "a-sheet",
        color: "blue",
        ...(types.length > 0 ? { types } : {}),
        enabled: true,
      };
      this.scopedApps.set(app.id, app);
      return app;
    }
    const thirdParty = this.resolveThirdPartyApp(nameOrId, handleResolver, city);
    if (thirdParty.kind === "ok") {
      return this.roster.apps.find((a) => a.id === thirdParty.app.id);
    }
    return undefined;
  }

  private async domainDepsOf(app: Installed, includeOptional: boolean): Promise<readonly string[]> {
    const modName = this.modulesOf(app)?.object;
    if (!modName) {
      if (app.code === "" && !app.bundleCid) return [];
      try {
        const bundle = await this.resolveAppBundle(app);
        const mentionsDomain = bundle.code.includes("domain.") || Object.values(bundle.chunks ?? {}).some((src) => src.includes("domain."));
        if (!mentionsDomain) return [];
        const inspected = await inspectBundleInWorker(bundle.code, {
          ...(this.workerTimeoutMs > 0 ? { timeoutMs: this.workerTimeoutMs } : {}),
          ...(bundle.chunks ? { chunks: bundle.chunks } : {}),
        });
        return extractDomainDeps(inspected.inject, includeOptional).filter((dep) => dep !== app.name);
      } catch {
        return [];
      }
    }
    if (!this.loader) return [];
    if (this.loader.hasModuleTable && !this.loader.has(modName)) return [];
    try {
      const raw = await this.loader.import(modName);
      const exports = raw !== null && typeof raw === "object" && "default" in raw ? (raw as { default: unknown }).default : raw;
      const inject = (exports as { readonly inject?: unknown } | null)?.inject;
      return extractDomainDeps(inject, includeOptional).filter((dep) => dep !== app.name);
    } catch {
      return [];
    }
  }

  private async activateTargetInternal(
    nameOrId: string,
    options: ActivateTargetOptions,
    visited: Set<string>,
  ): Promise<AppStatus | undefined> {
    if (!this.canExpose(nameOrId)) return undefined;
    const app = await this.resolveTargetApp(nameOrId, options.city ?? "", options.handleResolver);
    if (!app || !this.visible(app) || (isCityBoard(app.id) && options.city && this.scopeCity() !== options.city)) return undefined;
    if (visited.has(app.id)) return this.statusOf(app);
    visited.add(app.id);
    const deps = await this.domainDepsOf(app, options.includeOptionalDomains === true);
    for (const dep of deps) {
      if (this.ctx.get(`domain.${dep}`, false) !== undefined) continue;
      await this.activateTargetInternal(dep, options, visited);
    }
    await this.ensureMounted(app, options.withClient ?? false);
    return this.statusOf(app);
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

  private nextEpoch(id: string): symbol {
    const next = Symbol();
    this.opEpoch.set(id, next);
    return next;
  }

  private isEpoch(id: string, epoch: symbol): boolean {
    return !this.disposed && this.opEpoch.get(id) === epoch;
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
    if (!validIdentity(listing)) throw new AppsError("Invalid app identity");
    if (this.disposed) return;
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
      ...(listing.bundleCid ? { bundleCid: listing.bundleCid } : {}),
      ...(listing.chunkCids && Object.keys(listing.chunkCids).length > 0 ? { chunkCids: { ...listing.chunkCids } } : {}),
      grants,
      services: [...services],
      byDefault,
      icon: listing.icon,
      color: listing.color,
      for: listing.for,
      desk: listing.desk,
      ...(types && types.length > 0 ? { types } : {}),
      ...fillsField(listing.fills),
      ...(listing.hasTile ? { hasTile: true } : {}),
      enabled,
    };
    const files = this.filesFor(app);
    if (files) {
      const shipped = this.shippedEntries.listings.find((item) => item.id === app.id);
      if (shipped && shipped.cid !== listing.cid) throw new AppsError("App does not match the current release");
      if (!chosen && this.roster.chosen[app.id]?.on && this.detailRoute() && !this.routeNeeds(app) && !this.findApp(app.id)) return;
    }
    const epoch = this.nextEpoch(app.id);
    if (files && (chosen || (!this.detailRoute() && (!byDefault || this.roster.chosen[app.id]?.on)))) {
      await files.prefetch(app.name);
      if (!this.isEpoch(app.id, epoch)) {
        if (!this.disposed && !this.opEpoch.has(app.id)) await files.remove(app.name);
        return;
      }
    }
    const previous = this.roster.apps.find((a) => a.id === app.id);
    if (this.hasBlobBundle(app) && (enabled || chosen)) {
      const ok = await this.prefetchBlobBundle(app);
      if (!this.isEpoch(app.id, epoch)) return;
      if (!ok) {
        if (previous && !chosen) return;
        throw new AppsError("App files are unavailable on this device.");
      }
    }
    const wasRow = Boolean(this.loader?.store[rowId(app.id)] || this.mounts.has(app.id) || this.unmounting.has(app.id));
    const wasClient = Boolean(this.loader?.store[clientRowId(app.id)]);
    const teardown = wasRow || wasClient ? this.unmount(app.id) : undefined;
    this.scopedApps.delete(app.id);
    if (previous) this.roster.apps = this.roster.apps.map((a) => (a.id === app.id ? app : a));
    else this.roster.apps = this.arranged([...this.roster.apps, app]);
    if (teardown) await teardown;
    if (!this.isEpoch(app.id, epoch)) return;
    if (enabled) {
      const full = !this.hasPageLayout() || wasClient || this.routeNeeds(app);
      if (full || wasRow) await this.ensureMounted(app, full);
      else this.scheduleTileWarm();
      if (!this.isEpoch(app.id, epoch)) return;
      const failure = this.errors.get(app.id);
      if (previous && failure) {
        await this.unmount(app.id);
        if (!this.isEpoch(app.id, epoch)) return;
        this.roster.apps = this.roster.apps.map((a) => (a.id === app.id ? previous : a));
        this.errors.delete(app.id);
        if (previous.enabled && wasRow) await this.ensureMounted(previous, wasClient);
        this.changed();
        throw new AppsError(failure);
      }
    }
    this.waiting.delete(app.id);
    this.roster.removed = this.roster.removed.filter((id) => id !== app.id);
    if (chosen) this.mark(app.id);
    this.write();
    if (chosen) this.home.emit("apps/chosen");
  }

  /**
   * Turns an installed app on or off; off keeps it installed and stops it. `chosen` is false when it is not the
   * person who turns it off but the city taking the app down: each device works that out, and it is no choice.
   */
  async setEnabled(id: string, enabled: boolean, chosen = true): Promise<void> {
    const app = this.roster.apps.find((a) => a.id === id);
    if (this.disposed || !app || app.enabled === enabled) return;
    const epoch = this.nextEpoch(id);
    const next = { ...app, enabled };
    this.roster.apps = this.roster.apps.map((a) => (a.id === id ? next : a));
    if (chosen) this.mark(id);
    this.write();
    if (chosen) this.home.emit("apps/chosen");
    if (enabled) {
      const pending = this.unmounting.get(id);
      if (pending) await pending;
      if (!this.isEpoch(id, epoch)) return;
      await this.mount(next);
      if (this.isEpoch(id, epoch)) {
        this.maybeMountZuPostBridge();
        this.scheduleBundleWarm();
      }
    } else await this.unmount(id);
  }

  async uninstall(id: string): Promise<void> {
    const cleanup = this.drop(id);
    if (!cleanup) return;
    this.mark(id);
    this.write();
    this.home.emit("apps/chosen");
    await cleanup;
  }

  private drop(id: string): Promise<void> | undefined {
    const app = this.installed(id);
    this.opEpoch.delete(id);
    if (!app) return;
    const cleanup = this.unmount(id).then(() => {
      if (!this.opEpoch.has(id)) return this.filesFor(app)?.remove(app.name);
    });
    this.roster.apps = this.roster.apps.filter((a) => a.id !== id);
    if (app.byDefault && !this.roster.removed.includes(id)) this.roster.removed.push(id);
    this.errors.delete(id);
    this.waiting.delete(id);
    return cleanup;
  }

  /** What the person chose, by app: what follows them to their other devices (roster.ts). */
  choices(): Readonly<Record<string, Choice>> {
    return this.roster.chosen;
  }

  private mark(id: string, on?: boolean): void {
    const app = this.roster.apps.find((a) => a.id === id);
    const at = Math.max(clockNow(this.home.get("clock")), (this.roster.chosen[id]?.at ?? 0) + 1);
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
    this.roster.arranged = { at: Math.max(at, (was?.at ?? 0) + 1), order, ...homeIn(was) };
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
    const at = Math.max(clockNow(this.home.get("clock")), (this.roster.arranged?.at ?? 0) + 1);
    this.roster.arranged = {
      at,
      order: keepOrder(
        apps.map((a) => a.id),
        this.roster.arranged?.order ?? [],
        (id) => this.roster.chosen[id]?.on === false,
      ),
      ...homeIn(this.roster.arranged),
    };
    this.write();
    this.home.emit("apps/chosen");
  }

  /**
   * The person arranged the home's pages and the widgets on them, on this device: it stands in place of the home's
   * own, and goes to their other devices with the order of their tiles.
   */
  arrangeHome(home: HomeLayout): void {
    const was = this.roster.arranged;
    this.roster.arranged = {
      at: Math.max(clockNow(this.home.get("clock")), (was?.at ?? 0) + 1),
      order: [...(was?.order ?? this.roster.apps.map((a) => a.id))],
      home: {
        pages: home.pages.map((page) => ({
          id: page.id,
          widgets: [...page.widgets],
          ...(page.sizes ? { sizes: { ...page.sizes } } : {}),
          ...(page.choices ? { choices: { ...page.choices } } : {}),
          ...(page.hidden ? { hidden: true as const } : {}),
        })),
      },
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
    const cleanups: Promise<void>[] = [];
    for (const [id, choice] of Object.entries(theirs)) {
      const mine = this.roster.chosen[id];
      if (mine && !later(choice, mine)) continue;
      this.roster.chosen = { ...this.roster.chosen, [id]: choice };
      changed = true;
      if (!choice.on) {
        const cleanup = this.drop(id) ?? (this.scopedApps.delete(id) ? this.unmount(id) : undefined);
        if (cleanup) cleanups.push(cleanup);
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
      const epoch = this.nextEpoch(id);
      this.roster.apps = this.roster.apps.map((a) => (a.id === id ? next : a));
      await this.unmount(id);
      if (this.isEpoch(id, epoch) && next.enabled) await this.mount(next);
    }
    if (cleanups.length > 0) await Promise.all(cleanups);
    if (!changed) return;
    this.write();
    this.maybeMountZuPostBridge();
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
      if (app.title !== listing.title || app.version !== listing.version || app.icon !== listing.icon || app.color !== listing.color) {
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
                ...(types && types.length > 0 ? { types } : {}),
                ...fillsField(listing.fills),
                ...(listing.hasTile ? { hasTile: true } : {}),
              }
            : a,
        );
        this.write();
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
      this.nextEpoch(id);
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
      const aNeed = this.routeNeeds(a) ? 0 : 1;
      const bNeed = this.routeNeeds(b) ? 0 : 1;
      return aNeed - bNeed;
    });
    for (const listing of ordered) {
      const wanted = this.roster.wanted.includes(listing.id);
      const choice = this.roster.chosen[listing.id];
      const existing = this.roster.apps.find((app) => app.id === listing.id);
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
    this.maybeMountZuPostBridge();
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
    const cleanups: Promise<void>[] = [];
    for (const id of removed) {
      if (kept.includes(id)) continue;
      const here = this.installed(id);
      if (here?.byDefault) {
        const cleanup = this.drop(id);
        if (cleanup) cleanups.push(cleanup);
      } else if (!here && !this.roster.removed.includes(id)) this.roster.removed.push(id);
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
    if (cleanups.length > 0) await Promise.all(cleanups);
  }

  private hasPageLayout(): boolean {
    if (this.ctx.get("layout", false)) return true;
    return Object.values(this.loader?.store ?? {}).some((entry) => entry.options.name === "@pol/ui-layout/client");
  }

  private hasZuPostExtension(): boolean {
    if (this.zuPostReady) return true;
    if (typeof document === "undefined") return false;
    return Boolean(document.documentElement?.dataset?.zupostExtension);
  }

  private watchZuPostBridge(): () => void {
    this.maybeMountZuPostBridge();
    const hasWin = typeof window !== "undefined" && typeof window.addEventListener === "function";
    const root = typeof document !== "undefined" ? document.documentElement : undefined;
    if (!hasWin && !root) return () => {};
    const onReady = (): void => {
      this.zuPostReady = true;
      this.maybeMountZuPostBridge();
    };
    const onMutate = (): void => {
      this.maybeMountZuPostBridge();
    };
    if (hasWin) window.addEventListener("zupost:ready", onReady);
    let observer: MutationObserver | undefined;
    if (typeof MutationObserver !== "undefined" && root) {
      try {
        const obs = new MutationObserver(onMutate);
        obs.observe(root, { attributes: true, attributeFilter: ["data-zupost-extension"] });
        observer = obs;
      } catch {}
    }
    return () => {
      if (hasWin) window.removeEventListener("zupost:ready", onReady);
      observer?.disconnect();
    };
  }

  private maybeMountZuPostBridge(): void {
    if (this.disposed || !this.hasPageLayout() || !this.hasZuPostExtension()) return;
    const installed = this.roster.apps.find((a) => a.publisher === POL && a.name === "post");
    if (installed) {
      if (installed.enabled !== false) {
        void this.ensureMounted(installed, true).catch(() => undefined);
      }
      return;
    }
    const postId = appId(POL, "post");
    if (this.roster.chosen[postId]?.on === false || this.roster.removed.includes(postId)) return;
    if (this.zuPostWaking) return;
    this.zuPostWaking = true;
    void this.activateTarget("post", { withClient: true, city: this.scopeCity() })
      .catch(() => undefined)
      .finally(() => {
        this.zuPostWaking = false;
      });
  }

  private routeSnapshot(): LayoutSnapshot | undefined {
    const layout = this.ctx.get("layout", false) as LayoutMirror | undefined;
    if (layout) return layout.panelInfo.getSnapshot();
    if (!this.hasPageLayout()) return undefined;
    const raw = globalThis.location?.pathname;
    if (typeof raw !== "string" || raw === "") return undefined;
    const named = cityInPath(raw);
    return { activePanelId: null, app: null, path: named ? named.rest : raw };
  }

  private detailRoute(info = this.routeSnapshot()): boolean {
    if (!info) return false;
    const path = info.path.split(/[?#]/)[0] ?? "";
    return /^\/events\/(?!new\/?$)[^/]+(?:\/upload)?\/?$/.test(path);
  }

  private routeNeeds(app: Pick<Installed, "id" | "name" | "fills">, primary = false): boolean {
    const info = this.routeSnapshot();
    if (!info) return false;
    if (info.app === app.id) return true;
    const owner = (info.activePanelId ?? "").split(".")[0] ?? "";
    if (owner !== "" && app.name === owner) return true;
    const first = info.path.replace(/^\/+/, "").split(/[/?#]/)[0] ?? "";
    if (first === app.name || (first === "app" && info.path.startsWith(`/app/${app.id}`))) return true;
    if (first.startsWith("@") && app.fills?.includes("garden")) return true;
    if (primary) return false;
    if (this.detailRoute(info)) return app.name === "archive" && app.fills?.includes("events") === true;
    return owner !== "" && app.fills?.includes(owner) === true;
  }

  private async syncRoute(): Promise<void> {
    const needed = this.roster.apps.filter((app) => app.enabled !== false && this.routeNeeds(app));
    if (needed.length === 0) return;
    const primary = needed.filter((app) => this.routeNeeds(app, true));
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
    if (!this.roster.apps.some((app) => this.deskNeeds(app) !== undefined)) return;
    this.tileTimer = setTimeout(() => {
      this.tileTimer = undefined;
      const nowKeys = this.ctx.get("keys", false) as KeysMirror | undefined;
      const nowLayout = this.ctx.get("layout", false) as LayoutMirror | undefined;
      if (!nowKeys?.did() || nowLayout?.panelInfo.getSnapshot().activePanelId !== "shell.home") return;
      for (const app of this.roster.apps) {
        const needs = this.deskNeeds(app);
        if (needs !== undefined) void this.ensureMounted(app, needs === "client");
      }
    }, TILE_WARM_MS);
  }

  private deskNeeds(app: Installed): "model" | "client" | undefined {
    if (app.enabled === false) return undefined;
    const draws = (app.fills?.includes(DESK_PLACES) ?? false) && this.modulesOf(app)?.client !== undefined;
    if (draws && !this.loader?.store[clientRowId(app.id)]) return "client";
    if ((draws || app.hasTile === true) && !this.loader?.store[rowId(app.id)]) return "model";
    return undefined;
  }

  private standingHere(): Standing | undefined {
    const view = (this.ctx.get("city", false) as CityMirror | undefined)?.now();
    if (!view?.loaded || !view.me) return undefined;
    return { resident: view.resident, roles: new Set(view.roles) };
  }

  private atDesk(): boolean {
    const info = this.routeSnapshot();
    return (
      info?.activePanelId === "shell.home" && info.path === "/" && (this.ctx.get("link", false) as LinkMirror | undefined)?.state !== "down"
    );
  }

  private scheduleBundleWarm(): void {
    if (this.disposed || !this.files || !this.atDesk() || this.bundleTimer !== undefined) return;
    if (this.warmingBundles) {
      this.warmAgain = true;
      return;
    }
    this.bundleTimer = setTimeout(() => {
      this.bundleTimer = undefined;
      void this.runBundleWarm();
    }, BUNDLE_WARM_MS);
  }

  private async runBundleWarm(): Promise<void> {
    this.warmingBundles = true;
    try {
      for (const app of this.roster.apps) {
        if (this.disposed || !this.atDesk()) return;
        if (!app.enabled || !this.visible(app) || this.findApp(app.id) !== app) continue;
        if (app.byDefault && !forPerson(app.for ?? [], this.standingHere())) continue;
        await this.filesFor(app)
          ?.prefetch(app.name)
          .catch(() => undefined);
      }
    } finally {
      this.warmingBundles = false;
      if (this.warmAgain) {
        this.warmAgain = false;
        this.scheduleBundleWarm();
      }
    }
  }

  private async component(path: string): Promise<unknown> {
    const client = path.endsWith("/client");
    const id = client ? path.slice(0, -"/client".length) : path;
    const app = this.findApp(id);
    if (!app || app.enabled === false) throw new AppsError(`no app ${id} is installed`);
    const mount = this.mounts.get(id);
    if (!mount) throw new AppsError(`${app.name} was unmounted`);
    try {
      const print = (line: string): void => this.ctx.logger("apps").info(line);
      if (!validIdentity(app)) throw new AppsError("Invalid app identity");
      const name = `${PREFIX}${id}/${app.name}`;
      const modName = client ? this.modulesOf(app)?.client : this.modulesOf(app)?.object;
      if (!modName) {
        if (client) throw new AppsError(`no client for ${app.name}`);
        const bundle = await this.resolveAppBundle(app);
        if (!mount.current()) throw new AppsError(`${app.name} was unmounted`);
        const previous = this.preparedWorkers.get(id);
        if (previous) {
          this.preparedWorkers.delete(id);
          await previous.dispose();
          if (!mount.current()) throw new AppsError(`${app.name} was unmounted`);
        }
        const prepared = await prepareWorkerPlugin(app.name, bundle.code, {
          publisher: app.publisher,
          print,
          ...(bundle.chunks ? { chunks: bundle.chunks } : {}),
          ...(this.workerTimeoutMs > 0 ? { timeoutMs: this.workerTimeoutMs } : {}),
          validateInject: (inject) => {
            const old = outdated(inject);
            if (old !== undefined) throw new AppsError(`${app.name} ${old}`);
          },
        });
        if (!mount.current()) {
          await prepared.dispose();
          throw new AppsError(`${app.name} was unmounted`);
        }
        const found = readDeclaredTypes(prepared);
        if (found.length > 0) this.declaredTypes.set(id, found);
        this.preparedWorkers.set(id, prepared);
        const active = () => mount.current() && this.preparedWorkers.get(id) === prepared;
        return {
          ...prepared.plugin,
          name,
          apply: async (ctx: Context, config: unknown) => {
            await prepared.plugin.apply(ctx, config);
            if (!active()) return;
            const commands = workerCommands(app.name, prepared, async () => {
              if (active()) await this.unmount(id);
            });
            if (Object.keys(commands).length) ctx.provide(`model.${app.name}`, { sources: {}, commands });
          },
        };
      }
      const raw = await this.loader?.import(modName);
      if (!mount.current()) throw new AppsError(`${app.name} was unmounted`);
      const exports = raw !== null && typeof raw === "object" && "default" in raw ? (raw as { default: unknown }).default : raw;
      if (modName !== objectOf(app.name)) checkPinnedModule(app, exports, client);
      if (client) return clientPlugin(exports, app.name, app.id);
      const old = outdated((exports as { inject?: unknown } | null)?.inject);
      if (old !== undefined) throw new AppsError(`${app.name} ${old}`);
      const found = readDeclaredTypes(exports);
      if (found.length > 0) this.declaredTypes.set(id, found);
      return { ...guarded(exports, app.name), name };
    } catch (err) {
      if (mount.current()) this.errors.set(id, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  private isEntrySettling(entry: PolLoader["store"][string] | undefined): boolean {
    if (!entry) return false;
    return Boolean(entry._initTask || entry.outerFiber?.inertia || entry.innerFiber?.inertia);
  }

  private async awaitAppEntries(app: Installed, withClient: boolean): Promise<void> {
    const ids = withClient ? [rowId(app.id), clientRowId(app.id)] : [rowId(app.id)];
    while (true) {
      const tasks: Promise<unknown>[] = [];
      for (const id of ids) {
        const entry = this.loader?.store[id];
        if (!entry) continue;
        if (entry._initTask) {
          tasks.push(entry._initTask);
        } else {
          if (entry.outerFiber?.inertia) tasks.push(entry.outerFiber.inertia);
          if (entry.innerFiber?.inertia) tasks.push(entry.innerFiber.inertia);
        }
      }
      if (tasks.length === 0) return;
      await Promise.allSettled(tasks);
    }
  }

  private mountFor(id: string): AppMount {
    const existing = this.mounts.get(id);
    if (existing) return existing;
    const mount: AppMount = { current: () => !this.disposed && this.mounts.get(id) === mount };
    this.mounts.set(id, mount);
    return mount;
  }

  private async ensureMounted(app: Installed, withClient: boolean): Promise<void> {
    while (this.unmounting.has(app.id)) {
      await this.unmounting.get(app.id);
      if (this.disposed) return;
    }
    const current = this.findApp(app.id);
    if (this.disposed || !current || current.enabled === false || !this.visible(current)) return;
    if (
      withClient &&
      !this.mounts.has(current.id) &&
      this.routeNeeds(current) &&
      !this.routeNeeds(current, true) &&
      (globalThis.navigator?.onLine === false || (this.ctx.get("link", false) as LinkMirror | undefined)?.state === "down")
    ) {
      try {
        await this.filesFor(current)?.prefetch(current.name);
      } catch {
        return;
      }
      if (this.disposed || this.findApp(current.id) !== current || !this.routeNeeds(current)) return;
    }
    const mount = this.mountFor(current.id);
    if (mount.pending) await mount.pending;
    if (!mount.current()) return;
    if (this.unmounting.has(current.id)) {
      await this.unmounting.get(current.id);
      if (!mount.current()) return;
    }
    const rowEntry = this.loader?.store[rowId(current.id)];
    const clientEntry = this.loader?.store[clientRowId(current.id)];
    if (this.isEntrySettling(rowEntry) || (withClient && this.isEntrySettling(clientEntry))) {
      await this.awaitAppEntries(current, withClient);
      if (!mount.current()) return;
    }
    const freshRow = this.loader?.store[rowId(current.id)];
    const hasRow = Boolean(freshRow);
    const foreignRow = hasRow && this.rowOwners.get(rowId(current.id)) !== mount;
    const rowBroken = hasRow && (foreignRow || !freshRow?.innerFiber?.isReady);
    const client = this.modulesOf(current)?.client;
    const freshClient = this.loader?.store[clientRowId(current.id)];
    const hasClient = Boolean(freshClient);
    const foreignClient = hasClient && this.rowOwners.get(clientRowId(current.id)) !== mount;
    const modelReady = Boolean(this.modelOf(current.id));
    const clientBroken =
      withClient &&
      hasClient &&
      (foreignClient || !freshClient?.outerFiber || (modelReady && !freshClient?.innerFiber) || this.errors.has(current.id));
    const needsClient = withClient && client !== undefined && (!hasClient || clientBroken);
    if (hasRow && !rowBroken && !needsClient) return;
    const run = (async () => {
      const prevError = this.errors.get(current.id);
      if (rowBroken || clientBroken) {
        if (rowBroken) await this.clearEntries(current.id);
        else {
          this.rowOwners.delete(clientRowId(current.id));
          await this.loader?.remove(clientRowId(current.id));
        }
        if (!mount.current()) return;
      }
      const added = await this.add(current, withClient, mount);
      if (!mount.current()) return;
      if (!added.ok) {
        if (added.cleared || this.errors.get(current.id) !== prevError) this.changed();
        return;
      }
      await this.awaitAppEntries(current, withClient);
      await this.collect(current, withClient, mount);
      if (!mount.current()) return;
      if (!hasRow || rowBroken) this.home.emit("apps/model", current.id);
      if (added.cleared || this.errors.get(current.id) !== prevError) this.changed();
    })();
    mount.pending = run;
    try {
      await run;
    } finally {
      if (mount.pending === run) delete mount.pending;
    }
  }

  private async mount(app: Installed): Promise<void> {
    if (!this.hasPageLayout() || this.routeNeeds(app)) await this.ensureMounted(app, true);
    else this.scheduleTileWarm();
  }

  private async add(app: Installed, withClient: boolean, mount: AppMount): Promise<{ ok: boolean; cleared: boolean }> {
    const loader = this.loader;
    if (!loader || !mount.current()) return { ok: false, cleared: false };
    const cleared = this.errors.delete(app.id);
    let createdRow = false;
    let createdClient = false;
    try {
      const tasks: Promise<unknown>[] = [];
      const modules = this.modulesOf(app);
      const isolate =
        modules?.object === objectOf(app.name) ? undefined : { [`model.${app.name}`]: app.id, [`domain.${app.name}`]: app.id };
      if (!loader.store[rowId(app.id)]) {
        const row = { id: rowId(app.id), name: `${PREFIX}${app.id}`, intercept: { ...app.grants }, ...(isolate ? { isolate } : {}) };
        this.rowOwners.set(rowId(app.id), mount);
        createdRow = true;
        tasks.push(loader.create(row));
      }
      const client = modules?.client;
      if (withClient && client && !loader.store[clientRowId(app.id)]) {
        const ui = { id: clientRowId(app.id), name: client, inject: [`model.${app.name}`] };
        this.rowOwners.set(clientRowId(app.id), mount);
        createdClient = true;
        if (isolate) tasks.push(loader.create({ ...ui, name: `${PREFIX}${app.id}/client`, isolate, intercept: { ...app.grants } }));
        else
          tasks.push(
            loader.import(client).then(() => {
              if (mount.current() && !loader.store[ui.id]) return loader.create(ui);
            }),
          );
      }
      if (tasks.length > 0) {
        const settled = await Promise.allSettled(tasks);
        if (!mount.current()) {
          await this.cleanupOrphanedAdd(app.id, mount, createdRow, createdClient);
          return { ok: false, cleared };
        }
        const rejected = settled.find((item): item is PromiseRejectedResult => item.status === "rejected");
        if (rejected) throw rejected.reason;
      }
      return { ok: true, cleared };
    } catch (err) {
      if (!mount.current()) {
        await this.cleanupOrphanedAdd(app.id, mount, createdRow, createdClient);
        return { ok: false, cleared };
      }
      this.errors.set(app.id, err instanceof Error ? err.message : String(err));
      this.reportFailure(app, mount);
      return { ok: false, cleared };
    }
  }

  private async cleanupOrphanedAdd(id: string, mount: AppMount, createdRow: boolean, createdClient: boolean): Promise<void> {
    if (!this.mounts.has(id) && (createdRow || createdClient)) {
      await this.clearEntries(id);
      return;
    }
    const loader = this.loader;
    if (!loader) return;
    const removals: Promise<unknown>[] = [];
    if (createdRow && this.rowOwners.get(rowId(id)) === mount) {
      this.rowOwners.delete(rowId(id));
      if (loader.store[rowId(id)]) removals.push(loader.remove(rowId(id)).catch(() => undefined));
    }
    if (createdClient && this.rowOwners.get(clientRowId(id)) === mount) {
      this.rowOwners.delete(clientRowId(id));
      if (loader.store[clientRowId(id)]) removals.push(loader.remove(clientRowId(id)).catch(() => undefined));
    }
    if (removals.length > 0) await Promise.all(removals);
  }

  private reportFailure(app: Installed, mount: AppMount): void {
    if (this.hotSwapping.has(app.id)) return;
    if (mount.current() && !mount.reported && this.errors.has(app.id)) {
      mount.reported = true;
      this.filesFor(app)?.failed?.(app.name);
    }
  }

  private async collect(app: Installed, withClient: boolean, mount: AppMount): Promise<void> {
    if (!mount.current()) return;
    const entry = this.loader?.store[rowId(app.id)];
    const failed: unknown = await entry?.innerFiber?.await().then(
      () => undefined,
      (err: unknown) => err,
    );
    if (!mount.current()) return;
    if (failed) {
      this.errors.set(app.id, failed instanceof Error ? failed.message : String(failed));
      return this.reportFailure(app, mount);
    }
    if (!entry?.innerFiber) {
      if (!this.errors.has(app.id)) this.errors.set(app.id, "did not load");
      return this.reportFailure(app, mount);
    }
    if (!withClient || !this.modulesOf(app)?.client) return;
    const clientEntry = this.loader?.store[clientRowId(app.id)];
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
    if (!mount.current()) return;
    if (innerFailed) {
      this.errors.set(app.id, innerFailed instanceof Error ? innerFailed.message : String(innerFailed));
    } else if (!clientEntry?.outerFiber && !clientEntry?.innerFiber && !this.errors.has(app.id)) {
      this.errors.set(app.id, "did not load");
    }
    this.reportFailure(app, mount);
  }

  private unmount(id: string): Promise<void> {
    if (this.mounts.delete(id)) this.home.emit("apps/model", id);
    return this.clearEntries(id);
  }

  private clearEntries(id: string): Promise<void> {
    this.declaredTypes.delete(id);
    this.rowOwners.delete(rowId(id));
    this.rowOwners.delete(clientRowId(id));
    const prev = this.unmounting.get(id);
    const unloading: Promise<unknown>[] = [];
    if (prev) unloading.push(prev);
    const prepared = this.preparedWorkers.get(id);
    if (prepared) {
      this.preparedWorkers.delete(id);
      unloading.push(prepared.dispose().catch(() => undefined));
    }
    const loader = this.loader;
    if (loader) {
      for (const row of [rowId(id), clientRowId(id)]) {
        if (!loader.store[row]) continue;
        unloading.push(loader.remove(row).catch(() => undefined));
      }
    }
    if (unloading.length === 0) return Promise.resolve();
    const pending = Promise.all(unloading).then(() => undefined);
    this.unmounting.set(id, pending);
    void pending.finally(() => {
      if (this.unmounting.get(id) === pending) this.unmounting.delete(id);
    });
    return pending;
  }

  private parseRosterText(text: string): Roster {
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

  private read(): Roster {
    if (this.key === "") return this.roster;
    const text = storage()?.getItem(this.key);
    if (!text) return this.roster;
    return this.parseRosterText(text);
  }

  private write(): void {
    if (this.key !== "") {
      const store = storage();
      if (store) {
        try {
          store.setItem(this.key, JSON.stringify(this.roster));
        } catch {}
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
function extractDomainDeps(inject: unknown, includeOptional: boolean): string[] {
  const out = new Set<string>();
  const collect = (list: unknown): void => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (typeof item === "string" && item.startsWith("domain.")) {
        const dep = item.slice("domain.".length);
        if (SHORT_NAME.test(dep)) out.add(dep);
      }
    }
  };
  if (Array.isArray(inject)) {
    collect(inject);
    return [...out];
  }
  if (inject === null || typeof inject !== "object") return [];
  const rec = inject as Record<string, unknown>;
  if ("required" in rec || "optional" in rec) {
    collect(rec.required);
    if (includeOptional) collect(rec.optional);
    return [...out];
  }
  for (const [name, cfg] of Object.entries(rec)) {
    if (!name.startsWith("domain.")) continue;
    const optional = typeof cfg === "object" && cfg !== null && (cfg as { required?: unknown }).required === false;
    if (optional && !includeOptional) continue;
    const dep = name.slice("domain.".length);
    if (SHORT_NAME.test(dep)) out.add(dep);
  }
  return [...out];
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
