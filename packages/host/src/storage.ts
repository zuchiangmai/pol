import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  Cid,
  decodeHeader,
  type Header,
  type Held,
  HOLD_BACK_MS,
  isDid,
  isHeldBack,
  type Lookup,
  prunesReplacedBodies,
  toHex,
} from "@pol/zu";
import { discardBlobs, discardBodiesAndBlobs } from "./blobs.ts";
import { Catalog, type CatalogFilter } from "./catalog.ts";
import type { LiveBus } from "./live.ts";
import { PersonStore, type StoreRoom } from "./person.ts";

/** Legacy default cap kept in config surface for backwards compatibility (`host.sqlite` opens only 1 DB). */
export const DEFAULT_MAX_OPEN_STORES = 4000;
/** How many new people the host admits at once when told nothing (`newPeopleBurst`). */
export const DEFAULT_NEW_PEOPLE_BURST = 600;
/** How many new people per hour the host admits after burst (`newPeoplePerHour`). */
export const DEFAULT_NEW_PEOPLE_PER_HOUR = 1200;

/** Filename of the unified single-SQLite WAL database under `<root>/`. */
export const HOST_DB_FILE = "host.sqlite";

const MAX_ALARM_DELAY_MS = 2_147_483_647;

/** Listener invoked when a future-dated held-back record matures at `at - HOLD_BACK_MS`. */
export type ReleaseListener = (header: Header, cid: Cid) => void;

/** Options configuring `Storage`. */
export interface StorageOptions {
  /** Retained for configuration compatibility; `host.sqlite` uses a single SQLite database connection. */
  readonly maxOpenStores?: number;
  /** How many people the host holds nothing of yet it takes on at once. */
  readonly newPeopleBurst?: number;
  /** How many such people an hour it takes on once those are used. */
  readonly newPeoplePerHour?: number;
  /** The host's clock in milliseconds, used for hold-back release and new-person allowance. */
  readonly now?: () => number;
  /** Told of each held-back record once the clock reaches `at - HOLD_BACK_MS`. */
  readonly onReleased?: ReleaseListener;
  /** Told of legacy `actors/` migration progress on startup. */
  readonly log?: (line: string) => void;
  /** Policy deciding which record types discard superseded bodies and blobs on non-delete updates. */
  readonly pruneReplaced?: (type: string) => boolean;
}

interface Path {
  readonly by: string;
  readonly type: string;
  readonly key: string;
}

interface Write {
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

function legacyActorStores(root: string): { did: string; file: string }[] {
  const actors = join(root, "actors");
  if (!statSync(actors, { throwIfNoEntry: false })?.isDirectory()) return [];
  const out: { did: string; file: string }[] = [];
  for (const prefix of readdirSync(actors, { withFileTypes: true })) {
    if (!prefix.isDirectory()) continue;
    const prefixDir = join(actors, prefix.name);
    for (const entry of readdirSync(prefixDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isDid(entry.name)) continue;
      const file = join(prefixDir, entry.name, "store.sqlite");
      if (statSync(file, { throwIfNoEntry: false })?.isFile()) {
        out.push({ did: entry.name, file });
      }
    }
  }
  return out.sort((a, b) => (a.did < b.did ? -1 : a.did > b.did ? 1 : 0));
}

/**
 * Unified host record storage backed by a single WAL SQLite database (`<root>/host.sqlite`).
 *
 * Every delivery, hold-back release, removal, or legacy `actors/` migration runs inside one `BEGIN IMMEDIATE ... COMMIT`
 * transaction on `host.sqlite`, keeping `heads`, content-addressed `bodies`, `body_owners`, `blob_refs`, `prev_refs`,
 * `held_back_paths`, and `0146` `current` range indexes atomically in sync with a single open database file.
 */
export class Storage {
  readonly root: string;
  readonly catalog: Catalog;
  /** The host's clock in milliseconds. */
  readonly now: () => number;
  readonly pruneReplaced: (type: string) => boolean;
  private readonly handles = new Map<string, PersonStore>();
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
    mkdirSync(root, { recursive: true });
    this.root = root;
    this.now = options.now ?? Date.now;
    this.pruneReplaced = options.pruneReplaced ?? prunesReplacedBodies;
    if (options.onReleased) this.releaseListeners.add(options.onReleased);
    this.newPeople = new Allowance(
      options.newPeopleBurst ?? DEFAULT_NEW_PEOPLE_BURST,
      options.newPeoplePerHour ?? DEFAULT_NEW_PEOPLE_PER_HOUR,
      this.now,
    );
    const catalog = new Catalog(join(root, HOST_DB_FILE), this.now());
    this.catalog = catalog;
    this.room = {
      catalog,
      get isClosed() {
        return !catalog.isOpen;
      },
      now: this.now,
      lookup: (id) => this.lookup(id),
      write: (work) => this.write(work),
      note: (cid, header) => this.note(cid, header),
    };
    this.migrateLegacyActors(options.log ?? (() => undefined));
    this.compactLegacySuperseded();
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

