// The cities a page keeps, and where each one is (zumind 0157), `ctx.places`.
//
// A page shows one city at a time: the one its address names, or the page's
// own (the city whose host serves the page). It keeps others: cities the
// person lives in, waits to be admitted to, or visited. This device knows a
// city only by its DID, and finds where the city is through the did:zu
// directory: the DID document's service named `pol` of type `city` is its
// host (zumind 0117), and its first handle (`zu://<domain>`, confirmed both
// ways) is the readable name in the page's addresses. What was found last is
// kept here, so a page with no network still opens every city it kept.
//
// The shown city's rows are the page's own (link, host, sync, city, apps…,
// configured by the page for that city). Every other city the person lives in,
// or waits for, and the page's own city when another is shown, gets a group of
// its own (link, city and sync, each isolated in the group): it keeps that
// city's sets in line in the background and sends what was written to it, and
// no app runs there. Records are carried by city: one written to a city goes
// to that city's sync, a person's own (no `to`) to the page's own city's; a
// query that names no city reads from the shown city. Each sync says it is
// there (`attach`), so the store finds it here.
//
// Something new in a city the person is not looking at is told by a dot: a
// record written to that city by someone else arrived, signed later than the
// person last looked at the city. The shown city is looked at all along.

import type { PolLoader } from "@pol/boot";
import { field, fields } from "@pol/boot/config";
import { cityHost, confirmHandle, DidResolver, isDid, isHandle, normalizeHandle, resolveHandle } from "@pol/zu";
import { type Context, Service } from "cordis";
import type { CityService } from "./city.ts";
import type { LinkState } from "./link.ts";
import type { SyncService } from "./sync.ts";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    places: PlacesService;
  }
  interface Events {
    /** A run event: the cities kept, where one is, how the person stands in one, or a dot changed. */
    "places/changed"(): void;
  }
}

/** How the person stands in a city, as the page last worked it out; the order of the city list follows it. */
export type CityStanding = "coordinator" | "curator" | "resident" | "waiting" | "visitor";

const RANK: Record<CityStanding, number> = { coordinator: 0, curator: 1, resident: 2, waiting: 3, visitor: 4 };

/** Standings whose city is kept in line in the background while another city is shown. */
const MEMBER: ReadonlySet<CityStanding> = new Set(["coordinator", "curator", "resident", "waiting"]);

/** A city this device keeps, as it was found last. */
export interface KeptCity {
  readonly did: string;
  /** Its host, from its DID document (the `pol` service of type `city`). */
  readonly host?: string;
  /** Its handle, confirmed both ways; the name in the page's addresses. */
  readonly handle?: string;
  /** Its name and what it says it is, from its host's pol-city. */
  readonly name?: string;
  readonly about?: string;
  readonly standing?: CityStanding;
  /** When the person last looked at it, ms. */
  readonly seen?: number;
  /** The latest `at` of a record someone else wrote to it that reached this device, ms. */
  readonly heard?: number;
  /** No dot for this city. */
  readonly quiet?: boolean;
  /** When this device first kept it, ms. */
  readonly since: number;
}

/** A kept city with how it stands now, for the city's sheet and 设置 › 城. */
export interface Place extends KeptCity {
  /** The page's own city: its host serves the page. */
  readonly own: boolean;
  /** The city the page shows. */
  readonly shown: boolean;
  /** Its link, when a sync for it runs on this page. */
  readonly link: LinkState | undefined;
  /** Records written to it that its host has not kept yet. */
  readonly pending: number;
  /** Something new since the person last looked at it. */
  readonly fresh: boolean;
}

/** What the directory and the city's host say of a city. */
export interface FoundPlace {
  readonly did: string;
  readonly host: string;
  readonly handle?: string;
  readonly name?: string;
  readonly about?: string;
  /** The host answered pol-city with this DID; false when it could not be asked. */
  readonly checked: boolean;
}

export interface FindOptions {
  readonly directory: string;
  readonly dev?: boolean;
  readonly fetch?: typeof fetch;
  /** A resolver to share (with its cache); one is made otherwise. */
  readonly resolver?: DidResolver;
  readonly timeoutMs?: number;
}

