import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Cid, decodeHeader, type Header, type Held, HOLD_BACK_MS, isDid, isHeldBack, type Lookup, toHex } from "@pol/zu";
import { discardBodiesAndBlobs } from "./blobs.ts";
import { Catalog, type CatalogFilter } from "./catalog.ts";
import type { LiveBus } from "./live.ts";
import { PersonStore, personDir, type StoreRoom } from "./person.ts";

/**
 * How many person databases a storage keeps open when told nothing (records Config `maxOpenStores`): 12,000 of
 * pol.service's 65,536 file descriptors, the rest for connections. A question across more people than this opens and
 * closes stores as it goes.
 */
export const DEFAULT_MAX_OPEN_STORES = 4000;
/** How many people the host takes on at once when told nothing (records Config `newPeopleBurst`). */
export const DEFAULT_NEW_PEOPLE_BURST = 600;
/** How many people an hour the host takes on after that when told nothing (records Config `newPeoplePerHour`). */
export const DEFAULT_NEW_PEOPLE_PER_HOUR = 1200;

const STEP = 200;
const MAX_ALARM_DELAY_MS = 2_147_483_647;

export type ReleaseListener = (header: Header, cid: Cid) => void;

export interface StorageOptions {
  /** The most person databases open at once; past it the least recently used one closes. */
  readonly maxOpenStores?: number;
  /** How many people the host holds nothing of yet it takes on at once. */
  readonly newPeopleBurst?: number;
  /** How many such people an hour it takes on once those are used. */
  readonly newPeoplePerHour?: number;
  /** The host's clock in milliseconds, used for hold-back release and new-person allowance. */
  readonly now?: () => number;
  /** Told of each held-back record once the clock reaches `at - HOLD_BACK_MS`. */
  readonly onReleased?: ReleaseListener;
  /** Told how bringing the catalog up to the stores goes. */
  readonly log?: (line: string) => void;
}

interface Path {
  readonly by: string;
  readonly type: string;
  readonly key: string;
}

interface Write {
  readonly stores: PersonStore[];
  readonly paths: Map<string, Path>;
  readonly added: Cid[];
  readonly after: (() => void)[];
}

const pathKey = (p: Path): string => `${p.by}\u0000${p.type}\u0000${p.key}`;

class Allowance {
  private readonly burst: number;
  private readonly perHour: number;
  private readonly now: () => number;
  private left: number;
  private at: number;

  constructor(burst: number, perHour: number, now: () => number) {
    this.burst = burst;
    this.perHour = perHour;
    this.now = now;
    this.left = burst;
    this.at = now();
  }

  take(): boolean {
    const t = this.now();
    this.left = Math.min(this.burst, this.left + (Math.max(0, t - this.at) * this.perHour) / 3_600_000);
    this.at = t;
    if (this.left < 1) return false;
    this.left -= 1;
    return true;
  }
}

/**
 * All the person stores of a host under one root folder, and the city-wide catalog beside them (catalog.ts), which
 * answers questions across people and says which stores to open; nothing on a request path walks every store.
 *
 * Writing: a write (one delivery, say) is one transaction on each database it changes, the person stores committed
 * first and the catalog last, so a host stopped in between holds records the catalog lacks, never the reverse.
 *
 * Start-up: each store's extent (largest rowid, number of headers) is compared with the catalog's mark for it and
 * only what lies past the mark is taken in; a store that disagrees otherwise (the machine lost the last writes of one
 * file) is taken in again whole. After a clean close only stores that came or went are looked at. The catalog is
 * filled from every store only when it is new, of an older layout, or a fill did not finish.
 *
 * Durability: every file is WAL with `synchronous = NORMAL`. A killed process loses nothing; losing power can drop
 * the commits since the last checkpoint, never leave a broken file. A record answered `ok` and lost that way is kept
 * by its writer's device, and the next `zu-diff` that finds the host lacking it queues it again; only a record the
 * city signed on the host that no device fetched yet is gone. The daily snapshot (scripts/data-backup.ts) bounds that.
 *
 * Open files: at most `maxOpenStores` person databases are open; the least recently used one closes when another
 * opens, unless a transaction or an iteration holds it. Someone the host holds nothing of gets a store only within
 * the new people's allowance (`newPeopleBurst`, `newPeoplePerHour`); past it the record is `busy`.
 */
