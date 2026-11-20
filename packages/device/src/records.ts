// The device's record store, `ctx.store` (ARCHITECTURE.md "内核":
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
// A record written here carries how its delivery stands: "pending" until the
// host has kept it; "refused:<word>" when the host would not keep it. A
// refused record answers no query; ctx.sync lists it, so that the person sees
// it and decides.

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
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
  ROLE_TYPE,
  recordCid,
  recordItem,
  resolvePath,
  sortPrev,
  type ValueMap,
  verifyRecord,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { type NextStep, sentenceOf, stepOf } from "./link.ts";
import { openRecordDb, type RecordDb, type StoredRecord, type StoredSet } from "./record-db.ts";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    store: RecordClient;
  }
  interface Events {
    /** A record event (ARCHITECTURE.md "事件"): a record was written on this device and is kept here. */
    "store/written"(header: Header): void;
    /** A record event: what queries answer has changed around this record (it arrived, was dropped, or its delivery was settled). */
    "store/changed"(header: Header): void;
    /** A capability event: a plugin that knows a signer's keys another way answers with a promise of yes or no; undefined leaves it to the directory. */
    "store/is-key"(by: string, pub: string, at: number | bigint): Promise<boolean> | undefined;
    /** A capability event: a plugin that keeps records another way gives its database; undefined leaves it to `keep`. */
    "store/db"(name: string): RecordDb | undefined;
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

export interface RecordQuery {
  readonly by?: string;
  readonly to?: string;
  /** A type, or a class such as `app/*`. */
  readonly type?: string;
  readonly key?: string;
  /** Records replaced or removed too, not only what each path refers to now. */
  readonly all?: boolean;
}

/** A record as read: its header, checked, and its body when one is held that matches. */
export interface HeldRecord {
  readonly cid: Cid;
  readonly header: Header;
  readonly body: ValueMap | undefined;
  /** True for a record written on this device that the host has not kept yet. */
  readonly pending?: true;
}

export interface WriteInput {
  readonly type: string;
  readonly key: string;
  readonly body: ValueMap;
  readonly to?: string;
  readonly prev?: readonly Cid[];
  /** Defaults to now. A city's governance records need the host's clock (specs/city.md). */
  readonly at?: number;
  /**
   * The record only counts once the host has kept it (a name the first to ask
   * gets, a step in a chain the host orders): the write waits for the host's
   * word and fails when the host cannot be reached. A city's governance
   * records are always written so.
   */
  readonly confirmed?: boolean;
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

const answers = (e: Entry): boolean => !e.delivery?.startsWith("refused:");

/**
 * Whether a held record is acted on now. "A record whose `at` is more than 5
 * minutes ahead of the receiving software's own clock is held back. Software
 * stores it and may pass it on, but does not act on it until its own clock has
 * reached that time" (specs/record.md "Time").
 */
const acts = (e: Entry): boolean => answers(e) && !isHeldBack(e.header.at, Date.now());

export class RecordClient extends Service implements AppFacing {
  static readonly about = { title: "记录", summary: "本机的记录库：先读写本机，逐条核对签名", version: VERSION };

  static readonly Config = fields<RecordsConfig>({
    directory: field.string("https://plc.zuzalu.ink"),
    dev: field.boolean(false),
    keep: field.string("auto"),
    name: field.string("pol-records"),
  });

  readonly [appSurface] = ["query", "write", "remove", "verify", "watch"];
  private readonly dev: boolean;
  private readonly resolver: DidResolver;
  /** The context this service was made in: its events belong to it, not to a caller. */
  private readonly home: Context;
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
    /** Records a host gave that did not check. */
    rejected: 0,
    serial: 0,
  };

  constructor(ctx: Context, config: RecordsConfig) {
    super(ctx, "store");
    this.home = ctx;
    this.dev = config.dev;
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
      const unwatch = this.db.watch((cid) => void this.reread(cid));
      return () => {
        unwatch();
        this.db.close();
      };
    }, "store");
  }

  // ------------------------------------------------------------ for apps

  /**
   * The records that answer a query, from what this device holds. The first
   * time a set is asked for, the host is read once if it can be reached
   * (ctx.sync); after that the answer is immediate and the set is kept up to
   * date behind it. Never fails for want of a network.
   */
  async query(q: RecordQuery): Promise<HeldRecord[]> {
    await this.opened;
    await this.syncFor(q.to, false)?.want(q);
    const out: HeldRecord[] = [];
    for (const e of this.local(q)) {
      const body = await this.bodyOf(e);
      out.push({ cid: e.cid, header: e.header, body, ...(e.delivery === "pending" ? { pending: true as const } : {}) });
    }
    return out;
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
   * long as the calling app stays loaded. Returns the way to stop.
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
    await this.opened;
    const id = recordCid(header).toString();
    const held = this.m.held.get(id);
    if (held) {
      if (body !== undefined) await this.keepBody(held.header, body);
      return "held";
    }
    const verdict = await this.check(header);
    if (!verdict.ok) {
      this.m.rejected += 1;
      this.home.logger("store").warn("a record that does not check was left out: %s", verdict.detail);
      return "bad";
    }
    await this.keep(header, body, undefined);
    return "kept";
  }

  /** Gives a body to a held record that has none yet, when the body is the one its header names. */
  async keepBody(header: Header, body: ValueMap): Promise<void> {
    if (header.body === null) return;
    const id = header.body.toString();
    if (this.m.bodies.has(id) || !bodyMatches(header, encode(body))) return;
    if (this.removed(header, recordCid(header).toString())) return;
    if ((await this.db.body(id)) !== undefined) return;
    this.m.bodies.set(id, body);
    await this.db.putBody(id, encode(body));
    this.changed(header);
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
  async queue(id: string): Promise<void> {
    const e = this.m.held.get(id);
    if (!e || e.delivery === "pending") return;
    e.delivery = "pending";
    e.queued = this.stamp();
    await this.persist(e);
    this.changed(e.header);
  }

  /** The host's word for a record that was waiting: "ok" takes it out of the queue; any other word marks it refused. */
  async settle(id: string, word: string): Promise<void> {
    const e = this.m.held.get(id);
    if (!e) return;
    e.delivery = word === "ok" ? undefined : `refused:${word}`;
    e.queued = undefined;
    await this.persist(e);
    this.changed(e.header);
  }

  /** Forgets a record written here: one the host refused at once, or a refused one the person lets go. */
  async discard(id: string): Promise<void> {
    const e = this.m.held.get(id);
    if (!e) return;
    this.unindex(e);
    await this.db.deleteRecord(id);
    await this.dropBodyIfUnused(e.header.body);
    this.changed(e.header);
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

  /** Another page of this device kept or dropped a record: this page's copy follows. */
  private async reread(id: string): Promise<void> {
    await this.opened;
    const stored = await this.db.record(id);
    const was = this.m.held.get(id);
    if (was) this.unindex(was);
    const now = stored ? this.restore(stored) : undefined;
    const header = now?.header ?? was?.header;
    if (header) this.changed(header);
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
    if (!keys || by === undefined) throw new RecordError("auth", "no identity is unlocked on this device", "这台设备上还没有打开身份。");
    // An app writes to the city it runs in, or to none (zumind 0157): one installed from another city's workshop
    // does not write, with the person's key, to a city the page is not showing. The kernel's own rows may.
    const places = this.home.get("places");
    const caller = (this.ctx as { fiber?: { name?: unknown } }).fiber?.name;
    if (
      places &&
      places.shown !== "" &&
      input.to !== undefined &&
      input.to !== places.shown &&
      typeof caller === "string" &&
      caller.startsWith("@app/")
    ) {
      throw new RecordError("deny", `${caller} runs in ${places.shown} and may not write to ${input.to}`, "应用只能写给它所在的城。");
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

  private check(header: Header): ReturnType<typeof verifyRecord> {
    return verifyRecord(header, {
      isKeyOf: (by, pub, at) => this.home.bail("store/is-key", by, pub, at) ?? this.resolver.isKeyOf(by, pub, at),
      atOf: (cid) => this.lookup(cid.toString())?.at,
      dev: this.dev,
    });
  }

  /** Keeps a record that needs no further check, with its body, and tells whoever watches. */
  private async keep(header: Header, body: ValueMap | undefined, delivery: string | undefined): Promise<Entry> {
    const cid = recordCid(header);
    const entry: Entry = { cid, id: cid.toString(), header, delivery, queued: delivery === "pending" ? this.stamp() : undefined };
    // "Because the removing record is kept, a host that is handed one of those bodies again does not keep it."
    if (body !== undefined && header.body !== null && bodyMatches(header, encode(body)) && !this.removed(header, entry.id)) {
      this.m.bodies.set(header.body.toString(), body);
      await this.db.putBody(header.body.toString(), encode(body));
    }
    this.index(entry);
    await this.persist(entry);
    // A removal: the bodies of the records at its path that it follows are not kept (specs/record.md "Updating and Removing").
    if (header.body === null) {
      const followed = followedBy(header, this.lookup);
      for (const e of this.m.paths.get(pathOf(header)) ?? []) if (followed.has(e.id)) await this.dropBodyIfUnused(e.header.body, e.id);
    }
    this.changed(header);
    return entry;
  }

  private async commit(header: Header, body: ValueMap | undefined, confirmed: boolean): Promise<void> {
    await this.opened;
    const entry = await this.keep(header, body, "pending");
    this.home.emit("store/written", header);
    const sync = this.syncFor(header.to, true);
    if (!sync) return;
    // "ok", "pending" (the host could not be reached; it gets the record later), or the host's word for refusing it.
    const word = await sync.send(entry.id, confirmed || header.type === ROLE_TYPE);
    if (word === "ok" || word === "pending") return;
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

  private persist(e: Entry): Promise<void> {
    return this.db.putRecord({
      cid: e.id,
      header: encode(e.header),
      ...(e.delivery === undefined ? {} : { delivery: e.delivery }),
      ...(e.queued === undefined ? {} : { queued: e.queued }),
    });
  }

  /** Discards a body that no held record keeping its body names any more; `except` is a record that no longer counts. */
  private async dropBodyIfUnused(body: Cid | null, except?: string): Promise<void> {
    if (body === null) return;
    const id = body.toString();
    for (const e of this.m.held.values()) if (e.id !== except && e.header.body?.toString() === id) return;
    this.m.bodies.delete(id);
    await this.db.deleteBody(id);
  }

  /** A number that grows with each record queued, across the visits of one device. */
  private stamp(): number {
    this.m.serial += 1;
    return Date.now() * 1000 + (this.m.serial % 1000);
  }

  private changed(header: Header): void {
    this.home.emit("store/changed", header);
    for (const watcher of [...this.m.watchers]) {
      if (!matches(watcher.query, header)) continue;
      try {
        watcher.changed();
      } catch (err) {
        this.home.logger("store").warn(err);
      }
    }
  }
}