/** A city's site is https, or http on this computer in development. */
function hostOf(endpoint: string, dev: boolean): string | undefined {
  try {
    const url = new URL(endpoint);
    if (url.protocol === "https:" || (dev && url.protocol === "http:")) return url.origin;
  } catch {
    // not an address
  }
  return undefined;
}

/**
 * Where a city is: its host from its DID document in the directory, its handle when the handle's domain names the
 * DID too, and its name from its host's pol-city when the host says the same DID. Undefined when the directory does
 * not answer, the DID names no city's host, or the host runs another city.
 */
export async function findCity(did: string, options: FindOptions): Promise<FoundPlace | undefined> {
  const f = options.fetch ?? fetch;
  const dev = options.dev ?? false;
  const resolver = options.resolver ?? new DidResolver({ directory: options.directory, dev, fetch: f, refreshMs: 0 });
  const identity = await resolver.identity(did).catch(() => undefined);
  const endpoint = identity && cityHost(identity);
  const host = endpoint === undefined ? undefined : hostOf(endpoint, dev);
  if (!identity || !host) return undefined;
  const signal = AbortSignal.timeout(options.timeoutMs ?? 4000);
  const said = await f(`${host}/.well-known/pol-city`, { signal })
    .then((r) => (r.ok ? (r.json() as Promise<{ did?: unknown; name?: unknown; about?: unknown }>) : undefined))
    .catch(() => undefined);
  if (said !== undefined && said.did !== did) return undefined;
  let handle: string | undefined;
  for (const claimed of identity.handles) {
    if (await confirmHandle(claimed, did, identity.handles, { dev, fetch: f }).catch(() => false)) {
      handle = claimed;
      break;
    }
  }
  const text = (x: unknown): string | undefined => (typeof x === "string" && x.trim() !== "" ? x.trim() : undefined);
  const name = text(said?.name);
  const about = text(said?.about);
  return {
    did,
    host,
    ...(handle === undefined ? {} : { handle }),
    ...(name === undefined ? {} : { name }),
    ...(about === undefined ? {} : { about }),
    checked: said !== undefined,
  };
}

/** The city the first part of a page address names: a DID (`/did:zu:…/plaza`) or a handle (`/zuchiangmai.com/plaza`). */
export function cityInPath(path: string): { readonly ref: string; readonly rest: string } | undefined {
  const match = /^\/([^/?#]+)(\/.*)?$/.exec(path);
  if (!match) return undefined;
  let ref: string;
  try {
    ref = decodeURIComponent(match[1] ?? "");
  } catch {
    return undefined;
  }
  // An app's short name has no dot or colon (market.ts SHORT_NAME), nor does any page of the shell.
  if (!(ref.startsWith("did:") ? isDid(ref) : ref.includes(".") && isHandle(ref))) return undefined;
  return { ref: ref.startsWith("did:") ? ref : normalizeHandle(ref), rest: match[2] ?? "/" };
}

/** The DID a city reference names: the DID itself, or the DID the handle's domain names. */
export async function didOfRef(ref: string, options: Pick<FindOptions, "dev" | "fetch">): Promise<string | undefined> {
  if (ref.startsWith("did:")) return isDid(ref) ? ref : undefined;
  return resolveHandle(ref, { dev: options.dev ?? false, ...(options.fetch ? { fetch: options.fetch } : {}) }).catch(() => undefined);
}

/** The first part of the addresses of a city's pages: its handle when it has one confirmed, else its DID. */
export function refOf(city: Pick<KeptCity, "did" | "handle">): string {
  return city.handle ?? city.did;
}

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

const isKept = (x: unknown): x is KeptCity =>
  typeof x === "object" && x !== null && typeof (x as KeptCity).did === "string" && isDid((x as KeptCity).did);

/** The cities kept in this site's storage, as kept. */
export function readPlaces(storage: Storage | undefined, key: string): KeptCity[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isKept).map((c) => ({ ...c, since: typeof c.since === "number" ? c.since : 0 })) : [];
  } catch {
    return [];
  }
}

function writePlaces(storage: Storage | undefined, key: string, list: readonly KeptCity[]): void {
  try {
    storage?.setItem(key, JSON.stringify(list));
  } catch {
    // no storage: the list lives as long as the page
  }
}

/** The row id of a city's group: short, and the same for the same DID. */
export function groupId(did: string): string {
  return `place-${(did.split(":").pop() ?? did).slice(-12)}`;
}