export class Storage {
  readonly root: string;
  readonly catalog: Catalog;
  /** The host's clock in milliseconds. */
  readonly now: () => number;
  private readonly handles = new Map<string, PersonStore>();
  private readonly recent = new Set<PersonStore>();
  private readonly maxOpenStores: number;
  private readonly newPeople: Allowance;
  private writing: Write | undefined;
  private closed = false;
  private readonly room: StoreRoom;
  private readonly releaseListeners = new Set<ReleaseListener>();
  private readonly liveBuses = new Set<LiveBus>();
  private readonly deferredReleases = new Map<string, { readonly lives: Set<LiveBus>; readonly kepts: Set<ReleaseListener> }>();
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private armedReleaseAt: number | undefined;

  constructor(root: string, options: StorageOptions = {}) {
    this.root = root;
    this.now = options.now ?? Date.now;
    if (options.onReleased) this.releaseListeners.add(options.onReleased);
    this.maxOpenStores = options.maxOpenStores ?? DEFAULT_MAX_OPEN_STORES;
    this.newPeople = new Allowance(
      options.newPeopleBurst ?? DEFAULT_NEW_PEOPLE_BURST,
      options.newPeoplePerHour ?? DEFAULT_NEW_PEOPLE_PER_HOUR,
      this.now,
    );
    this.catalog = new Catalog(join(root, "catalog.sqlite"));
    const catalog = this.catalog;
    this.room = {
      catalog,
      use: (store) => this.use(store),
      write: (work) => this.write(work),
      enlist: (store) => {
        const w = this.writing;
        if (!w || w.stores.includes(store)) return;
        store.begin();
        w.stores.push(store);
      },
      added: (_store, cid, bytes, header, seq) => {
        if (catalog.add(cid, bytes, header, seq)) this.note(cid, header);
      },
    };
    this.bringUp(options.log ?? (() => undefined));
    this.syncHeldBackAlarm();
  }

  /** Subscribes `listener` to records that mature out of 5-minute hold-back; returns an unsubscribe function. */
  onReleased(listener: ReleaseListener): () => void {
    this.releaseListeners.add(listener);
    return () => {
      this.releaseListeners.delete(listener);
    };
  }

  /** Binds `live` so held-back records publish onto `zu-live` once their time arrives; returns an unbind function. */
  bindLive(live: LiveBus): () => void {
    this.liveBuses.add(live);
    return () => {
      this.liveBuses.delete(live);
    };
  }

  /** Remembers per-delivery `live` and `kept` callbacks for a newly accepted held-back record until it matures. */
  deferRelease(cid: Cid, live?: LiveBus, kept?: ReleaseListener): void {
    if (!live && !kept) return;
    const key = cid.toString();
    let entry = this.deferredReleases.get(key);
    if (!entry) {
      entry = { lives: new Set(), kepts: new Set() };
      this.deferredReleases.set(key, entry);
    }
    if (live) entry.lives.add(live);
    if (kept) entry.kepts.add(kept);
  }

  private use(store: PersonStore): void {
    if (this.closed) throw new Error("the record storage is closed");
    this.recent.delete(store);
    this.recent.add(store);
    if (this.recent.size <= this.maxOpenStores) return;
    for (const other of this.recent) {
      if (this.recent.size <= this.maxOpenStores) break;
      if (other !== store && other.shut()) this.recent.delete(other);
    }
  }

