// The roster of apps on this device (ARCHITECTURE.md "内核": device-apps),
// `ctx.apps`: the city's default installs plus what the person installs and
// uninstalls (zumind 0123). Each app is a row named @app/<id>, its intercept
// what the person agreed to at install, and its code runs in its own SES
// compartment behind the facade (zumind 0132). An installed app follows its
// publisher's newer listing (0108) when what the person agreed to covers what
// the new version asks for (covers.ts); otherwise the version installed goes
// on running and the newer one waits for the person to agree. What goes wrong with an app is kept
// against it, to show where it happens (0127). The roster stays on this
// device (0121): in localStorage where there is one, in memory otherwise.
// It also lists the rows that came with pol, for the workshop's 已装.

import type { PolLoader } from "@pol/boot";
import { field, fields } from "@pol/boot/config";
import { evaluateBundle, guarded } from "@pol/boot/sandbox";
import { type Context, Service } from "cordis";
import { grantsBeyond, servicesBeyond } from "./covers.ts";
import { type Audience, type Listing, outdated } from "./market.ts";
import { VERSION } from "./version.ts";
import { v } from "./view.ts";

declare module "cordis" {
  interface Context {
    apps: AppsService;
  }
  interface Events {
    /** A running event: the list of installed apps changed, or what one of them is called or drawn with. */
    "apps/changed"(): void;
    /** What the person had on the desktop this one replaces was handed over (AppsService.carry): the workshop reads its listings again. */
    "apps/carried"(): void;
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
  /** Off: installed, not running. */
  readonly enabled: boolean;
}

export interface AppStatus extends Installed {
  /** What went wrong when it last loaded; undefined when it runs. */
  readonly error: string | undefined;
  /** A newer version that asks for more than the person agreed to; undefined when there is none. */
  readonly waiting: Waiting | undefined;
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

interface Roster {
  apps: Installed[];
  /** Default installs the person uninstalled: not installed again. */
  removed: string[];
  /** Apps the person had on the desktop this one replaces (carry): installed when their listing is next seen. */
  wanted: string[];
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
  private roster: Roster = { apps: [], removed: [], wanted: [] };
  private readonly errors = new Map<string, string>();
  /** Newer listings that ask for more, by app: read again at every follow, not kept across starts. */
  private readonly waiting = new Map<string, { listing: Listing; more: Waiting }>();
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
    return this.roster.apps.map((app) => ({ ...app, error: this.errors.get(app.id), waiting: this.waiting.get(app.id)?.more }));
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
    await this.put(listing, city, grants, listing.services, byDefault, true);
  }

  /** Takes the newer version that waits for the person, with what it asks for: the person agreed, on the workshop's page. */
  async update(id: string): Promise<void> {
    const app = this.roster.apps.find((a) => a.id === id);
    const waiting = this.waiting.get(id);
    if (!app || !waiting) return;
    await this.put(waiting.listing, app.city, waiting.listing.grants, waiting.listing.services, app.byDefault, app.enabled);
  }

  /** Installs or replaces an app; an app that is off stays off. */
  private async put(
    listing: Listing,
    city: string,
    grants: Readonly<Record<string, unknown>>,
    services: readonly string[],
    byDefault: boolean,
    enabled: boolean,
  ): Promise<void> {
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
      enabled,
    };
    if (this.installed(app.id)) this.unmount(app.id);
    this.waiting.delete(app.id);
    this.roster.apps = [...this.roster.apps.filter((a) => a.id !== app.id), app];
    this.roster.removed = this.roster.removed.filter((id) => id !== app.id);
    this.write();
    if (enabled) await this.mount(app);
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
    this.waiting.delete(id);
    this.write();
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
  async follow(listings: readonly Listing[]): Promise<void> {
    for (const listing of listings) {
      if (!this.roster.apps.some((a) => a.id === listing.id)) continue;
      this.takeAudience(listing);
      const app = this.roster.apps.find((a) => a.id === listing.id) as Installed;
      if (app.listing !== listing.cid) {
        await this.next(app, listing);
        continue;
      }
      // The publisher went back to the version installed: nothing waits any more.
      if (this.waiting.delete(app.id)) this.home.emit("apps/changed");
      if (app.title !== listing.title || app.version !== listing.version || app.icon !== listing.icon || app.color !== listing.color) {
        const { title, version, icon, color } = listing;
        this.roster.apps = this.roster.apps.map((a) => (a.id === app.id ? { ...a, title, version, icon, color } : a));
        this.write();
      }
    }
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
    this.home.emit("apps/changed");
  }

  /**
   * The city's default installs that are not here and that the person did not uninstall, and the apps the person
   * had on the desktop this one replaces (carry). They get what they ask for.
   */
  async applyDefaults(city: string, listings: readonly Listing[], defaults: ReadonlySet<string>): Promise<void> {
    for (const listing of listings) {
      const wanted = this.roster.wanted.includes(listing.id);
      if (!this.installed(listing.id)) {
        if (wanted) await this.install(listing, city, listing.grants, false);
        else if (defaults.has(listing.id) && !this.roster.removed.includes(listing.id))
          await this.install(listing, city, listing.grants, true);
      }
      if (wanted) {
        this.roster.wanted = this.roster.wanted.filter((id) => id !== listing.id);
        this.write();
      }
    }
  }

  /**
   * What the person had on the desktop this one replaces (V0.2, read by the upgrade from their own install and
   * uninstall records), by app id: the apps they installed are installed when their listing is next seen, with
   * what they ask for, as a default install is; the ones they took off are not installed as defaults, and one
   * that came as a default already is taken off again.
   */
  async carry(kept: readonly string[], removed: readonly string[]): Promise<void> {
    for (const id of removed) {
      if (kept.includes(id)) continue;
      const here = this.installed(id);
      if (here?.byDefault) await this.uninstall(id);
      else if (!here && !this.roster.removed.includes(id)) this.roster.removed.push(id);
    }
    for (const id of kept) {
      if (!this.installed(id) && !this.roster.wanted.includes(id)) this.roster.wanted.push(id);
    }
    this.write();
    this.home.emit("apps/carried");
  }

  private component(id: string): unknown {
    const app = this.roster.apps.find((a) => a.id === id);
    if (!app) throw new AppsError(`no app ${id} is installed`);
    try {
      const exports = evaluateBundle(app.name, app.code, { shared: SHARED, print: (line) => this.ctx.logger("apps").info(line) });
      // An app built for an older pol is refused here, saying so, rather than left waiting for a service that never comes.
      const old = outdated((exports as { inject?: unknown } | null)?.inject);
      if (old !== undefined) throw new AppsError(`${app.name} ${old}`);
      return guarded(exports, app.name);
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
    return {
      apps: Array.isArray(parsed.apps) ? parsed.apps : [],
      removed: Array.isArray(parsed.removed) ? parsed.removed : [],
      wanted: Array.isArray(parsed.wanted) ? parsed.wanted : [],
    };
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
