// The device's record store, `ctx.store` (ARCHITECTURE.md "Kernel and default plugins":
// device-store). It is local first: a query is answered from the records this
// device holds, and a write is signed and kept here before anything is sent.
// The host is where records are exchanged with everyone else; bringing the two
// into agreement is ctx.sync's work (sync.ts), and this store works without it.
//
// What is held: every header this device has checked, replaced and removed
// ones included, so that a path can be worked out here by the rules of
// specs/record.md, and so that a set can be compared with the host's
// (specs/sync.md "The Set"). A record from the host is checked once, when it
// arrives: the host's word does not count (specs/query.md). A record written
// here is signed through ctx.keys as the calling app, so the app's own grant
// decides (zumind 0132), and it is the person's own key that signs.
//
// Records that arrive together (a page of an answer) are taken as one batch:
// each is checked, those that check are kept in one write, and the rest of
// the device is told once for them all. A record that arrives alone, or is
// written here, is a batch of one, told of at once.
//
// A record written here carries how its delivery stands: "pending" until the
// host has kept it; "refused:<word>" when the host would not keep it. A
// refused record answers no query; ctx.sync lists it, so that the person sees
// it and decides. The records that are put in the queue together, or that
// one request gave to the host, change how they stand together: one write,
// and the rest of the device is told once for them all.
//
// What is held in memory: the CID of every record kept (so `has` answers at
// once), the records whose delivery is not settled, and the parts of the
// records that were asked for. A part is named by what the records of one
// path share (signer, type, key: record-db.ts `Slice`), so a part in memory
// holds each of its paths whole and a path is worked out on all of its
// records. Whatever reads records first has their part read (`cover`), or
// the records themselves by CID (`fetch`). A record in memory is matched by
// what the database keeps beside its header; the header's bytes are read
// when the header itself is wanted.

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppStore } from "@pol/contract/app";
import { CARD_ASK_TYPE, CITY_CARD_KEY, CITY_CARD_TYPE, cardOf } from "@pol/contract/city";
import { checkPodWriteTarget, isCompartmentApp, type PodKernelBridge, type ScopedQueryRule, scopePodQuery } from "@pol/contract/pod";
import { type HeldRecord, parseRecordCursor, type RecordQuery, type WriteInput } from "@pol/contract/records";
import { batch } from "@pol/contract/source";
import {
  asHeader,
  bodyCid,
  bodyMatches,
  Cid,
  type DidResolver,
  decode,
  encode,
  type Header,
  HOLD_BACK_MS,
  isHeldBack,
  type Lookup,
  type NegentropyItem,
  nextAt,
  ResolveError,
  ROLE_TYPE,
  recordCid,
  resolvePath,
  sortPrev,
  type ValueMap,
  verifyRecord,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import type { DataSpaceHandle } from "./data.ts";
import { type DidCacheConfig, deviceResolver, didCacheField } from "./did-cache.ts";
import { removeOpfsRecordDir } from "./idb-migrate.ts";
import { deleteIndexedDb, noteOpened, pageLocks, pageStorage, sweepIdle } from "./kept-names.ts";
import { type NextStep, sentenceOf, stepOf } from "./link.ts";
import {
  type Backend,
  type ChooseOptions,
  type Chosen,
  chooseRecordDb,
  columnsOf,
  idbLockName,
  isPagedRecordDb,
  type PagedCursor,
  type PagedRecordDb,
  type RecordDb,
  type Slice,
  type StoredBatch,
  type StoredRecord,
  type StoredSet,
} from "./record-db.ts";
import { type Slot, sealedSlot } from "./sealed.ts";
import { covers, setOf } from "./sync-set.ts";
import { stretch } from "./turns.ts";
import { afterSignature, type PreVerdict, VerifyPool, type VerifyWorkerLike } from "./verify-pool.ts";
import { VERSION } from "./version.ts";

// What the contract keeps for an app and the kernel both, given here too.
export { type HeldRecord, parseRecordCursor, type RecordQuery, recordCursor, type WriteInput } from "@pol/contract/records";

declare module "cordis" {
  interface Context {
    store: RecordClient;
  }
  interface Events {
    /** A record event (ARCHITECTURE.md "Device and host sync"): a record was written on this device and is kept here. */
    "store/written"(header: Header): void;
    /**
     * A record event: what queries answer has changed around this record (it arrived, was dropped, or its delivery
     * was settled). Sent for every record, those of a batch one after another: a listener does no work here that
     * grows with what the device holds, and listens to `store/batch` for such work.
     */
    "store/changed"(header: Header): void;
    /**
     * A record event: what queries answer has changed around these records, which changed together (a page of an
     * answer, the records one request gave to the host, or one record alone). Sent once for them all, after
     * `store/changed` was sent for each.
     */
    "store/batch"(headers: readonly Header[]): void;
    /** A capability event: a plugin that knows a signer's keys another way answers with a promise of yes or no; undefined leaves it to the directory. */
    "store/is-key"(by: string, pub: string, at: number | bigint): Promise<boolean> | undefined;
    /** A capability event: a plugin that keeps records another way gives its database; undefined leaves it to `keep`. */
    "store/db"(name: string): RecordDb | undefined;
    "store/verifier"(): (() => VerifyWorkerLike) | undefined;
    /**
     * A capability event: a record of this type is to be written and there is no identity on this device (or, with
     * `near/<role>`, a nearby session is to be opened: near.ts). A plugin that can ask the person to make one or log
     * in (the page's identity row) answers with a promise that settles once they have been asked; what was to be done
     * is refused either way. Undefined refuses it at once.
     */
    "store/no-identity"(type: string): Promise<void> | undefined;
    /**
     * A record event: the host turned down a record whose write still waited for its word. The record is forgotten
     * and the writer is told (RecordError); one whose write had gone on is told of by `sync/refused` instead.
     */
    "store/refused"(header: Header, word: string): void;
  }
}

export interface RecordsConfig {
  /** The did:zu directory, for checking signatures. */
  readonly directory: string;
  readonly dev: boolean;
  /**
   * Where records are kept between visits: "auto" (SQLite on OPFS in a worker where the browser has it, else
   * IndexedDB, else memory: record-db.ts `chooseRecordDb`), "opfs", "indexeddb" or "memory".
   */
  readonly keep: string;
  /** The name of the database on this device. */
  readonly name: string;
  /** How long the device's DID resolver uses what it read (did-cache.ts); the row's Config fills it in. */
  readonly did?: DidCacheConfig;
  /** How long SQLite on OPFS may take to open, without a word of progress, before IndexedDB is used instead (ms). */
  readonly opfsStartMs?: number;
  /** Days IndexedDB is kept after its records were moved to SQLite on OPFS (idb-migrate.ts); 0 keeps it. */
  readonly keepIndexedDbDays?: number;
  /** How many bodies are held in memory at most; the others are read from the database again when asked for. */
  readonly bodiesHeld?: number;
  /** How many workers check the signatures of records that arrive; 0 checks them on the page's thread. */
  readonly verifyWorkers?: number;
  /** Days a set may go unread on this device before it is no longer kept in line with the host; 0 keeps every set. */
  readonly idleSetDays?: number;
  /** Days the public copy of a city a visitor's page showed (`pol-records:pub:<city>`) is kept unopened; 0 keeps it. */
  readonly publicCacheDays?: number;
}

const TUNED = {
  opfsStartMs: 20_000,
  keepIndexedDbDays: 30,
  bodiesHeld: 1_024,
  verifyWorkers: 4,
  idleSetDays: 30,
  publicCacheDays: 30,
} as const;
type Tuned = { readonly [K in keyof typeof TUNED]: number };

/** Whether what is written on this device and not on the host yet may be lost (RecordClient `keeping`). */
export interface Keeping {
  /** Whether the browser says it keeps this origin's storage (`navigator.storage.persisted()`); undefined where it cannot say. */
  readonly persisted: boolean | undefined;
  /** Records written here that the host does not have yet. */
  readonly unsentRecords: number;
  /** Files kept here that the host does not have yet. */
  readonly unsentFiles: number;
  /** Something waits for the host, and the browser does not say it keeps the storage: it may clear it, and that with it. */
  readonly atRisk: boolean;
  /** Where the records are kept. */
  readonly backend: Backend | undefined;
}

/** A record that came from somewhere else, with its body when that came along. */
export interface Arrival {
  readonly header: Header;
  readonly body?: ValueMap;
}

/**
 * What became of an arrival: "kept" when it is new here, "held" when it was here already, "bad" when it does not
 * check, "later" when its signer's keys cannot be read now, so that it has to be asked for again.
 */
export type Taken = "kept" | "held" | "bad" | "later";

export class RecordError extends Error {
  override name = "RecordError";
  /** The host's word for the record, such as "stale" or "deny"; "offline" when the host had to answer and could not be reached. */
  readonly word: string;
  /** What happens next (link.ts). */
  readonly step: NextStep;
  /** For whoever repairs it; `message` is for the person. */
  readonly detail: string;
  constructor(word: string, detail: string, message = sentenceOf(word)) {
    super(message);
    this.word = word;
    this.step = stepOf(word);
    this.detail = detail;
  }
}

/**
 * One held record, as the store keeps it in memory: what its header says, as the database keeps it beside the
 * header's bytes, so that it is matched and ordered without reading them. The header and the CID are read when
 * they are first asked for.
 */
export class Entry {
  readonly id: string;
  readonly by: string;
  readonly type: string;
  readonly key: string;
  readonly to: string | undefined;
  readonly at: number | bigint;
  /** The CID of its body as a string; undefined for a removal. */
  readonly bodyId: string | undefined;
  delivery: string | undefined;
  queued: number | undefined;
  private bytes: Uint8Array | undefined;
  private read: Header | undefined;
  private named: Cid | undefined;

  private constructor(row: StoredRecord, header: Header | undefined, cid: Cid | undefined) {
    this.id = row.cid;
    this.by = row.by;
    this.type = row.type;
    this.key = row.key;
    this.to = row.to === "" ? undefined : row.to;
    this.at = row.at;
    this.bodyId = row.body === "" ? undefined : row.body;
    this.delivery = row.delivery;
    this.queued = row.queued;
    this.bytes = header ? undefined : row.header;
    this.read = header;
    this.named = cid;
  }

  /** A record as the database kept it. */
  static kept(row: StoredRecord): Entry {
    return new Entry(row, undefined, undefined);
  }

  /** A record that has just been checked or signed here. */
  static fresh(cid: Cid, header: Header, delivery: string | undefined, queued: number | undefined): Entry {
    const row = { cid: cid.toString(), header: EMPTY, ...columnsOf(header), ...(delivery === undefined ? {} : { delivery }) };
    return new Entry(queued === undefined ? row : { ...row, queued }, header, cid);
  }

  get header(): Header {
    if (this.read) return this.read;
    const header = asHeader(decode(this.bytes as Uint8Array));
    // The database gave these bytes what a header says when it kept them; they read as one then.
    if (typeof header === "string") throw new RecordError("broken", `the kept record ${this.id} does not read as a header: ${header}`);
    this.read = header;
    return header;
  }

  get cid(): Cid {
    this.named ??= Cid.parse(this.id);
    return this.named;
  }

  /** As the database keeps it. */
  stored(): StoredRecord {
    this.bytes ??= encode(this.header);
    return {
      cid: this.id,
      header: this.bytes,
      by: this.by,
      type: this.type,
      key: this.key,
      to: this.to ?? "",
      at: this.at,
      body: this.bodyId ?? "",
      ...(this.delivery === undefined ? {} : { delivery: this.delivery }),
      ...(this.queued === undefined ? {} : { queued: this.queued }),
    };
  }
}

const EMPTY = new Uint8Array(0);

/** What a query matches a record by: a header has it, and so does a record in memory. */
type Matched = Pick<Header, "by" | "type" | "key"> & {
  readonly to?: string | undefined;
  readonly at?: number | bigint | undefined;
};

interface Watcher {
  readonly query: RecordQuery;
  readonly changed: () => void;
}

function matches(q: RecordQuery, h: Matched): boolean {
  if (q.by !== undefined && h.by !== q.by) return false;
  if (q.to !== undefined && h.to !== q.to) return false;
  if (q.type !== undefined && (q.type.endsWith("/*") ? !h.type.startsWith(q.type.slice(0, -1)) : h.type !== q.type)) return false;
  if (q.key !== undefined && h.key !== q.key) return false;
  if (h.at !== undefined) {
    if (q.since !== undefined && BigInt(h.at) < BigInt(q.since)) return false;
    if (q.until !== undefined && BigInt(h.at) >= BigInt(q.until)) return false;
  }
  return true;
}

const classPrefixOf = (type: string): string => {
  const idx = type.indexOf("/");
  return idx >= 0 ? type.slice(0, idx + 1) : type;
};

/** Ascending order `(at ASC, binary cid ASC)` for binary-searchable contiguous range buckets. */
function compareEntryAsc(a: Entry, b: Entry): number {
  const byAt = BigInt(a.at) - BigInt(b.at);
  return byAt !== 0n ? (byAt < 0n ? -1 : 1) : a.cid.compare(b.cid);
}

function lowerBoundEntry(arr: readonly Entry[], pred: (e: Entry) => number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pred(arr[mid] as Entry) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function insertEntrySorted(arr: Entry[], entry: Entry): void {
  const idx = lowerBoundEntry(arr, (e) => compareEntryAsc(e, entry));
  if (idx < arr.length && (arr[idx] as Entry).id === entry.id) {
    arr[idx] = entry;
  } else {
    arr.splice(idx, 0, entry);
  }
}

function removeEntrySorted(arr: Entry[], entry: Entry): void {
  const idx = lowerBoundEntry(arr, (e) => compareEntryAsc(e, entry));
  if (idx < arr.length && (arr[idx] as Entry).id === entry.id) {
    arr.splice(idx, 1);
  }
}

const pathOf = (h: Pick<Header, "by" | "type" | "key">): string => `${h.by}\u0000${h.type}\u0000${h.key}`;

function follows(from: Header, among: ReadonlySet<string>, lookup: Lookup): Set<string> {
  const found = new Set<string>();
  const seen = new Set<string>();
  const stack = [...from.prev];
  while (stack.length > 0 && found.size < among.size) {
    const id = (stack.pop() as Cid).toString();
    if (seen.has(id)) continue;
    seen.add(id);
    if (among.has(id)) found.add(id);
    const rec = lookup(id);
    if (rec) stack.push(...rec.prev);
  }
  return found;
}

/** The part of the records a query is about: what it names of what a path's records share. */
const partOf = (q: Pick<RecordQuery, "by" | "type" | "key">): Slice => ({
  ...(q.by === undefined ? {} : { by: q.by }),
  ...(q.type === undefined ? {} : { type: q.type }),
  ...(q.key === undefined ? {} : { key: q.key }),
});

const prefixOf = (type: string): string | undefined => (type.endsWith("/*") ? type.slice(0, -1) : undefined);

/** The path a part is, when it is exactly one. */
function onePath(part: Slice): string | undefined {
  const { by, type, key } = part;
  return by !== undefined && type !== undefined && key !== undefined && prefixOf(type) === undefined
    ? pathOf({ by, type, key })
    : undefined;
}

/** Whether every record of `part` is in `have`. */
function within(part: Slice, have: Slice): boolean {
  if (have.by !== undefined && have.by !== part.by) return false;
  if (have.key !== undefined && have.key !== part.key) return false;
  if (have.type === undefined) return true;
  if (part.type === undefined) return false;
  const wide = prefixOf(have.type);
  return wide === undefined ? part.type === have.type : (prefixOf(part.type) ?? part.type).startsWith(wide);
}

/** Most recent first: greater `at`, then greater CID (specs/query.md), read from what is kept beside the header. */
function compareRecent(a: Entry, b: Entry): number {
  const byAt = BigInt(b.at) - BigInt(a.at);
  return byAt !== 0n ? (byAt > 0n ? 1 : -1) : b.cid.compare(a.cid);
}

/** A record on its way into the store, named by its CID. */
interface Staged {
  readonly cid: Cid;
  readonly id: string;
  readonly header: Header;
  readonly body: ValueMap | undefined;
}

const staged = (header: Header, body: ValueMap | undefined): Staged => {
  const cid = recordCid(header);
  return { cid, id: cid.toString(), header, body };
};

/** How many signers' keys are read at the same time while a batch is checked. */
const SIGNERS_AT_ONCE = 8;
/** Bounded LRU capacities when backed by a `PagedRecordDb` so 100k+ records keep JS heap constant. */
const MAX_PAGED_IDS = 8_192;
const MAX_PAGED_ENTRIES = 1_024;
const TOUCH_MS = 3_600_000;
const DAY_MS = 86_400_000;

const answers = (e: Entry): boolean => !e.delivery?.startsWith("refused:");
const MAX_ALARM_DELAY_MS = 2_147_483_647;

function releaseAtOf(at: number | bigint): number {
  const raw = BigInt(at) - BigInt(HOLD_BACK_MS);
  if (raw <= BigInt(Number.MIN_SAFE_INTEGER)) return Number.MIN_SAFE_INTEGER;
  if (raw >= BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  return Number(raw);
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }
}

const actsAt = (e: Entry, now: number): boolean => answers(e) && !isHeldBack(e.at, now);

export class RecordClient extends Service implements AppFacing, AppStore {
  static readonly about = { title: "记录", summary: "本机的记录库：先读写本机，逐条核对签名", version: VERSION };

  static readonly Config = fields<RecordsConfig>({
    directory: field.string("https://plc.zuzalu.ink"),
    dev: field.boolean(false),
    keep: field.string("auto"),
    name: field.string("pol-records"),
    did: didCacheField,
    opfsStartMs: field.integer(1_000, 600_000, TUNED.opfsStartMs),
    keepIndexedDbDays: field.integer(0, 3_650, TUNED.keepIndexedDbDays),
    bodiesHeld: field.integer(16, 1_000_000, TUNED.bodiesHeld),
    verifyWorkers: field.integer(0, 16, TUNED.verifyWorkers),
    idleSetDays: field.integer(0, 3_650, TUNED.idleSetDays),
    publicCacheDays: field.integer(0, 3_650, TUNED.publicCacheDays),
  });

  readonly [appSurface] = ["query", "write", "remove", "verify"];
  private readonly dev: boolean;
  /** Kernel only: the device's one DID resolver, its answers kept on this device (did-cache.ts); whatever checks keys uses it. */
  readonly resolver: DidResolver;
  /** The context this service was made in: its events belong to it, not to a caller. */
  private readonly home: Context;
  /** Kernel only: the did:zu directory this device checks signatures against, as its row is configured. */
  readonly directory: string;
  private readonly config: Tuned;
  private readonly dbName: string;
  private readonly chosen: Promise<Chosen>;
  private chosenDb: RecordDb | undefined;
  private readonly pool: VerifyPool;
  private readonly opened: Promise<void>;
  // What is held, in memory. One object, so that a call made for another
  // plugin (on an object derived from this one) reads and writes the same state.
  private readonly m = {
    /** The CID of every record kept on this device, in memory or not. */
    ids: new Set<string>(),
    /** The records in memory, by CID, by path and by type (shadow history). */
    held: new Map<string, Entry>(),
    paths: new Map<string, Entry[]>(),
    types: new Map<string, Set<Entry>>(),
    /** Materialized winning state (`current` main table: zero tombstones, zero superseded versions), indexed for contiguous range scans. */
    currentByPath: new Map<string, Entry>(),
    currentAll: [] as Entry[],
    currentByType: new Map<string, Entry[]>(),
    currentByCityType: new Map<string, Entry[]>(),
    currentByCityClass: new Map<string, Entry[]>(),
    /** Future-dated entries temporarily held back (`at > now + 5m`) until local clock catches up. */
    heldBack: new Set<Entry>(),
    /** The records in memory whose delivery is not settled: all of them are, from the moment the store opens. */
    waiting: new Set<Entry>(),
    /**
     * The parts of the records that are in memory whole: the wide ones (a type, a signer, everything), and the
     * single paths by name; and the ones being read now.
     */
    covered: [] as Slice[],
    coveredPaths: new Set<string>(),
    reading: new Map<string, Promise<void>>(),
    bodies: new Map<string, ValueMap>(),
    sets: new Map<string, StoredSet>(),
    watchers: new Set<Watcher>(),
    sealedNames: new Set<string>(["apps", "own", "people"]),
    dataSpaces: new Map<string, DataSpaceHandle>(),
    /** Records a host gave that did not check. */
    rejected: 0,
    /** The number the record queued last on this page got (`stamp`). */
    serial: 0,
    backend: undefined as Backend | undefined,
    fellBack: undefined as string | undefined,
    idle: [] as StoredSet[],
    pagedReleaseAt: undefined as number | undefined,
    cancelHeldBackAlarm: undefined as (() => void) | undefined,
    armedReleaseAt: undefined as number | undefined,
    disposed: false,
  };

  constructor(ctx: Context, config: RecordsConfig) {
    super(ctx, "store");
    this.home = ctx;
    this.dev = config.dev;
    this.directory = config.directory;
    this.resolver = deviceResolver(config);
    this.config = {
      opfsStartMs: config.opfsStartMs ?? TUNED.opfsStartMs,
      keepIndexedDbDays: config.keepIndexedDbDays ?? TUNED.keepIndexedDbDays,
      bodiesHeld: config.bodiesHeld ?? TUNED.bodiesHeld,
      verifyWorkers: config.verifyWorkers ?? TUNED.verifyWorkers,
      idleSetDays: config.idleSetDays ?? TUNED.idleSetDays,
      publicCacheDays: config.publicCacheDays ?? TUNED.publicCacheDays,
    };
    this.dbName = config.name;
    this.pool = new VerifyPool({ size: this.config.verifyWorkers, dev: config.dev, createWorker: ctx.bail("store/verifier") });
    const given = ctx.bail("store/db", config.name);
    const choose: ChooseOptions = { startMs: this.config.opfsStartMs, keepIndexedDbDays: this.config.keepIndexedDbDays };
    this.chosen = given ? Promise.resolve({ db: given, backend: "given" }) : chooseRecordDb(config.keep, config.name, choose);
    this.opened = this.open();
    // An app reads who the person is along with the records (ctx.city.now().me) and reads again only when told of
    // a change. The identity is unlocked after the apps have started, so every watcher is told then: what a
    // query answers for this person may differ from what it answered for nobody.
    ctx.on("keys/loaded", () => {
      void this.forgetIdle().catch((err: unknown) => this.home.logger("store").warn(err));
      for (const watcher of [...this.m.watchers]) {
        try {
          watcher.changed();
        } catch (err) {
          this.home.logger("store").warn(err);
        }
      }
    });
    ctx.effect(() => {
      let unwatch: (() => void) | undefined;
      let stopped = false;
      void this.opened.then(
        () => {
          if (!stopped) unwatch = this.db.watch((cids, removed) => void this.reread(cids, removed));
        },
        () => undefined,
      );
      return () => {
        stopped = true;
        this.m.disposed = true;
        this.m.cancelHeldBackAlarm?.();
        this.m.cancelHeldBackAlarm = undefined;
        this.m.armedReleaseAt = undefined;
        unwatch?.();
        this.pool.close();
        void this.chosen.then(
          ({ db }) => db.close(),
          () => undefined,
        );
      };
    }, "store");
  }

  // ------------------------------------------------------------ for apps

  /**
   * Kernel only: the person's sealed slot with this name (sealed.ts, zumind 0163), using the calling plugin's own
   * context so its grant decides whether it may sign me/box.
   */
  sealed(name: string): Slot {
    this.m.sealedNames.add(name);
    return sealedSlot(this.ctx, name);
  }

  /** Kernel only: known `me/box` slot names registered on this device. */
  sealedSlots(): readonly string[] {
    const caller = (this.ctx as { fiber?: { name?: unknown } }).fiber?.name;
    if (typeof caller === "string" && caller.startsWith("@app/")) {
      throw new RecordError("deny", `${caller} may not read sealed slot names`);
    }
    return [...this.m.sealedNames].sort();
  }

  /** Kernel only: registers a `DataService` space handle so Pod can count, export, and restore isolated spaces. */
  registerDataSpace(handle: DataSpaceHandle): () => void {
    const caller = (this.ctx as { fiber?: { name?: unknown } }).fiber?.name;
    if (typeof caller === "string" && caller.startsWith("@app/")) {
      throw new RecordError("deny", `${caller} may not register data spaces`);
    }
    this.m.dataSpaces.set(handle.space, handle);
    return () => {
      if (this.m.dataSpaces.get(handle.space) === handle) this.m.dataSpaces.delete(handle.space);
    };
  }

  /** Kernel only: all live `ctx.data` space handles (`personal`, `health`, etc.) on this device. */
  dataSpaces(): readonly DataSpaceHandle[] {
    const caller = (this.ctx as { fiber?: { name?: unknown } }).fiber?.name;
    if (typeof caller === "string" && caller.startsWith("@app/")) {
      throw new RecordError("deny", `${caller} may not read data spaces`);
    }
    return [...this.m.dataSpaces.values()].sort((a, b) => a.space.localeCompare(b.space));
  }

  /**
   * The records that answer a query, from what this device holds. The first
   * time a set is asked for, the host is read once if it can be reached
   * (ctx.sync); after that the answer is immediate and the set is kept up to
   * date behind it. Never fails for want of a network.
   */
  async query(q: RecordQuery): Promise<HeldRecord[]> {
    await this.opened;
    const scoped = this.scopeCallerQuery(q);
    if (scoped.blocked) return [];
    this.touchSets(scoped.query);
    await this.syncFor(scoped.query.to, false)?.want(scoped.query);
    return this.readLocal(scoped.query, (e) => scoped.allowHeader(e.header));
  }

  /**
   * Kernel only: reads matching records already held on this device without triggering `sync.want`.
   * Used by projection units so local state renders immediately while `sync` aligns with the host in the background.
   */
  async localQuery(q: RecordQuery): Promise<HeldRecord[]> {
    await this.opened;
    const scoped = this.scopeCallerQuery(q);
    if (scoped.blocked) return [];
    return this.readLocal(scoped.query, (e) => scoped.allowHeader(e.header));
  }

  /**
   * Kernel only: reads multiple local slice queries together, covering missing slices in parallel and fetching all
   * uncached bodies in a single IndexedDB readonly transaction.
   */
  async localQueryAll(queries: readonly RecordQuery[]): Promise<HeldRecord[][]> {
    if (queries.length === 0) return [];
    if (queries.length === 1) return [await this.localQuery(queries[0] as RecordQuery)];
    await this.opened;
    const rules = queries.map((q) => this.scopeCallerQuery(q));
    const paged = this.pagedDb;
    const entryLists: Entry[][] = paged
      ? await Promise.all(
          rules.map((r) =>
            r.blocked ? Promise.resolve([] as Entry[]) : this.queryPagedEntries(paged, r.query, (e) => r.allowHeader(e.header)),
          ),
        )
      : await Promise.all(rules.filter((r) => !r.blocked).map((r) => this.cover(partOf(r.query)))).then(() =>
          rules.map((r) => (r.blocked ? [] : this.local(r.query))),
        );
    const bodies = await this.bodiesOf(entryLists.flat());
    const work = stretch();
    const out: HeldRecord[][] = [];
    for (let i = 0; i < entryLists.length; i++) {
      const entries = entryLists[i] ?? [];
      const rule = rules[i];
      const sliceOut: HeldRecord[] = [];
      for (const e of entries) {
        const turn = work.rest();
        if (turn) await turn;
        const body = e.bodyId === undefined ? undefined : bodies.get(e.bodyId);
        if (paged || rule?.allowHeader(e.header)) {
          sliceOut.push({ cid: e.cid, header: e.header, body, ...(e.delivery === "pending" ? { pending: true as const } : {}) });
        }
      }
      out.push(sliceOut);
    }
    return out;
  }

  private callerName(): string | undefined {
    const raw = (this.ctx as { fiber?: { name?: unknown } }).fiber?.name;
    return typeof raw === "string" ? raw : undefined;
  }

  private activeCityForCaller(): string {
    const places = this.home.get("places");
    if (places && places.shown !== "") return places.shown;
    return this.home.get("city")?.now().did ?? "";
  }

  private scopeCallerQuery(q: RecordQuery): ScopedQueryRule {
    const caller = this.callerName();
    const pod = this.home.get("pod") as PodKernelBridge | undefined;
    return pod ? pod.scopeQuery(caller, q) : scopePodQuery(caller, this.activeCityForCaller(), q);
  }

  private async readLocal(q: RecordQuery, allow?: (e: Entry) => boolean): Promise<HeldRecord[]> {
    const paged = this.pagedDb;
    let entries: Entry[];
    if (paged) {
      entries = await this.queryPagedEntries(paged, q, allow);
    } else {
      await this.cover(partOf(q));
      entries = this.local(q, allow);
    }
    const bodies = await this.bodiesOf(entries);
    const out: HeldRecord[] = [];
    const work = stretch();
    for (const e of entries) {
      const turn = work.rest();
      if (turn) await turn;
      const body = e.bodyId === undefined ? undefined : bodies.get(e.bodyId);
      out.push({ cid: e.cid, header: e.header, body, ...(e.delivery === "pending" ? { pending: true as const } : {}) });
    }
    return out;
  }

  /**
   * Kernel only: asks `ctx.sync` to align `q`'s set with the host (waiting up to `firstReadMs` on an unseen set)
   * without reading records back.
   */
  async want(q: RecordQuery): Promise<void> {
    await this.opened;
    this.touchSets(q);
    await this.syncFor(q.to, false)?.want(q);
  }

  /**
   * Signs a record as the calling app, with its grant, and keeps it here; the
   * host gets it now if it can be reached, later if not. Fails when the host
   * refuses it at once, with the host's word.
   */
  async write(input: WriteInput): Promise<Header> {
    const header = await this.sign(input, input.body);
    await this.commit(header, input.body, input.confirmed === true);
    return header;
  }

  /**
   * Signs several records as the calling app and keeps them here together: one write, and whoever watches is told
   * once. Nothing waits for the host's word: they are queued, the sync delivers the queue in batches
   * (specs/record.md "Delivering"), and a comparison of the sets they belong to (specs/sync.md) brings the host what
   * it still lacks. What the host refuses afterwards is marked refused (`refused()`). For many records whose standing
   * the host does not decide alone at once (the upgrade's records of V0.2, packages/upgrade): a record that counts
   * only with the host's word (`confirmed`, a city's governance record) is written with `write`, and two records of
   * one path are not given in one batch. Resolves once they are kept here; with no identity, fails as `write` does.
   */
  async writeAll(inputs: readonly WriteInput[]): Promise<Header[]> {
    await this.opened;
    if (inputs.length === 0) return [];
    const paths = new Set<string>();
    for (const input of inputs) {
      if (input.confirmed === true || input.type === ROLE_TYPE)
        throw new RecordError("bad", `a ${input.type} record that needs the host's word is written alone`);
      const path = `${input.type}\u0000${input.key}`;
      if (paths.has(path)) throw new RecordError("bad", `two records of ${input.type} ${input.key} in one batch`);
      paths.add(path);
    }
    // Each is signed after the one before it: its `at` is above the one before, as the signer's own records' are.
    const signed: Staged[] = [];
    let floor: number | undefined;
    for (const input of inputs) {
      const at = input.at ?? (floor !== undefined && floor >= this.now() ? floor + 1 : undefined);
      const header = await this.sign(at === undefined ? input : { ...input, at }, input.body);
      floor = Number(header.at);
      signed.push(staged(header, input.body));
    }
    await this.keepAll(signed, [], "pending");
    for (const s of signed) this.home.emit("store/written", s.header);
    // Delivered as the protocol has it, in the background: the queue in batches, then the sets compared.
    const tos = new Set(signed.map((s) => s.header.to));
    for (const to of tos) {
      const sync = this.syncFor(to, true);
      if (to !== undefined) void sync?.now({ to }).catch((err: unknown) => this.home.logger("store").debug(err));
    }
    return signed.map((s) => s.header);
  }

  /** Removes the person's own record at a path: signs a header with no body (specs/record.md), as the calling app. */
  async remove(input: Pick<WriteInput, "type" | "key" | "to" | "at" | "confirmed">): Promise<Header> {
    const header = await this.sign(input, undefined);
    await this.commit(header, undefined, input.confirmed === true);
    return header;
  }

  /** Checks a header as anyone would: its signature against the signer's DID document. A record held here was checked already. */
  async verify(header: Header): Promise<boolean> {
    await this.opened;
    const held = await this.entryOf(recordCid(header).toString());
    if (held && answers(held)) return true;
    try {
      return (await this.check(header)).ok;
    } catch {
      return false; // the signer's keys cannot be read now
    }
  }

  /**
   * Calls `changed` whenever what `query` answers may have changed, for as
   * long as the calling app stays loaded: once for the records that changed
   * together (a page that arrived from the host), not once for each of them.
   * Returns the way to stop.
   */
  watch(query: RecordQuery, changed: () => void): () => void {
    const watcher: Watcher = { query, changed };
    return this.ctx.effect(() => {
      this.m.watchers.add(watcher);
      return () => this.m.watchers.delete(watcher);
    }, "store.watch");
  }

  // ------------------------------------------------------- for the kernel

  /** Resolves once what was kept on this device has been read. */
  ready(): Promise<void> {
    return this.opened;
  }

  /** Whether a record is kept on this device. */
  has(id: string): boolean {
    if (this.m.ids.has(id)) return true;
    const hit = this.pagedDb?.hasSync?.(id) ?? false;
    if (hit) this.rememberId(id);
    return hit;
  }

  /** Asynchronous existence check that consults a paged database when `id` is outside the hot CID cache. */
  async hasHeld(id: string): Promise<boolean> {
    await this.opened;
    if (this.has(id)) return true;
    const paged = this.pagedDb;
    if (!paged) return false;
    const hit = (await paged.hasCids([id])).has(id);
    if (hit) this.rememberId(id);
    return hit;
  }

  /** A kept record that is in memory. One that is kept and is not, is read with `entryOf`. */
  entry(id: string): Entry | undefined {
    return this.m.held.get(id);
  }

  /** A kept record, read from the database when it is not in memory. */
  async entryOf(id: string): Promise<Entry | undefined> {
    await this.fetch([id]);
    return this.m.held.get(id);
  }

  /**
   * The header of a held record that is in memory, by the string form of its CID. What works a path out reads
   * the path's part first (`cover`), and what follows `prev` reads the records it leads to (`follow`).
   */
  readonly lookup: Lookup = (id) => {
    const e = this.m.held.get(id);
    return e && answers(e) ? e.header : undefined;
  };

  /**
   * Has in memory the kept records these headers list in `prev`, so that `lookup` finds them: for a plugin that
   * checks a record from elsewhere itself, before the store is asked to keep it.
   */
  async reach(headers: readonly Header[]): Promise<void> {
    await this.fetch(headers.flatMap((h) => h.prev.map((cid) => cid.toString())));
  }

  /** Reads every record into memory, for work that goes over all of them (an archive, a count of everything). */
  async all(): Promise<void> {
    await this.opened;
    if (this.pagedDb) return;
    await this.cover({});
  }

  /**
   * Checks a record that came from somewhere else and keeps it. "kept" when it
   * is new here, "held" when it was here already, "bad" when it does not
   * check. Rejects with a ResolveError when the signer's keys cannot be read now.
   */
  async accept(header: Header, body?: ValueMap): Promise<"kept" | "held" | "bad"> {
    const [taken] = await this.take([{ header, ...(body === undefined ? {} : { body }) }]);
    if (taken instanceof ResolveError) throw taken;
    return taken as "kept" | "held" | "bad";
  }

  /**
   * Checks records that came together (a page of an answer) and keeps those that check, in one write; whoever
   * watches is told once for them all. Answers what became of each, in the order given. A record that does not
   * check is left out and the others are kept; so are the others when the keys of one's signer cannot be read
   * now, and that one is "later".
   */
  async acceptAll(arrivals: readonly Arrival[]): Promise<Taken[]> {
    return (await this.take(arrivals)).map((taken) => (taken instanceof ResolveError ? "later" : taken));
  }

  /** Gives a body to a held record that has none yet, when the body is the one its header names. */
  keepBody(header: Header, body: ValueMap): Promise<void> {
    return this.keepBodies([{ header, body }]);
  }

  /** Gives their bodies to held records that have none yet, in one write; whoever watches is told once for them all. */
  async keepBodies(arrivals: readonly Arrival[]): Promise<void> {
    await this.opened;
    await this.keepAll(
      [],
      arrivals.map((a) => staged(a.header, a.body)),
      undefined,
    );
  }

  /** The body of a held record, when this device holds it. */
  async bodyOf(e: Entry): Promise<ValueMap | undefined> {
    const id = e.bodyId;
    if (id === undefined) return undefined;
    await this.opened;
    const cached = this.readCachedBody(id);
    if (cached) return cached;
    const bytes = await this.db.body(id);
    if (!bytes) return undefined;
    const body = decode(bytes) as ValueMap;
    this.cacheBody(id, body);
    return body;
  }

  /** Whether the body a held record names is held here; true for a record that names none. */
  async hasBody(id: string): Promise<boolean> {
    const e = await this.entryOf(id);
    return e === undefined || e.bodyId === undefined || (await this.bodyOf(e)) !== undefined;
  }

  /** Whether a held removal follows this held record, so that its body is gone for good. */
  async isRemoved(id: string): Promise<boolean> {
    const e = await this.entryOf(id);
    if (e === undefined) return false;
    if (this.pagedDb) {
      const chain = await this.loadPagedChain([{ by: e.by, type: e.type, key: e.key }], [], true);
      return (chain.byPath.get(pathOf(e)) ?? []).some(
        (other) => other.bodyId === undefined && answers(other) && follows(other.header, new Set([id]), chain.lookup).has(id),
      );
    }
    await this.coverPaths([e]);
    return this.removed(e, id);
  }

  /** The records of a set as items of a comparison (specs/sync.md "The Items"), replaced and removed ones included. */
  async items(filter: Pick<RecordQuery, "by" | "to" | "type" | "since" | "until">): Promise<NegentropyItem[]> {
    const paged = this.pagedDb;
    if (paged) {
      await this.opened;
      return paged.negentropyItems(filter);
    }
    await this.cover(partOf(filter));
    const out: NegentropyItem[] = [];
    for (const e of this.candidates(filter)) {
      if (answers(e) && matches(filter, e) && BigInt(e.at) >= 0n) out.push({ timestamp: e.at, id: e.cid.digest });
    }
    return out;
  }

  /** The records written here that the host has not kept yet, in the order they were written. */
  pending(): Entry[] {
    return [...this.m.waiting].filter((e) => e.delivery === "pending").sort((a, b) => (a.queued ?? 0) - (b.queued ?? 0));
  }

  /** The records written here that the host would not keep, with its word for each. */
  refused(): { entry: Entry; word: string }[] {
    const out: { entry: Entry; word: string }[] = [];
    for (const e of this.m.waiting) if (e.delivery?.startsWith("refused:")) out.push({ entry: e, word: e.delivery.slice(8) });
    return out;
  }

  /** Puts a held record in the queue for the host: one the host turns out to lack, or a refused one the person sends again. */
  queue(id: string): Promise<void> {
    return this.queueAll([id]);
  }

  /**
   * Puts held records in the queue for the host, behind what waits there, in the order given: one write for them
   * all, and whoever watches is told once. One that waits already keeps its place.
   */
  async queueAll(ids: readonly string[]): Promise<void> {
    await this.mark(ids.map((id) => [id, "pending"]));
    if (ids.length > 0) this.home.emit("sync/go");
  }

  /** The host's word for a record that was waiting: "ok" takes it out of the queue; any other word marks it refused. */
  settle(id: string, word: string): Promise<void> {
    return this.settleAll([[id, word]]);
  }

  /**
   * The host's words for records that were waiting and were given to it in one request, each under its CID: one
   * write for them all, and whoever watches is told once.
   */
  settleAll(words: readonly (readonly [id: string, word: string])[]): Promise<void> {
    return this.mark(words.map(([id, word]) => [id, word === "ok" ? undefined : `refused:${word}`]));
  }

  /** Forgets a record written here: one the host refused at once, or a refused one the person lets go. */
  async discard(id: string): Promise<void> {
    const e = await this.entryOf(id);
    if (!e) return;
    this.forget(e);
    if (!this.pagedDb) this.syncPaths([e]);
    await this.db.deleteRecord(id, this.now());
    if (this.pagedDb) await this.refreshPagedHeldBack(this.pagedDb);
    await this.dropBodyIfUnused(e.bodyId);
    this.changed([e.header]);
  }

  /**
   * Kernel only: evicts foreign-authored public cache records addressed to `cityDid`
   * while preserving every record authored by `keepAuthorDid` (`by === me`) and
   * every unaddressed personal record (`to === undefined`).
   */
  async purgeForeignCache(cityDid: string, keepAuthorDid: string): Promise<number> {
    const caller = this.callerName();
    if (isCompartmentApp(caller)) {
      throw new RecordError("deny", `${caller} may not clear city cache`);
    }
    await this.opened;
    if (cityDid === "") return 0;
    const paged = this.pagedDb;
    if (paged) {
      const { removed, droppedBodies, deletedSetIds } = await paged.purgeForeign(cityDid, keepAuthorDid, this.now());
      await this.refreshPagedHeldBack(paged);
      for (const id of deletedSetIds) this.m.sets.delete(id);
      if (removed.length === 0) return 0;
      const headers: Header[] = [];
      for (const stored of removed) {
        this.m.ids.delete(stored.cid);
        this.m.held.delete(stored.cid);
        headers.push(Entry.kept(stored).header);
      }
      for (const bodyId of droppedBodies) this.m.bodies.delete(bodyId);
      this.changed(headers);
      return removed.length;
    }
    // Records are not kept together by the city they are written to: all of them are read for this.
    await this.cover({});
    const victims: Entry[] = [];
    for (const e of this.m.held.values()) {
      if (e.to !== cityDid) continue;
      if (keepAuthorDid !== "" && e.by === keepAuthorDid) continue;
      if (e.delivery !== undefined) continue;
      victims.push(e);
    }
    if (victims.length === 0) return 0;
    const now = this.now();
    for (const e of victims) {
      this.forget(e);
      await this.db.deleteRecord(e.id, now);
      await this.dropBodyIfUnused(e.bodyId);
    }
    this.syncPaths(victims);
    for (const set of [...this.m.sets.values()]) {
      if (set.to === cityDid && (keepAuthorDid === "" || set.by !== keepAuthorDid)) {
        this.m.sets.delete(set.id);
        await this.db.deleteSet(set.id);
      }
    }
    this.changed(victims.map((e) => e.header));
    return victims.length;
  }

  /** The sets this device has read from its host in full, or begun to (sync.ts). */
  sets(): StoredSet[] {
    return [...this.m.sets.values()];
  }

  /** Keeps where a set stands: read, or how far its first reading has come. When it was last read here is kept with it. */
  async markSynced(set: StoredSet): Promise<void> {
    await this.opened;
    const usedAt = set.usedAt ?? this.m.sets.get(set.id)?.usedAt ?? this.now();
    const kept = { ...set, usedAt };
    this.m.sets.set(set.id, kept);
    await this.db.putSet(kept);
  }

  /**
   * Kernel only: lets go of the sets no query on this device read for `days` days (`usedAt`). They are no longer
   * kept in line with the host: the sync keeps in line what `sets()` lists when it starts, and the store lets the
   * idle ones go while it opens, before that (`idleSetDays`). The records only they held, signed by others and
   * settled, are let go too, once the person is known (`forgetIdle`); the person's own records and those still
   * waiting for the host stay. A set asked for again is read from the host again. Answers the sets let go.
   */
  async dropIdleSets(days: number = this.config.idleSetDays, wait = true): Promise<StoredSet[]> {
    if (wait) await this.opened;
    const now = this.now();
    const idle: StoredSet[] = [];
    for (const set of [...this.m.sets.values()]) {
      if (set.usedAt === undefined) {
        const kept = { ...set, usedAt: now };
        this.m.sets.set(set.id, kept);
        await this.db.putSet(kept).catch((err: unknown) => this.home.logger("store").warn(err));
        continue;
      }
      if (days > 0 && now - set.usedAt >= days * DAY_MS) idle.push(set);
    }
    for (const set of idle) {
      this.m.sets.delete(set.id);
      await this.db.deleteSet(set.id);
    }
    if (idle.length > 0) {
      this.m.idle.push(...idle);
      void this.forgetIdle().catch((err: unknown) => this.home.logger("store").warn(err));
    }
    return idle;
  }

  private async forgetIdle(): Promise<number> {
    await this.opened;
    const me = this.home.get("keys")?.did();
    const paged = this.pagedDb;
    if (me === undefined || this.m.idle.length === 0) return 0;
    const idle = this.m.idle.splice(0);
    if (!paged) return 0;
    const { removed, droppedBodies } = await paged.forgetSets(idle, [...this.m.sets.values()], me, this.now());
    await this.refreshPagedHeldBack(paged);
    if (removed.length === 0) return 0;
    const headers: Header[] = [];
    for (const stored of removed) {
      this.m.ids.delete(stored.cid);
      this.m.held.delete(stored.cid);
      headers.push(Entry.kept(stored).header);
    }
    for (const body of droppedBodies) this.m.bodies.delete(body);
    this.changed(headers);
    return removed.length;
  }

  private touchSets(q: RecordQuery): void {
    const now = this.now();
    noteOpened(pageStorage(), this.dbName, now);
    const wanted = setOf(q);
    if (!wanted || this.m.sets.size === 0) return;
    for (const set of [...this.m.sets.values()]) {
      if (!covers(set, wanted) || (set.usedAt !== undefined && now - set.usedAt < TOUCH_MS)) continue;
      const kept = { ...set, usedAt: now };
      this.m.sets.set(set.id, kept);
      void this.db.putSet(kept).catch((err: unknown) => this.home.logger("store").warn(err));
    }
  }

  /** Kernel only: where this device keeps its records, once the store is open; and why not in SQLite on OPFS, when that failed. */
  kept(): { readonly backend: Backend | undefined; readonly fellBack?: string } {
    return { backend: this.m.backend, ...(this.m.fellBack === undefined ? {} : { fellBack: this.m.fellBack }) };
  }

  /**
   * Kernel only: whether what was written here and is not on the host yet may be lost. A browser may clear an
   * origin's storage it was not asked to keep, or that it would not keep (Safari after seven days without a visit,
   * any browser when space runs short); what the host has comes back, what it does not is gone. `atRisk` while
   * records or files wait for the host and the browser does not say it keeps the storage. For the page to show.
   */
  async keeping(): Promise<Keeping> {
    await this.opened;
    const unsentRecords = this.pending().length;
    const unsentFiles = this.home.get("files")?.pending().length ?? 0;
    const storage = typeof navigator === "undefined" ? undefined : navigator.storage;
    let persisted: boolean | undefined;
    try {
      persisted = typeof storage?.persisted === "function" ? await storage.persisted() : undefined;
    } catch {
      persisted = undefined;
    }
    return {
      persisted,
      unsentRecords,
      unsentFiles,
      atRisk: persisted !== true && unsentRecords + unsentFiles > 0,
      backend: this.m.backend,
    };
  }

  /** How many records a host gave that did not check, since this page opened. */
  get rejected(): number {
    return this.m.rejected;
  }

  // -------------------------------------------------------------- inside

  private get db(): RecordDb {
    if (!this.chosenDb) throw new RecordError("broken", "the record store was used before it was open");
    return this.chosenDb;
  }

  private get pagedDb(): PagedRecordDb | undefined {
    const db = this.chosenDb;
    return db !== undefined && isPagedRecordDb(db) ? db : undefined;
  }

  private rememberId(id: string): void {
    if (!this.pagedDb) {
      this.m.ids.add(id);
      return;
    }
    this.m.ids.delete(id);
    this.m.ids.add(id);
    if (this.m.ids.size <= MAX_PAGED_IDS) return;
    for (const candidate of this.m.ids) {
      if (this.m.held.get(candidate)?.delivery !== undefined) continue;
      this.m.ids.delete(candidate);
      if (this.m.ids.size <= MAX_PAGED_IDS) break;
    }
  }

  private cachePagedEntry(entry: Entry): void {
    this.m.held.delete(entry.id);
    this.m.held.set(entry.id, entry);
    if (entry.delivery !== undefined) this.m.waiting.add(entry);
    else this.m.waiting.delete(entry);
    const excess = this.m.held.size - this.m.waiting.size - MAX_PAGED_ENTRIES;
    if (excess <= 0) return;
    let left = excess;
    for (const [id, other] of this.m.held) {
      if (other.delivery !== undefined) continue;
      this.m.held.delete(id);
      left -= 1;
      if (left <= 0) break;
    }
  }

  private readCachedBody(id: string): ValueMap | undefined {
    const body = this.m.bodies.get(id);
    if (body) {
      this.m.bodies.delete(id);
      this.m.bodies.set(id, body);
    }
    return body;
  }

  private cacheBody(id: string, body: ValueMap): void {
    this.m.bodies.delete(id);
    this.m.bodies.set(id, body);
    while (this.m.bodies.size > this.config.bodiesHeld) {
      const oldest = this.m.bodies.keys().next().value;
      if (oldest === undefined) break;
      this.m.bodies.delete(oldest);
    }
  }

  private async bodiesOf(entries: readonly Entry[]): Promise<Map<string, ValueMap>> {
    const out = new Map<string, ValueMap>();
    const missing = new Set<string>();
    for (const e of entries) {
      const id = e.bodyId;
      if (id === undefined || out.has(id)) continue;
      const held = this.readCachedBody(id);
      if (held) out.set(id, held);
      else missing.add(id);
    }
    if (missing.size === 0) return out;
    const fetched = await this.db.getBodies([...missing]);
    const work = stretch();
    for (const [id, bytes] of fetched) {
      // A body is kept under the CID its header names, after its bytes were hashed to that CID (keepAll).
      const body = decode(bytes) as ValueMap;
      out.set(id, body);
      this.cacheBody(id, body);
      const turn = work.rest();
      if (turn) await turn;
    }
    return out;
  }

  private async queryPagedEntries(paged: PagedRecordDb, q: RecordQuery, allow?: (e: Entry) => boolean): Promise<Entry[]> {
    const limit = q.limit !== undefined ? Math.max(0, q.limit) : undefined;
    if (limit === 0) return [];
    const parsed = q.from !== undefined ? parseRecordCursor(q.from) : undefined;
    if (q.from !== undefined && parsed === undefined) return [];
    const nowMs = this.now();
    const base = {
      ...(q.by === undefined ? {} : { by: q.by }),
      ...(q.to === undefined ? {} : { to: q.to }),
      ...(q.type === undefined ? {} : { type: q.type }),
      ...(q.key === undefined ? {} : { key: q.key }),
      ...(q.since === undefined ? {} : { since: q.since }),
      ...(q.until === undefined ? {} : { until: q.until }),
      nowMs,
    };
    const run = (cursor: PagedCursor | undefined, pageLimit: number | undefined): Promise<StoredRecord[]> => {
      const arg = {
        ...base,
        ...(cursor === undefined ? {} : { cursor }),
        ...(pageLimit === undefined ? {} : { limit: pageLimit }),
      };
      return q.all ? paged.queryAllPage(arg) : paged.queryCurrentPage(arg);
    };
    const initialCursor: PagedCursor | undefined = parsed ? { at: parsed.at, cidBytes: parsed.cid.bytes } : undefined;
    if (limit === undefined) {
      const rows = await run(initialCursor, undefined);
      const out: Entry[] = [];
      for (const row of rows) {
        this.rememberId(row.cid);
        const entry = Entry.kept(row);
        if (!allow || allow(entry)) out.push(entry);
      }
      return out;
    }
    const out: Entry[] = [];
    let cursor = initialCursor;
    let batchSize = limit;
    while (out.length < limit) {
      const rows = await run(cursor, batchSize);
      if (rows.length === 0) break;
      for (const row of rows) {
        this.rememberId(row.cid);
        const entry = Entry.kept(row);
        if (!allow || allow(entry)) {
          out.push(entry);
          if (out.length >= limit) break;
        }
      }
      if (out.length >= limit || rows.length < batchSize) break;
      const last = Entry.kept(rows[rows.length - 1] as StoredRecord);
      cursor = { at: BigInt(last.at), cidBytes: last.cid.bytes };
      batchSize = Math.max(limit - out.length, 32);
    }
    return out;
  }

  /**
   * Loads an ephemeral causal graph for `slices` and `extraIds` without retaining
   * settled records in `this.m.held` or `this.m.paths`.
   */
  private async loadPagedChain(
    slices: readonly Slice[],
    extraIds: readonly string[],
    followRemovalsOnly: boolean,
    extraRemovals: readonly Header[] = [],
  ): Promise<{ byCid: Map<string, Entry>; byPath: Map<string, Entry[]>; lookup: Lookup }> {
    const byCid = new Map<string, Entry>();
    const byPath = new Map<string, Entry[]>();
    const addEntry = (e: Entry): void => {
      if (byCid.has(e.id)) return;
      byCid.set(e.id, e);
      const p = pathOf(e);
      const list = byPath.get(p);
      if (list) list.push(e);
      else byPath.set(p, [e]);
    };
    for (const w of this.m.waiting) addEntry(w);
    const uniqueSlices = new Map<string, Slice>();
    for (const s of slices) uniqueSlices.set(`${s.by ?? ""}\u0000${s.type ?? ""}\u0000${s.key ?? ""}`, s);
    if (uniqueSlices.size > 0) {
      for (const row of await this.db.slices([...uniqueSlices.values()])) {
        this.rememberId(row.cid);
        addEntry(Entry.kept(row));
      }
    }
    const missingExtra = [...new Set(extraIds)].filter((id) => !byCid.has(id));
    if (missingExtra.length > 0) {
      for (const row of await this.db.records(missingExtra)) {
        this.rememberId(row.cid);
        addEntry(Entry.kept(row));
      }
    }
    const starters: Header[] = [...extraRemovals];
    for (const e of byCid.values()) {
      if (!followRemovalsOnly || e.bodyId === undefined) starters.push(e.header);
    }
    const seen = new Set<string>();
    let next = starters.flatMap((h) => h.prev.map((cid) => cid.toString()));
    while (next.length > 0) {
      const round = [...new Set(next)].filter((id) => !seen.has(id));
      if (round.length === 0) break;
      for (const id of round) seen.add(id);
      const uncached = round.filter((id) => !byCid.has(id));
      if (uncached.length > 0) {
        for (const row of await this.db.records(uncached)) {
          this.rememberId(row.cid);
          addEntry(Entry.kept(row));
        }
      }
      next = round.flatMap((id) => byCid.get(id)?.header.prev.map((cid) => cid.toString()) ?? []);
    }
    const lookup: Lookup = (id) => {
      const e = byCid.get(id);
      return e && answers(e) ? e.header : undefined;
    };
    return { byCid, byPath, lookup };
  }

  private async open(): Promise<void> {
    const chosen = await this.chosen;
    this.chosenDb = chosen.db;
    this.m.backend = chosen.backend;
    this.m.fellBack = chosen.fellBack;
    if (chosen.fellBack !== undefined) {
      this.home.logger("store").warn("records are kept in %s: SQLite on OPFS could not be used: %s", chosen.backend, chosen.fellBack);
    }
    const { ids, sets, waiting } = await this.db.open();
    if (this.pagedDb) {
      for (const stored of waiting) {
        this.rememberId(stored.cid);
        this.cachePagedEntry(Entry.kept(stored));
      }
      await this.refreshPagedHeldBack(this.pagedDb);
    } else {
      for (const id of ids) this.m.ids.add(id);
      const touched: Entry[] = [];
      for (const stored of waiting) {
        const e = this.restore(stored);
        if (e) touched.push(e);
      }
      this.syncPaths(touched);
    }
    for (const set of sets) this.m.sets.set(set.id, set);
    await this.dropIdleSets(this.config.idleSetDays, false);
    const now = this.now();
    noteOpened(pageStorage(), this.dbName, now);
    void sweepIdle({
      storage: pageStorage(),
      locks: pageLocks(),
      family: "pol-records:pub:",
      own: this.dbName,
      days: this.config.publicCacheDays,
      now,
      held: (name) => [`pol-opfs-lock:${name}`, idbLockName(name)],
      drop: async (name) => {
        await removeOpfsRecordDir(name);
        return deleteIndexedDb(name);
      },
    }).catch((err: unknown) => this.home.logger("store").warn(err));
  }

  /**
   * Takes a record the database kept into memory. What was kept was checked when it was kept: neither its
   * signature nor its hash is worked out again. One that is in memory already stays as it is there, which is at
   * least as new; one that was dropped since the database was asked is left out.
   */
  private restore(stored: StoredRecord): Entry | undefined {
    const held = this.m.held.get(stored.cid);
    if (held) return held;
    if (!this.m.ids.has(stored.cid)) return undefined;
    const entry = Entry.kept(stored);
    this.index(entry);
    return entry;
  }

  /** Whether every record of a part is in memory. */
  private isCovered(part: Slice): boolean {
    const path = onePath(part);
    return (path !== undefined && this.m.coveredPaths.has(path)) || this.m.covered.some((have) => within(part, have));
  }

  /**
   * Has parts of the records in memory, whole: each read from the database once, and kept whole after that by
   * every record that is kept or dropped here, or that another page tells of.
   */
  private async coverAll(parts: readonly Slice[]): Promise<void> {
    await this.opened;
    const name = (part: Slice): string => `${part.by ?? ""}\u0000${part.type ?? ""}\u0000${part.key ?? ""}`;
    const wanted = new Map<string, Slice>();
    for (const part of parts) if (!this.isCovered(part)) wanted.set(name(part), part);
    if (wanted.size === 0) return;
    const waits: Promise<void>[] = [];
    const fresh: [string, Slice][] = [];
    for (const [key, part] of wanted) {
      const reading = this.m.reading.get(key);
      if (reading) waits.push(reading);
      else fresh.push([key, part]);
    }
    if (fresh.length > 0) {
      const reading = this.db
        .slices(fresh.map(([, part]) => part))
        .then((rows) => {
          const touched: Entry[] = [];
          for (const row of rows) {
            const e = this.restore(row);
            if (e) touched.push(e);
          }
          this.syncPaths(touched);
          for (const [, part] of fresh) {
            const path = onePath(part);
            if (path !== undefined) this.m.coveredPaths.add(path);
            else this.m.covered.push(part);
          }
        })
        .finally(() => {
          for (const [key] of fresh) this.m.reading.delete(key);
        });
      for (const [key] of fresh) this.m.reading.set(key, reading);
      waits.push(reading);
    }
    await Promise.all(waits);
  }

  private cover(part: Slice): Promise<void> {
    return this.coverAll([part]);
  }

  /** Has the paths of these records in memory, each whole, in one reading. */
  private coverPaths(of: readonly Pick<Header, "by" | "type" | "key">[]): Promise<void> {
    return this.coverAll(of.map((h) => ({ by: h.by, type: h.type, key: h.key })));
  }

  /** Has the kept records with these CIDs in memory. */
  private async fetch(ids: readonly string[]): Promise<void> {
    await this.opened;
    if (this.pagedDb) {
      const missing = [...new Set(ids)].filter((id) => !this.m.held.has(id));
      if (missing.length === 0) return;
      for (const row of await this.db.records(missing)) {
        this.rememberId(row.cid);
        this.cachePagedEntry(Entry.kept(row));
      }
      return;
    }
    const missing = ids.filter((id) => this.m.ids.has(id) && !this.m.held.has(id));
    if (missing.length === 0) return;
    const touched: Entry[] = [];
    for (const row of await this.db.records(missing)) {
      const e = this.restore(row);
      if (e) touched.push(e);
    }
    this.syncPaths(touched);
  }

  /** Has in memory every kept record these headers follow, through `prev`, as far as records are kept. */
  private async follow(headers: readonly Header[]): Promise<void> {
    const seen = new Set<string>();
    let next = headers.flatMap((h) => h.prev.map((cid) => cid.toString()));
    while (next.length > 0) {
      const round = [...new Set(next)].filter((id) => !seen.has(id) && this.m.ids.has(id));
      for (const id of round) seen.add(id);
      await this.fetch(round);
      next = round.flatMap((id) => this.m.held.get(id)?.header.prev.map((cid) => cid.toString()) ?? []);
    }
  }

  /** The records in memory a query can match, read from the index its type names. */
  private candidates(q: Pick<RecordQuery, "by" | "type" | "key">): Iterable<Entry> {
    if (q.type === undefined) return this.m.held.values();
    const prefix = prefixOf(q.type);
    // One path: its records, not every record of its type.
    if (prefix === undefined && q.by !== undefined && q.key !== undefined)
      return this.m.paths.get(pathOf({ by: q.by, type: q.type, key: q.key })) ?? [];
    if (prefix === undefined) return this.m.types.get(q.type) ?? [];
    const out: Entry[] = [];
    for (const [type, entries] of this.m.types) if (type.startsWith(prefix)) out.push(...entries);
    return out;
  }

  /** Another page of this device kept or dropped records: this page's copy follows, and tells of them together. */
  private async reread(ids: readonly string[], removed?: ReadonlyMap<string, StoredRecord>): Promise<void> {
    await this.opened;
    if (this.pagedDb) {
      const rows = await this.db.records(ids);
      const byId = new Map(rows.map((r) => [r.cid, r]));
      const moved: Header[] = [];
      for (const id of ids) {
        const was = this.m.held.get(id);
        const kept = byId.get(id);
        if (kept) {
          this.rememberId(id);
          const now = Entry.kept(kept);
          if (now.delivery !== undefined || was !== undefined) this.cachePagedEntry(now);
          moved.push(now.header);
        } else {
          this.m.ids.delete(id);
          if (was) {
            this.m.waiting.delete(was);
            this.m.held.delete(id);
            moved.push(was.header);
          } else {
            const gone = removed?.get(id);
            if (gone) moved.push(Entry.kept(gone).header);
          }
        }
      }
      await this.refreshPagedHeldBack(this.pagedDb);
      this.changed(moved);
      return;
    }
    const stored = await Promise.all(ids.map((id) => this.db.record(id)));
    const moved: Header[] = [];
    for (const [i, id] of ids.entries()) {
      const was = this.m.held.get(id);
      if (was) this.unindex(was);
      const kept = typeof stored[i]?.type === "string" ? stored[i] : undefined;
      if (kept) this.m.ids.add(id);
      else this.m.ids.delete(id);
      const now = kept ? this.restore(kept) : undefined;
      const gone = !now && !was ? removed?.get(id) : undefined;
      const header = now?.header ?? was?.header ?? (gone ? Entry.kept(gone).header : undefined);
      if (header) moved.push(header);
    }
    this.syncPaths(moved);
    this.changed(moved);
  }

  /**
   * Signs a record for the calling app as specs/record.md asks of a signer.
   *
   * `prev` (Updating and Removing): "Its `prev` contains the CID of every
   * record of that path that is current, as far as the signer knows", besides
   * what the caller lists. So a new record at a path replaces what was there
   * whatever the clocks say, and a removal follows what it removes, which is
   * what makes a host discard those bodies.
   *
   * `at` (Time): not lower than the clock, greater than the `at` of every
   * record in `prev`, and greater than the `at` of every record signed before
   * with the same key. For a city's governance record the clock is "the later
   * of its own clock and the host's" (specs/city.md "The Chain").
   */
  private async sign(input: Pick<WriteInput, "type" | "key" | "to" | "at" | "prev">, body: ValueMap | undefined): Promise<Header> {
    await this.opened;
    // `this.ctx` is the caller's context: its keys service checks the caller's own grant.
    const keys = this.ctx.get("keys");
    const by = keys?.did();
    if (!keys || by === undefined) {
      // A write is where an identity is needed: the person is asked for one first, where the page can ask.
      await this.home.bail("store/no-identity", input.type)?.catch(() => {});
      throw new RecordError("auth", "no identity is unlocked on this device", "这台设备上还没有打开身份。");
    }
    // An app writes to the city it runs in, or to none (zumind 0157), and never directly to private me/* slots:
    // the Personal Pod middle layer enforces city isolation inside the signing path.
    const caller = this.callerName();
    const pod = this.home.get("pod") as PodKernelBridge | undefined;
    const denied = pod
      ? pod.checkWrite(caller, input.to, input.type)
      : checkPodWriteTarget(caller, this.activeCityForCaller(), input.to, input.type);
    if (denied !== undefined) {
      throw new RecordError("deny", denied, "应用只能写给它所在的城。");
    }
    // A closed city (zumind 0184) can be viewed and not changed: nothing is signed to it but a coordinator's word that
    // opens it again. Its card is read from this device, so the refusal does not wait on the network.
    if (input.to !== undefined && input.to !== by) {
      const closed = await this.closedAt(input.to);
      if (closed !== undefined && !(input.type === CARD_ASK_TYPE && body?.closed === false))
        throw new RecordError("closed", `${input.to} was closed at ${closed}; ${input.type} is not signed to it`);
    }
    // The path's records, the ones they follow, the ones the caller lists, and this person's own: all in memory
    // before the path is worked out and the time is chosen.
    const path = `${by}\u0000${input.type}\u0000${input.key}`;
    const pub = keys.pub();
    const hostNow = input.type === ROLE_TYPE ? this.ctx.get("link")?.hostNow() : undefined;
    const currentNow = this.now();
    const clock = Math.max(currentNow, hostNow ?? 0);
    const now = input.at ?? clock;

    if (this.pagedDb) {
      const chain = await this.loadPagedChain(
        [{ by, type: input.type, key: input.key }],
        (input.prev ?? []).map((cid) => cid.toString()),
        false,
      );
      const atPath = (chain.byPath.get(path) ?? []).filter((e) => actsAt(e, currentNow));
      const prev = sortPrev([...(input.prev ?? []), ...resolvePath(atPath, chain.lookup).current.map((r) => r.cid)]);
      const prevAts = prev.map((cid) => chain.lookup(cid.toString())?.at).filter((at) => at !== undefined);
      let last: number | bigint | undefined;
      for (const row of await this.db.since(by, now)) {
        if (last !== undefined && BigInt(row.at) <= BigInt(last)) continue;
        const entry = Entry.kept(row);
        if (entry.header.pub === pub) last = entry.at;
      }
      for (const e of this.m.waiting) {
        if (e.by !== by || BigInt(e.at) < BigInt(now) || (last !== undefined && BigInt(e.at) <= BigInt(last))) continue;
        if (e.header.pub === pub) last = e.at;
      }
      return keys.sign(
        {
          by,
          type: input.type,
          key: input.key,
          at: nextAt(now, prevAts, last),
          body: body === undefined ? null : bodyCid(body),
          ...(input.to === undefined ? {} : { to: input.to }),
          ...(prev.length === 0 ? {} : { prev }),
        },
        body,
      );
    }

    await this.cover({ by, type: input.type, key: input.key });
    await this.fetch((input.prev ?? []).map((cid) => cid.toString()));
    await this.follow((this.m.paths.get(path) ?? []).map((e) => e.header));
    const atPath = (this.m.paths.get(path) ?? []).filter((e) => actsAt(e, currentNow));
    const prev = sortPrev([...(input.prev ?? []), ...resolvePath(atPath, this.lookup).current.map((r) => r.cid)]);
    const prevAts = prev.map((cid) => this.lookup(cid.toString())?.at).filter((at) => at !== undefined);
    // "Greater than the `at` of every record signed before with the same key": only one at or after the time
    // about to be chosen can raise it. Those are asked of the database, and of the records signed here that it
    // may not have kept yet; only their headers are read for the key that signed them.
    const sinceTouched: Entry[] = [];
    for (const row of await this.db.since(by, now)) {
      const e = this.restore(row);
      if (e) sinceTouched.push(e);
    }
    this.syncPaths(sinceTouched);
    let last: number | bigint | undefined;
    for (const e of this.m.held.values()) {
      if (e.by !== by || BigInt(e.at) < BigInt(now) || (last !== undefined && BigInt(e.at) <= BigInt(last))) continue;
      if (e.header.pub === pub) last = e.at;
    }
    return keys.sign(
      {
        by,
        type: input.type,
        key: input.key,
        at: nextAt(now, prevAts, last),
        body: body === undefined ? null : bodyCid(body),
        ...(input.to === undefined ? {} : { to: input.to }),
        ...(prev.length === 0 ? {} : { prev }),
      },
      body,
    );
  }

  /** When a city's card on this device says it was closed (zumind 0184); undefined while it is open, or for no city. */
  private async closedAt(city: string): Promise<number | undefined> {
    const held = await this.readLocal({ by: city, to: city, type: CITY_CARD_TYPE, key: CITY_CARD_KEY });
    return cardOf(held.find((r) => r.header.by === city)?.body)?.closed;
  }

  /** Whether a removal held at this record's path follows it: then its body is not kept, however it arrives. */
  private removed(header: Pick<Header, "by" | "type" | "key">, id: string): boolean {
    return (this.m.paths.get(pathOf(header)) ?? []).some(
      (e) => e.bodyId === undefined && answers(e) && follows(e.header, new Set([id]), this.lookup).has(id),
    );
  }

  private isKey(by: string, pub: string, at: number | bigint): Promise<boolean> {
    return this.home.bail("store/is-key", by, pub, at) ?? this.resolver.isKeyOf(by, pub, at);
  }

  private async check(header: Header): ReturnType<typeof verifyRecord> {
    if (this.pagedDb && header.prev.length > 0) {
      await this.fetch(header.prev.map((cid) => cid.toString()));
    }
    return verifyRecord(header, {
      isKeyOf: (by, pub, at) => this.isKey(by, pub, at),
      atOf: (cid) => this.lookup(cid.toString())?.at,
      dev: this.dev,
    });
  }

  /**
   * Checks arrivals and keeps those that check, as one batch. For each, in the order given: "kept", "held", "bad",
   * or the ResolveError that says its signer's keys cannot be read now. Any other failure to read keys is thrown,
   * after the arrivals that checked are kept.
   */
  private async take(arrivals: readonly Arrival[]): Promise<(Exclude<Taken, "later"> | ResolveError)[]> {
    await this.opened;
    const out: (Exclude<Taken, "later"> | ResolveError)[] = [];
    const given = arrivals.map((a) => staged(a.header, a.body));
    const paged = this.pagedDb;
    const alreadyHeld = new Set<string>();
    const prevHeaders = new Map<string, Header>();
    if (paged) {
      const uncachedIds: string[] = [];
      for (const g of given) {
        if (this.m.ids.has(g.id)) alreadyHeld.add(g.id);
        else uncachedIds.push(g.id);
      }
      if (uncachedIds.length > 0) {
        for (const hit of await paged.hasCids(uncachedIds)) {
          this.rememberId(hit);
          alreadyHeld.add(hit);
        }
      }
      const prevIds = [...new Set(given.flatMap((g) => (alreadyHeld.has(g.id) ? [] : g.header.prev.map((cid) => cid.toString()))))];
      if (prevIds.length > 0) {
        for (const row of await paged.records(prevIds)) {
          this.rememberId(row.cid);
          const e = Entry.kept(row);
          if (answers(e)) prevHeaders.set(row.cid, e.header);
        }
      }
    } else {
      for (const g of given) if (this.m.ids.has(g.id)) alreadyHeld.add(g.id);
    }

    // A signer whose keys could not be read is not asked for again in this batch: each of their records gets the same answer.
    const unread = new Map<string, ResolveError>();
    const isKeyOf = async (by: string, pub: string, at: number | bigint): Promise<boolean> => {
      const failed = unread.get(by);
      if (failed) throw failed;
      try {
        return await this.isKey(by, pub, at);
      } catch (err) {
        if (err instanceof ResolveError) unread.set(by, err);
        throw err;
      }
    };
    // The keys of each signer are read once, a few signers at a time, so the checks below find them read. Each
    // check asks again for its own record: what is answered here keeps no record and leaves none out.
    const signers = new Map<string, Header>();
    for (const g of given) if (!alreadyHeld.has(g.id) && !signers.has(g.header.by)) signers.set(g.header.by, g.header);
    // A record is compared with the `at` of what it lists in `prev`: the listed records that are kept are read.
    if (!paged) {
      await this.fetch(given.flatMap((g) => (alreadyHeld.has(g.id) ? [] : g.header.prev.map((cid) => cid.toString()))));
    }
    const first = [...signers.values()];
    const warm = async (): Promise<void> => {
      if (first.length <= 1) return;
      for (let i = 0; i < first.length; i += SIGNERS_AT_ONCE) {
        await Promise.all(first.slice(i, i + SIGNERS_AT_ONCE).map((h) => isKeyOf(h.by, h.pub, h.at).catch(() => undefined)));
      }
    };
    const unseen = [...new Map(given.filter((g) => !alreadyHeld.has(g.id)).map((g) => [g.id, g])).values()];
    const [verdicts] = await Promise.all([this.pool.check(unseen.map((g) => g.header)), warm()]);
    const before = new Map<string, PreVerdict>(unseen.map((g, i) => [g.id, verdicts[i]]));
    // Checked in the order given, so a record is compared with the `at` of what it lists in `prev` when that is
    // held or came earlier in the batch, as if they had come one by one.
    const checked = new Map<string, Staged>();
    const bodies: Staged[] = [];
    let thrown: unknown;
    const work = stretch();
    for (const g of given) {
      if (alreadyHeld.has(g.id) || checked.has(g.id)) {
        out.push("held");
        if (g.body !== undefined) bodies.push(g);
        continue;
      }
      try {
        const failed =
          before.get(g.id) ??
          (await afterSignature(g.header, isKeyOf, (cid) => {
            const key = cid.toString();
            return (checked.get(key)?.header ?? prevHeaders.get(key) ?? this.lookup(key))?.at;
          }));
        if (failed === undefined) {
          checked.set(g.id, g);
          out.push("kept");
        } else {
          this.m.rejected += 1;
          this.home.logger("store").warn("a record that does not check was left out: %s", failed);
          out.push("bad");
        }
      } catch (err) {
        if (err instanceof ResolveError && err.failure === "unavailable") out.push(err);
        else {
          // Thrown below, once the others are kept: this answer is given to nobody.
          thrown ??= err;
          out.push("bad");
        }
      }
      const turn = work.rest();
      if (turn) await turn;
    }
    const fresh = await this.keepAll([...checked.values()], bodies, undefined);
    if (thrown !== undefined) throw thrown;
    // One that another page or another batch kept while this one was checked was here already.
    return out.map((taken, i) => (taken === "kept" && !fresh.has((given[i] as Staged).id) ? "held" : taken));
  }

  private async keepAllPaged(
    paged: PagedRecordDb,
    checked: readonly Staged[],
    late: readonly Staged[],
    delivery: string | undefined,
  ): Promise<Set<string>> {
    const given = [...checked, ...late];
    const judged = given.filter((g) => g.header.body === null || g.body !== undefined).map((g) => g.header);
    const chain = await this.loadPagedChain(
      judged.map((h) => ({ by: h.by, type: h.type, key: h.key })),
      given.map((g) => g.id),
      true,
      judged.filter((h) => h.body === null),
    );
    const existingChecked = checked.length > 0 ? await paged.hasCids(checked.map((g) => g.id)) : new Set<string>();
    for (const hit of existingChecked) this.rememberId(hit);

    const asked: string[] = [];
    for (const g of given) {
      if (g.body === undefined || g.header.body === null || !chain.byCid.has(g.id)) continue;
      const body = g.header.body.toString();
      if (!this.m.bodies.has(body)) asked.push(body);
    }
    const present = asked.length > 0 ? await paged.bodiesHeld(asked) : new Set<string>();

    const atRisk = new Set<string>();
    for (const g of checked) {
      if (g.header.body !== null || existingChecked.has(g.id) || chain.byCid.has(g.id)) continue;
      for (const e of chain.byPath.get(pathOf(g.header)) ?? []) {
        if (e.bodyId !== undefined) atRisk.add(e.bodyId);
      }
    }
    const naming = atRisk.size > 0 ? await paged.naming([...atRisk]) : new Map<string, string[]>();
    const otherNamingIds = [...new Set([...naming.values()].flat())].filter((id) => !chain.byCid.has(id));
    if (otherNamingIds.length > 0) {
      const otherRows = await paged.records(otherNamingIds);
      if (otherRows.length > 0) {
        const extraChain = await this.loadPagedChain(
          otherRows.map((r) => ({ by: r.by, type: r.type, key: r.key })),
          [],
          true,
        );
        for (const [cid, entry] of extraChain.byCid) {
          if (!chain.byCid.has(cid)) {
            chain.byCid.set(cid, entry);
            const p = pathOf(entry);
            const list = chain.byPath.get(p);
            if (list) list.push(entry);
            else chain.byPath.set(p, [entry]);
          }
        }
      }
    }

    const fresh: Entry[] = [];
    const told: Header[] = [];
    const seenFresh = new Set<string>();
    for (const g of checked) {
      if (existingChecked.has(g.id) || chain.byCid.has(g.id) || seenFresh.has(g.id)) continue;
      seenFresh.add(g.id);
      const entry = Entry.fresh(g.cid, g.header, delivery, delivery === "pending" ? this.stamp() : undefined);
      chain.byCid.set(entry.id, entry);
      const p = pathOf(entry);
      const list = chain.byPath.get(p);
      if (list) list.push(entry);
      else chain.byPath.set(p, [entry]);
      fresh.push(entry);
      told.push(g.header);
    }
    const isNew = new Set(fresh.map((e) => e.id));
    const isRemovedInChain = (header: Pick<Header, "by" | "type" | "key">, id: string): boolean =>
      (chain.byPath.get(pathOf(header)) ?? []).some(
        (e) => e.bodyId === undefined && answers(e) && follows(e.header, new Set([id]), chain.lookup).has(id),
      );

    const puts = new Map<string, Uint8Array>();
    const values = new Map<string, ValueMap>();
    for (const g of given) {
      if (g.body === undefined || g.header.body === null || !chain.byCid.has(g.id)) continue;
      const body = g.header.body.toString();
      if (puts.has(body)) continue;
      if (!isNew.has(g.id) && (this.m.bodies.has(body) || present.has(body))) continue;
      const bytes = encode(g.body);
      if (!bodyMatches(g.header, bytes) || isRemovedInChain(g.header, g.id)) continue;
      puts.set(body, bytes);
      values.set(body, g.body);
      if (!isNew.has(g.id)) told.push(g.header);
    }

    const usedElsewhere = (body: string, except: string): boolean => {
      const holders = naming.get(body);
      if (!holders) return true;
      for (const id of holders) {
        if (id === except) continue;
        const holder = chain.byCid.get(id);
        if (!holder || !isRemovedInChain(holder, id)) return true;
      }
      return fresh.some((e) => e.id !== except && e.bodyId === body && !isRemovedInChain(e, e.id));
    };

    const dropped = new Set<string>();
    for (const removal of fresh) {
      if (removal.bodyId !== undefined) continue;
      const atPath = chain.byPath.get(pathOf(removal)) ?? [];
      const followed = follows(removal.header, new Set(atPath.map((e) => e.id)), chain.lookup);
      for (const e of atPath) {
        const body = e.bodyId;
        if (body === undefined || !followed.has(e.id) || usedElsewhere(body, e.id)) continue;
        puts.delete(body);
        values.delete(body);
        dropped.add(body);
      }
    }
    if (fresh.length === 0 && puts.size === 0 && dropped.size === 0) return isNew;

    const before = new Map<string, ValueMap | undefined>();
    for (const body of [...dropped, ...values.keys()]) before.set(body, this.m.bodies.get(body));
    for (const body of dropped) this.m.bodies.delete(body);
    for (const [body, value] of values) this.cacheBody(body, value);
    for (const e of fresh) {
      this.rememberId(e.id);
      if (e.delivery !== undefined) this.cachePagedEntry(e);
    }
    const now = this.now();
    const batch: StoredBatch = { records: fresh.map((e) => e.stored()), bodies: [...puts], dropped: [...dropped] };
    try {
      await paged.putAll(batch, now);
    } catch (err) {
      for (const e of fresh) {
        this.m.ids.delete(e.id);
        this.m.waiting.delete(e);
        this.m.held.delete(e.id);
      }
      for (const [body, value] of before) {
        if (value === undefined) this.m.bodies.delete(body);
        else this.cacheBody(body, value);
      }
      throw err;
    }
    await this.refreshPagedHeldBack(paged);
    this.changed(told.filter((h) => !isHeldBack(h.at, now)));
    return isNew;
  }

  /**
   * Keeps records that need no further check, and the bodies that came for records held already, as one batch:
   * one write for all of it, then whoever watches is told once. Answers which of the records are new here.
   *
   * The index takes the new records before the write, so that what the removals among them follow is worked out
   * on all the headers of the batch, whatever their order: "Because the removing record is kept, a host that is
   * handed one of those bodies again does not keep it" (specs/record.md "Updating and Removing"). A write that
   * fails takes them out of the index again, and nobody is told.
   */
  private async keepAll(checked: readonly Staged[], late: readonly Staged[], delivery: string | undefined): Promise<Set<string>> {
    if (this.pagedDb) return this.keepAllPaged(this.pagedDb, checked, late, delivery);
    const given = [...checked, ...late];
    // What the work below reads is in memory before anything changes: the records held already that a body came
    // for, each path a body or a removal is judged on, and what the records of those paths follow.
    await this.fetch(given.map((g) => g.id));
    const judged = given.filter((g) => g.header.body === null || g.body !== undefined).map((g) => g.header);
    await this.coverPaths(judged);
    // Only a removal's `prev` is followed (`removed`): the removals that came, and the ones held at those paths.
    await this.follow([
      ...judged.filter((h) => h.body === null),
      ...judged.flatMap((h) => (this.m.paths.get(pathOf(h)) ?? []).filter((e) => e.bodyId === undefined).map((e) => e.header)),
    ]);
    // Whether the body of a record held already is kept too is asked before anything changes.
    const asked: string[] = [];
    for (const g of given) {
      if (g.body === undefined || g.header.body === null || !this.m.held.has(g.id)) continue;
      const body = g.header.body.toString();
      if (!this.m.bodies.has(body)) asked.push(body);
    }
    const present = asked.length > 0 ? await this.db.bodiesHeld(asked) : new Set<string>();
    // A removal among the new records: which kept records name the bodies of the records at its path.
    const atRisk = new Set<string>();
    for (const g of checked) {
      if (g.header.body !== null || this.m.ids.has(g.id)) continue;
      for (const e of this.m.paths.get(pathOf(g.header)) ?? []) if (e.bodyId !== undefined) atRisk.add(e.bodyId);
    }
    const naming = atRisk.size > 0 ? await this.db.naming([...atRisk]) : new Map<string, string[]>();

    // From here to the write nothing waits: what is held does not change under the work.
    const fresh: Entry[] = [];
    const told: Header[] = [];
    for (const g of checked) {
      if (this.m.ids.has(g.id)) continue;
      const entry = Entry.fresh(g.cid, g.header, delivery, delivery === "pending" ? this.stamp() : undefined);
      this.m.ids.add(entry.id);
      this.index(entry);
      fresh.push(entry);
      told.push(g.header);
    }
    this.syncPaths(fresh);
    const isNew = new Set(fresh.map((e) => e.id));
    const puts = new Map<string, Uint8Array>();
    const values = new Map<string, ValueMap>();
    for (const g of given) {
      if (g.body === undefined || g.header.body === null || !this.m.held.has(g.id)) continue;
      const body = g.header.body.toString();
      if (puts.has(body)) continue;
      if (!isNew.has(g.id) && (this.m.bodies.has(body) || present.has(body))) continue;
      const bytes = encode(g.body);
      // A body is kept when it is the one the header names, and no held removal follows the record.
      if (!bodyMatches(g.header, bytes) || this.removed(g.header, g.id)) continue;
      puts.set(body, bytes);
      values.set(body, g.body);
      if (!isNew.has(g.id)) told.push(g.header);
    }
    // A removal: the bodies of the records at its path that it follows are not kept. A body another kept record
    // names stays: one the database told of above, or one that came in this batch.
    // One the database was not asked about (its record came while this batch waited) is taken for named: it stays.
    const usedElsewhere = (body: string, except: string): boolean =>
      (naming.get(body)?.some((id) => id !== except && this.m.ids.has(id)) ?? true) ||
      fresh.some((e) => e.id !== except && e.bodyId === body);
    const dropped = new Set<string>();
    for (const removal of fresh) {
      if (removal.bodyId !== undefined) continue;
      const atPath = this.m.paths.get(pathOf(removal)) ?? [];
      const followed = follows(removal.header, new Set(atPath.map((e) => e.id)), this.lookup);
      for (const e of atPath) {
        const body = e.bodyId;
        if (body === undefined || !followed.has(e.id) || usedElsewhere(body, e.id)) continue;
        puts.delete(body);
        values.delete(body);
        dropped.add(body);
      }
    }
    if (fresh.length === 0 && puts.size === 0 && dropped.size === 0) return isNew;
    const before = new Map<string, ValueMap | undefined>();
    for (const body of [...dropped, ...values.keys()]) before.set(body, this.m.bodies.get(body));
    for (const body of dropped) this.m.bodies.delete(body);
    for (const [body, value] of values) this.cacheBody(body, value);
    const now = this.now();
    const batch: StoredBatch = { records: fresh.map((e) => e.stored()), bodies: [...puts], dropped: [...dropped] };
    try {
      await this.db.putAll(batch, now);
    } catch (err) {
      for (const e of fresh) this.forget(e);
      this.syncPaths(fresh);
      for (const [body, value] of before) {
        if (value === undefined) this.m.bodies.delete(body);
        else this.cacheBody(body, value);
      }
      throw err;
    }
    this.changed(told.filter((h) => !isHeldBack(h.at, now)));
    return isNew;
  }

  private async commit(header: Header, body: ValueMap | undefined, confirmed: boolean): Promise<void> {
    await this.opened;
    const mine = staged(header, body);
    await this.keepAll([mine], [], "pending");
    const entry = this.m.held.get(mine.id) as Entry;
    this.home.emit("store/written", header);
    const sync = this.syncFor(header.to, true);
    if (!sync) return;
    // "ok", "pending" (the host could not be reached; it gets the record later), or the host's word for refusing it.
    const word = await sync.send(entry.id, confirmed || header.type === ROLE_TYPE);
    if (word === "ok" || word === "pending") return;
    this.home.emit("store/refused", header, word);
    await this.discard(entry.id);
    // `stale`: "software fetches the latest and signs again". The fetching is done here, so that whoever
    // signs again (the app, by the rules of its record type) reads the chain as the host has it now.
    if (word === "stale") {
      await sync.now(header.to === undefined ? { by: header.by, type: header.type } : { to: header.to, type: header.type });
    }
    if (word === "offline") {
      throw new RecordError(
        word,
        `the ${header.type} record needs the host's word, and the host cannot be reached`,
        "无法连接到本城。这一步需要联网。",
      );
    }
    throw new RecordError(word, `the host did not keep the ${header.type} record: ${word}`);
  }

  /**
   * The service that keeps the records written to `to` in line with their host. On a page that keeps several cities
   * (zumind 0157) each city has its own, and the page's places say which carries what: a city's records go to that
   * city, a person's own to the page's own city. A city kept with no service of its own here has none: its records
   * wait on this device. On a page of one city, the one service there is.
   */
  private syncFor(to: string | undefined, write: boolean): Context["sync"] | undefined {
    const places = this.home.get("places");
    if (!places || places.shown === "") return this.ctx.get("sync");
    return places.syncOf(places.carrier(to, write));
  }

  /**
   * Answers `q` from memory once `cover` has loaded its slice:
   * - Without `all`: performs a contiguous binary-search range scan directly over
   *   the materialized winning `current` buckets (`O(log N + limit)`), avoiding
   *   per-query `resolvePath` recomputation and full-slice sorting.
   * - With `all`: scans shadow history entries with `since`, `until`, `from`, and `limit`.
   */
  private local(q: RecordQuery, allow?: (e: Entry) => boolean): Entry[] {
    const released = this.releaseHeldBack();
    if (released.length > 0) queueMicrotask(() => this.changed(released));
    const limit = q.limit !== undefined ? Math.max(0, q.limit) : Number.POSITIVE_INFINITY;
    if (limit === 0) return [];
    const cursor = q.from !== undefined ? parseRecordCursor(q.from) : undefined;
    if (q.from !== undefined && cursor === undefined) return [];
    const since = q.since !== undefined ? BigInt(q.since) : undefined;
    const until = q.until !== undefined ? BigInt(q.until) : undefined;

    if (q.all) {
      const now = this.now();
      const found: Entry[] = [];
      for (const e of this.candidates(q)) {
        if (!actsAt(e, now) || !matches(q, e)) continue;
        if (cursor !== undefined) {
          const byAt = BigInt(e.at) - cursor.at;
          if (byAt > 0n || (byAt === 0n && e.cid.compare(cursor.cid) >= 0)) continue;
        }
        if (allow && !allow(e)) continue;
        found.push(e);
      }
      found.sort(compareRecent);
      return Number.isFinite(limit) ? found.slice(0, limit) : found;
    }

    // Fast O(1) lookup for a single exact path `(by, type, key)`.
    if (q.by !== undefined && q.key !== undefined && q.type !== undefined && prefixOf(q.type) === undefined) {
      const top = this.m.currentByPath.get(pathOf({ by: q.by, type: q.type, key: q.key }));
      if (!top || !matches(q, top)) return [];
      if (cursor !== undefined) {
        const byAt = BigInt(top.at) - cursor.at;
        if (byAt > 0n || (byAt === 0n && top.cid.compare(cursor.cid) >= 0)) return [];
      }
      if (allow && !allow(top)) return [];
      return [top];
    }

    const bucket = this.currentBucketFor(q);
    if (bucket.length === 0) return [];

    const lo = since !== undefined ? lowerBoundEntry(bucket, (e) => (BigInt(e.at) < since ? -1 : 0)) : 0;
    let hi = until !== undefined ? lowerBoundEntry(bucket, (e) => (BigInt(e.at) < until ? -1 : 1)) : bucket.length;
    if (cursor !== undefined) {
      const cursorHi = lowerBoundEntry(bucket, (e) => {
        const byAt = BigInt(e.at) - cursor.at;
        if (byAt !== 0n) return byAt < 0n ? -1 : 1;
        return e.cid.compare(cursor.cid);
      });
      if (cursorHi < hi) hi = cursorHi;
    }
    if (lo >= hi) return [];

    const out: Entry[] = [];
    for (let i = hi - 1; i >= lo && out.length < limit; i--) {
      const e = bucket[i] as Entry;
      if (!matches(q, e)) continue;
      if (allow && !allow(e)) continue;
      out.push(e);
    }
    return out;
  }

  private currentBucketFor(q: RecordQuery): readonly Entry[] {
    if (q.to !== undefined && q.type !== undefined) {
      const prefix = prefixOf(q.type);
      if (prefix !== undefined) return this.m.currentByCityClass.get(`${q.to}\u0000${prefix}`) ?? [];
      return this.m.currentByCityType.get(`${q.to}\u0000${q.type}`) ?? [];
    }
    if (q.type !== undefined && prefixOf(q.type) === undefined) {
      return this.m.currentByType.get(q.type) ?? [];
    }
    return this.m.currentAll;
  }

  private putCurrent(path: string, next: Entry | undefined): void {
    const prev = this.m.currentByPath.get(path);
    if (prev === next) return;
    if (prev) {
      this.m.currentByPath.delete(path);
      removeEntrySorted(this.m.currentAll, prev);
      const byType = this.m.currentByType.get(prev.type);
      if (byType) {
        removeEntrySorted(byType, prev);
        if (byType.length === 0) this.m.currentByType.delete(prev.type);
      }
      const cityKey = `${prev.to ?? ""}\u0000${prev.type}`;
      const byCityType = this.m.currentByCityType.get(cityKey);
      if (byCityType) {
        removeEntrySorted(byCityType, prev);
        if (byCityType.length === 0) this.m.currentByCityType.delete(cityKey);
      }
      const clsKey = `${prev.to ?? ""}\u0000${classPrefixOf(prev.type)}`;
      const byCityClass = this.m.currentByCityClass.get(clsKey);
      if (byCityClass) {
        removeEntrySorted(byCityClass, prev);
        if (byCityClass.length === 0) this.m.currentByCityClass.delete(clsKey);
      }
    }
    if (next) {
      this.m.currentByPath.set(path, next);
      insertEntrySorted(this.m.currentAll, next);
      let byType = this.m.currentByType.get(next.type);
      if (!byType) {
        byType = [];
        this.m.currentByType.set(next.type, byType);
      }
      insertEntrySorted(byType, next);
      const cityKey = `${next.to ?? ""}\u0000${next.type}`;
      let byCityType = this.m.currentByCityType.get(cityKey);
      if (!byCityType) {
        byCityType = [];
        this.m.currentByCityType.set(cityKey, byCityType);
      }
      insertEntrySorted(byCityType, next);
      const clsKey = `${next.to ?? ""}\u0000${classPrefixOf(next.type)}`;
      let byCityClass = this.m.currentByCityClass.get(clsKey);
      if (!byCityClass) {
        byCityClass = [];
        this.m.currentByCityClass.set(clsKey, byCityClass);
      }
      insertEntrySorted(byCityClass, next);
    }
  }

  private now(): number {
    return this.home.get("clock")?.now() ?? Date.now();
  }

  private syncCurrentPath(path: string): void {
    const entries = this.m.paths.get(path);
    if (!entries || entries.length === 0) {
      this.putCurrent(path, undefined);
      return;
    }
    const now = this.now();
    const atPath: Entry[] = [];
    for (const e of entries) {
      if (!answers(e)) {
        this.m.heldBack.delete(e);
        continue;
      }
      if (isHeldBack(e.at, now)) {
        this.m.heldBack.add(e);
        continue;
      }
      this.m.heldBack.delete(e);
      atPath.push(e);
    }
    if (atPath.length === 0) {
      this.putCurrent(path, undefined);
      return;
    }
    if (atPath.length === 1) {
      const sole = atPath[0] as Entry;
      this.putCurrent(path, sole.bodyId === undefined ? undefined : sole);
      return;
    }
    const winId = resolvePath(atPath, this.lookup).refersTo?.cid.toString();
    const top = winId !== undefined ? this.m.held.get(winId) : undefined;
    this.putCurrent(path, top && top.bodyId !== undefined ? top : undefined);
  }

  private syncPaths(items: Iterable<Pick<Header, "by" | "type" | "key">>): void {
    const unique = new Set<string>();
    for (const item of items) unique.add(pathOf(item));
    for (const path of unique) this.syncCurrentPath(path);
    this.syncHeldBackAlarm();
  }

  private releaseHeldBack(): Header[] {
    if (this.m.heldBack.size === 0) return [];
    const now = this.now();
    const released: Entry[] = [];
    for (const e of this.m.heldBack) {
      if (!this.m.held.has(e.id) || !answers(e)) {
        this.m.heldBack.delete(e);
      } else if (!isHeldBack(e.at, now)) {
        this.m.heldBack.delete(e);
        released.push(e);
      }
    }
    if (released.length > 0) this.syncPaths(released);
    else this.syncHeldBackAlarm();
    return released.map((e) => e.header);
  }

  private async refreshPagedHeldBack(paged: PagedRecordDb): Promise<void> {
    this.m.pagedReleaseAt = await paged.nextHeldBackReleaseAt();
    this.syncHeldBackAlarm();
  }

  private earliestHeldBackMs(): number | undefined {
    if (this.pagedDb) return this.m.pagedReleaseAt;
    let earliest: number | undefined;
    for (const e of this.m.heldBack) {
      if (!this.m.held.has(e.id) || !answers(e)) {
        this.m.heldBack.delete(e);
        continue;
      }
      const due = releaseAtOf(e.at);
      if (earliest === undefined || due < earliest) earliest = due;
    }
    return earliest;
  }

  private syncHeldBackAlarm(): void {
    const earliest = this.m.disposed ? undefined : this.earliestHeldBackMs();
    if (earliest === undefined) {
      this.m.cancelHeldBackAlarm?.();
      this.m.cancelHeldBackAlarm = undefined;
      this.m.armedReleaseAt = undefined;
      return;
    }
    if (this.m.armedReleaseAt === earliest && this.m.cancelHeldBackAlarm !== undefined) return;
    this.m.cancelHeldBackAlarm?.();
    this.m.armedReleaseAt = earliest;
    const fire = (): void => {
      this.m.cancelHeldBackAlarm = undefined;
      this.m.armedReleaseAt = undefined;
      void this.flushHeldBack().catch((err: unknown) => this.home.logger("store").warn(err));
    };
    const clock = this.home.get("clock");
    if (clock) {
      this.m.cancelHeldBackAlarm = clock.scheduleAt(earliest, fire);
      return;
    }
    const wait = Math.max(0, Math.min(MAX_ALARM_DELAY_MS, earliest - this.now()));
    const timer = setTimeout(fire, wait);
    unrefTimer(timer);
    this.m.cancelHeldBackAlarm = () => clearTimeout(timer);
  }

  private async flushHeldBack(): Promise<void> {
    if (this.m.disposed) return;
    await this.opened;
    if (this.m.disposed) return;
    const paged = this.pagedDb;
    if (paged) {
      const { released, nextReleaseAt } = await paged.releaseHeldBack(this.now());
      if (this.m.disposed) return;
      this.m.pagedReleaseAt = nextReleaseAt;
      this.syncHeldBackAlarm();
      if (released.length > 0) {
        this.changed(released.map((r) => Entry.kept(r).header));
      }
      return;
    }
    const headers = this.releaseHeldBack();
    if (headers.length > 0) this.changed(headers);
  }

  private index(e: Entry): void {
    this.m.held.set(e.id, e);
    const path = pathOf(e);
    const at = this.m.paths.get(path);
    if (at) at.push(e);
    else this.m.paths.set(path, [e]);
    const ofType = this.m.types.get(e.type);
    if (ofType) ofType.add(e);
    else this.m.types.set(e.type, new Set([e]));
    if (e.delivery !== undefined) this.m.waiting.add(e);
  }

  private unindex(e: Entry): void {
    this.m.held.delete(e.id);
    const path = pathOf(e);
    const left = (this.m.paths.get(path) ?? []).filter((other) => other.id !== e.id);
    if (left.length > 0) this.m.paths.set(path, left);
    else this.m.paths.delete(path);
    const ofType = this.m.types.get(e.type);
    ofType?.delete(e);
    if (ofType?.size === 0) this.m.types.delete(e.type);
    this.m.waiting.delete(e);
  }

  /** A record that is kept no longer: out of memory, and out of the list of what is kept. */
  private forget(e: Entry): void {
    this.m.heldBack.delete(e);
    this.unindex(e);
    this.m.ids.delete(e.id);
  }

  /**
   * Changes how the delivery of held records stands, as one batch: one write for them all, then whoever watches is
   * told once. A record that stands so already is left as it is, so one that waits keeps its place in the queue. A
   * write that fails leaves them all as they stood, and nobody is told.
   */
  private async mark(changes: readonly (readonly [id: string, delivery: string | undefined])[]): Promise<void> {
    await this.fetch(changes.map(([id]) => id));
    const was = new Map<Entry, readonly [delivery: string | undefined, queued: number | undefined]>();
    const stand = (e: Entry, delivery: string | undefined, queued: number | undefined): void => {
      e.delivery = delivery;
      e.queued = queued;
      if (delivery === undefined) this.m.waiting.delete(e);
      else this.m.waiting.add(e);
    };
    for (const [id, delivery] of changes) {
      const e = this.m.held.get(id);
      if (!e || e.delivery === delivery) continue;
      if (!was.has(e)) was.set(e, [e.delivery, e.queued]);
      stand(e, delivery, delivery === "pending" ? this.stamp() : undefined);
    }
    if (was.size === 0) return;
    if (!this.pagedDb) this.syncPaths(was.keys());
    try {
      await this.db.putAll({ records: [...was.keys()].map((e) => e.stored()), bodies: [], dropped: [] }, this.now());
    } catch (err) {
      for (const [e, [delivery, queued]] of was) stand(e, delivery, queued);
      if (!this.pagedDb) this.syncPaths(was.keys());
      throw err;
    }
    if (this.pagedDb) {
      for (const e of was.keys()) this.cachePagedEntry(e);
      await this.refreshPagedHeldBack(this.pagedDb);
    }
    this.changed([...was.keys()].map((e) => e.header));
  }

  /** Discards a body that no kept record names any more. */
  private async dropBodyIfUnused(body: string | undefined): Promise<void> {
    if (body === undefined) return;
    const named = (await this.db.naming([body])).get(body) ?? [];
    if (this.pagedDb ? named.length > 0 : named.some((id) => this.m.ids.has(id))) return;
    this.m.bodies.delete(body);
    await this.db.deleteBody(body);
  }

  /**
   * A number that grows with each record queued, across the visits of one device: the clock in microseconds, or
   * one more than the last when many are queued within the same moment, so that a batch keeps its order.
   */
  private stamp(): number {
    this.m.serial = Math.max(this.now() * 1000, this.m.serial + 1);
    return this.m.serial;
  }

  /**
   * Tells of records around which what queries answer has changed together: the event for each, the event for
   * them all, then every watcher whose query one of them is in, once.
   */
  private changed(headers: readonly Header[]): void {
    if (headers.length === 0) return;
    batch(() => {
      for (const header of headers) this.home.emit("store/changed", header);
      this.home.emit("store/batch", headers);
      for (const watcher of [...this.m.watchers]) {
        if (!headers.some((header) => matches(watcher.query, header))) continue;
        try {
          watcher.changed();
        } catch (err) {
          this.home.logger("store").warn(err);
        }
      }
    });
  }
}