  /** How many person databases are open now. */
  openCount(): number {
    let n = 0;
    for (const store of this.recent) if (store.isOpen) n++;
    return n;
  }

  /**
   * Runs `work` as one write: each person store it changes commits once, then the catalog, with `current` worked
   * out again for every path the write touched. A write inside a write is part of the outer one. Nothing is kept
   * when `work` throws.
   */
  write<T>(work: () => T, nowMs = this.now()): T {
    if (this.writing) return work();
    const w: Write = { stores: [], paths: new Map(), added: [], after: [] };
    this.writing = w;
    this.catalog.begin();
    let out: T;
    try {
      out = work();
      for (const dep of this.catalog.dependents(w.added)) w.paths.set(pathKey(dep), dep);
      this.syncPaths(w.paths.values(), nowMs);
    } catch (err) {
      this.writing = undefined;
      for (const store of w.stores) store.rollback();
      this.catalog.rollback();
      throw err;
    }
    this.writing = undefined;
    let done = 0;
    try {
      for (const store of w.stores) {
        store.commit();
        done++;
      }
      this.catalog.commit();
    } catch (err) {
      for (const store of w.stores.slice(done)) store.rollback();
      this.catalog.rollback();
      this.write(() => {
        for (const store of w.stores.slice(0, done)) this.takeIn(store, false, false);
      });
      throw err;
    }
    this.syncHeldBackAlarm();
    for (const after of w.after) after();
    return out;
  }

  /** Runs `fn` once the write under way has committed; now, when none is. Not run when the write is undone. */
  afterWrite(fn: () => void): void {
    if (this.writing) this.writing.after.push(fn);
    else fn();
  }

  private note(cid: Cid, h: Header): void {
    const w = this.writing;
    if (!w) return;
    const path = { by: h.by, type: h.type, key: h.key };
    w.paths.set(pathKey(path), path);
    w.added.push(cid);
  }

  private syncPaths(paths: Iterable<Path>, nowMs = this.now()): void {
    const sorted = [...paths].sort((a, b) => (a.by < b.by ? -1 : a.by > b.by ? 1 : 0));
    for (const { by, type, key } of sorted) this.existing(by)?.syncCurrentPath(type, key, this.lookup, nowMs);
  }

  /** Releases held-back records whose `at - HOLD_BACK_MS <= nowMs`, updating `current` and firing release listeners. */
  releaseHeldBack(nowMs = this.now()): { cid: Cid; header: Header }[] {
    if (this.closed || !this.catalog.hasMaturedHeldBack(nowMs)) return [];
    const nowInt = Math.trunc(nowMs);
    const maxActiveAt = BigInt(nowInt) + BigInt(HOLD_BACK_MS);
    const releasedByCid = new Map<string, { cid: Cid; header: Header }>();

    this.write(() => {
      const matured = this.catalog.maturedHeldBackPaths(nowInt);
      if (matured.length === 0) {
        this.catalog.refreshHeldBack();
        return;
      }
      for (const { by, type, key, minAt } of matured) {
        const p = { by, type, key };
        this.writing?.paths.set(pathKey(p), p);
        const store = this.existing(by);
        if (!store) {
          this.catalog.setHeldBackPath(by, type, key, undefined);
          continue;
        }
        for (const item of store.maturedAtPath(type, key, minAt, maxActiveAt)) {
          releasedByCid.set(item.cid.toString(), item);
        }
      }
      const maturedCids: Cid[] = [];
      for (const { cid, header } of releasedByCid.values()) {
        maturedCids.push(cid);
        this.catalog.touchVersion(header.to ?? null, header.type);
        const store = this.existing(header.by);
        if (!store) continue;
        if (header.body === null) {
          this.applyActiveRemoval(store, header, cid, nowInt);
        } else if (this.isRemovedAfterActive(store, cid, header, nowInt)) {
          discardBodiesAndBlobs(this, store, [cid]);
        }
      }
      for (const dep of this.catalog.dependents(maturedCids)) {
        this.writing?.paths.set(pathKey(dep), dep);
      }
    }, nowInt);

    const released = [...releasedByCid.values()];
    if (released.length > 0) {
      this.afterWrite(() => {
        this.notifyReleased(released);
      });
    }
    return released;
  }