export interface PlacesConfig {
  /** The page's own city: the one whose host serves the page; a person's own records go to it. Empty: none. */
  readonly home: string;
  /** The city the page shows; empty: the page's own. */
  readonly current: string;
  /** Where the kept cities are, in this site's localStorage. */
  readonly key: string;
  /** The did:zu directory where a city's host is found. */
  readonly directory: string;
  /** Accept http hosts and did:web:localhost, for development. */
  readonly dev: boolean;
  /** Keep the cities the person lives in in line in the background, each in a group of its own. */
  readonly background: boolean;
  /** How often every kept city is looked up in the directory again, so a city that moved is followed; 0: at the start only. */
  readonly findMs: number;
}

const storage = (): Storage | undefined => {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage;
  } catch {
    return undefined;
  }
};

export class PlacesService extends Service {
  static readonly about = { title: "城的列表", summary: "这台设备记着哪几座城、各在哪里，后台同步住的城", version: VERSION };

  static readonly Config = fields<PlacesConfig>({
    home: field.string(""),
    current: field.string(""),
    key: field.string("pol.places"),
    directory: field.string("https://plc.zuzalu.ink"),
    dev: field.boolean(false),
    background: field.boolean(true),
    findMs: field.integer(0, 86_400_000, 600_000),
  });

  private readonly config: PlacesConfig;
  /** The context this service was made in: its events and its groups belong to it, not to a caller. */
  private readonly home: Context;
  private readonly resolver: DidResolver;
  // One object for what changes, so that a call made for another plugin reads and writes the same state.
  private readonly s = {
    kept: [] as KeptCity[],
    syncs: new Map<string, SyncService>(),
    cities: new Map<string, CityService>(),
    /** Cities with a group of their own on this page, by DID, with the host the group was made for. */
    groups: new Map<string, string>(),
    loader: undefined as PolLoader | undefined,
    stopped: false,
  };

  constructor(ctx: Context, config: PlacesConfig) {
    super(ctx, "places");
    this.home = ctx;
    this.config = config;
    this.resolver = new DidResolver({ directory: config.directory, dev: config.dev, refreshMs: 0 });
    this.s.kept = readPlaces(storage(), config.key);
    for (const did of [this.own, this.shown])
      if (did !== "" && !this.s.kept.some((c) => c.did === did)) this.s.kept.push({ did, since: Date.now() });
    // The shown city is looked at from now on.
    if (this.shown !== "") this.s.kept = this.s.kept.map((c) => (c.did === this.shown ? { ...c, seen: Date.now() } : c));
    this.save();
    // Records arriving for a city, a batch at a time: the shown one is seen as they come; another one may light its
    // dot. One write of the list for a batch, not one for each record (a first reading brings thousands).
    ctx.on("store/batch", (headers) => this.arrived(headers));
  }

  async *[Service.init](): AsyncGenerator<() => void, void, unknown> {
    const loader = this.ctx.get("loader") as PolLoader | undefined;
    this.s.loader = loader;
    yield () => {
      this.s.stopped = true;
      for (const did of [...this.s.groups.keys()]) this.close(did);
    };
    // What was found last opens the groups at once, network or not; the directory may say otherwise later.
    for (const city of this.s.kept) if (this.wants(city)) await this.open(city);
    void this.findAll();
    if (this.config.findMs > 0) {
      const timer = setInterval(() => void this.findAll(), this.config.findMs);
      yield () => clearInterval(timer);
    }
  }

  /** The page's own city: its host serves the page. */
  get own(): string {
    return this.config.home || this.config.current;
  }

  /** The city the page shows. */
  get shown(): string {
    return this.config.current || this.config.home;
  }

  /** The kept cities, in V0.2's order (city-core.js homeOf): the ones the person runs, lives in, waits for, visited; each by when first kept. */
  list(): Place[] {
    return this.s.kept
      .map((city) => this.place(city))
      .sort((a, b) => RANK[a.standing ?? "visitor"] - RANK[b.standing ?? "visitor"] || a.since - b.since);
  }

  get(did: string): Place | undefined {
    const city = this.s.kept.find((c) => c.did === did);
    return city && this.place(city);
  }

