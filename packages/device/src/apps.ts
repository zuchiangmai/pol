// The roster of apps on this device (ARCHITECTURE.md "内核": device-apps),
// `ctx.apps`: the city's default installs plus what the person installs and
// uninstalls (zumind 0123). Each app is a row named @app/<id>, its intercept
// what the person agreed to at install, and its code runs in its own SES
// compartment behind the facade (zumind 0132). An installed app follows its
// publisher's newer listing (0108). What goes wrong with an app is kept
// against it, to show where it happens (0127). The roster stays on this
// device (0121): in localStorage where there is one, in memory otherwise.
// It also lists the rows that came with pol, for the workshop's 已装.

import type { PolLoader } from "@pol/boot";
import { field, fields } from "@pol/boot/config";
import { loadInCompartment } from "@pol/boot/sandbox";
import { type Context, Service } from "cordis";
import type { Listing } from "./market.ts";
import { VERSION } from "./version.ts";
import { v } from "./view.ts";

declare module "cordis" {
  interface Context {
    apps: AppsService;
  }
  interface Events {
    /** A running event: the list of installed apps changed, or what one of them is called or drawn with. */
    "apps/changed"(): void;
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
  /** Installed because the city sets it as a default. */
  readonly byDefault: boolean;
  readonly icon: string;
  readonly color: string;
  /** Off: installed, not running. */
  readonly enabled: boolean;
}

export interface AppStatus extends Installed {
  /** What went wrong when it last loaded; undefined when it runs. */
  readonly error: string | undefined;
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

interface Roster {
  apps: Installed[];
  /** Default installs the person uninstalled: not installed again. */
  removed: string[];
}

export interface AppsConfig {
  /** Where the roster is kept in localStorage. */
  readonly key: string;
}

export class AppsError extends Error {
  override name = "AppsError";
}

const PREFIX = "@app/";

/** The modules every app may import. */
const SHARED = { "@pol/view": { v } };

export class AppsService extends Service {
  static readonly about = { title: "应用名册", summary: "本机装了哪些应用", version: VERSION };

  static readonly Config = fields<AppsConfig>({ key: field.string("pol.apps") });

  private readonly key: string;
  private roster: Roster = { apps: [], removed: [] };
  private readonly errors = new Map<string, string>();
  private loader: PolLoader | undefined;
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
    this.roster = this.read();
    // The tree settles only after this init returns, so waiting for it here would wait for
    // ourselves: add the rows now, and read how each app came up once the tree has settled.
    const starting = this.roster.apps.filter((app) => app.enabled !== false);
    for (const app of starting) await this.add(app);
    void loader.await().then(() => {
      for (const app of starting) this.collect(app);
    });
  }

  list(): AppStatus[] {
    return this.roster.apps.map((app) => ({ ...app, error: this.errors.get(app.id) }));
  }

  /** The rows that came with pol, kernel services and boot-group apps, in the tree's order: to read, not to change. */
  shipped(): Shipped[] {
    return Object.values(this.loader?.store ?? {})
      .filter((entry) => !entry.options.group && !entry.options.name.startsWith(PREFIX))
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

  /** Installs a listing with the grants the person agreed to; installing it again replaces it. */
  async install(listing: Listing, city: string, grants: Readonly<Record<string, unknown>>, byDefault = false): Promise<void> {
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
      byDefault,
      icon: listing.icon,
      color: listing.color,
      enabled: true,
    };
    if (this.installed(app.id)) this.unmount(app.id);
    this.roster.apps = [...this.roster.apps.filter((a) => a.id !== app.id), app];
    this.roster.removed = this.roster.removed.filter((id) => id !== app.id);
    this.write();
    await this.mount(app);
  }

  /** Turns an installed app on or off; off keeps it installed and stops it. */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const app = this.roster.apps.find((a) => a.id === id);
    if (!app || app.enabled === enabled) return;
    this.roster.apps = this.roster.apps.map((a) => (a.id === id ? { ...a, enabled } : a));
    this.write();
    if (enabled) await this.mount({ ...app, enabled });
    else this.unmount(id);
  }

  async uninstall(id: string): Promise<void> {
    const app = this.installed(id);
    if (!app) return;
    this.unmount(id);
    this.roster.apps = this.roster.apps.filter((a) => a.id !== id);
    if (app.byDefault) this.roster.removed.push(id);
    this.errors.delete(id);
    this.write();
  }

  /**
   * Follows the publisher (0108): an installed app whose listing changed takes the new version, with its grants as
   * they were. One whose code is the same and whose name, version or picture changed takes those, and goes on running.
   */
  async follow(listings: readonly Listing[]): Promise<void> {
    for (const listing of listings) {
      const app = this.installed(listing.id);
      if (!app) continue;
      if (app.listing !== listing.cid) await this.install(listing, app.city, app.grants, app.byDefault);
      else if (app.title !== listing.title || app.version !== listing.version || app.icon !== listing.icon || app.color !== listing.color) {
        const { title, version, icon, color } = listing;
        this.roster.apps = this.roster.apps.map((a) => (a.id === app.id ? { ...a, title, version, icon, color } : a));
        this.write();
      }
    }
  }

  /** The city's default installs that are not here and that the person did not uninstall. They get what they ask for. */
  async applyDefaults(city: string, listings: readonly Listing[], defaults: ReadonlySet<string>): Promise<void> {
    for (const listing of listings) {
      if (!defaults.has(listing.id) || this.installed(listing.id) || this.roster.removed.includes(listing.id)) continue;
      await this.install(listing, city, listing.grants, true);
    }
  }

  private component(id: string): unknown {
    const app = this.roster.apps.find((a) => a.id === id);
    if (!app) throw new AppsError(`no app ${id} is installed`);
    try {
      return loadInCompartment(app.name, app.code, { shared: SHARED, print: (line) => this.ctx.logger("apps").info(line) });
    } catch (err) {
      // Kept for the app's own line (0127); the loader only logs it.
      this.errors.set(id, err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  /** Adds an app's row and waits for the tree to settle; then reads how it came up. */
  private async mount(app: Installed): Promise<void> {
    if (!(await this.add(app))) return;
    await this.loader?.await();
    await this.collect(app);
  }

  /** Adds the app's row to the loader; false when that already failed. */
  private async add(app: Installed): Promise<boolean> {
    const loader = this.loader;
    if (!loader) return false;
    this.errors.delete(app.id);
    try {
      // The loader keeps a given id (ensureId); its type leaves id out.
      const row = { id: rowId(app.id), name: `${PREFIX}${app.id}`, intercept: { ...app.grants } };
      await loader.create(row);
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

  private unmount(id: string): void {
    const loader = this.loader;
    if (loader?.store[rowId(id)]) loader.remove(rowId(id));
  }

  private read(): Roster {
    const text = storage()?.getItem(this.key);
    if (!text) return this.roster;
    const parsed = JSON.parse(text) as Partial<Roster>;
    return { apps: Array.isArray(parsed.apps) ? parsed.apps : [], removed: Array.isArray(parsed.removed) ? parsed.removed : [] };
  }

  private write(): void {
    storage()?.setItem(this.key, JSON.stringify(this.roster));
    this.home.emit("apps/changed");
  }
}

function rowId(id: string): string {
  return `app-${id}`;
}

function storage(): Storage | undefined {
  return (globalThis as { localStorage?: Storage }).localStorage;
}