  /** How many SQLite databases this `Storage` currently holds open (`1` while open, `0` once closed). */
  openCount(): number {
    return !this.closed && this.catalog.isOpen ? 1 : 0;
  }

  /**
   * Runs `work` inside one `BEGIN IMMEDIATE ... COMMIT` transaction on `host.sqlite`, recomputing `current` and
   * `held_back_paths` for every touched or downstream dependent path before committing.
   */
  write<T>(work: () => T, nowMs = this.now()): T {
    if (this.closed) throw new Error("the record storage is closed");
    if (this.writing) return work();
    const w: Write = { paths: new Map(), added: [], after: [] };
    this.writing = w;
    this.catalog.begin();
    let out: T;
    try {
      out = work();
      if (w.added.length > 0) {
        for (const dep of this.catalog.dependents(w.added)) w.paths.set(pathKey(dep), dep);
      }
      if (w.paths.size > 0) this.syncPaths(w.paths.values(), nowMs);
      this.catalog.commit();
    } catch (err) {
      this.writing = undefined;
      this.catalog.rollback();
      throw err;
    }
    this.writing = undefined;
    this.syncHeldBackAlarm();
    for (const after of w.after) after();
    return out;
  }

  /** Runs `fn` once the write under way has committed, or immediately when none is active. */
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
    for (const { by, type, key } of paths) {
      const replaced = this.catalog.syncCurrentPath(by, type, key, this.lookup, nowMs);
      if (replaced.length > 0 && this.pruneReplaced(type)) {
        const store = this.existing(by);
        if (store) discardBodiesAndBlobs(this, store, replaced);
      }
    }
  }

  private compactLegacySuperseded(): void {
    if (this.catalog.meta("replaced_pruned_v1") === "yes") return;
    const nowInt = Math.trunc(this.now());
    const paths = this.catalog.prunableMultiVersionPaths(this.pruneReplaced);
    this.write(() => {
      for (const p of paths) this.writing?.paths.set(pathKey(p), p);
      this.catalog.setMeta("replaced_pruned_v1", "yes");
    }, nowInt);
  }

