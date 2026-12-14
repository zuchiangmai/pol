import { field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppStore } from "@pol/contract/app";
import { CARD_ASK_TYPE, CITY_CARD_KEY, CITY_CARD_TYPE, cardOf } from "@pol/contract/city";
import {
  checkPodWriteTarget,
  isCompartmentApp,
  onPodAccountPurge,
  type PodKernelBridge,
  type ScopedQueryRule,
  scopePodQuery,
} from "@pol/contract/pod";
import { type HeldRecord, parseRecordCursor, type RecordQuery, type WriteInput } from "@pol/contract/records";
import { batch, type Cell, cell, type Source } from "@pol/contract/source";
import {
  asHeader,
  bodyCid,
  bodyMatches,
  Cid,
  type DidResolver,
  decode,
  encode,
  type Header,
  type Held,
  HOLD_BACK_MS,
  isHeldBack,
  type Lookup,
  type NegentropyItem,
  nextAt,
  prunesReplacedBodies,
  ResolveError,
  ROLE_TYPE,
  recordCid,
  resolvePath,
  sortPrev,
  type ValueMap,
  verifyRecord,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { CheckpointOpfs, type OpfsDirLike } from "./checkpoint-opfs.ts";
import type { DataSpaceHandle } from "./data.ts";
import { DID_DB, type DidCacheConfig, deviceResolver, didCacheField, openDidStore } from "./did-cache.ts";
import { removeOpfsRecordDir } from "./idb-migrate.ts";
import { deleteIndexedDb, noteOpened, pageLocks, pageStorage, sweepIdle } from "./kept-names.ts";
import { type NextStep, sentenceOf, stepOf } from "./link-error.ts";
import { deviceClockNow } from "./now.ts";
import { type MultiTabCoordEnv, mayKeepOpfs } from "./opfs-db.ts";
import {
  type Backend,
  type ChooseOptions,
  type Chosen,
  chooseRecordDb,
  columnsOf,
  DELTA_INLINE_RECORD_CAP,
  type DeltaEnvelope,
  type DeltaSinceResult,
  idbLockName,
  isPagedRecordDb,
  type MutationReceipt,
  type PagedCursor,
  type PagedRecordDb,
  type RecordDb,
  type Slice,
  type StoredBatch,
  type StoredRecord,
  type StoredSet,
  type UnitSnapshotRow,
} from "./record-db.ts";
import { type Slot, sealedSlot } from "./sealed.ts";
import { covers, setOf } from "./sync-set.ts";
import { stretch } from "./turns.ts";
import { afterSignature, type PreVerdict, VerifyPool, type VerifyWorkerLike } from "./verify-pool.ts";
import { VERSION } from "./version.ts";

export { type HeldRecord, parseRecordCursor, type RecordQuery, recordCursor, type WriteInput } from "@pol/contract/records";

export interface RecordClientInspect {
  readonly dbName: string;
  readonly backend: Backend | "opening";
  readonly paged: boolean;
  readonly leader: boolean;
  readonly dbEpoch: string | undefined;
  readonly seq: number;
  readonly waitingCount: number;
  readonly setsCount: number;
  readonly bodiesHeld: number;
  readonly pathWinnersHeld: number;
}

declare module "cordis" {
  interface Context {
    store: RecordClient;
  }
  interface Events {
    "store/written"(header: Header): void;
    "store/changed"(header: Header): void;
    "store/batch"(headers: readonly Header[], local?: boolean): void;
    "store/reset"(): void;
    "store/is-key"(by: string, pub: string, at: number | bigint): Promise<boolean> | undefined;
    "store/db"(name: string, keep?: string): RecordDb | undefined;
    "store/verifier"(): (() => VerifyWorkerLike) | undefined;
    "store/checkpoint-root"(): (() => Promise<OpfsDirLike | undefined>) | undefined;
    "store/no-identity"(type: string): Promise<void> | undefined;
    "store/refused"(header: Header, word: string): void;
  }
}

export interface RecordsConfig {
  readonly directory: string;
  readonly dev: boolean;
  readonly keep: string;
  readonly name: string;
  readonly did?: Volatile<DidCacheConfig>;
  readonly opfsStartMs?: number;
  readonly keepIndexedDbDays?: number;
  readonly bodiesHeld?: Volatile<number>;
  readonly verifyWorkers?: number;
  readonly idleSetDays?: Volatile<number>;
  readonly publicCacheDays?: Volatile<number>;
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

export interface Keeping {
  readonly persisted: boolean | undefined;
  readonly unsentRecords: number;
  readonly unsentFiles: number;
  readonly atRisk: boolean;
  readonly backend: Backend | undefined;
}

export interface Arrival {
  readonly header: Header;
  readonly body?: ValueMap;
}

export type Taken = "kept" | "held" | "bad" | "later";

function isPrivateRecordType(type: string | undefined): boolean {
  return type === "me" || Boolean(type?.startsWith("me/"));
}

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

export class Entry {
  readonly id: string;
  readonly by: string;
  readonly type: string;
  readonly key: string;
  readonly to: string | undefined;
  readonly at: number | bigint;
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

  static kept(row: StoredRecord): Entry {
    return new Entry(row, undefined, undefined);
  }

  static fresh(cid: Cid, header: Header, delivery: string | undefined, queued: number | undefined): Entry {
    const row = { cid: cid.toString(), header: EMPTY, ...columnsOf(header), ...(delivery === undefined ? {} : { delivery }) };
    return new Entry(queued === undefined ? row : { ...row, queued }, header, cid);
  }

  get header(): Header {
    if (this.read) return this.read;
    const header = asHeader(decode(this.bytes as Uint8Array));
    if (typeof header === "string") throw new RecordError("broken", `the kept record ${this.id} does not read as a header: ${header}`);
    this.read = header;
    return header;
  }

  get cid(): Cid {
    this.named ??= Cid.parse(this.id);
    return this.named;
  }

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

function matchesLocal(q: RecordQuery, entry: Entry): boolean {
  return matches(q, q.to === "" && entry.to === undefined ? entry.header : entry);
}

const classPrefixOf = (type: string): string => {
  const idx = type.indexOf("/");
  return idx >= 0 ? type.slice(0, idx + 1) : type;
};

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

function follows(from: Pick<Header, "prev">, among: ReadonlySet<string>, lookup: Lookup): Set<string> {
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

const partOf = (q: Pick<RecordQuery, "by" | "type" | "key">): Slice => ({
  ...(q.by === undefined ? {} : { by: q.by }),
  ...(q.type === undefined ? {} : { type: q.type }),
  ...(q.key === undefined ? {} : { key: q.key }),
});

const prefixOf = (type: string): string | undefined => (type.endsWith("/*") ? type.slice(0, -1) : undefined);

function onePath(part: Slice): string | undefined {
  const { by, type, key } = part;
  return by !== undefined && type !== undefined && key !== undefined && prefixOf(type) === undefined
    ? pathOf({ by, type, key })
    : undefined;
}

function within(part: Slice, have: Slice): boolean {
  if (have.by !== undefined && have.by !== part.by) return false;
  if (have.key !== undefined && have.key !== part.key) return false;
  if (have.type === undefined) return true;
  if (part.type === undefined) return false;
  const wide = prefixOf(have.type);
  return wide === undefined ? part.type === have.type : (prefixOf(part.type) ?? part.type).startsWith(wide);
}

function compareRecent(a: Entry, b: Entry): number {
  const byAt = BigInt(b.at) - BigInt(a.at);
  return byAt !== 0n ? (byAt > 0n ? 1 : -1) : b.cid.compare(a.cid);
}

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

const SIGNERS_AT_ONCE = 8;
const MAX_PAGED_IDS = 8_192;
const MAX_PAGED_ENTRIES = 1_024;
const TOUCH_MS = 3_600_000;
const DAY_MS = 86_400_000;

const answers = (e: Entry): boolean => !e.delivery?.startsWith("refused:");

interface RecordChain {
  readonly byCid: Map<string, Entry>;
  readonly byPath: Map<string, Entry[]>;
  readonly lookup: Lookup;
}

function retentionPaths(given: readonly Staged[], paths: ReadonlyMap<string, Entry[]>): Set<string> {
  const touched = new Set<string>();
  const watch = new Set<string>();
  for (const { header } of given) {
    const path = pathOf(header);
    if (header.body === null || prunesReplacedBodies(header.type)) watch.add(path);
    else if (!touched.has(path) && paths.get(path)?.some((e) => e.bodyId === undefined)) watch.add(path);
    touched.add(path);
  }
  return watch;
}

async function namedBodies(
  db: RecordDb,
  paths: ReadonlyMap<string, Entry[]>,
  watched: ReadonlySet<string>,
): Promise<Map<string, string[]>> {
  const atRisk = new Set<string>();
  for (const path of watched) {
    for (const e of paths.get(path) ?? []) if (e.bodyId !== undefined) atRisk.add(e.bodyId);
  }
  if (!atRisk.size) return new Map();
  const held = await db.bodiesHeld([...atRisk]);
  return held.size ? db.naming([...held]) : new Map();
}

function obsoleteRecords(entries: readonly Entry[], lookup: Lookup, now: number): Set<string> {
  if (entries.length < 2) return new Set();
  const targets = new Set(entries.filter((e) => e.bodyId !== undefined).map((e) => e.id));
  const roots: Cid[] = [];
  const merges: Header[] = [];
  for (const newer of entries) {
    if (!answers(newer)) continue;
    if (newer.bodyId === undefined) {
      roots.push(...newer.header.prev);
    } else if (prunesReplacedBodies(newer.type) && !isHeldBack(newer.at, now)) {
      const [parent] = newer.header.prev;
      if (newer.header.prev.length > 1) merges.push(newer.header);
      else if (parent) {
        const previous = lookup(parent.toString());
        if (previous) roots.push(...previous.prev);
      }
    }
  }
  const gone = follows({ prev: roots }, targets, lookup);
  for (const merge of merges) {
    const parents = new Set(merge.prev.map(String));
    for (const id of follows(merge, targets, lookup)) if (!parents.has(id)) gone.add(id);
  }
  return gone;
}

interface BodyBatch {
  readonly chain: RecordChain;
  readonly given: readonly Staged[];
  readonly fresh: readonly Entry[];
  readonly watched: ReadonlySet<string>;
  readonly naming: Map<string, string[]>;
  readonly present: ReadonlySet<string>;
  readonly cached: ReadonlyMap<string, ValueMap>;
  readonly now: number;
}

function planBodies({ chain, given, fresh, watched, naming, present, cached, now }: BodyBatch) {
  const obsolete = new Map<string, Set<string>>();
  const gone = (entry: Entry): boolean => {
    const path = pathOf(entry);
    let stale = obsolete.get(path);
    if (!stale) {
      stale = obsoleteRecords(chain.byPath.get(path) ?? [], chain.lookup, now);
      obsolete.set(path, stale);
    }
    return stale.has(entry.id);
  };
  const isNew = new Set(fresh.map((e) => e.id));
  const told = fresh.map((e) => e.header);
  const puts = new Map<string, Uint8Array>();
  const values = new Map<string, ValueMap>();
  for (const g of given) {
    if (g.body === undefined || g.header.body === null) continue;
    const entry = chain.byCid.get(g.id);
    if (!entry) continue;
    const body = g.header.body.toString();
    if (puts.has(body) || (!isNew.has(g.id) && (cached.has(body) || present.has(body)))) continue;
    const bytes = encode(g.body);
    if (!bodyMatches(g.header, bytes) || (watched.has(pathOf(entry)) && gone(entry))) continue;
    puts.set(body, bytes);
    values.set(body, g.body);
    if (!isNew.has(g.id)) told.push(g.header);
  }

  const dropped = new Set<string>();
  for (const e of fresh) if (e.bodyId !== undefined) naming.get(e.bodyId)?.push(e.id);
  for (const [body, owners] of naming) {
    if (
      !owners.length ||
      !owners.every((id) => {
        const owner = chain.byCid.get(id);
        return owner !== undefined && gone(owner);
      })
    )
      continue;
    dropped.add(body);
  }
  return { isNew, told, puts, values, dropped };
}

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

const { boolean: b, integer: i, string: s, volatile: v } = field;

export class RecordClient extends Service implements AppFacing, AppStore {
  static readonly about = {
    title: "Records",
    summary: "Local record store with local-first reads and per-record signature verification",
    version: VERSION,
  };

  static readonly Config = fields<RecordsConfig>({
    directory: s("https://plc.zuzalu.ink"),
    dev: b(false),
    keep: s("auto"),
    name: s("pol-records"),
    did: v(didCacheField),
    opfsStartMs: i(1_000, 600_000, TUNED.opfsStartMs),
    keepIndexedDbDays: i(0, 3_650, TUNED.keepIndexedDbDays),
    bodiesHeld: v(i(16, 1_000_000, TUNED.bodiesHeld)),
    verifyWorkers: i(0, 16, TUNED.verifyWorkers),
    idleSetDays: v(i(0, 3_650, TUNED.idleSetDays)),
    publicCacheDays: v(i(0, 3_650, TUNED.publicCacheDays)),
  });

  readonly [appSurface] = ["query", "write", "remove", "verify"];
  private readonly dev: boolean;
  private readonly keep: string;
  private readonly didCache: LiveFields<RecordsConfig>["did"];
  private readonly didStore: ReturnType<typeof openDidStore>;
  private readonly resolverConfig: Parameters<typeof deviceResolver>[0];
  private primaryResolver: DidResolver;
  /** Kernel only: the device's one DID resolver, its answers kept on this device (did-cache.ts); whatever checks keys uses it. */
  get resolver(): DidResolver {
    return this.primaryResolver;
  }
  private readonly home: Context;
  /** Kernel only: the did:zu directory this device checks signatures against, as its row is configured. */
  readonly directory: string;
  private readonly config: Tuned;
  private readonly dbName: string;
  private readonly checkpointStore: CheckpointOpfs | undefined;
  private readonly chosen: Promise<Chosen>;
  private chosenDb: RecordDb | undefined;
  private readonly pool: VerifyPool;
  private readonly opened: Promise<void>;
  private openedDone = false;
  private readonly leadsCell: Cell<boolean>;
  /** Reactive source reporting whether this tab currently leads multi-tab coordination (always `true` when single-tab). */
  readonly leadsSource: Source<boolean>;
  private rereadQueue: Promise<void> = Promise.resolve();
  private readonly m = {
    ids: new Set<string>(),
    held: new Map<string, Entry>(),
    paths: new Map<string, Entry[]>(),
    types: new Map<string, Set<Entry>>(),
    currentByPath: new Map<string, Entry>(),
    currentAll: [] as Entry[],
    currentByType: new Map<string, Entry[]>(),
    currentByCityType: new Map<string, Entry[]>(),
    currentByCityClass: new Map<string, Entry[]>(),
    heldBack: new Set<Entry>(),
    waiting: new Map<string, Entry>(),
    covered: [] as Slice[],
    coveredPaths: new Set<string>(),
    reading: new Map<string, Promise<void>>(),
    bodies: new Map<string, ValueMap>(),
    pathWinners: new Map<string, Entry | null>(),
    dbEpoch: undefined as string | undefined,
    lastSeq: undefined as number | undefined,
    sets: new Map<string, StoredSet>(),
    watchers: new Set<Watcher>(),
    sealedNames: new Set<string>(["apps", "own", "people", "places"]),
    dataSpaces: new Map<string, DataSpaceHandle>(),
    extraResolvers: new Map<string, DidResolver>(),
    wantedQueries: new Map<string, RecordQuery>(),
    wantedPlacedSyncs: new WeakMap<object, Set<string>>(),
    discarding: new Set<string>(),
    rejected: 0,
    serial: 0,
    backend: undefined as Backend | undefined,
    fellBack: undefined as string | undefined,
    idle: [] as StoredSet[],
    pagedReleaseAt: undefined as number | undefined,
    cancelHeldBackAlarm: undefined as (() => void) | undefined,
    armedReleaseAt: undefined as number | undefined,
    closing: false,
    disposed: false,
    activeWrites: new Set<Promise<unknown>>(),
  };

  constructor(ctx: Context, config: LiveFields<RecordsConfig>) {
    super(ctx, "store");
    this.home = ctx;
    this.dev = config.dev;
    this.keep = config.keep;
    this.didCache = config.did;
    this.directory = config.directory;
    const didStore = openDidStore(config.keep, DID_DB);
    this.didStore = didStore;
    const didCfg = config.did;
    this.resolverConfig = {
      directory: config.directory,
      dev: config.dev,
      keep: config.keep,
      ...(didCfg === undefined ? {} : { did: didCfg }),
    };
    this.primaryResolver = deviceResolver(this.resolverConfig, didStore);
    const resetResolvers = (): void => {
      if (this.m.closing || this.m.disposed || !this.didStore) return;
      this.primaryResolver = deviceResolver(this.resolverConfig, this.didStore);
      this.m.extraResolvers.clear();
    };
    const bodiesHeld = config.bodiesHeld ?? TUNED.bodiesHeld;
    const idleSetDays = config.idleSetDays ?? TUNED.idleSetDays;
    const publicCacheDays = config.publicCacheDays ?? TUNED.publicCacheDays;
    this.config = {
      opfsStartMs: config.opfsStartMs ?? TUNED.opfsStartMs,
      keepIndexedDbDays: config.keepIndexedDbDays ?? TUNED.keepIndexedDbDays,
      verifyWorkers: config.verifyWorkers ?? TUNED.verifyWorkers,
      get bodiesHeld() {
        return readLive(bodiesHeld);
      },
      get idleSetDays() {
        return readLive(idleSetDays);
      },
      get publicCacheDays() {
        return readLive(publicCacheDays);
      },
    };
    ctx.on("loader/volatile-update", () => {
      while (this.m.bodies.size > this.config.bodiesHeld) {
        const oldest = this.m.bodies.keys().next().value;
        if (oldest === undefined) break;
        this.m.bodies.delete(oldest);
      }
    });
    this.dbName = config.name;
    const checkpointRoot = ctx.bail("store/checkpoint-root");
    this.checkpointStore =
      config.keep !== "memory" && config.name !== ""
        ? new CheckpointOpfs(config.name, checkpointRoot ? { getRoot: checkpointRoot } : undefined)
        : undefined;
    this.pool = new VerifyPool({
      size: this.config.verifyWorkers,
      dev: config.dev,
      createWorker: ctx.bail("store/verifier"),
      now: () => this.now(),
    });
    const given = ctx.bail("store/db", config.name, config.keep);
    const initialLeads = given
      ? isPagedRecordDb(given) && given.leadsSource
        ? given.leadsSource.getSnapshot()
        : true
      : !(config.keep === "opfs" || (config.keep === "auto" && mayKeepOpfs()));
    this.leadsCell = cell(initialLeads);
    this.leadsSource = this.leadsCell;
    const choose: ChooseOptions = { startMs: this.config.opfsStartMs, keepIndexedDbDays: this.config.keepIndexedDbDays };
    this.chosen = given ? Promise.resolve({ db: given, backend: "given" }) : chooseRecordDb(config.keep, config.name, choose);
    this.opened = this.open();
    const notifyWatchers = (): void => {
      for (const watcher of [...this.m.watchers]) {
        try {
          watcher.changed();
        } catch (err) {
          this.home.logger("store").warn(err);
        }
      }
    };
    ctx.on("keys/loaded", () => {
      void this.forgetIdle().catch((err: unknown) => this.home.logger("store").warn(err));
      notifyWatchers();
    });
    ctx.on("keys/unloaded", () => {
      this.m.wantedQueries.clear();
      notifyWatchers();
    });
    ctx.on("link/state", (state) => {
      if (state === "up") resetResolvers();
    });
    ctx.on("places/changed", () => {
      if (this.m.closing || this.m.disposed || this.m.wantedQueries.size === 0) return;
      for (const [key, wanted] of this.m.wantedQueries) {
        for (const s of this.syncsForRead(wanted)) {
          let seen = this.m.wantedPlacedSyncs.get(s);
          if (!seen) {
            seen = new Set<string>();
            this.m.wantedPlacedSyncs.set(s, seen);
          }
          if (!seen.has(key)) {
            seen.add(key);
            void s.want(wanted).catch(() => undefined);
          }
        }
      }
    });
    ctx.effect(() => {
      const target = globalThis as { addEventListener?: typeof addEventListener; removeEventListener?: typeof removeEventListener };
      const onOnline = (): void => resetResolvers();
      const onVisibility = (): void => {
        if ((globalThis as { document?: { visibilityState?: string } }).document?.visibilityState !== "hidden") {
          resetResolvers();
        }
      };
      target.addEventListener?.("online", onOnline);
      target.addEventListener?.("visibilitychange", onVisibility);
      let unwatch: (() => void) | undefined;
      let stopLeads: (() => void) | undefined;
      let stopPageCatchUp: (() => void) | undefined;
      let stopped = false;
      const enqueueCatchUp = (): void => {
        if (stopped || this.m.closing || this.m.disposed) return;
        this.rereadQueue = this.rereadQueue
          .then(() => this.catchUpExternal())
          .then(
            () => undefined,
            (err: unknown) => this.home.logger("store").warn(err),
          );
      };
      const accountDid = this.dbName.startsWith("pol-records:did:") ? this.dbName.slice("pol-records:".length) : undefined;
      const stopPurge = accountDid && this.checkpointStore ? onPodAccountPurge(accountDid, () => this.checkpointStore?.close()) : undefined;
      void this.opened.then(
        () => {
          if (stopped) return;
          unwatch = this.db.watch((cids, removed, delta) => {
            this.rereadQueue = this.rereadQueue
              .then(() => this.reread(cids, removed, delta))
              .catch((err: unknown) => this.home.logger("store").warn(err));
          });
          const paged = this.pagedDb;
          if (paged?.leadsSource) {
            const src = paged.leadsSource;
            this.leadsCell.set(src.getSnapshot());
            stopLeads = src.subscribe(() => this.leadsCell.set(src.getSnapshot()));
          }
          const coordPage = paged?.coordEnv?.page;
          if (coordPage && typeof paged?.deltaSince === "function") {
            const onPageVisible = (): void => {
              if (coordPage.hidden !== true) enqueueCatchUp();
            };
            const onPageShow = (ev: { readonly persisted?: boolean }): void => {
              if (ev.persisted === true && coordPage.hidden !== true) enqueueCatchUp();
            };
            coordPage.addEventListener("visibilitychange", onPageVisible);
            coordPage.addEventListener("resume", onPageVisible);
            coordPage.addEventListener("pageshow", onPageShow);
            stopPageCatchUp = () => {
              coordPage.removeEventListener("visibilitychange", onPageVisible);
              coordPage.removeEventListener("resume", onPageVisible);
              coordPage.removeEventListener("pageshow", onPageShow);
            };
          }
        },
        () => undefined,
      );
      return async () => {
        target.removeEventListener?.("online", onOnline);
        target.removeEventListener?.("visibilitychange", onVisibility);
        stopped = true;
        this.m.closing = true;
        this.m.cancelHeldBackAlarm?.();
        this.m.cancelHeldBackAlarm = undefined;
        this.m.armedReleaseAt = undefined;
        stopPurge?.();
        stopPageCatchUp?.();
        unwatch?.();
        stopLeads?.();
        await Promise.allSettled([...this.m.activeWrites, this.rereadQueue]);
        this.m.disposed = true;
        this.m.pathWinners.clear();
        this.checkpointStore?.close();
        this.pool.close();
        const closeDid = didStore?.closeAsync ? didStore.closeAsync() : Promise.resolve(didStore?.close());
        const closeRecords = this.chosen.then(
          ({ db }) => (db.closeAsync ? db.closeAsync() : db.close()),
          () => undefined,
        );
        await Promise.all([closeDid, closeRecords]);
      };
    }, "store");
  }

  /** Kernel only: returns a persistent `pol-did`-backed `DidResolver` for `directory` (reusing `this.resolver` when directories match). */
  resolverFor(directory: string, dev: boolean = this.dev): DidResolver {
    const clean = directory.replace(/\/$/, "");
    if (clean === this.directory.replace(/\/$/, "") && dev === this.dev) return this.resolver;
    const key = `${clean}|${dev ? "1" : "0"}`;
    let found = this.m.extraResolvers.get(key);
    if (!found) {
      found = deviceResolver(
        {
          directory: clean,
          dev,
          keep: this.keep,
          ...(this.didCache === undefined ? {} : { did: this.didCache }),
        },
        this.didStore,
      );
      this.m.extraResolvers.set(key, found);
    }
    return found;
  }

  /** Kernel only: cross-tab coordination primitives exposed by OPFS-backed record storage. */
  coordEnv(): MultiTabCoordEnv | undefined {
    return this.pagedDb?.coordEnv;
  }

  /** Kernel only: whether this tab currently owns the OPFS Leader Worker (or runs standalone). */
  isLeader(): boolean {
    return this.leadsCell.getSnapshot();
  }

  /** Kernel only: current SQLite database epoch and monotonic local write sequence number. */
  currentWatermark(): { readonly epoch: string | undefined; readonly seq: number } {
    return { epoch: this.m.dbEpoch, seq: this.m.lastSeq ?? 0 };
  }

  /** Kernel only: returns sequential write deltas recorded after `fromSeq`, if backed by SQLite. */
  async deltaSince(fromSeq: number): Promise<DeltaSinceResult | undefined> {
    await this.ready();
    return this.pagedDb?.deltaSince?.(fromSeq);
  }

  /** Kernel only: reads a disposable projection unit snapshot from `views.db`. */
  async getUnitSnapshot(unitId: string): Promise<UnitSnapshotRow | undefined> {
    await this.ready();
    return this.pagedDb?.getUnitSnapshot?.(unitId);
  }

  /** Kernel only: persists a disposable projection unit snapshot into `views.db` (returns false if oversize). */
  async putUnitSnapshot(row: UnitSnapshotRow): Promise<boolean> {
    await this.ready();
    return (await this.pagedDb?.putUnitSnapshot?.(row)) ?? false;
  }

  /** Kernel only: deletes a disposable projection unit snapshot from `views.db`. */
  async deleteUnitSnapshot(unitId: string): Promise<void> {
    await this.ready();
    await this.pagedDb?.deleteUnitSnapshot?.(unitId);
  }

  /** Kernel only: whether initial record storage open (`ready()`) has completed. */
  isReady(): boolean {
    return this.openedDone;
  }

  /** Kernel only: native OPFS pre-WASM checkpoint store for this persistent record store, if enabled. */
  checkpoint(): CheckpointOpfs | undefined {
    return this.checkpointStore;
  }

  /** Kernel only: detaches, unlinks, and recreates disposable `views.db` without touching `records.db`. */
  async recoverViews(): Promise<void> {
    await this.ready();
    await this.pagedDb?.recoverViews?.();
    await this.checkpointStore?.clear();
  }

  async refreshSets(): Promise<void> {
    await this.ready();
    const listSets = this.pagedDb?.listSets;
    if (typeof listSets !== "function") return;
    const latest = await listSets.call(this.pagedDb);
    this.m.sets.clear();
    for (const set of latest) this.m.sets.set(set.id, set);
  }

  async catchUpExternal(): Promise<number> {
    await this.ready();
    if (this.m.closing || this.m.disposed) return 0;
    const paged = this.pagedDb;
    if (!paged || typeof paged.deltaSince !== "function") return 0;
    const fromSeq = this.m.lastSeq ?? 0;
    const delta = await paged.deltaSince(fromSeq);
    if (this.m.closing || this.m.disposed) return 0;
    const epochChanged = this.m.dbEpoch !== undefined && delta.dbEpoch !== this.m.dbEpoch;
    if (!epochChanged && !delta.gap && delta.currentSeq <= fromSeq) return 0;
    if (epochChanged || delta.gap) {
      const reopened = await this.db.open();
      if (this.m.closing || this.m.disposed) return 0;
      this.m.dbEpoch = reopened.dbEpoch;
      this.m.lastSeq = reopened.seq;
      this.m.ids.clear();
      this.m.held.clear();
      this.m.waiting.clear();
      this.m.pathWinners.clear();
      this.m.bodies.clear();
      this.m.sets.clear();
      for (const stored of reopened.waiting) {
        this.rememberId(stored.cid);
        this.cachePagedEntry(Entry.kept(stored));
      }
      for (const set of reopened.sets) this.m.sets.set(set.id, set);
      if ("nextHeldBackAt" in reopened) {
        this.m.pagedReleaseAt = reopened.nextHeldBackAt;
        this.syncHeldBackAlarm();
      }
      this.home.emit("store/reset");
      for (const watcher of [...this.m.watchers]) {
        try {
          watcher.changed();
        } catch (err) {
          this.home.logger("store").warn(err);
        }
      }
      return Math.max(1, (reopened.seq ?? fromSeq) - fromSeq);
    }
    const removedMap = delta.removed.length > 0 ? new Map(delta.removed) : undefined;
    const moved = await this.ingestPagedDeltaPayload(
      delta.cids,
      delta.records,
      delta.bodies,
      removedMap,
      undefined,
      delta.truncated === true,
    );
    await this.refreshSets().catch(() => undefined);
    if (this.m.closing || this.m.disposed || (this.m.dbEpoch !== undefined && this.m.dbEpoch !== delta.dbEpoch)) return 0;
    if ((this.m.lastSeq ?? 0) < delta.currentSeq) {
      this.m.dbEpoch = delta.dbEpoch;
      this.m.lastSeq = delta.currentSeq;
      this.m.pagedReleaseAt = delta.nextHeldBackAt;
      this.syncHeldBackAlarm();
    }
    if (moved.length > 0) this.changed(moved, true);
    return moved.length;
  }

  /** Kernel only: read-only diagnostic snapshot of record storage state (zero secrets or record bodies). */
  inspect(): RecordClientInspect {
    const caller = (this.ctx as { fiber?: { name?: unknown } }).fiber?.name;
    if (typeof caller === "string" && caller.startsWith("@app/")) {
      throw new RecordError("deny", `${caller} may not inspect record storage`);
    }
    return {
      dbName: this.dbName,
      backend: this.m.backend ?? "opening",
      paged: this.pagedDb !== undefined,
      leader: this.leadsCell.getSnapshot(),
      dbEpoch: this.m.dbEpoch,
      seq: this.m.lastSeq ?? 0,
      waitingCount: this.m.waiting.size,
      setsCount: this.m.sets.size,
      bodiesHeld: this.m.bodies.size,
      pathWinnersHeld: this.m.pathWinners.size,
    };
  }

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
    const syncs = this.syncsForRead(scoped.query);
    this.rememberWanted(scoped.query, syncs);
    await Promise.all(syncs.map((s) => s.want(scoped.query)));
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
    const work = stretch(() => this.now());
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
    if (places && typeof places.shown === "string" && places.shown !== "") return places.shown;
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
    const work = stretch(() => this.now());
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
    const syncs = this.syncsForRead(q);
    this.rememberWanted(q, syncs);
    await Promise.all(syncs.map((s) => s.want(q)));
  }

  private rememberWanted(q: RecordQuery, syncs: readonly NonNullable<Context["sync"]>[]): void {
    const wanted = setOf(q);
    if (!wanted) return;
    const key = JSON.stringify(wanted);
    for (const s of syncs) {
      let seen = this.m.wantedPlacedSyncs.get(s);
      if (!seen) {
        seen = new Set<string>();
        this.m.wantedPlacedSyncs.set(s, seen);
      }
      seen.add(key);
    }
    if (this.m.wantedQueries.has(key)) this.m.wantedQueries.delete(key);
    this.m.wantedQueries.set(key, wanted);
    while (this.m.wantedQueries.size > 128) {
      const oldest = this.m.wantedQueries.keys().next().value;
      if (oldest === undefined) break;
      this.m.wantedQueries.delete(oldest);
    }
  }

  private async withWrite<T>(run: () => Promise<T>): Promise<T> {
    if (this.m.closing || this.m.disposed || !this.home.fiber.isRunning) {
      throw new RecordError("closed", "this record store has closed", "This record store has closed.");
    }
    const operation = run();
    this.m.activeWrites.add(operation);
    try {
      return await operation;
    } finally {
      this.m.activeWrites.delete(operation);
    }
  }

  /**
   * Signs a record as the calling app, with its grant, and keeps it here; the
   * host gets it now if it can be reached, later if not. Fails when the host
   * refuses it at once, with the host's word.
   */
  write(input: WriteInput): Promise<Header> {
    return this.withWrite(async () => {
      const header = await this.sign(input, input.body);
      await this.commit(header, input.body, input.confirmed === true);
      return header;
    });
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
  writeAll(inputs: readonly WriteInput[]): Promise<Header[]> {
    return this.withWrite(async () => {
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
      const signed: Staged[] = [];
      let floor: number | undefined;
      for (const input of inputs) {
        const at = input.at ?? (floor !== undefined && floor >= this.now() ? floor + 1 : undefined);
        const header = await this.sign(at === undefined ? input : { ...input, at }, input.body);
        floor = Number(header.at);
        signed.push(staged(header, input.body));
      }
      if (this.m.disposed) {
        throw new RecordError("closed", "this record store has closed", "This record store has closed.");
      }
      await this.keepAll(signed, [], "pending", undefined, true);
      for (const s of signed) this.home.emit("store/written", s.header);
      if (!this.m.closing && this.home.fiber.isRunning) {
        const tos = new Set(signed.map((s) => s.header.to));
        for (const to of tos) {
          const sync = this.syncFor(to, true);
          if (to !== undefined) void sync?.now({ to }).catch((err: unknown) => this.home.logger("store").debug(err));
        }
      }
      return signed.map((s) => s.header);
    });
  }

  /** Removes the person's own record at a path: signs a header with no body (specs/record.md), as the calling app. */
  remove(input: Pick<WriteInput, "type" | "key" | "to" | "at" | "confirmed">): Promise<Header> {
    return this.withWrite(async () => {
      const header = await this.sign(input, undefined);
      await this.commit(header, undefined, input.confirmed === true);
      return header;
    });
  }

  /** Checks a header as anyone would: its signature against the signer's DID document. A record held here was checked already. */
  async verify(header: Header): Promise<boolean> {
    await this.opened;
    const held = await this.entryOf(recordCid(header).toString());
    if (held && answers(held)) return true;
    try {
      return (await this.check(header)).ok;
    } catch {
      return false;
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

  /**
   * A set's causal frontier as comparison items (zu-diff `mode=frontier`): per path the records no settled active
   * record follows (live winners, concurrent tips, the latest removal), plus records held back by their time.
   * Records waiting for or refused by the host are left out, as `SyncService` leaves them out of the full set.
   */
  async frontierItems(
    filter: Pick<RecordQuery, "by" | "to" | "type" | "since" | "until">,
    repair?: { suspects: ReadonlySet<string>; gaps: Map<string, Cid>; limit: number; offset?: number },
  ): Promise<NegentropyItem[]> {
    await this.opened;
    const nowMs = this.now();
    const byPath = new Map<string, Held[]>();
    const byCid = new Map<string, Header>();
    const out: NegentropyItem[] = [];
    const restored: Entry[] = [];
    for (const row of await this.db.slices([partOf(filter)])) {
      if (!this.pagedDb && !this.m.held.has(row.cid) && !this.m.discarding.has(row.cid)) {
        const e = this.restore(row);
        if (e) restored.push(e);
      }
      if (row.delivery !== undefined || BigInt(row.at) < 0n) continue;
      if (filter.to !== undefined && row.to !== filter.to) continue;
      const header = asHeader(decode(row.header));
      if (typeof header === "string") continue;
      const cid = Cid.parse(row.cid);
      byCid.set(row.cid, header);
      if (isHeldBack(header.at, nowMs)) {
        out.push({ timestamp: header.at, id: cid.digest });
        continue;
      }
      const path = pathOf(header);
      const list = byPath.get(path);
      if (list) list.push({ cid, header });
      else byPath.set(path, [{ cid, header }]);
    }
    if (restored.length > 0) {
      this.syncPaths(restored);
      this.changed(restored.filter((e) => !isHeldBack(e.header.at, nowMs)).map((e) => e.header));
    }
    const lookup: Lookup = (id) => {
      const h = byCid.get(id);
      return h && !isHeldBack(h.at, nowMs) ? h : undefined;
    };
    const disputed: { current: Held[]; after: bigint }[] = [];
    for (const held of byPath.values()) {
      const { current } = resolvePath(held, lookup);
      for (const tip of current) out.push({ timestamp: tip.header.at, id: tip.cid.digest });
      if (!repair || current.length < 2) continue;
      const oldest = current.findLast((tip) => repair.suspects.has(tip.cid.toString()));
      if (oldest) disputed.push({ current, after: BigInt(oldest.header.at) });
    }
    const since = filter.since === undefined ? undefined : BigInt(filter.since);
    const until = filter.until === undefined ? undefined : BigInt(filter.until);
    if (repair) {
      const seen = new Set<Header>();
      const skip = repair.offset ?? 0;
      let scanned = 0;
      for (const { current, after } of disputed.sort((a, b) => Number(a.after - b.after))) {
        if (repair.gaps.size >= repair.limit) break;
        const walk: Header[] = [];
        const visit = (header: Header): void => {
          if (header.at <= after || (until !== undefined && header.at >= until) || seen.has(header)) return;
          seen.add(header);
          walk.push(header);
        };
        for (const tip of current) visit(tip.header);
        while (walk.length > 0 && repair.gaps.size < repair.limit) {
          const header = walk.pop();
          if (!header) break;
          for (const prev of header.prev) {
            if (repair.gaps.size >= repair.limit) break;
            const id = prev.toString();
            const known = lookup(id);
            if (known) visit(known);
            else if (!byCid.has(id)) {
              if (scanned >= skip) repair.gaps.set(id, prev);
              scanned++;
            }
          }
        }
      }
      repair.offset = repair.gaps.size === repair.limit ? scanned : 0;
    }
    return out.filter((i) => (since === undefined || BigInt(i.timestamp) >= since) && (until === undefined || BigInt(i.timestamp) < until));
  }

  /** The records written here that the host has not kept yet, in the order they were written. */
  pending(): Entry[] {
    return [...this.m.waiting.values()].filter((e) => e.delivery === "pending").sort((a, b) => (a.queued ?? 0) - (b.queued ?? 0));
  }

  /** The records written here that the host would not keep, with its word for each. */
  refused(): { entry: Entry; word: string }[] {
    const out: { entry: Entry; word: string }[] = [];
    for (const e of this.m.waiting.values()) if (e.delivery?.startsWith("refused:")) out.push({ entry: e, word: e.delivery.slice(8) });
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
    this.m.discarding.add(id);
    try {
      this.forget(e);
      if (!this.pagedDb) this.syncPaths([e]);
      await this.db.deleteRecord(id, this.now());
      if (this.pagedDb) await this.finishPagedMutation(this.pagedDb);
      await this.dropBodyIfUnused(e.bodyId);
    } finally {
      this.m.discarding.delete(id);
    }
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
      this.m.pathWinners.clear();
      await this.finishPagedMutation(paged);
      for (const id of deletedSetIds) this.m.sets.delete(id);
      if (removed.length === 0) return 0;
      const headers: Header[] = [];
      for (const stored of removed) {
        this.m.ids.delete(stored.cid);
        this.m.waiting.delete(stored.cid);
        this.m.held.delete(stored.cid);
        headers.push(Entry.kept(stored).header);
      }
      for (const bodyId of droppedBodies) this.m.bodies.delete(bodyId);
      this.changed(headers);
      return removed.length;
    }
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
      this.m.discarding.add(e.id);
      try {
        this.forget(e);
        await this.db.deleteRecord(e.id, now);
        await this.dropBodyIfUnused(e.bodyId);
      } finally {
        this.m.discarding.delete(e.id);
      }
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
    this.m.pathWinners.clear();
    await this.finishPagedMutation(paged);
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
    if (entry.delivery !== undefined) this.m.waiting.set(entry.id, entry);
    else this.m.waiting.delete(entry.id);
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
    const work = stretch(() => this.now());
    for (const [id, bytes] of fetched) {
      const body = decode(bytes) as ValueMap;
      out.set(id, body);
      this.cacheBody(id, body);
      const turn = work.rest();
      if (turn) await turn;
    }
    return out;
  }

  private cachePathWinner(path: string, entry: Entry | null): void {
    this.m.pathWinners.delete(path);
    this.m.pathWinners.set(path, entry);
    while (this.m.pathWinners.size > MAX_PAGED_ENTRIES) {
      const oldest = this.m.pathWinners.keys().next().value;
      if (oldest === undefined) break;
      this.m.pathWinners.delete(oldest);
    }
  }

  private applyPagedReceipt(receipt: MutationReceipt, entriesByCid?: ReadonlyMap<string, Entry>): void {
    const replaced = this.m.dbEpoch !== undefined && receipt.dbEpoch !== this.m.dbEpoch;
    const skipped = this.m.lastSeq !== undefined && receipt.seqFrom > this.m.lastSeq + 1;
    if (replaced || skipped) this.m.pathWinners.clear();
    if ((!replaced && !skipped) || typeof this.pagedDb?.deltaSince !== "function") {
      this.m.dbEpoch = receipt.dbEpoch;
      if (this.m.lastSeq === undefined || receipt.seqTo > this.m.lastSeq) this.m.lastSeq = receipt.seqTo;
    }
    this.m.pagedReleaseAt = receipt.nextHeldBackAt;
    this.syncHeldBackAlarm();
    if (receipt.truncated) {
      this.m.pathWinners.clear();
      return;
    }
    if (receipt.pathWinners) {
      for (const [path, winnerCid] of receipt.pathWinners) {
        if (winnerCid === null) {
          this.cachePathWinner(path, null);
        } else {
          const entry = entriesByCid?.get(winnerCid) ?? this.m.held.get(winnerCid);
          if (entry) this.cachePathWinner(path, entry);
          else this.m.pathWinners.delete(path);
        }
      }
    }
  }

  private async finishPagedMutation(paged: PagedRecordDb, entriesByCid?: ReadonlyMap<string, Entry>): Promise<void> {
    const receipt = paged.lastReceipt?.();
    if (receipt) {
      this.applyPagedReceipt(receipt, entriesByCid);
      return;
    }
    this.m.pathWinners.clear();
    await this.refreshPagedHeldBack(paged);
  }

  private async queryPagedEntries(paged: PagedRecordDb, q: RecordQuery, allow?: (e: Entry) => boolean): Promise<Entry[]> {
    const limit = q.limit !== undefined ? Math.max(0, q.limit) : undefined;
    if (limit === 0) return [];
    const parsed = q.from !== undefined ? parseRecordCursor(q.from) : undefined;
    if (q.from !== undefined && parsed === undefined) return [];
    const nowMs = this.now();
    if (
      !q.all &&
      q.from === undefined &&
      q.by !== undefined &&
      q.type !== undefined &&
      !q.type.endsWith("/*") &&
      q.key !== undefined &&
      (this.m.pagedReleaseAt === undefined || nowMs < this.m.pagedReleaseAt)
    ) {
      const path = pathOf({ by: q.by, type: q.type, key: q.key });
      if (this.m.pathWinners.has(path)) {
        const cached = this.m.pathWinners.get(path);
        if (!cached) return [];
        if (matchesLocal(q, cached) && (!allow || allow(cached))) return [cached];
        return [];
      }
    }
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
    const permitted = (entry: Entry) => (q.to !== "" || entry.header.to === "") && (!allow || allow(entry));
    const initialCursor: PagedCursor | undefined = parsed ? { at: parsed.at, cidBytes: parsed.cid.bytes } : undefined;
    if (limit === undefined) {
      const rows = await run(initialCursor, undefined);
      const out: Entry[] = [];
      for (const row of rows) {
        this.rememberId(row.cid);
        const entry = Entry.kept(row);
        if (permitted(entry)) out.push(entry);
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
        if (permitted(entry)) {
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

  private async loadPagedChain(
    slices: readonly Slice[],
    extraIds: readonly string[],
    followRemovalsOnly: boolean,
    extraRemovals: readonly Header[] = [],
  ): Promise<RecordChain> {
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
    for (const w of this.m.waiting.values()) addEntry(w);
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
      if (!followRemovalsOnly || e.bodyId === undefined || prunesReplacedBodies(e.type)) starters.push(e.header);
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
    if (isPagedRecordDb(chosen.db) && chosen.db.leadsSource) {
      this.leadsCell.set(chosen.db.leadsSource.getSnapshot());
    } else {
      this.leadsCell.set(true);
    }
    if (chosen.fellBack !== undefined) {
      this.home.logger("store").warn("records are kept in %s: SQLite on OPFS could not be used: %s", chosen.backend, chosen.fellBack);
    }
    const opened = await this.db.open();
    const { ids, sets, waiting } = opened;
    this.m.dbEpoch = opened.dbEpoch;
    this.m.lastSeq = opened.seq;
    if (this.pagedDb) {
      for (const stored of waiting) {
        this.rememberId(stored.cid);
        this.cachePagedEntry(Entry.kept(stored));
      }
      if ("nextHeldBackAt" in opened) {
        this.m.pagedReleaseAt = opened.nextHeldBackAt;
        this.syncHeldBackAlarm();
      } else {
        await this.refreshPagedHeldBack(this.pagedDb);
      }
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
    this.openedDone = true;
  }

  private restore(stored: StoredRecord): Entry | undefined {
    const held = this.m.held.get(stored.cid);
    if (held) return held;
    if (this.m.discarding.has(stored.cid)) return undefined;
    this.m.ids.add(stored.cid);
    const entry = Entry.kept(stored);
    this.index(entry);
    return entry;
  }

  private isCovered(part: Slice): boolean {
    const path = onePath(part);
    return (path !== undefined && this.m.coveredPaths.has(path)) || this.m.covered.some((have) => within(part, have));
  }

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

  private coverPaths(of: readonly Pick<Header, "by" | "type" | "key">[]): Promise<void> {
    return this.coverAll(of.map((h) => ({ by: h.by, type: h.type, key: h.key })));
  }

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
    const missing = ids.filter((id) => !this.m.discarding.has(id) && !this.m.held.has(id));
    if (missing.length === 0) return;
    const touched: Entry[] = [];
    for (const row of await this.db.records(missing)) {
      const e = this.restore(row);
      if (e) touched.push(e);
    }
    this.syncPaths(touched);
  }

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

  private candidates(q: Pick<RecordQuery, "by" | "type" | "key">): Iterable<Entry> {
    if (q.type === undefined) return this.m.held.values();
    const prefix = prefixOf(q.type);
    if (prefix === undefined && q.by !== undefined && q.key !== undefined)
      return this.m.paths.get(pathOf({ by: q.by, type: q.type, key: q.key })) ?? [];
    if (prefix === undefined) return this.m.types.get(q.type) ?? [];
    const out: Entry[] = [];
    for (const [type, entries] of this.m.types) if (type.startsWith(prefix)) out.push(...entries);
    return out;
  }

  private async ingestPagedDeltaPayload(
    cids: readonly string[],
    inlineRecords: readonly StoredRecord[] | undefined,
    inlineBodies: readonly (readonly [cid: string, bytes: Uint8Array])[] | undefined,
    removed: ReadonlyMap<string, StoredRecord> | undefined,
    pathWinners: readonly (readonly [path: string, winnerCid: string | null])[] | undefined,
    truncated: boolean,
  ): Promise<Header[]> {
    if (inlineBodies) {
      for (const [bodyId, bytes] of inlineBodies) {
        try {
          this.cacheBody(bodyId, decode(bytes) as ValueMap);
        } catch {}
      }
    }
    const byId = new Map<string, StoredRecord>();
    if (inlineRecords) {
      for (const rec of inlineRecords) byId.set(rec.cid, rec);
    }
    const missing = cids.filter((id) => !byId.has(id) && !removed?.has(id));
    if (missing.length > 0) {
      for (const row of await this.db.records(missing)) {
        byId.set(row.cid, row);
      }
    }
    const moved: Header[] = [];
    for (const id of cids) {
      const was = this.m.held.get(id) ?? this.m.waiting.get(id);
      const kept = byId.get(id);
      if (kept) {
        this.rememberId(id);
        const now = Entry.kept(kept);
        this.cachePagedEntry(now);
        moved.push(now.header);
      } else {
        this.m.ids.delete(id);
        this.m.waiting.delete(id);
        if (was) {
          this.m.held.delete(id);
          moved.push(was.header);
        } else {
          const gone = removed?.get(id);
          if (gone) moved.push(Entry.kept(gone).header);
        }
      }
    }
    if (truncated || !pathWinners) {
      this.m.pathWinners.clear();
    } else {
      for (const [path, winnerCid] of pathWinners) {
        if (winnerCid === null) {
          this.cachePathWinner(path, null);
        } else {
          const entry = this.m.held.get(winnerCid);
          if (entry) this.cachePathWinner(path, entry);
          else this.m.pathWinners.delete(path);
        }
      }
    }
    return moved;
  }

  private async reread(ids: readonly string[], removed?: ReadonlyMap<string, StoredRecord>, delta?: DeltaEnvelope): Promise<void> {
    await this.opened;
    if (this.m.closing || this.m.disposed) return;
    const paged = this.pagedDb;
    if (paged) {
      if (delta) {
        if (this.m.dbEpoch === delta.dbEpoch && this.m.lastSeq !== undefined && delta.seqTo <= this.m.lastSeq) {
          return;
        }
        const epochChanged = this.m.dbEpoch !== undefined && delta.dbEpoch !== this.m.dbEpoch;
        const hasGap = !epochChanged && this.m.lastSeq !== undefined && delta.seqFrom > this.m.lastSeq + 1;
        if (hasGap && typeof paged.deltaSince === "function") {
          const healed = await paged.deltaSince(this.m.lastSeq as number);
          if (this.m.closing || this.m.disposed) return;
          this.m.dbEpoch = healed.dbEpoch;
          this.m.lastSeq = healed.currentSeq;
          this.m.pagedReleaseAt = healed.nextHeldBackAt;
          this.syncHeldBackAlarm();
          this.m.pathWinners.clear();
          if (!healed.gap) {
            const healedRemoved = healed.removed.length > 0 ? new Map(healed.removed) : undefined;
            const moved = await this.ingestPagedDeltaPayload(
              healed.cids,
              healed.records,
              healed.bodies,
              healedRemoved,
              undefined,
              healed.truncated === true,
            );
            this.changed(moved);
            return;
          }
          const deltaRemoved = delta.removed && delta.removed.length > 0 ? new Map(delta.removed) : removed;
          const moved = await this.ingestPagedDeltaPayload(delta.cids, delta.records, delta.bodies, deltaRemoved, undefined, true);
          this.changed(moved);
          for (const watcher of [...this.m.watchers]) {
            try {
              watcher.changed();
            } catch (err) {
              this.home.logger("store").warn(err);
            }
          }
          return;
        }
        if (epochChanged) this.m.pathWinners.clear();
        this.m.dbEpoch = delta.dbEpoch;
        this.m.lastSeq = delta.seqTo;
        this.m.pagedReleaseAt = delta.nextHeldBackAt;
        this.syncHeldBackAlarm();
        const deltaRemoved = delta.removed && delta.removed.length > 0 ? new Map(delta.removed) : removed;
        const moved = await this.ingestPagedDeltaPayload(
          delta.cids,
          delta.records,
          delta.bodies,
          deltaRemoved,
          delta.pathWinners,
          delta.truncated === true,
        );
        this.changed(moved);
        return;
      }
      this.m.pathWinners.clear();
      const rows = await this.db.records(ids);
      const byId = new Map(rows.map((r) => [r.cid, r]));
      const moved: Header[] = [];
      for (const id of ids) {
        const was = this.m.held.get(id) ?? this.m.waiting.get(id);
        const kept = byId.get(id);
        if (kept) {
          this.rememberId(id);
          const now = Entry.kept(kept);
          if (now.delivery !== undefined || was !== undefined) this.cachePagedEntry(now);
          moved.push(now.header);
        } else {
          this.m.ids.delete(id);
          this.m.waiting.delete(id);
          this.m.held.delete(id);
          if (was) {
            moved.push(was.header);
          } else {
            const gone = removed?.get(id);
            if (gone) moved.push(Entry.kept(gone).header);
          }
        }
      }
      await this.refreshPagedHeldBack(paged);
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

  private async sign(input: Pick<WriteInput, "type" | "key" | "to" | "at" | "prev">, body: ValueMap | undefined): Promise<Header> {
    await this.opened;
    const keys = this.ctx.get("keys");
    const by = keys?.did();
    if (!keys || by === undefined) {
      await this.home.bail("store/no-identity", input.type)?.catch(() => {});
      throw new RecordError("auth", "no identity is unlocked on this device", "No identity is unlocked on this device.");
    }
    const caller = this.callerName();
    const pod = this.home.get("pod") as PodKernelBridge | undefined;
    const denied = pod
      ? pod.checkWrite(caller, input.to, input.type)
      : checkPodWriteTarget(caller, this.activeCityForCaller(), input.to, input.type);
    if (denied !== undefined) {
      throw new RecordError("deny", denied, "An app can only write records to its current city.");
    }
    if (input.to !== undefined && input.to !== by) {
      const closed = await this.closedAt(input.to);
      if (closed !== undefined && !(input.type === CARD_ASK_TYPE && body?.closed === false))
        throw new RecordError("closed", `${input.to} was closed at ${closed}; ${input.type} is not signed to it`);
    }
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
      for (const e of this.m.waiting.values()) {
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

  private async closedAt(city: string): Promise<number | undefined> {
    const held = await this.readLocal({ by: city, to: city, type: CITY_CARD_TYPE, key: CITY_CARD_KEY });
    return cardOf(held.find((r) => r.header.by === city)?.body)?.closed;
  }

  private removed(header: Pick<Header, "by" | "type" | "key">, id: string): boolean {
    return (this.m.paths.get(pathOf(header)) ?? []).some(
      (e) => e.bodyId === undefined && answers(e) && follows(e.header, new Set([id]), this.lookup).has(id),
    );
  }

  private isKey(by: string, pub: string, at: number | bigint): Promise<boolean> {
    return this.home.bail("store/is-key", by, pub, at) ?? this.resolver.isKeyOf(by, pub, at);
  }

  private isCurrentKey(by: string, pub: string): Promise<boolean> {
    return this.home.bail("store/is-key", by, pub, this.now()) ?? this.resolver.isCurrentKey(by, pub);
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
    const signers = new Map<string, Header>();
    for (const g of given) if (!alreadyHeld.has(g.id) && !signers.has(g.header.by)) signers.set(g.header.by, g.header);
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
    const checked = new Map<string, Staged>();
    const bodies: Staged[] = [];
    let thrown: unknown;
    const work = stretch(() => this.now());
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
          thrown ??= err;
          out.push("bad");
        }
      }
      const turn = work.rest();
      if (turn) await turn;
    }
    const fresh = await this.keepAll([...checked.values()], bodies, undefined);
    if (thrown !== undefined) throw thrown;
    return out.map((taken, i) => (taken === "kept" && !fresh.has((given[i] as Staged).id) ? "held" : taken));
  }

  private async keepAllPaged(
    paged: PagedRecordDb,
    checked: readonly Staged[],
    late: readonly Staged[],
    delivery: string | undefined,
    local?: boolean,
  ): Promise<Set<string>> {
    const given = [...checked, ...late];
    const nowMs = this.now();
    const judged = given.filter((g) => g.header.body === null || g.body !== undefined || g.header.prev.length > 0).map((g) => g.header);
    const chain = await this.loadPagedChain(
      judged.map((h) => ({ by: h.by, type: h.type, key: h.key })),
      given.map((g) => g.id),
      true,
      judged.filter((h) => h.body === null || prunesReplacedBodies(h.type)),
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

    const watched = retentionPaths(given, chain.byPath);
    const naming = await namedBodies(paged, chain.byPath, watched);
    const otherNamingIds = [...new Set([...naming.values()].flat())].filter((id) => {
      const owner = chain.byCid.get(id);
      return !owner || !watched.has(pathOf(owner));
    });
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
    }
    const { isNew, told, puts, values, dropped } = planBodies({
      chain,
      given,
      fresh,
      watched,
      naming,
      present,
      cached: this.m.bodies,
      now: nowMs,
    });
    if (fresh.length === 0 && puts.size === 0 && dropped.size === 0) return isNew;

    const before = new Map<string, ValueMap | undefined>();
    for (const body of [...dropped, ...values.keys()]) before.set(body, this.m.bodies.get(body));
    for (const body of dropped) this.m.bodies.delete(body);
    for (const [body, value] of values) this.cacheBody(body, value);
    const cacheInline = fresh.length <= DELTA_INLINE_RECORD_CAP;
    const freshByCid = cacheInline ? new Map<string, Entry>() : undefined;
    for (const e of fresh) {
      this.rememberId(e.id);
      if (e.delivery !== undefined || cacheInline) this.cachePagedEntry(e);
      freshByCid?.set(e.id, e);
    }
    const now = this.now();
    const batch: StoredBatch = { records: fresh.map((e) => e.stored()), bodies: [...puts], dropped: [...dropped] };
    try {
      await paged.putAll(batch, now);
    } catch (err) {
      for (const e of fresh) {
        this.m.ids.delete(e.id);
        this.m.waiting.delete(e.id);
        this.m.held.delete(e.id);
      }
      for (const [body, value] of before) {
        if (value === undefined) this.m.bodies.delete(body);
        else this.cacheBody(body, value);
      }
      throw err;
    }
    await this.finishPagedMutation(paged, freshByCid);
    this.changed(
      told.filter((h) => !isHeldBack(h.at, now)),
      local,
    );
    return isNew;
  }

  private async keepAll(
    checked: readonly Staged[],
    late: readonly Staged[],
    delivery: string | undefined,
    local?: boolean,
    admitted = false,
  ): Promise<Set<string>> {
    if (this.m.disposed || (!admitted && this.m.closing)) return new Set();
    if (admitted) return this.keepAllNow(checked, late, delivery, local);
    const operation = this.keepAllNow(checked, late, delivery, local);
    this.m.activeWrites.add(operation);
    try {
      return await operation;
    } finally {
      this.m.activeWrites.delete(operation);
    }
  }

  private async keepAllNow(
    checked: readonly Staged[],
    late: readonly Staged[],
    delivery: string | undefined,
    local?: boolean,
  ): Promise<Set<string>> {
    if (this.pagedDb) return this.keepAllPaged(this.pagedDb, checked, late, delivery, local);
    const given = [...checked, ...late];
    await this.fetch(given.map((g) => g.id));
    const judged = given.filter((g) => g.header.body === null || g.body !== undefined || g.header.prev.length > 0).map((g) => g.header);
    await this.coverPaths(judged);
    const watched = retentionPaths(given, this.m.paths);
    const naming = await namedBodies(this.db, this.m.paths, watched);
    const holders = [...new Set([...naming.values()].flat())];
    const extra: Entry[] = [];
    if (holders.length) {
      await this.fetch(holders);
      for (const id of holders) {
        const e = this.m.held.get(id);
        if (e && !watched.has(pathOf(e))) extra.push(e);
      }
      if (extra.length) await this.coverPaths(extra);
    }
    const followPaths = new Set([...watched, ...extra.map(pathOf)]);
    await this.follow([
      ...judged.filter((h) => watched.has(pathOf(h))),
      ...[...followPaths].flatMap((path) =>
        (this.m.paths.get(path) ?? []).filter((e) => e.bodyId === undefined || prunesReplacedBodies(e.type)).map((e) => e.header),
      ),
    ]);
    const asked: string[] = [];
    for (const g of given) {
      if (g.body === undefined || g.header.body === null || !this.m.held.has(g.id)) continue;
      const body = g.header.body.toString();
      if (!this.m.bodies.has(body)) asked.push(body);
    }
    const present = asked.length > 0 ? await this.db.bodiesHeld(asked) : new Set<string>();
    const nowMs = this.now();
    const fresh: Entry[] = [];
    for (const g of checked) {
      if (this.m.ids.has(g.id)) continue;
      const entry = Entry.fresh(g.cid, g.header, delivery, delivery === "pending" ? this.stamp() : undefined);
      this.m.ids.add(entry.id);
      this.index(entry);
      fresh.push(entry);
    }
    this.syncPaths(fresh);
    const { isNew, told, puts, values, dropped } = planBodies({
      chain: { byPath: this.m.paths, byCid: this.m.held, lookup: this.lookup },
      given,
      fresh,
      watched,
      naming,
      present,
      cached: this.m.bodies,
      now: nowMs,
    });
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
    this.changed(
      told.filter((h) => !isHeldBack(h.at, now)),
      local,
    );
    return isNew;
  }

  private async commit(header: Header, body: ValueMap | undefined, confirmed: boolean): Promise<void> {
    await this.opened;
    if (this.m.disposed) {
      throw new RecordError("closed", "this record store has closed", "This record store has closed.");
    }
    const mine = staged(header, body);
    await this.keepAll([mine], [], "pending", true, true);
    this.home.emit("store/written", header);
    if (this.m.closing || !this.home.fiber.isRunning) {
      if (confirmed || header.type === ROLE_TYPE) {
        await this.discard(mine.id);
        throw new RecordError("closed", "this record store has closed", "This record store has closed.");
      }
      return;
    }
    const sync = this.syncFor(header.to, true);
    if (header.to === undefined && !isPrivateRecordType(header.type)) {
      const places = this.home.get("places");
      if (
        places &&
        typeof places.shown === "string" &&
        places.shown !== "" &&
        typeof places.carrier === "function" &&
        typeof places.syncOf === "function" &&
        places.shown !== places.carrier(undefined, true)
      ) {
        const shownPlace = places.get?.(places.shown);
        const shownSync = places.syncOf(places.shown);
        if (
          shownSync &&
          shownSync !== sync &&
          shownPlace?.closed === undefined &&
          (shownPlace?.standing === "coordinator" || shownPlace?.standing === "curator" || shownPlace?.standing === "resident")
        ) {
          shownSync.mirror(mine.id);
        }
      }
    }
    if (!sync) return;
    const word = await sync.send(mine.id, confirmed || header.type === ROLE_TYPE);
    if (word === "ok" || word === "pending") return;
    this.home.emit("store/refused", header, word);
    await this.discard(mine.id);
    if (word === "stale") {
      await sync.now(header.to === undefined ? { by: header.by, type: header.type } : { to: header.to, type: header.type });
    }
    if (word === "offline") {
      throw new RecordError(
        word,
        `the ${header.type} record needs the host's word, and the host cannot be reached`,
        "Can’t connect to the city. This step needs an internet connection.",
      );
    }
    throw new RecordError(word, `the host did not keep the ${header.type} record: ${word}`);
  }

  private syncFor(to: string | undefined, write: boolean): Context["sync"] | undefined {
    const places = this.home.get("places");
    if (
      !places ||
      typeof places.shown !== "string" ||
      places.shown === "" ||
      typeof places.syncOf !== "function" ||
      typeof places.carrier !== "function"
    ) {
      return this.ctx.get("sync");
    }
    return places.syncOf(places.carrier(to, write));
  }

  private syncsForRead(q: RecordQuery): NonNullable<Context["sync"]>[] {
    const places = this.home.get("places");
    if (!places || typeof places.shown !== "string" || places.shown === "" || typeof places.syncOf !== "function" || q.to !== undefined) {
      const s = this.syncFor(q.to, false);
      return s ? [s] : [];
    }
    if (isPrivateRecordType(q.type)) {
      const s = places.syncOf(places.anchor);
      return s ? [s] : [];
    }
    const me = this.home.get("keys")?.did();
    if (q.by !== undefined && q.by !== "" && q.by !== me) {
      const s = places.syncOf(places.shown) ?? places.syncOf(places.anchor);
      return s ? [s] : [];
    }
    const out: NonNullable<Context["sync"]>[] = [];
    for (const s of [places.syncOf(places.anchor), places.syncOf(places.shown)]) {
      if (s && !out.includes(s)) out.push(s);
    }
    return out;
  }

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
        if (!actsAt(e, now) || !matchesLocal(q, e)) continue;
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

    if (q.by !== undefined && q.key !== undefined && q.type !== undefined && prefixOf(q.type) === undefined) {
      const top = this.m.currentByPath.get(pathOf({ by: q.by, type: q.type, key: q.key }));
      if (!top || !matchesLocal(q, top)) return [];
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
      if (!matchesLocal(q, e)) continue;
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
    return deviceClockNow(this.home);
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
    const earliest = this.m.closing || this.m.disposed ? undefined : this.earliestHeldBackMs();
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
    if (this.m.closing || this.m.disposed) return;
    await this.opened;
    if (this.m.closing || this.m.disposed) return;
    const paged = this.pagedDb;
    if (paged) {
      const { released, nextReleaseAt } = await paged.releaseHeldBack(this.now());
      if (this.m.closing || this.m.disposed) return;
      const entriesByCid = new Map<string, Entry>();
      const headers: Header[] = [];
      for (const r of released) {
        const entry = Entry.kept(r);
        this.rememberId(entry.id);
        this.cachePagedEntry(entry);
        entriesByCid.set(entry.id, entry);
        headers.push(entry.header);
      }
      const receipt = paged.lastReceipt?.();
      if (receipt) {
        this.applyPagedReceipt(receipt, entriesByCid);
      } else {
        this.m.pathWinners.clear();
        this.m.pagedReleaseAt = nextReleaseAt;
        this.syncHeldBackAlarm();
      }
      if (headers.length > 0) this.changed(headers);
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
    if (e.delivery !== undefined) this.m.waiting.set(e.id, e);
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
    this.m.waiting.delete(e.id);
  }

  private forget(e: Entry): void {
    this.m.heldBack.delete(e);
    this.unindex(e);
    this.m.ids.delete(e.id);
  }

  private async mark(changes: readonly (readonly [id: string, delivery: string | undefined])[]): Promise<void> {
    await this.fetch(changes.map(([id]) => id));
    const was = new Map<Entry, readonly [delivery: string | undefined, queued: number | undefined]>();
    const stand = (e: Entry, delivery: string | undefined, queued: number | undefined): void => {
      e.delivery = delivery;
      e.queued = queued;
      if (delivery === undefined) this.m.waiting.delete(e.id);
      else this.m.waiting.set(e.id, e);
    };
    for (const [id, delivery] of changes) {
      const e = this.m.held.get(id) ?? this.m.waiting.get(id);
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
      const markedByCid = new Map<string, Entry>();
      for (const e of was.keys()) {
        this.cachePagedEntry(e);
        markedByCid.set(e.id, e);
      }
      await this.finishPagedMutation(this.pagedDb, markedByCid);
    }
    this.changed([...was.keys()].map((e) => e.header));
  }

  private async dropBodyIfUnused(body: string | undefined): Promise<void> {
    if (body === undefined) return;
    const named = (await this.db.naming([body])).get(body) ?? [];
    if (this.pagedDb ? named.length > 0 : named.some((id) => this.m.ids.has(id))) return;
    this.m.bodies.delete(body);
    await this.db.deleteBody(body);
  }

  private stamp(): number {
    this.m.serial = Math.max(this.now() * 1000, this.m.serial + 1);
    return this.m.serial;
  }

  private changed(headers: readonly Header[], local?: boolean): void {
    if (headers.length === 0) return;
    batch(() => {
      for (const header of headers) this.home.emit("store/changed", header);
      if (local === true) this.home.emit("store/batch", headers, true);
      else this.home.emit("store/batch", headers);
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
