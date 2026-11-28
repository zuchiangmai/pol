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
//
// A city whose card says it is closed (zumind 0184: the card on this device,
// or its host's pol-city) is listed last, lights no dot and gets no group of
// its own, but when it carries the person's own records (the sync anchor):
// what this device holds of it stays, and it is only viewed.

import type { PolLoader } from "@pol/boot";
import { field, fields } from "@pol/boot/config";
import { CITY_CARD_KEY, CITY_CARD_TYPE, cardOf } from "@pol/contract/city";
import { type CityStanding, type FoundPlace, findCity, groupId, type KeptCity, readPlaces, refOf } from "@pol/contract/places";
import type { PodKernelBridge } from "@pol/contract/pod";
import type { CityService, LinkState, SyncService } from "@pol/device";
import { DidResolver, isDid } from "@pol/zu";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

export {
  type CityStanding,
  cityInPath,
  didOfRef,
  type FindOptions,
  type FoundPlace,
  findCity,
  groupId,
  type KeptCity,
  readPlaces,
  refOf,
} from "@pol/contract/places";

declare module "cordis" {
  interface Context {
    places: PlacesService;
  }
  interface Events {
    /** A run event: the cities kept, where one is, how the person stands in one, or a dot changed. */
    "places/changed"(): void;
  }
}

const RANK: Record<CityStanding, number> = { coordinator: 0, curator: 1, resident: 2, waiting: 3, visitor: 4 };

/** Standings whose city is kept in line in the background while another city is shown. */
const MEMBER: ReadonlySet<CityStanding> = new Set(["coordinator", "curator", "resident", "waiting"]);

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

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

function writePlaces(storage: Storage | undefined, key: string, list: readonly KeptCity[]): void {
  if (key === "") return;
  try {
    storage?.setItem(key, JSON.stringify(list));
  } catch {
    // no storage: the list lives as long as the page
  }
}