  private migrateLegacyActors(log: (line: string) => void): void {
    if (this.catalog.meta("actors_migrated") === "yes") return;
    if (!existsSync(join(this.root, "actors"))) return;
    const legacyStores = legacyActorStores(this.root);
    if (legacyStores.length === 0) {
      this.catalog.setMeta("actors_migrated", "yes");
      return;
    }
    const started = Date.now();
    const nowInt = Math.trunc(this.now());
    let importedRecords = 0;
    let importedBodies = 0;

    this.write(() => {
      const activeRemovals: { store: PersonStore; header: Header; cid: Cid }[] = [];
      for (const { did, file } of legacyStores) {
        const legacy = new DatabaseSync(file, { readOnly: true });
        try {
          const hasRecords = legacy.prepare("select 1 from sqlite_master where type = 'table' and name = 'records'").get() !== undefined;
          if (!hasRecords) continue;
          const store = this.person(did);
          for (const row of legacy.prepare("select cid, header, body_gone from records order by rowid").all()) {
            const cid = Cid.fromBytes(row.cid as Uint8Array);
            const bytes = row.header as Uint8Array;
            const h = decodeHeader(bytes);
            if (typeof h === "string") continue;
            const isGone = Number(row.body_gone) === 1;
            if (this.catalog.add(cid, bytes, h, isGone)) {
              this.note(cid, h);
              importedRecords++;
            }
            if (h.body === null && !isHeldBack(h.at, nowInt)) {
              activeRemovals.push({ store, header: h, cid });
            }
          }
          const hasBodies = legacy.prepare("select 1 from sqlite_master where type = 'table' and name = 'bodies'").get() !== undefined;
          if (hasBodies) {
            for (const row of legacy.prepare("select cid, bytes from bodies").all()) {
              const bCid = Cid.fromBytes(row.cid as Uint8Array);
              const bytes = row.bytes as Uint8Array;
              if (this.catalog.wantsBody(did, bCid) && this.catalog.putBody(did, bCid, bytes)) {
                importedBodies++;
              }
            }
          }
        } finally {
          legacy.close();
        }
      }
      for (const { store, header, cid } of activeRemovals) {
        this.applyActiveRemoval(store, header, cid, nowInt);
      }
      this.catalog.setMeta("actors_migrated", "yes");
    }, nowInt);

    log(
      `storage: migrated ${importedRecords} records and ${importedBodies} bodies from ${legacyStores.length} legacy stores in ${
        Date.now() - started
      } ms`,
    );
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
        } else if (this.isSupersededAfterActive(store, cid, header, nowInt)) {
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

  /** Whether an active removal, or an active replacement on a pruned record type, at `(h.type, h.key)` follows `cid`. */
  isSupersededAfterActive(store: PersonStore, cid: Cid, h: Header, nowMs = this.now()): boolean {
    const followers = this.catalog.followers(cid);
    if (followers.size === 0) return false;
    const nowInt = Math.trunc(nowMs);
    const prunes = this.pruneReplaced(h.type);
    return store
      .atPath(h.type, h.key)
      .some(
        (r) =>
          !r.cid.equals(cid) && !isHeldBack(r.header.at, nowInt) && followers.has(toHex(r.cid.bytes)) && (r.header.body === null || prunes),
      );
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

  /** Returns the lightweight `PersonStore` view for `did` over `host.sqlite`. */
  person(did: string): PersonStore {
    if (this.closed) throw new Error("the record storage is closed");
    let store = this.handles.get(did);
    if (!store) {
      store = new PersonStore(this.root, did, this.room);
      this.handles.set(did, store);
    }
    return store;
  }

  /** Returns the `PersonStore` view for `did` if the host holds anything of theirs, else `undefined`. */
  existing(did: string): PersonStore | undefined {
    if (this.closed) throw new Error("the record storage is closed");
    const store = this.handles.get(did);
    if (store) return store;
    return this.catalog.hasPerson(did) ? this.person(did) : undefined;
  }

  /**
   * Whether a record or state cell of `did` may be kept now: either the host already holds state of theirs,
   * or `newPeople` allowance grants a slot.
   */
  admits(did: string): boolean {
    return this.existing(did) !== undefined || this.catalog.hasCells(did) || this.newPeople.take();
  }

  /** Exact total bytes of stored headers and owned bodies for `did` in `host.sqlite`. */
  recordBytes(did: string): number {
    return this.catalog.recordBytes(did);
  }

  /** Atomically removes all records, state cells, owned unshared bodies, and unreferenced blobs of `did`, updating dependent paths. */
  forget(did: string): void {
    this.write(() => {
      const blobs = [...this.catalog.referredBlobs(did), ...this.catalog.cellReferredBlobs(did)];
      for (const dep of this.catalog.forget(did)) {
        this.writing?.paths.set(pathKey(dep), dep);
      }
      this.handles.delete(did);
      if (blobs.length > 0) discardBlobs(this, blobs);
    });
  }

  /** Every person DID for whom `host.sqlite` holds at least one record. */
  dids(): string[] {
    return this.catalog.dids();
  }

  /** `PersonStore` views for every person in `dids()`. */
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

  /** `PersonStore` views for people who have written records matching `filter`. */
  holders(filter: CatalogFilter): PersonStore[] {
    return this.storesOf(this.catalog.holders(filter));
  }

  /** `PersonStore` views for people with a record whose body is `body`. */
  bodyHolders(body: Cid): PersonStore[] {
    return this.storesOf(this.catalog.bodyHolders(body));
  }

  /** `PersonStore` views for people currently owning a body referring to `blob`. */
  blobHolders(blob: Cid): PersonStore[] {
    return this.storesOf(this.catalog.blobHolders(blob));
  }

  /** Decoded header of any held record by CID string, or `undefined`. */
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

  /** Decoded header of any held record not held back at `nowMs`, by CID string. */
  activeLookup(id: string, nowMs = this.now()): Header | undefined {
    const h = this.lookup(id);
    return h && !isHeldBack(h.at, Math.trunc(nowMs)) ? h : undefined;
  }

  /** Timestamp `at` of a held record, used to check causal `prev` ordering. */
  readonly atOf = (cid: Cid): number | bigint | undefined => this.lookup(cid.toString())?.at;

  /** Finds the `PersonStore` and decoded `Header` of `cid`, or `undefined`. */
  find(cid: Cid): { store: PersonStore; header: Header } | undefined {
    const row = this.catalog.get(cid);
    if (!row) return undefined;
    const h = decodeHeader(row.header);
    if (typeof h === "string") return undefined;
    return { store: this.person(row.by), header: h };
  }

  /** Raw DRISL block bytes by CID: a signed header in `heads` or a held body in `bodies`. */
  block(cid: Cid): Uint8Array | undefined {
    const row = this.catalog.get(cid);
    if (row) return row.header;
    return this.catalog.anyBody(cid);
  }

  /** Closes `host.sqlite` cleanly and clears pending timers. Any subsequent use throws. */
  close(): void {
    this.closed = true;
    this.clearHeldBackAlarm();
    this.deferredReleases.clear();
    this.handles.clear();
    this.catalog.close();
  }
}