  /** Which city's sync carries a record (`write`) or a set written to `to`: that city; with none, the page's own for a record, the shown for a set. */
  carrier(to: string | undefined, write: boolean): string {
    return to ?? (write ? this.own : this.shown);
  }

  /**
   * The sync that keeps the city in line on this page; undefined when none runs for it here. The shown city's is the
   * page's own sync row, whether or not it has said it is there: in a browser the rows come up in any order, and a
   * sync that started before the city service did may not know its city yet.
   */
  syncOf(did: string): SyncService | undefined {
    return this.s.syncs.get(did) ?? (did !== "" && did === this.shown ? this.home.get("sync") : undefined);
  }

  /** The city's state as this page works it out; undefined when nothing on this page reads it. */
  cityOf(did: string): CityService | undefined {
    return this.s.cities.get(did);
  }

  /** A city's sync or city service says it is there; the returned function says it is gone. */
  attach(did: string, part: "sync", service: SyncService): () => void;
  attach(did: string, part: "city", service: CityService): () => void;
  attach(did: string, part: "sync" | "city", service: SyncService | CityService): () => void {
    if (did === "") return () => undefined;
    const map = (part === "sync" ? this.s.syncs : this.s.cities) as Map<string, SyncService | CityService>;
    map.set(did, service);
    this.home.emit("places/changed");
    return () => {
      if (map.get(did) === service) map.delete(did);
    };
  }

  /** The address of a page of a city on this site: the page's own city's pages have no prefix. */
  addressOf(did: string, path = "/"): string {
    if (did === this.own) return path;
    const city = this.s.kept.find((c) => c.did === did) ?? { did };
    return `/${refOf(city)}${path}`;
  }

  /** Keeps a city found (by name, address, handle or invitation), as a visitor unless it says otherwise. */
  add(found: Omit<KeptCity, "since"> & { readonly since?: number }): Place {
    const before = this.s.kept.find((c) => c.did === found.did);
    const since = before?.since ?? found.since ?? Date.now();
    const next: KeptCity = { seen: since, ...before, ...strip(found), did: found.did, since };
    this.s.kept = [...this.s.kept.filter((c) => c.did !== found.did), next];
    this.save();
    if (this.wants(next) && !this.s.groups.has(next.did)) void this.open(next);
    this.home.emit("places/changed");
    return this.place(next);
  }

  /** Notes what the page learned of a city: its name, how the person stands there, no dot. */
  note(did: string, said: Partial<Pick<KeptCity, "name" | "about" | "standing" | "quiet" | "handle" | "host">>): void {
    const before = this.s.kept.find((c) => c.did === did);
    if (!before) return;
    const next = { ...before, ...strip(said) };
    if (JSON.stringify(next) === JSON.stringify(before)) return;
    this.s.kept = this.s.kept.map((c) => (c.did === did ? next : c));
    this.save();
    if (this.wants(next) && !this.s.groups.has(did)) void this.open(next);
    else if (!this.wants(next) && this.s.groups.has(did)) this.close(did);
    this.home.emit("places/changed");
  }

  /** Forgets a city on this device: not the page's own, nor the one shown. Its records stay until cleared. */
  remove(did: string): boolean {
    if (did === this.own || did === this.shown) return false;
    this.close(did);
    this.s.kept = this.s.kept.filter((c) => c.did !== did);
    this.save();
    this.home.emit("places/changed");
    return true;
  }

  /** Looks a city up in the directory now (FoundPlace), and keeps what it says when the city is kept. */
  async find(did: string): Promise<FoundPlace | undefined> {
    const found = await findCity(did, { directory: this.config.directory, dev: this.config.dev, resolver: this.resolver });
    if (!found || this.s.stopped) return found;
    const before = this.s.kept.find((c) => c.did === did);
    if (before) {
      const { did: _did, checked: _checked, ...said } = found;
      this.note(did, said);
      // A city that moved: its group follows it to its new host.
      const was = this.s.groups.get(did);
      if (was !== undefined && was !== found.host) {
        this.close(did);
        const now = this.s.kept.find((c) => c.did === did);
        if (now && this.wants(now)) await this.open(now);
      }
    }
    return found;
  }

  // -------------------------------------------------------------- inside

