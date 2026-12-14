import { clockNow } from "@pol/app-kit";
import type { PolLoader } from "@pol/boot";
import { field, fields, type LiveFields, liveConfig, type UnwrappedLive, type Volatile } from "@pol/boot/config";
import { CITY_CARD_KEY, CITY_CARD_TYPE, cardOf } from "@pol/contract/city";
import { type CityStanding, type FoundPlace, findCity, groupId, type KeptCity, readPlaces, refOf } from "@pol/contract/places";
import type { PodKernelBridge } from "@pol/contract/pod";
import type { CityService, LinkState, SyncService } from "@pol/device";
import { DidResolver, isDid, ROLE_TYPE } from "@pol/zu";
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
    "places/changed"(): void;
  }
}

const RANK: Record<CityStanding, number> = { coordinator: 0, curator: 1, resident: 2, waiting: 3, visitor: 4 };

const MEMBER: ReadonlySet<CityStanding> = new Set(["coordinator", "curator", "resident", "waiting"]);

/** A kept city with how it stands now, for the city switcher sheet and Settings > Cities. */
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
  } catch {}
}

export interface PlacesConfig {
  readonly home: string;
  readonly current: string;
  readonly anchor?: string;
  readonly key: string;
  readonly directory: string;
  readonly dev: boolean;
  readonly background: Volatile<boolean>;
  readonly findMs: Volatile<number>;
  readonly lostMs: Volatile<number>;
}

const storage = (): Storage | undefined => {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage;
  } catch {
    return undefined;
  }
};

const { boolean: b, integer: i, string: s, volatile: v } = field;

export class PlacesService extends Service {
  static readonly about = {
    title: "Places",
    summary: "Cities saved on this device, their addresses, and background sync for cities you belong to",
    version: VERSION,
  };

  static readonly Config = fields<PlacesConfig>({
    home: s(""),
    current: s(""),
    anchor: s(""),
    key: s("pol.places"),
    directory: s("https://plc.zuzalu.ink"),
    dev: b(false),
    background: v(b(true)),
    findMs: v(i(0, 7 * 86_400_000, 6 * 3_600_000)),
    lostMs: v(i(0, 86_400_000, 300_000)),
  });

  private readonly config: UnwrappedLive<PlacesConfig>;
  private readonly home: Context;
  private readonly s = {
    anchor: "",
    unanchored: false,
    kept: [] as KeptCity[],
    syncs: new Map<string, SyncService>(),
    cities: new Map<string, CityService>(),
    groups: new Map<string, string>(),
    drainingClosed: new Set<string>(),
    loader: undefined as PolLoader | undefined,
    stopped: false,
    asked: new Map<string, number>(),
    resolver: undefined as DidResolver | undefined,
  };

  constructor(ctx: Context, rawConfig: LiveFields<PlacesConfig>) {
    super(ctx, "places");
    this.home = ctx;
    const config = liveConfig(rawConfig);
    this.config = config;
    if (config.anchor === "none") {
      this.s.unanchored = true;
      this.s.anchor = "";
    } else {
      this.s.anchor = config.anchor && isDid(config.anchor) ? config.anchor : "";
    }
    this.loadPlaces();
    this.save();
    ctx.on("store/batch", (headers) => this.arrived(headers));
    ctx.on("link/state", (state, was, origin) => {
      if (state === "down" && was !== "down") this.lost(origin);
    });
  }

  private loadPlaces(): void {
    this.s.kept = readPlaces(storage(), this.config.key);
    for (const did of [this.own, this.shown, this.s.anchor])
      if (did !== "" && !this.s.kept.some((c) => c.did === did)) this.s.kept.push({ did, since: this.now() });
    if (this.shown !== "") this.s.kept = this.s.kept.map((c) => (c.did === this.shown ? { ...c, seen: this.now() } : c));
  }

  resetSession(): void {
    if (this.config.key !== "") return;
    for (const did of [...this.s.groups.keys()]) this.close(did);
    this.s.asked.clear();
    this.s.anchor = "";
    this.s.unanchored = false;
    this.loadPlaces();
    this.home.emit("places/changed");
  }

