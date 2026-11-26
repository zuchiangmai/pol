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

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppStore } from "@pol/contract/app";
import { checkPodWriteTarget, isCompartmentApp, type PodKernelBridge, type ScopedQueryRule, scopePodQuery } from "@pol/contract/pod";
import type { HeldRecord, RecordQuery, WriteInput } from "@pol/contract/records";
import {
  asHeader,
  bodyCid,
  bodyMatches,
  Cid,
  compareRecent,
  DidResolver,
  DRISL,
  decode,
  encode,
  followedBy,
  type Header,
  isHeldBack,
  type Lookup,
  type NegentropyItem,
  nextAt,
  ResolveError,
  ROLE_TYPE,
  recordCid,
  recordItem,
  resolvePath,
  sortPrev,
  type ValueMap,
  verifyRecord,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import type { DataSpaceHandle } from "./data.ts";
import { type NextStep, sentenceOf, stepOf } from "./link.ts";
import { openRecordDb, type RecordDb, type StoredBatch, type StoredRecord, type StoredSet } from "./record-db.ts";
import { type Slot, sealedSlot } from "./sealed.ts";
import { VERSION } from "./version.ts";

// What the contract keeps for an app and the kernel both, given here too.
export type { HeldRecord, RecordQuery, WriteInput } from "@pol/contract/records";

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
  /** Where records are kept between visits: "auto" (IndexedDB where the page has it), "indexeddb" or "memory". */
  readonly keep: string;
  /** The name of the database on this device. */
  readonly name: string;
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

/** One held record, as the store keeps it in memory. */
export interface Entry {
  readonly cid: Cid;
  readonly id: string;
  readonly header: Header;
  delivery: string | undefined;
  queued: number | undefined;
}

interface Watcher {
  readonly query: RecordQuery;
  readonly changed: () => void;
}

function matches(q: RecordQuery, h: Header): boolean {
  if (q.by !== undefined && h.by !== q.by) return false;
  if (q.to !== undefined && h.to !== q.to) return false;
  if (q.type !== undefined && (q.type.endsWith("/*") ? !h.type.startsWith(q.type.slice(0, -1)) : h.type !== q.type)) return false;
  return q.key === undefined || h.key === q.key;
}

const pathOf = (h: Header): string => `${h.by}\u0000${h.type}\u0000${h.key}`;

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

/** How long records are checked in one stretch before the page gets to draw and to take input. */
const CHECK_STRETCH_MS = 12;

/**
 * Gives the page a turn. A message, not a timer: a browser slows the timers of a page nobody looks at to one a
 * second, and the records of a page in the background are checked as fast as any.
 */
const breathe = (): Promise<void> =>
  new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(undefined);
  });

const answers = (e: Entry): boolean => !e.delivery?.startsWith("refused:");

/**
 * Whether a held record is acted on now. "A record whose `at` is more than 5
 * minutes ahead of the receiving software's own clock is held back. Software
 * stores it and may pass it on, but does not act on it until its own clock has
 * reached that time" (specs/record.md "Time").
 */
const acts = (e: Entry): boolean => answers(e) && !isHeldBack(e.header.at, Date.now());

export class RecordClient extends Service implements AppFacing, AppStore {
  static readonly about = { title: "记录", summary: "本机的记录库：先读写本机，逐条核对签名", version: VERSION };

  static readonly Config = fields<RecordsConfig>({
    directory: field.string("https://plc.zuzalu.ink"),
    dev: field.boolean(false),
    keep: field.string("auto"),
    name: field.string("pol-records"),
  });

  readonly [appSurface] = ["query", "write", "remove", "verify"];
  private readonly dev: boolean;
  private readonly resolver: DidResolver;
  /** The context this service was made in: its events belong to it, not to a caller. */
  private readonly home: Context;
  /** Kernel only: the did:zu directory this device checks signatures against, as its row is configured. */
  readonly directory: string;
  private readonly db: RecordDb;
  private readonly opened: Promise<void>;
  // What is held, in memory. One object, so that a call made for another
  // plugin (on an object derived from this one) reads and writes the same state.
  private readonly m = {
    held: new Map<string, Entry>(),
    paths: new Map<string, Entry[]>(),
    bodies: new Map<string, ValueMap>(),
    sets: new Map<string, StoredSet>(),
    watchers: new Set<Watcher>(),
    sealedNames: new Set<string>(["apps", "own", "people"]),
    dataSpaces: new Map<string, DataSpaceHandle>(),
    /** Records a host gave that did not check. */
    rejected: 0,
    /** The number the record queued last on this page got (`stamp`). */
    serial: 0,
  };