  private place(city: KeptCity): Place {
    const status = this.s.syncs.get(city.did)?.status();
    const standing = this.standingOf(city);
    return {
      ...city,
      ...(standing === undefined ? {} : { standing }),
      own: city.did === this.own,
      shown: city.did === this.shown,
      link: status?.link,
      pending: status?.pending ?? 0,
      fresh: this.fresh(city),
    };
  }

  /** How the person stands in a city: from its city service when one runs here, else as noted last. */
  private standingOf(city: KeptCity): CityStanding | undefined {
    const view = this.s.cities.get(city.did)?.now();
    if (!view?.loaded || view.me === undefined) return city.standing;
    if (view.roles.includes("coordinator")) return "coordinator";
    if (view.roles.includes("curator")) return "curator";
    if (view.resident) return "resident";
    return city.standing === "waiting" ? "waiting" : "visitor";
  }

  private fresh(city: KeptCity): boolean {
    if (city.quiet || city.did === this.shown || city.heard === undefined) return false;
    return city.heard > (city.seen ?? city.since);
  }

  /** Records written to kept cities reached this device: seen at once in the shown city, heard of in another. */
  private arrived(headers: readonly { readonly to?: string; readonly by: string; readonly at: number | bigint }[]): void {
    const me = this.ctx.get("keys")?.did();
    const latest = new Map<string, number>();
    for (const header of headers) {
      const at = Number(header.at);
      if (header.to === undefined || !Number.isFinite(at)) continue;
      // The shown city is seen whoever wrote; another city lights only for someone else's record.
      if (header.to !== this.shown && header.by === me) continue;
      latest.set(header.to, Math.max(latest.get(header.to) ?? 0, at));
    }
    if (latest.size === 0) return;
    let changed = false;
    let lit = false;
    this.s.kept = this.s.kept.map((city) => {
      const at = latest.get(city.did);
      if (at === undefined) return city;
      if (city.did === this.shown) {
        changed = true;
        return { ...city, seen: Math.max(Date.now(), at) };
      }
      if (at <= (city.heard ?? 0)) return city;
      const next = { ...city, heard: at };
      changed = true;
      if (this.fresh(next) !== this.fresh(city)) lit = true;
      return next;
    });
    if (changed) this.save();
    if (lit) this.home.emit("places/changed");
  }

  /** Every kept city looked up in the directory again; one that moved is followed. */
  private async findAll(): Promise<void> {
    for (const city of [...this.s.kept]) {
      if (this.s.stopped) return;
      await this.find(city.did).catch(() => undefined);
    }
  }

  /** A city kept in line in the background: not the one shown; the page's own, or one the person lives in or waits for. */
  private wants(city: KeptCity): boolean {
    if (!this.config.background || city.did === this.shown || city.host === undefined) return false;
    return city.did === this.own || MEMBER.has(this.standingOf(city) ?? "visitor");
  }

  private async open(city: KeptCity): Promise<void> {
    const loader = this.s.loader;
    if (!loader || city.host === undefined || this.s.groups.has(city.did) || this.s.stopped) return;
    const id = groupId(city.did);
    this.s.groups.set(city.did, city.host);
    try {
      await loader.create({
        id,
        name: "group",
        group: true,
        // Each city's link, city and sync are its own: the page's rows and the other groups do not see them.
        isolate: { link: true, city: true, sync: true },
        config: [
          { id: `${id}-link`, name: "@pol/device/link", config: { origin: city.host } },
          { id: `${id}-city`, name: "@pol/device/city", config: { city: city.did, label: city.name ?? "" } },
          { id: `${id}-sync`, name: "@pol/device/sync", config: { city: city.did } },
        ],
      } as Parameters<PolLoader["create"]>[0]);
    } catch (err) {
      this.s.groups.delete(city.did);
      this.home.logger("places").warn("could not keep %s in line: %s", city.did, err instanceof Error ? err.message : String(err));
    }
  }

  private close(did: string): void {
    if (!this.s.groups.delete(did)) return;
    try {
      this.s.loader?.remove(groupId(did));
    } catch {
      // gone already
    }
    this.s.syncs.delete(did);
    this.s.cities.delete(did);
  }

  private save(): void {
    writePlaces(storage(), this.config.key, this.s.kept);
  }
}

/** Leaves out what is undefined, so that a note does not erase what was known. */
function strip<T extends object>(x: T): Partial<T> {
  return Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) as Partial<T>;
}