  async *[Service.init](): AsyncGenerator<() => void, void, unknown> {
    const loader = this.ctx.get("loader") as PolLoader | undefined;
    this.s.loader = loader;
    yield () => {
      this.s.stopped = true;
      for (const did of [...this.s.groups.keys()]) this.close(did);
    };
    for (const city of this.s.kept) if (this.wants(city)) await this.open(city);
    for (const city of [...this.s.kept]) void this.readCard(city.did);
    void this.findDue();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finding = false;
    const next = (): void => {
      clearTimeout(timer);
      timer = undefined;
      const every = this.config.findMs;
      if (this.s.stopped || every <= 0) return;
      timer = setTimeout(
        () => {
          finding = true;
          void this.findDue().finally(() => {
            finding = false;
            if (!this.s.stopped) next();
          });
        },
        every * (0.75 + Math.random() / 2),
      );
    };
    next();
    this.ctx.on("loader/volatile-update", () => {
      if (this.s.stopped) return;
      for (const city of [...this.s.kept]) {
        if (this.wants(city)) void this.open(city);
        else if (this.s.groups.has(city.did)) this.close(city.did);
      }
      if (!finding) next();
    });
    yield () => clearTimeout(timer);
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
    if (prevAnchor !== "" && prevAnchor !== nextAnchor && this.s.groups.has(prevAnchor) && !this.s.drainingClosed.has(prevAnchor)) {
      const prevEntry = this.s.kept.find((c) => c.did === prevAnchor);
      if (!prevEntry || !this.wants(prevEntry)) this.close(prevAnchor);
    }
    if (nextAnchor !== "") {
      let entry = this.s.kept.find((c) => c.did === nextAnchor);
      if (!entry) {
        entry = { did: nextAnchor, since: this.now() };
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
    if (did !== this.shown && this.s.kept.find((c) => c.did === did)?.closed !== undefined) return undefined;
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
    const offLink =
      part === "sync"
        ? (service as SyncService).onLinkState((state, was, origin) => {
            if (state === "down" && was !== "down") this.lost(origin);
            this.home.emit("places/changed");
          })
        : undefined;
    this.home.emit("places/changed");
    return () => {
      offLink?.();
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
    const since = before?.since ?? found.since ?? this.now();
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
    const closingSync = before.closed === undefined && next.closed !== undefined ? this.s.syncs.get(did) : undefined;
    this.s.kept = this.s.kept.map((c) => (c.did === did ? next : c));
    this.save();
    if (this.wants(next) && !this.s.groups.has(did)) void this.open(next);
    else if (!this.wants(next) && this.s.groups.has(did)) {
      if (this.s.drainingClosed.has(did)) {
        this.home.emit("places/changed");
        return;
      }
      if (closingSync && !this.s.stopped) {
        this.s.drainingClosed.add(did);
        void closingSync
          .drainFinalReads(1_500)
          .catch(() => undefined)
          .finally(() => {
            this.s.drainingClosed.delete(did);
            const current = this.s.kept.find((c) => c.did === did);
            if (this.s.stopped || !current || !this.wants(current)) this.close(did);
          });
      } else {
        this.close(did);
      }
    }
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
    this.s.asked.set(did, this.now());
    const found = await findCity(did, { directory: this.config.directory, dev: this.config.dev, resolver: this.resolver() });
    if (!found || this.s.stopped) return found;
    const before = this.s.kept.find((c) => c.did === did);
    if (before) {
      const { did: _did, checked, closed, ...said } = found;
      this.note(did, { ...said, found: this.now(), ...(checked ? { closed: closed ?? 0 } : {}) });
      const was = this.s.groups.get(did);
      if (was !== undefined && was !== found.host) {
        this.close(did);
        const now = this.s.kept.find((c) => c.did === did);
        if (now && this.wants(now)) await this.open(now);
      }
    }
    return found;
  }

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

  private standingOf(city: KeptCity): CityStanding | undefined {
    const view = this.s.cities.get(city.did)?.now();
    if (!view?.loaded || view.me === undefined) return city.standing;
    if (view.roles.includes("coordinator")) return "coordinator";
    if (view.roles.includes("curator")) return "curator";
    if (view.resident) return "resident";
    const sync = this.syncOf(city.did);
    if (sync && !sync.hasSynced({ to: city.did, type: ROLE_TYPE })) return city.standing;
    return city.standing === "waiting" ? "waiting" : "visitor";
  }

  private fresh(city: KeptCity): boolean {
    if (city.quiet || city.closed !== undefined || city.did === this.shown || city.heard === undefined) return false;
    return city.heard > (city.seen ?? city.since);
  }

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
      if (
        header.type === CITY_CARD_TYPE &&
        header.key === CITY_CARD_KEY &&
        header.by === header.to &&
        this.s.kept.some((c) => c.did === header.by)
      )
        void this.readCard(header.by);
      const at = Number(header.at);
      if (header.to === undefined || !Number.isFinite(at)) continue;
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
        return { ...city, seen: Math.max(this.now(), at) };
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
    if (store && typeof store.resolverFor === "function") {
      return store.resolverFor(this.config.directory, this.config.dev);
    }
    if (store?.resolver && store.directory.replace(/\/$/, "") === this.config.directory.replace(/\/$/, "")) {
      return store.resolver;
    }
    this.s.resolver ??= new DidResolver({ directory: this.config.directory.replace(/\/$/, ""), dev: this.config.dev, refreshMs: 0 });
    return this.s.resolver;
  }

  private now(): number {
    return clockNow(this.home.get("clock"));
  }

  private async findDue(): Promise<void> {
    const findMs = this.config.findMs;
    const due = this.now() - findMs;
    for (const city of [...this.s.kept]) {
      if (this.s.stopped) return;
      if (findMs > 0 && city.found !== undefined && city.found > due) continue;
      await this.find(city.did).catch(() => undefined);
    }
  }

  private lost(origin: string): void {
    if (this.s.stopped) return;
    const now = this.now();
    for (const city of this.s.kept) {
      if (city.host !== origin || now - (this.s.asked.get(city.did) ?? Number.NEGATIVE_INFINITY) < this.config.lostMs) continue;
      void this.find(city.did).catch(() => undefined);
    }
  }

  private async readCard(did: string): Promise<void> {
    const store = this.home.get("store");
    if (!store || this.s.stopped) return;
    const held = await store.localQuery({ by: did, to: did, type: CITY_CARD_TYPE, key: CITY_CARD_KEY }).catch(() => []);
    const card = cardOf(held.find((r) => r.header.by === did)?.body);
    if (card !== undefined && !this.s.stopped) this.note(did, { closed: card.closed ?? 0 });
  }

  private wants(city: KeptCity): boolean {
    if (!this.config.background || city.did === this.shown || city.host === undefined || city.closed !== undefined) return false;
    return city.did === this.own || (!this.s.unanchored && city.did === this.s.anchor) || MEMBER.has(this.standingOf(city) ?? "visitor");
  }

  private async open(city: KeptCity): Promise<void> {
    const loader = this.s.loader;
    if (!loader || city.host === undefined || this.s.groups.has(city.did) || this.s.stopped) return;
    const id = groupId(city.did);
    this.s.groups.set(city.did, city.host);
    const linkRow = Object.values(loader.store).find((entry) => entry.options.name === "@pol/device/link");
    const syncRow = Object.values(loader.store).find((entry) => entry.options.name === "@pol/device/sync");
    const baseLink =
      linkRow?.options.config !== null && typeof linkRow?.options.config === "object" && !Array.isArray(linkRow.options.config)
        ? { ...(linkRow.options.config as Record<string, unknown>) }
        : {};
    delete baseLink.origin;
    const baseSync =
      syncRow?.options.config !== null && typeof syncRow?.options.config === "object" && !Array.isArray(syncRow.options.config)
        ? { ...(syncRow.options.config as Record<string, unknown>) }
        : {};
    delete baseSync.city;
    delete baseSync.bootKickMs;
    try {
      await loader.create({
        id,
        name: "group",
        group: true,
        isolate: { link: true, city: true, sync: true },
        config: [
          { id: `${id}-link`, name: "@pol/device/link", config: { ...baseLink, origin: city.host } },
          { id: `${id}-city`, name: "@pol/device/city", config: { city: city.did, label: city.name ?? "" } },
          { id: `${id}-sync`, name: "@pol/device/sync", config: { ...baseSync, city: city.did } },
        ],
      } as Parameters<PolLoader["create"]>[0]);
    } catch (err) {
      this.s.groups.delete(city.did);
      this.home.logger("places").warn("could not keep %s in line: %s", city.did, err instanceof Error ? err.message : String(err));
    }
  }

  private close(did: string): void {
    this.s.drainingClosed.delete(did);
    if (!this.s.groups.delete(did)) return;
    try {
      this.s.loader?.remove(groupId(did));
    } catch {}
    this.s.syncs.delete(did);
    this.s.cities.delete(did);
  }

  private save(): void {
    writePlaces(storage(), this.config.key, this.s.kept);
  }
}

function strip<T extends object>(x: T): Partial<T> {
  return Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) as Partial<T>;
}