  constructor(ctx: Context, config: RecordsConfig) {
    super(ctx, "store");
    this.home = ctx;
    this.dev = config.dev;
    this.directory = config.directory;
    this.resolver = new DidResolver({ directory: config.directory, dev: config.dev, refreshMs: 0 });
    this.db = ctx.bail("store/db", config.name) ?? openRecordDb(config.keep, config.name);
    this.opened = this.open();
    // An app reads who the person is along with the records (ctx.city.now().me) and reads again only when told of
    // a change. The identity is unlocked after the apps have started, so every watcher is told then: what a
    // query answers for this person may differ from what it answered for nobody.
    ctx.on("keys/loaded", () => {
      for (const watcher of [...this.m.watchers]) {
        try {
          watcher.changed();
        } catch (err) {
          this.home.logger("store").warn(err);
        }
      }
    });
    ctx.effect(() => {
      const unwatch = this.db.watch((cids) => void this.reread(cids));
      return () => {
        unwatch();
        this.db.close();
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
    await this.syncFor(scoped.query.to, false)?.want(scoped.query);
    const rows = await this.readLocal(scoped.query);
    return rows.filter((r) => scoped.allowHeader(r.header));
  }

  /**
   * Kernel only: reads matching records already held on this device without triggering `sync.want`.
   * Used by projection units so local state renders immediately while `sync` aligns with the host in the background.
   */
  async localQuery(q: RecordQuery): Promise<HeldRecord[]> {
    await this.opened;
    const scoped = this.scopeCallerQuery(q);
    if (scoped.blocked) return [];
    const rows = await this.readLocal(scoped.query);
    return rows.filter((r) => scoped.allowHeader(r.header));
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

  private async readLocal(q: RecordQuery): Promise<HeldRecord[]> {
    const entries = this.local(q);
    const missing: string[] = [];
    for (const e of entries) {
      const id = e.header.body?.toString();
      if (id !== undefined && !this.m.bodies.has(id)) missing.push(id);
    }
    const fetched = missing.length > 0 ? await this.db.getBodies(missing) : undefined;
    const out: HeldRecord[] = [];
    for (const e of entries) {
      let body: ValueMap | undefined;
      const cid = e.header.body;
      if (cid !== null) {
        const id = cid.toString();
        body = this.m.bodies.get(id);
        if (!body) {
          const bytes = fetched?.get(id);
          if (bytes && bodyMatches(e.header, bytes)) {
            body = decode(bytes) as ValueMap;
            this.m.bodies.set(id, body);
          }
        }
      }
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
      const at = input.at ?? (floor !== undefined && floor >= Date.now() ? floor + 1 : undefined);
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
    const held = this.m.held.get(recordCid(header).toString());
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

  has(id: string): boolean {
    return this.m.held.has(id);
  }

  entry(id: string): Entry | undefined {
    return this.m.held.get(id);
  }

  /** The header of a held record, by the string form of its CID. */
  readonly lookup: Lookup = (id) => {
    const e = this.m.held.get(id);
    return e && answers(e) ? e.header : undefined;
  };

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
    const cid = e.header.body;
    if (cid === null) return undefined;
    const id = cid.toString();
    const cached = this.m.bodies.get(id);
    if (cached) return cached;
    const bytes = await this.db.body(id);
    if (!bytes || !bodyMatches(e.header, bytes)) return undefined;
    const body = decode(bytes) as ValueMap;
    this.m.bodies.set(id, body);
    return body;
  }

  /** Whether the body a held record names is held here; true for a record that names none. */
  async hasBody(id: string): Promise<boolean> {
    const e = this.m.held.get(id);
    return e === undefined || e.header.body === null || (await this.bodyOf(e)) !== undefined;
  }

  /** Whether a held removal follows this held record, so that its body is gone for good. */
  isRemoved(id: string): boolean {
    const e = this.m.held.get(id);
    return e !== undefined && this.removed(e.header, id);
  }

  /** The records of a set as items of a comparison (specs/sync.md "The Items"), replaced and removed ones included. */
  items(filter: Pick<RecordQuery, "by" | "to" | "type">): NegentropyItem[] {
    const out: NegentropyItem[] = [];
    for (const e of this.m.held.values()) {
      // A record whose `at` is negative cannot be an item; the host leaves it out too.
      if (answers(e) && matches(filter, e.header) && BigInt(e.header.at) >= 0n) out.push(recordItem(e.header));
    }
    return out;
  }

  /** The records written here that the host has not kept yet, in the order they were written. */
  pending(): Entry[] {
    return [...this.m.held.values()].filter((e) => e.delivery === "pending").sort((a, b) => (a.queued ?? 0) - (b.queued ?? 0));
  }

  /** The records written here that the host would not keep, with its word for each. */
  refused(): { entry: Entry; word: string }[] {
    const out: { entry: Entry; word: string }[] = [];
    for (const e of this.m.held.values()) if (e.delivery?.startsWith("refused:")) out.push({ entry: e, word: e.delivery.slice(8) });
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
    const e = this.m.held.get(id);
    if (!e) return;
    this.unindex(e);
    await this.db.deleteRecord(id);
    await this.dropBodyIfUnused(e.header.body);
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
    const victims: Entry[] = [];
    for (const e of this.m.held.values()) {
      if (e.header.to !== cityDid) continue;
      if (keepAuthorDid !== "" && e.header.by === keepAuthorDid) continue;
      if (e.delivery !== undefined) continue;
      victims.push(e);
    }
    if (victims.length === 0) return 0;
    for (const e of victims) {
      this.unindex(e);
      await this.db.deleteRecord(e.id);
      await this.dropBodyIfUnused(e.header.body);
    }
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

  /** Keeps where a set stands: read, or how far its first reading has come. */
  async markSynced(set: StoredSet): Promise<void> {
    this.m.sets.set(set.id, set);
    await this.db.putSet(set);
  }

  /** How many records a host gave that did not check, since this page opened. */
  get rejected(): number {
    return this.m.rejected;
  }

  // -------------------------------------------------------------- inside

  private async open(): Promise<void> {
    const { records, sets } = await this.db.load();
    for (const stored of records) this.restore(stored);
    for (const set of sets) this.m.sets.set(set.id, set);
  }

  private restore(stored: StoredRecord): Entry | undefined {
    let header: Header | string;
    try {
      header = asHeader(decode(stored.header));
    } catch {
      return undefined;
    }
    // What was kept was checked when it was kept; bytes that no longer read as a header are left alone.
    if (typeof header === "string") return undefined;
    const cid = Cid.of(DRISL, stored.header);
    if (cid.toString() !== stored.cid) return undefined;
    const entry: Entry = { cid, id: stored.cid, header, delivery: stored.delivery, queued: stored.queued };
    this.index(entry);
    return entry;
  }

  /** Another page of this device kept or dropped records: this page's copy follows, and tells of them together. */
  private async reread(ids: readonly string[]): Promise<void> {
    await this.opened;
    const stored = await Promise.all(ids.map((id) => this.db.record(id)));
    const moved: Header[] = [];
    for (const [i, id] of ids.entries()) {
      const was = this.m.held.get(id);
      if (was) this.unindex(was);
      const kept = stored[i];
      const now = kept ? this.restore(kept) : undefined;
      const header = now?.header ?? was?.header;
      if (header) moved.push(header);
    }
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
    const atPath = (this.m.paths.get(`${by}\u0000${input.type}\u0000${input.key}`) ?? []).filter(acts);
    const prev = sortPrev([...(input.prev ?? []), ...resolvePath(atPath, this.lookup).current.map((r) => r.cid)]);
    const prevAts = prev.map((cid) => this.lookup(cid.toString())?.at).filter((at) => at !== undefined);
    const pub = keys.pub();
    let last: number | bigint | undefined;
    for (const e of this.m.held.values()) {
      if (e.header.pub === pub && (last === undefined || BigInt(e.header.at) > BigInt(last))) last = e.header.at;
    }
    const hostNow = input.type === ROLE_TYPE ? this.ctx.get("link")?.hostNow() : undefined;
    const clock = Math.max(Date.now(), hostNow ?? 0);
    return keys.sign(
      {
        by,
        type: input.type,
        key: input.key,
        at: nextAt(input.at ?? clock, prevAts, last),
        body: body === undefined ? null : bodyCid(body),
        ...(input.to === undefined ? {} : { to: input.to }),
        ...(prev.length === 0 ? {} : { prev }),
      },
      body,
    );
  }

  /** Whether a removal held at this record's path follows it: then its body is not kept, however it arrives. */
  private removed(header: Header, id: string): boolean {
    return (this.m.paths.get(pathOf(header)) ?? []).some(
      (e) => e.header.body === null && answers(e) && followedBy(e.header, this.lookup).has(id),
    );
  }

  private isKey(by: string, pub: string, at: number | bigint): Promise<boolean> {
    return this.home.bail("store/is-key", by, pub, at) ?? this.resolver.isKeyOf(by, pub, at);
  }

  private check(header: Header): ReturnType<typeof verifyRecord> {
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
    for (const g of given) if (!this.m.held.has(g.id) && !signers.has(g.header.by)) signers.set(g.header.by, g.header);
    const first = [...signers.values()];
    if (first.length > 1) {
      for (let i = 0; i < first.length; i += SIGNERS_AT_ONCE) {
        await Promise.all(first.slice(i, i + SIGNERS_AT_ONCE).map((h) => isKeyOf(h.by, h.pub, h.at).catch(() => undefined)));
      }
    }
    // Checked in the order given, so a record is compared with the `at` of what it lists in `prev` when that is
    // held or came earlier in the batch, as if they had come one by one.
    const checked = new Map<string, Staged>();
    const bodies: Staged[] = [];
    let thrown: unknown;
    let since = Date.now();
    for (const g of given) {
      if (this.m.held.has(g.id) || checked.has(g.id)) {
        out.push("held");
        if (g.body !== undefined) bodies.push(g);
        continue;
      }
      try {
        const verdict = await verifyRecord(g.header, {
          isKeyOf,
          atOf: (cid) => (checked.get(cid.toString())?.header ?? this.lookup(cid.toString()))?.at,
          dev: this.dev,
        });
        if (verdict.ok) {
          checked.set(g.id, g);
          out.push("kept");
        } else {
          this.m.rejected += 1;
          this.home.logger("store").warn("a record that does not check was left out: %s", verdict.detail);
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
      if (Date.now() - since >= CHECK_STRETCH_MS) {
        await breathe();
        since = Date.now();
      }
    }
    const fresh = await this.keepAll([...checked.values()], bodies, undefined);
    if (thrown !== undefined) throw thrown;
    // One that another page or another batch kept while this one was checked was here already.
    return out.map((taken, i) => (taken === "kept" && !fresh.has((given[i] as Staged).id) ? "held" : taken));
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
    // Whether the body of a record held already is kept too is asked before anything changes.
    const asked: string[] = [];
    for (const g of [...checked, ...late]) {
      if (g.body === undefined || g.header.body === null || !this.m.held.has(g.id)) continue;
      const body = g.header.body.toString();
      if (!this.m.bodies.has(body)) asked.push(body);
    }
    const present = asked.length > 0 ? await this.db.bodiesHeld(asked) : new Set<string>();

    // From here to the write nothing waits: what is held does not change under the work.
    const fresh: Entry[] = [];
    const told: Header[] = [];
    for (const g of checked) {
      if (this.m.held.has(g.id)) continue;
      const entry: Entry = { cid: g.cid, id: g.id, header: g.header, delivery, queued: delivery === "pending" ? this.stamp() : undefined };
      this.index(entry);
      fresh.push(entry);
      told.push(g.header);
    }
    const isNew = new Set(fresh.map((e) => e.id));
    const puts = new Map<string, Uint8Array>();
    const values = new Map<string, ValueMap>();
    for (const g of [...checked, ...late]) {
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
    // A removal: the bodies of the records at its path that it follows are not kept.
    const dropped = new Set<string>();
    for (const removal of fresh) {
      if (removal.header.body !== null) continue;
      const followed = followedBy(removal.header, this.lookup);
      for (const e of this.m.paths.get(pathOf(removal.header)) ?? []) {
        const body = e.header.body?.toString();
        if (body === undefined || !followed.has(e.id) || this.bodyUsed(body, e.id)) continue;
        puts.delete(body);
        values.delete(body);
        dropped.add(body);
      }
    }
    if (fresh.length === 0 && puts.size === 0 && dropped.size === 0) return isNew;
    const before = new Map<string, ValueMap | undefined>();
    for (const body of [...dropped, ...values.keys()]) before.set(body, this.m.bodies.get(body));
    for (const body of dropped) this.m.bodies.delete(body);
    for (const [body, value] of values) this.m.bodies.set(body, value);
    const batch: StoredBatch = { records: fresh.map((e) => this.stored(e)), bodies: [...puts], dropped: [...dropped] };
    try {
      await this.db.putAll(batch);
    } catch (err) {
      for (const e of fresh) this.unindex(e);
      for (const [body, value] of before) {
        if (value === undefined) this.m.bodies.delete(body);
        else this.m.bodies.set(body, value);
      }
      throw err;
    }
    this.changed(told);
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

  private local(q: RecordQuery): Entry[] {
    const found: Entry[] = [];
    if (q.all) {
      for (const e of this.m.held.values()) if (acts(e) && matches(q, e.header)) found.push(e);
      return found.sort(compareRecent);
    }
    // Without `all`: for each path, only the record the path refers to, and the filter applies to it (specs/query.md).
    const seen = new Set<string>();
    for (const e of this.m.held.values()) {
      if (!acts(e) || !matches(q, e.header)) continue;
      const path = pathOf(e.header);
      if (seen.has(path)) continue;
      seen.add(path);
      const { refersTo } = resolvePath((this.m.paths.get(path) ?? []).filter(acts), this.lookup);
      const top = refersTo && this.m.held.get(refersTo.cid.toString());
      if (top && matches(q, top.header)) found.push(top);
    }
    return found.sort(compareRecent);
  }

  private index(e: Entry): void {
    this.m.held.set(e.id, e);
    const path = pathOf(e.header);
    const at = this.m.paths.get(path);
    if (at) at.push(e);
    else this.m.paths.set(path, [e]);
  }

  private unindex(e: Entry): void {
    this.m.held.delete(e.id);
    const path = pathOf(e.header);
    const left = (this.m.paths.get(path) ?? []).filter((other) => other.id !== e.id);
    if (left.length > 0) this.m.paths.set(path, left);
    else this.m.paths.delete(path);
  }

  private stored(e: Entry): StoredRecord {
    return {
      cid: e.id,
      header: encode(e.header),
      ...(e.delivery === undefined ? {} : { delivery: e.delivery }),
      ...(e.queued === undefined ? {} : { queued: e.queued }),
    };
  }

  /**
   * Changes how the delivery of held records stands, as one batch: one write for them all, then whoever watches is
   * told once. A record that stands so already is left as it is, so one that waits keeps its place in the queue. A
   * write that fails leaves them all as they stood, and nobody is told.
   */
  private async mark(changes: readonly (readonly [id: string, delivery: string | undefined])[]): Promise<void> {
    const was = new Map<Entry, readonly [delivery: string | undefined, queued: number | undefined]>();
    for (const [id, delivery] of changes) {
      const e = this.m.held.get(id);
      if (!e || e.delivery === delivery) continue;
      if (!was.has(e)) was.set(e, [e.delivery, e.queued]);
      e.delivery = delivery;
      e.queued = delivery === "pending" ? this.stamp() : undefined;
    }
    if (was.size === 0) return;
    try {
      await this.db.putAll({ records: [...was.keys()].map((e) => this.stored(e)), bodies: [], dropped: [] });
    } catch (err) {
      for (const [e, [delivery, queued]] of was) {
        e.delivery = delivery;
        e.queued = queued;
      }
      throw err;
    }
    this.changed([...was.keys()].map((e) => e.header));
  }

  /** Whether a held record names this body; `except` is a record that no longer counts. */
  private bodyUsed(body: string, except?: string): boolean {
    for (const e of this.m.held.values()) if (e.id !== except && e.header.body?.toString() === body) return true;
    return false;
  }

  /** Discards a body that no held record keeping its body names any more; `except` is a record that no longer counts. */
  private async dropBodyIfUnused(body: Cid | null, except?: string): Promise<void> {
    if (body === null) return;
    const id = body.toString();
    if (this.bodyUsed(id, except)) return;
    this.m.bodies.delete(id);
    await this.db.deleteBody(id);
  }

  /**
   * A number that grows with each record queued, across the visits of one device: the clock in microseconds, or
   * one more than the last when many are queued within the same moment, so that a batch keeps its order.
   */
  private stamp(): number {
    this.m.serial = Math.max(Date.now() * 1000, this.m.serial + 1);
    return this.m.serial;
  }

  /**
   * Tells of records around which what queries answer has changed together: the event for each, the event for
   * them all, then every watcher whose query one of them is in, once.
   */
  private changed(headers: readonly Header[]): void {
    if (headers.length === 0) return;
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
  }
}