export interface PlacesConfig {
  /** The page's own city: the one whose host serves the page. Empty: none. */
  readonly home: string;
  /** The city the page shows; empty: the page's own. */
  readonly current: string;
  /** First-city sync anchor (`homeCity` DID) carrying unaddressed personal records (`me/box`). Empty: falls back to `own`. */
  readonly anchor?: string;
  /** Where the kept cities are, in this site's localStorage. */
  readonly key: string;
  /** The did:zu directory where a city's host is found. */
  readonly directory: string;
  /** Accept http hosts and did:web:localhost, for development. */
  readonly dev: boolean;
  /** Keep the cities the person lives in in line in the background, each in a group of its own. */
  readonly background: boolean;
  /**
   * How long what was found of a kept city is used before it is looked up again, so a city that moved is followed;
   * each wait is spread by up to a quarter either way, so that pages do not ask together. A city whose link goes down
   * is looked up at once, at most once in `lostMs`. 0: every kept city is looked up at the start only.
   */
  readonly findMs: number;
  /** How long after a city was looked up its link going down does not look it up again. */
  readonly lostMs: number;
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
    anchor: field.string(""),
    key: field.string("pol.places"),
    directory: field.string("https://plc.zuzalu.ink"),
    dev: field.boolean(false),
    background: field.boolean(true),
    findMs: field.integer(0, 7 * 86_400_000, 6 * 3_600_000),
    lostMs: field.integer(0, 86_400_000, 300_000),
  });

  private readonly config: PlacesConfig;
  /** The context this service was made in: its events and its groups belong to it, not to a caller. */
  private readonly home: Context;
  // One object for what changes, so that a call made for another plugin reads and writes the same state.
  private readonly s = {
    anchor: "",
    unanchored: false,
    kept: [] as KeptCity[],
    syncs: new Map<string, SyncService>(),
    cities: new Map<string, CityService>(),
    /** Cities with a group of their own on this page, by DID, with the host the group was made for. */
    groups: new Map<string, string>(),
    loader: undefined as PolLoader | undefined,
    stopped: false,
    asked: new Map<string, number>(),
    resolver: undefined as DidResolver | undefined,
  };

  constructor(ctx: Context, config: PlacesConfig) {
    super(ctx, "places");
    this.home = ctx;
    this.config = config;
    if (config.anchor === "none") {
      this.s.unanchored = true;
      this.s.anchor = "";
    } else {
      this.s.anchor = config.anchor && isDid(config.anchor) ? config.anchor : "";
    }
    this.s.kept = readPlaces(storage(), config.key);
    for (const did of [this.own, this.shown, this.s.anchor])
      if (did !== "" && !this.s.kept.some((c) => c.did === did)) this.s.kept.push({ did, since: Date.now() });
    // The shown city is looked at from now on.
    if (this.shown !== "") this.s.kept = this.s.kept.map((c) => (c.did === this.shown ? { ...c, seen: Date.now() } : c));
    this.save();
    // Records arriving for a city, a batch at a time: the shown one is seen as they come; another one may light its
    // dot. One write of the list for a batch, not one for each record (a first reading brings thousands).
    ctx.on("store/batch", (headers) => this.arrived(headers));
    ctx.on("link/state", (state, was, origin) => {
      if (state === "down" && was !== "down") this.lost(origin);
    });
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
    // Whether a kept city closed, from the cards this device holds.
    for (const city of [...this.s.kept]) void this.readCard(city.did);
    void this.findDue();
    if (this.config.findMs > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const next = (): void => {
        timer = setTimeout(
          () => void this.findDue().finally(() => !this.s.stopped && next()),
          this.config.findMs * (0.75 + Math.random() / 2),
        );
      };
      next();
      yield () => clearTimeout(timer);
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

  /** First-city sync endpoint (`homeCity`) carrying unaddressed personal records (`me/box`), or `""` when unanchored. */
  get anchor(): string {
    if (this.s.unanchored) return "";
    return this.s.anchor || this.own || this.shown;
  }

  /** Updates the sync anchor (`"did:..."` or `""` when unanchored), retiring unused groups and opening the new anchor's group. */
  setAnchor(did: string): void {
    if (did !== "" && !isDid(did)) return;
    const nextUnanchored = did === "";
    const nextAnchor = did === "" ? "" : did;
    if (this.s.unanchored === nextUnanchored && this.s.anchor === nextAnchor) return;
    const prevAnchor = this.s.anchor;
    this.s.unanchored = nextUnanchored;
    this.s.anchor = nextAnchor;
    if (prevAnchor !== "" && prevAnchor !== nextAnchor && this.s.groups.has(prevAnchor)) {
      const prevEntry = this.s.kept.find((c) => c.did === prevAnchor);
      if (!prevEntry || !this.wants(prevEntry)) this.close(prevAnchor);
    }
    if (nextAnchor !== "") {
      let entry = this.s.kept.find((c) => c.did === nextAnchor);
      if (!entry) {
        entry = { did: nextAnchor, since: Date.now() };
        this.s.kept = [...this.s.kept, entry];
        this.save();
      }
      if (this.wants(entry) && !this.s.groups.has(nextAnchor)) void this.open(entry);
      else if (entry.host === undefined && !this.s.stopped) void this.find(nextAnchor).catch(() => undefined);
    }
    this.home.emit("places/changed");
  }

  /**
   * The kept cities, in V0.2's order (city-core.js homeOf): the ones the person runs, lives in, waits for, visited;
   * each by when first kept. The closed ones come last, in the same order among them.
   */
  list(): Place[] {
    return this.s.kept
      .map((city) => this.place(city))
      .sort(
        (a, b) =>
          Number(a.closed !== undefined) - Number(b.closed !== undefined) ||
          RANK[a.standing ?? "visitor"] - RANK[b.standing ?? "visitor"] ||
          a.since - b.since,
      );
  }

  get(did: string): Place | undefined {
    const city = this.s.kept.find((c) => c.did === did);
    return city && this.place(city);
  }

  /**
   * Which city's sync carries a record or query set written to `to`: that city when `to` is specified;
   * when `to === undefined` (personal records and `me/box`), BOTH reads and writes route consistently
   * to the account's first-city sync anchor (`this.anchor`).
   */
  carrier(to: string | undefined, _write: boolean): string {
    return to ?? this.anchor;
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

  /**
   * Notes what the page learned of a city: its name, how the person stands there, no dot, when it was closed (`closed:
   * 0` says it is open).
   */
  note(did: string, said: Partial<Pick<KeptCity, "name" | "about" | "standing" | "quiet" | "handle" | "host" | "closed" | "found">>): void {
    const before = this.s.kept.find((c) => c.did === did);
    if (!before) return;
    const { closed: _closed, ...merged } = { ...before, ...strip(said) };
    const closed = said.closed === undefined ? before.closed : said.closed > 0 ? said.closed : undefined;
    const next: KeptCity = closed === undefined ? merged : { ...merged, closed };
    if (JSON.stringify(next) === JSON.stringify(before)) return;
    this.s.kept = this.s.kept.map((c) => (c.did === did ? next : c));
    this.save();
    if (this.wants(next) && !this.s.groups.has(did)) void this.open(next);
    else if (!this.wants(next) && this.s.groups.has(did)) this.close(did);
    this.home.emit("places/changed");
  }

  /** Forgets a city on this device: not the page's own, the one shown, or an active sync anchor. Its records stay until cleared. */
  remove(did: string): boolean {
    if (did === this.own || did === this.shown || (!this.s.unanchored && this.s.anchor !== "" && did === this.s.anchor)) return false;
    this.close(did);
    this.s.kept = this.s.kept.filter((c) => c.did !== did);
    this.save();
    (this.home.get("pod") as PodKernelBridge | undefined)?.noteCityRemoved(did);
    this.home.emit("places/changed");
    return true;
  }

  /** Looks a city up in the directory now (FoundPlace), and keeps what it says when the city is kept. */
  async find(did: string): Promise<FoundPlace | undefined> {
    this.s.asked.set(did, Date.now());
    const found = await findCity(did, { directory: this.config.directory, dev: this.config.dev, resolver: this.resolver() });
    if (!found || this.s.stopped) return found;
    const before = this.s.kept.find((c) => c.did === did);
    if (before) {
      const { did: _did, checked, closed, ...said } = found;
      // A host that answered says whether the city is closed; one that did not says nothing of it.
      this.note(did, { ...said, found: Date.now(), ...(checked ? { closed: closed ?? 0 } : {}) });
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
    if (city.quiet || city.closed !== undefined || city.did === this.shown || city.heard === undefined) return false;
    return city.heard > (city.seen ?? city.since);
  }

  /** Records written to kept cities reached this device: seen at once in the shown city, heard of in another. */
  private arrived(
    headers: readonly {
      readonly to?: string;
      readonly by: string;
      readonly type: string;
      readonly key: string;
      readonly at: number | bigint;
    }[],
  ): void {
    const me = this.ctx.get("keys")?.did();
    const latest = new Map<string, number>();
    for (const header of headers) {
      // A kept city signed its card again: it may have closed, or opened again.
      if (
        header.type === CITY_CARD_TYPE &&
        header.key === CITY_CARD_KEY &&
        header.by === header.to &&
        this.s.kept.some((c) => c.did === header.by)
      )
        void this.readCard(header.by);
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

  private resolver(): DidResolver {
    const store = this.home.get("store");
    if (store?.resolver && store.directory === this.config.directory) return store.resolver;
    this.s.resolver ??= new DidResolver({ directory: this.config.directory, dev: this.config.dev, refreshMs: 0 });
    return this.s.resolver;
  }

  private async findDue(): Promise<void> {
    const due = Date.now() - this.config.findMs;
    for (const city of [...this.s.kept]) {
      if (this.s.stopped) return;
      if (this.config.findMs > 0 && city.found !== undefined && city.found > due) continue;
      await this.find(city.did).catch(() => undefined);
    }
  }

  private lost(origin: string): void {
    if (this.s.stopped) return;
    const now = Date.now();
    for (const city of this.s.kept) {
      if (city.host !== origin || now - (this.s.asked.get(city.did) ?? Number.NEGATIVE_INFINITY) < this.config.lostMs) continue;
      void this.find(city.did).catch(() => undefined);
    }
  }

  /**
   * When the city's card on this device says it was closed, noted (zumind 0184). Read from this device alone, so a
   * page with no network knows it as well.
   */
  private async readCard(did: string): Promise<void> {
    const store = this.home.get("store");
    if (!store || this.s.stopped) return;
    const held = await store.localQuery({ by: did, to: did, type: CITY_CARD_TYPE, key: CITY_CARD_KEY }).catch(() => []);
    const card = cardOf(held.find((r) => r.header.by === did)?.body);
    // No card here says nothing of it: the city's host may still say (find).
    if (card !== undefined && !this.s.stopped) this.note(did, { closed: card.closed ?? 0 });
  }

  /**
   * A city kept in line in the background: not the one shown; the page's own, the account's sync anchor, or one the
   * person lives in or waits for. A closed city only when it is the sync anchor, which carries the person's own records.
   */
  private wants(city: KeptCity): boolean {
    if (!this.config.background || city.did === this.shown || city.host === undefined || city.closed !== undefined) return false;
    return city.did === this.own || (!this.s.unanchored && city.did === this.s.anchor) || MEMBER.has(this.standingOf(city) ?? "visitor");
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