  private notifyReleased(released: readonly { cid: Cid; header: Header }[]): void {
    for (const { cid, header } of released) {
      const id = cid.toString();
      const deferred = this.deferredReleases.get(id);
      this.deferredReleases.delete(id);

      const lives = new Set<LiveBus>(this.liveBuses);
      if (deferred) for (const l of deferred.lives) lives.add(l);
      for (const l of lives) l.publish(cid, header);

      const listeners = new Set<ReleaseListener>(this.releaseListeners);
      if (deferred) for (const fn of deferred.kepts) listeners.add(fn);
      for (const fn of listeners) fn(header, cid);
    }
  }

  private clearHeldBackAlarm(): void {
    if (this.releaseTimer !== undefined) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = undefined;
    }
    this.armedReleaseAt = undefined;
  }

  private syncHeldBackAlarm(): void {
    const earliest = this.closed ? undefined : this.catalog.earliestHeldBackReleaseAt();
    if (earliest === undefined) {
      this.clearHeldBackAlarm();
      return;
    }
    if (this.armedReleaseAt === earliest && this.releaseTimer !== undefined) return;
    this.clearHeldBackAlarm();
    this.armedReleaseAt = earliest;
    const nowInt = Math.trunc(this.now());
    const wait =
      earliest > nowInt
        ? Math.min(MAX_ALARM_DELAY_MS, earliest - nowInt)
        : this.catalog.hasMaturedHeldBack(nowInt)
          ? 0
          : MAX_ALARM_DELAY_MS;
    const timer = setTimeout(() => {
      this.releaseTimer = undefined;
      this.armedReleaseAt = undefined;
      if (this.closed) return;
      this.releaseHeldBack();
      this.syncHeldBackAlarm();
    }, wait);
    timer.unref();
    this.releaseTimer = timer;
  }

  /** Whether an active (non-held-back) removal at `(h.type, h.key)` follows `cid`. */
  isRemovedAfterActive(store: PersonStore, cid: Cid, h: Header, nowMs = this.now()): boolean {
    const followers = this.catalog.followers(cid);
    if (followers.size === 0) return false;
    const nowInt = Math.trunc(nowMs);
    return store
      .atPath(h.type, h.key)
      .some((r) => r.header.body === null && !isHeldBack(r.header.at, nowInt) && followers.has(toHex(r.cid.bytes)));
  }

  /** Discards bodies and blobs of active records at `(removal.type, removal.key)` followed by `removal`. */
  applyActiveRemoval(store: PersonStore, removal: Header, cid: Cid, nowMs = this.now()): void {
    const nowInt = Math.trunc(nowMs);
    const atPath: Held[] = store.atPath(removal.type, removal.key).filter((r) => !r.cid.equals(cid) && !isHeldBack(r.header.at, nowInt));
    const want = new Map(atPath.map((r) => [r.cid.toString(), r.cid]));
    const found: Cid[] = [];
    const seen = new Set<string>();
    const stack = [...removal.prev];
    while (stack.length > 0 && found.length < want.size) {
      const id = (stack.pop() as Cid).toString();
      if (seen.has(id)) continue;
      seen.add(id);
      const match = want.get(id);
      if (match) found.push(match);
      const rec = this.activeLookup(id, nowInt);
      if (rec) stack.push(...rec.prev);
    }
    if (found.length > 0) discardBodiesAndBlobs(this, store, found);
  }

  private bringUp(log: (line: string) => void): void {
    const started = Date.now();
    const catalog = this.catalog;
    const dids = this.dids();
    let lastSaid = started;
    const progress = (done: number, of: number, what: string): void => {
      if (Date.now() - lastSaid < 5000) return;
      lastSaid = Date.now();
      log(`catalog: ${what} ${done} of ${of} people (${Math.round((lastSaid - started) / 1000)} s)`);
    };
    if (catalog.fresh) {
      for (let i = 0; i < dids.length; i += STEP) {
        this.write(() => {
          for (const did of dids.slice(i, i + STEP)) {
            const store = this.person(did);
            for (const row of store.keptAfter(0)) catalog.add(row.cid, row.bytes, row.header, row.seq);
            catalog.holdBlobs(did, store.referredBlobs());
          }
        });
        progress(Math.min(i + STEP, dids.length), dids.length, "filled from");
      }
      for (let i = 0; i < dids.length; i += STEP) {
        const nowMs = this.now();
        this.write(() => {
          for (const did of dids.slice(i, i + STEP)) {
            const store = this.person(did);
            for (const { type, key } of store.paths()) store.syncCurrentPath(type, key, this.lookup, nowMs);
          }
        }, nowMs);
        progress(Math.min(i + STEP, dids.length), dids.length, "worked out the current records of");
      }
      catalog.filled();
      log(`catalog: filled from ${dids.length} people in ${Date.now() - started} ms`);
      return;
    }
    const onDisk = new Set(dids);
    const gone = catalog.marked().filter((did) => !onDisk.has(did));
    const look = catalog.clean ? dids.filter((did) => catalog.mark(did) === undefined) : dids;
    let again = 0;
    let taken = 0;
    for (let i = 0; i < look.length; i += STEP) {
      this.write(() => {
        for (const did of look.slice(i, i + STEP)) {
          const step = this.takeIn(this.person(did), !catalog.clean, true);
          taken += step.taken;
          if (step.again) again++;
        }
      });
      progress(Math.min(i + STEP, look.length), look.length, "compared");
    }
    if (gone.length > 0)
      this.write(() => {
        for (const did of gone) for (const dep of catalog.forget(did)) this.writing?.paths.set(pathKey(dep), dep);
      });
    if (!catalog.clean || look.length > 0 || gone.length > 0)
      log(
        `catalog: ${catalog.clean ? "closed cleanly" : "not closed cleanly"}; compared ${look.length} of ${dids.length} people, ` +
          `took in ${taken} records, took ${again} people in again, dropped ${gone.length} gone, in ${Date.now() - started} ms`,
      );
  }

  private takeIn(store: PersonStore, blobs: boolean, whole: boolean): { taken: number; again: boolean } {
    const catalog = this.catalog;
    const did = store.did;
    const have = store.extent();
    let mark = catalog.mark(did) ?? { top: 0, n: 0 };
    let taken = 0;
    if (have.top > mark.top && have.n > mark.n) {
      for (const row of store.keptAfter(mark.top)) {
        if (!catalog.add(row.cid, row.bytes, row.header, row.seq)) continue;
        this.note(row.cid, row.header);
        taken++;
      }
      mark = catalog.mark(did) ?? { top: 0, n: 0 };
    }
    if ((have.top === mark.top && have.n === mark.n) || !whole) {
      if (blobs || taken > 0) catalog.holdBlobs(did, store.referredBlobs());
      return { taken, again: false };
    }
    for (const dep of catalog.forget(did)) this.writing?.paths.set(pathKey(dep), dep);
    taken = 0;
    for (const row of store.keptAfter(0)) {
      if (!catalog.add(row.cid, row.bytes, row.header, row.seq)) continue;
      this.note(row.cid, row.header);
      taken++;
    }
    catalog.holdBlobs(did, store.referredBlobs());
    return { taken, again: true };
  }

  /** The store of a person, created on first write. */
  person(did: string): PersonStore {
    let store = this.handles.get(did);
    if (!store) {
      store = new PersonStore(this.root, did, this.room);
      this.handles.set(did, store);
    }
    return store;
  }

  /** The store of a person, if the host holds anything of theirs. */
  existing(did: string): PersonStore | undefined {
    const store = this.handles.get(did);
    if (store) return store;
    return existsSync(personDir(this.root, did)) ? this.person(did) : undefined;
  }

  /**
   * Whether a record of this person may be kept now: the host holds their store already, or it may make one. A
   * person the host holds nothing of takes one of the new people's allowance (`newPeopleBurst`, `newPeoplePerHour`).
   */
  admits(did: string): boolean {
    return this.existing(did) !== undefined || this.newPeople.take();
  }

  /** Every person the host holds records of. */
  dids(): string[] {
    const actors = join(this.root, "actors");
    if (!existsSync(actors)) return [];
    const out: string[] = [];
    for (const prefix of readdirSync(actors, { withFileTypes: true })) {
      if (!prefix.isDirectory()) continue;
      for (const did of readdirSync(join(actors, prefix.name), { withFileTypes: true })) {
        if (did.isDirectory() && isDid(did.name)) out.push(did.name);
      }
    }
    return out.sort();
  }

  /** Every person store. Walks the whole disk: not for request paths. */
  stores(): PersonStore[] {
    return this.dids().map((did) => this.person(did));
  }

  private storesOf(dids: Iterable<string>): PersonStore[] {
    const out: PersonStore[] = [];
    for (const did of new Set(dids)) {
      const store = this.existing(did);
      if (store) out.push(store);
    }
    return out;
  }

  /** The stores of the people who have records that match: the only stores a question across people needs. */
  holders(filter: CatalogFilter): PersonStore[] {
    return this.storesOf(this.catalog.holders(filter));
  }

  /** The stores of the people with a record whose body is this one. */
  bodyHolders(body: Cid): PersonStore[] {
    return this.storesOf(this.catalog.bodyHolders(body));
  }

  /** The stores that kept a body referring to this blob (each store says whether it still does). */
  blobHolders(blob: Cid): PersonStore[] {
    return this.storesOf(this.catalog.blobHolders(blob));
  }

  /** A held record of anyone, by the string form of its CID. */
  readonly lookup: Lookup = (id: string) => {
    let cid: Cid;
    try {
      cid = Cid.parse(id);
    } catch {
      return undefined;
    }
    const row = this.catalog.get(cid);
    if (!row) return undefined;
    const h = decodeHeader(row.header);
    return typeof h === "string" ? undefined : h;
  };

  /** A held record of anyone that is not held back at `nowMs`, by the string form of its CID. */
  activeLookup(id: string, nowMs = this.now()): Header | undefined {
    const h = this.lookup(id);
    return h && !isHeldBack(h.at, Math.trunc(nowMs)) ? h : undefined;
  }

  /** The `at` of a held record, for the rule that a record comes after those it follows. */
  readonly atOf = (cid: Cid): number | bigint | undefined => this.lookup(cid.toString())?.at;

  find(cid: Cid): { store: PersonStore; header: Header } | undefined {
    const row = this.catalog.get(cid);
    if (!row) return undefined;
    const store = this.existing(row.by);
    const header = store?.get(cid);
    return store && header ? { store, header } : undefined;
  }

  /** The bytes of a held DRISL block by its CID: a record's header as it was signed, or a body some record still keeps. */
  block(cid: Cid): Uint8Array | undefined {
    const row = this.catalog.get(cid);
    if (row) return row.header;
    for (const store of this.bodyHolders(cid)) {
      const bytes = store.getBody(cid);
      if (bytes) return bytes;
    }
    return undefined;
  }

  /** Closes every store and the catalog, marking it closed. A store used after this throws rather than opening again. */
  close(): void {
    this.closed = true;
    this.clearHeldBackAlarm();
    this.deferredReleases.clear();
    for (const store of this.handles.values()) store.close();
    this.recent.clear();
    this.catalog.close();
  }
}
