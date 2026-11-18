// The device's agreement with its city's host, `ctx.sync` (ARCHITECTURE.md
// "内核": device-sync; specs/sync.md). The record store answers from what the
// device holds (records.ts); this service keeps that in line with the host,
// in both directions, whenever the host can be reached, and waits when it
// cannot.
//
// From the host. A set is named as a query names it (`by`, `to`, `type`). The
// first time a set is wanted it is read with queries, every record of it,
// replaced and removed ones included ("A device that holds nothing of a set
// should fetch it with queries instead of comparing"). After that it is
// compared (zu-diff), and only what is missing is fetched, by CID. The host's
// stream of events (zu-live) says when to compare; events are hints, so the
// sets are also compared when a stream opens and again after it was
// interrupted, as specs/sync.md asks.
//
// To the host. A record written here waits in the store as "pending" and is
// delivered in the order it was written. Delivering is safe to repeat: "a
// record the host already holds succeeds and changes nothing"
// (specs/record.md). What the host answers settles it: `ok` takes it out of
// the queue; `busy`, or no answer, leaves it there; any other word marks it
// refused, for the person to see.

import { field, fields } from "@pol/boot/config";
import {
  asHeader,
  Cid,
  DiffRequestError,
  decode,
  diffWithHost,
  encode,
  type Header,
  type LiveEvent,
  liveEvents,
  liveUrl,
  ResolveError,
  recordCid,
  recordCidOfId,
  type Value,
  type ValueMap,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { LinkError, type LinkState, wordOfStatus } from "./link.ts";
import type { Entry, RecordQuery } from "./records.ts";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    sync: SyncService;
  }
  interface Events {
    /** A run event: what `ctx.sync.status()` says has changed. */
    "sync/status"(): void;
    /** A record event: the host would not keep a record written on this device. */
    "sync/refused"(header: Header, word: string): void;
  }
}

export interface SyncConfig {
  /** How long a query waits for a set that is read for the first time, in milliseconds; after that it answers from what is here. */
  readonly firstReadMs: number;
  /** How long a write waits for the host's word before it goes on with the record still pending. */
  readonly settleMs: number;
  /** How old a set may be before it is compared again, while no stream watches it. */
  readonly staleMs: number;
  /** How often the service looks at what is waiting. */
  readonly tickMs: number;
  /** How many records one query asks for while a set is read for the first time. */
  readonly page: number;
  /** Above this many missing records, the set is read with queries again instead of one by one. */
  readonly fetchLimit: number;
  /** Listen to the host's stream of new records. */
  readonly live: boolean;
}

/** A set of records, named as a query names it (specs/sync.md "The Set"). */
export interface SyncSet {
  readonly by?: string;
  readonly to?: string;
  readonly type?: string;
}

export interface RefusedRecord {
  readonly cid: string;
  readonly type: string;
  readonly key: string;
  readonly at: number;
  /** The host's word for why. */
  readonly word: string;
}

/** What a person needs to know of the sync, in one object (the shell draws it). */
export interface SyncStatus {
  readonly link: LinkState;
  /** A stream from the host is open, so new records arrive by themselves. */
  readonly live: boolean;
  /** A set is being read or compared now. */
  readonly syncing: boolean;
  /** When this device and the host last agreed on every set; undefined before the first time. */
  readonly syncedAt: number | undefined;
  /** Records written here that the host has not kept yet. */
  readonly pending: number;
  readonly refused: readonly RefusedRecord[];
}

interface Run {
  readonly id: string;
  readonly set: SyncSet;
  syncedAt: number | undefined;
  running: Promise<void> | undefined;
  /** Something arrived while it ran: run once more. */
  again: boolean;
}

interface Stream {
  readonly ctrl: AbortController;
  open: boolean;
}

const MAX_PAGES = 1000;

const idOf = (set: SyncSet): string => `${set.by ?? ""}|${set.to ?? ""}|${set.type ?? ""}`;

function typeCovers(wide: string | undefined, narrow: string | undefined): boolean {
  if (wide === undefined) return true;
  if (narrow === undefined) return false;
  return wide === narrow || (wide.endsWith("/*") && narrow.startsWith(wide.slice(0, -1)));
}

/** Whether every record of `narrow` is a record of `wide`. */
export function covers(wide: SyncSet, narrow: SyncSet): boolean {
  if (wide.by !== undefined && wide.by !== narrow.by) return false;
  if (wide.to !== undefined && wide.to !== narrow.to) return false;
  return typeCovers(wide.type, narrow.type);
}

/** The set a query reads from. A query that gives neither `by` nor `type` is one a host may refuse; it is answered from here only. */
export function setOf(q: RecordQuery): SyncSet | undefined {
  if (q.by === undefined && q.type === undefined) return undefined;
  return {
    ...(q.by === undefined ? {} : { by: q.by }),
    ...(q.to === undefined ? {} : { to: q.to }),
    ...(q.type === undefined ? {} : { type: q.type }),
  };
}

function paramsOf(set: SyncSet): URLSearchParams {
  const params = new URLSearchParams();
  for (const name of ["by", "to", "type"] as const) {
    const value = set[name];
    if (value !== undefined) params.set(name, value);
  }
  return params;
}

function isMap(v: unknown): v is ValueMap {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !(v instanceof Cid);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class SyncService extends Service {
  static readonly about = { title: "同步", summary: "把本机的记录和本城的主机对齐；连不上时先存着，连上了再送", version: VERSION };

  static readonly inject = ["link", "store"];

  static readonly Config = fields<SyncConfig>({
    firstReadMs: field.integer(0, 600_000, 8_000),
    settleMs: field.integer(0, 600_000, 1_500),
    staleMs: field.integer(0, 86_400_000, 30_000),
    tickMs: field.integer(10, 600_000, 5_000),
    page: field.integer(1, 10_000, 100),
    fetchLimit: field.integer(0, 100_000, 64),
    live: field.boolean(true),
  });

  private readonly config: SyncConfig;
  /** The context this service was made in: its events and its work belong to it, not to a caller. */
  private readonly home: Context;
  // One object for what changes, so that a call made for another plugin (on
  // an object derived from this one) reads and writes the same state.
  private readonly s = {
    runs: new Map<string, Run>(),
    streams: new Map<string, Stream>(),
    /** Writes waiting for the host's first word on their record. */
    waiting: new Map<string, (word: string) => void>(),
    draining: false,
    stopped: false,
    /** No stream is opened before this time: streams that keep ending are opened further and further apart. */
    liveAfter: 0,
    liveFailures: 0,
  };

  constructor(ctx: Context, config: SyncConfig) {
    super(ctx, "sync");
    this.home = ctx;
    this.config = config;
    ctx.on("link/state", (state) => {
      if (state === "up") this.kick();
      else if (state === "down") this.release("pending");
      this.home.emit("sync/status");
    });
    ctx.effect(() => {
      const timer = setInterval(() => this.kick(), config.tickMs);
      const target = globalThis as { addEventListener?: typeof addEventListener; removeEventListener?: typeof removeEventListener };
      const seen = (): void => {
        if ((globalThis as { document?: { visibilityState?: string } }).document?.visibilityState !== "hidden") this.kick();
      };
      target.addEventListener?.("visibilitychange", seen);
      void ctx.store.ready().then(() => {
        for (const set of ctx.store.sets()) {
          const { id, syncedAt, ...rest } = set;
          this.s.runs.set(id, { id, set: rest, syncedAt, running: undefined, again: false });
        }
        this.kick();
      });
      return () => {
        this.s.stopped = true;
        clearInterval(timer);
        target.removeEventListener?.("visibilitychange", seen);
        for (const stream of this.s.streams.values()) stream.ctrl.abort();
        this.release("pending");
      };
    }, "sync");
  }

  // ------------------------------------------------------- for the store

  /**
   * Makes sure the set a query reads from is known here. A set that was read
   * before is answered at once. A new one is read from the host now, for as
   * long as `firstReadMs`; if the host cannot be reached, the query goes on
   * with what the device holds, and the set is read when the host is back.
   */
  async want(q: RecordQuery): Promise<void> {
    const set = setOf(q);
    if (!set || this.s.stopped) return;
    const known = [...this.s.runs.values()].find((run) => run.syncedAt !== undefined && covers(run.set, set));
    if (known) {
      if (this.stale(known)) void this.run(known);
      return;
    }
    const run = this.s.runs.get(idOf(set)) ?? this.add(set);
    const limit = this.home.link.state === "up" ? this.config.firstReadMs : Math.min(this.config.firstReadMs, 1_500);
    await Promise.race([this.run(run), sleep(limit)]);
  }

  /**
   * Gives a record written here to the host. Answers "ok" when the host kept
   * it, the host's word when it refused, and "pending" when the host has not
   * answered yet: the record stays in the queue and is delivered later. With
   * `must`, a host that cannot be reached is "offline" instead, for a record
   * that only counts with the host's word.
   */
  async send(id: string, must: boolean): Promise<string> {
    if (this.s.stopped) return must ? "offline" : "pending";
    this.home.emit("sync/status");
    if (this.home.link.state === "down") return must ? "offline" : "pending";
    const word = new Promise<string>((resolve) => this.s.waiting.set(id, resolve));
    this.drain();
    // A record that must have the host's word waits for it; any other goes on after a moment, still pending.
    const said = must ? await word : await Promise.race([word, sleep(this.config.settleMs).then(() => "pending")]);
    this.s.waiting.delete(id);
    return said === "pending" && must ? "offline" : said;
  }

  // -------------------------------------------------- for the kernel's UI

  status(): SyncStatus {
    const runs = [...this.s.runs.values()];
    const store = this.home.store;
    return {
      link: this.home.link.state,
      live: [...this.s.streams.values()].some((stream) => stream.open),
      syncing: runs.some((run) => run.running !== undefined),
      syncedAt:
        runs.length > 0 && runs.every((run) => run.syncedAt !== undefined)
          ? Math.min(...runs.map((run) => run.syncedAt as number))
          : undefined,
      pending: store.pending().length,
      refused: store.refused().map(({ entry, word }) => ({
        cid: entry.id,
        type: entry.header.type,
        key: entry.header.key,
        at: Number(entry.header.at),
        word,
      })),
    };
  }

  /** Compares now: the sets that cover `q`, or every set. Resolves when they have been compared, or could not be. */
  async now(q?: RecordQuery): Promise<void> {
    const set = q && setOf(q);
    const runs = [...this.s.runs.values()].filter((run) => !set || covers(run.set, set) || covers(set, run.set));
    this.drain();
    await Promise.all(runs.map((run) => this.run(run)));
  }

  /** Puts a refused record back in the queue: the person tries again (after making room, say). */
  async retry(cid: string): Promise<void> {
    await this.home.store.queue(cid);
    this.home.emit("sync/status");
    this.drain();
  }

  /** Lets a refused record go: it is forgotten on this device. */
  async forget(cid: string): Promise<void> {
    await this.home.store.discard(cid);
    this.home.emit("sync/status");
  }

  // -------------------------------------------------------------- inside

  private add(set: SyncSet): Run {
    const run: Run = { id: idOf(set), set, syncedAt: undefined, running: undefined, again: false };
    this.s.runs.set(run.id, run);
    // A stream for the new set is opened at once, so that nothing written to it from now on is missed.
    if (this.home.link.state !== "down") this.watch();
    return run;
  }

  /**
   * Everything that can go on now goes on: the queue, the streams, and the
   * sets that are due. Only while the link is up: when it is not, the link's
   * one probe asks, and this runs again when the link is back.
   */
  private kick(): void {
    if (this.s.stopped || this.home.link.state !== "up") return;
    this.drain();
    this.watch();
    for (const run of this.s.runs.values()) if (run.syncedAt === undefined || this.stale(run)) void this.run(run);
  }

  private stale(run: Run): boolean {
    if (run.syncedAt === undefined) return true;
    return !this.watched(run.set) && Date.now() - run.syncedAt > this.config.staleMs;
  }

  /** One at a time for each set; a call while it runs gets the same run. */
  private run(run: Run): Promise<void> {
    if (run.running) return run.running;
    const work = this.agree(run)
      .catch((err: unknown) => this.report(run, err))
      .finally(() => {
        run.running = undefined;
        this.home.emit("sync/status");
        if (run.again && !this.s.stopped) {
          run.again = false;
          void this.run(run);
        }
      });
    run.running = work;
    this.home.emit("sync/status");
    return work;
  }

  private async agree(run: Run): Promise<void> {
    await this.home.store.ready();
    if (run.syncedAt === undefined) await this.read(run.set);
    else await this.compare(run.set);
    run.syncedAt = Date.now();
    await this.home.store.markSynced({ id: run.id, ...run.set, syncedAt: run.syncedAt });
  }

  private report(run: Run, err: unknown): void {
    // The host cannot be reached, or cannot say now: the set is tried again when the link is up.
    if (err instanceof LinkError && err.step === "wait") return;
    const detail = err instanceof LinkError ? err.detail : err instanceof Error ? err.message : String(err);
    this.home.logger("sync").warn("the set %s was not brought in line: %s", run.id, detail);
  }

  /** Reads a whole set with queries (specs/query.md), every record of it. */
  private async read(set: SyncSet): Promise<void> {
    let from: string | undefined;
    let whole = true;
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = paramsOf(set);
      params.set("all", "");
      params.set("n", String(this.config.page));
      if (from !== undefined) params.set("from", from);
      const res = await this.home.link.request(`/.well-known/zu-recs?${params}`, {}, { always: true });
      const answer = decode(new Uint8Array(await res.arrayBuffer()));
      if (!isMap(answer) || !Array.isArray(answer.recs))
        throw new LinkError("broken", res.status, "the answer to a query is not a map with `recs`");
      const blocks = isMap(answer.blocks) ? answer.blocks : {};
      for (const rec of answer.recs) whole = (await this.take(rec, blocks)) && whole;
      if (typeof answer.next !== "string") break;
      from = answer.next;
    }
    // A record whose signer's keys could not be read is not here yet: the set is read again later.
    if (!whole) throw new LinkError("busy", 0, "some records could not be checked now");
  }

  /** Compares a set with the host's (specs/sync.md), fetches what is missing here, and queues what is missing there. */
  private async compare(set: SyncSet): Promise<void> {
    const store = this.home.store;
    const link = this.home.link;
    let diff: Awaited<ReturnType<typeof diffWithHost>>;
    try {
      diff = await diffWithHost(`${link.origin}/.well-known/zu-diff`, set, store.items(set), { fetch: link.fetch });
    } catch (err) {
      if (err instanceof DiffRequestError) throw new LinkError(wordOfStatus(err.status, true), err.status, err.message);
      throw err;
    }
    // What the host lacks of what this device took for delivered: it goes to the host again.
    let queued = false;
    for (const id of diff.have) {
      const cid = recordCidOfId(id).toString();
      if (store.entry(cid)?.delivery === undefined) {
        await store.queue(cid);
        queued = true;
      }
    }
    if (queued) this.drain();
    if (diff.need.length === 0) return;
    if (diff.need.length > this.config.fetchLimit) return this.read(set);
    let whole = true;
    for (const id of diff.need) {
      const got = await this.fetch(recordCidOfId(id));
      // A host that does not give records by CID: the set is read with queries instead.
      if (got === "none") return this.read(set);
      whole = got && whole;
    }
    if (!whole) throw new LinkError("busy", 0, "some records could not be checked now");
  }

  /** Fetches one record by its CID (specs/retrieval.md), and its body when the host still holds it. */
  private async fetch(cid: Cid): Promise<boolean | "none"> {
    const link = this.home.link;
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await (await link.request(`/.well-known/rasl/${cid}`, {}, { retry: false })).arrayBuffer());
    } catch (err) {
      if (err instanceof LinkError && err.word === "none") return "none";
      throw err;
    }
    // "Software must compute the CID of the content it received."
    if (!cid.matches(bytes)) return true;
    let value: Value;
    try {
      value = decode(bytes);
    } catch {
      return true;
    }
    const header = asHeader(value);
    if (typeof header === "string") return true;
    const blocks: ValueMap = {};
    if (header.body !== null) {
      const body = await link.request(`/.well-known/rasl/${header.body}`, {}, { retry: false }).then(
        async (res) => new Uint8Array(await res.arrayBuffer()),
        (err: unknown) => {
          // A body the host discarded after a removal: the header is kept without it.
          if (err instanceof LinkError && err.word === "none") return undefined;
          throw err;
        },
      );
      if (body && header.body.matches(body)) {
        try {
          blocks[header.body.toString()] = decode(body);
        } catch {
          // not DRISL: the header is kept without it
        }
      }
    }
    return this.take(header, blocks);
  }

  /** Checks one record from the host and keeps it. False when it could not be checked now and has to be asked for again. */
  private async take(value: Value, blocks: ValueMap): Promise<boolean> {
    const header = asHeader(value);
    if (typeof header === "string") return true;
    const block = header.body === null ? undefined : blocks[header.body.toString()];
    try {
      await this.home.store.accept(header, isMap(block) ? block : undefined);
      return true;
    } catch (err) {
      if (err instanceof ResolveError && err.failure === "unavailable") return false;
      throw err;
    }
  }

  // ------------------------------------------------------------- streams

  /** Whether an open stream tells of new records in this set. */
  private watched(set: SyncSet): boolean {
    return this.s.streams.get(idOf(this.streamOf(set)))?.open === true;
  }

  /** One stream watches many sets: all the records meant for a city, or all of one person, or all of one type. */
  private streamOf(set: SyncSet): SyncSet {
    if (set.to !== undefined) return { to: set.to };
    if (set.by !== undefined) return { by: set.by };
    return { type: set.type as string };
  }

  private watch(): void {
    if (!this.config.live || Date.now() < this.s.liveAfter) return;
    for (const run of this.s.runs.values()) {
      const filter = this.streamOf(run.set);
      const id = idOf(filter);
      if (!this.s.streams.has(id)) this.listen(id, filter);
    }
  }

  private listen(id: string, filter: SyncSet): void {
    const link = this.home.link;
    const stream: Stream = { ctrl: new AbortController(), open: false };
    this.s.streams.set(id, stream);
    const started = Date.now();
    // The stream is open once its answer starts: "Software compares the sets it has a use for when it opens the stream."
    const opening: typeof fetch = async (input, init) => {
      const res = await link.fetch(input, init);
      if (res.ok) {
        stream.open = true;
        this.home.emit("sync/status");
        for (const run of this.s.runs.values()) if (covers(filter, run.set)) this.rerun(run);
      }
      return res;
    };
    void (async () => {
      try {
        for await (const event of liveEvents(liveUrl(link.origin, filter), stream.ctrl.signal, opening)) this.heard(event);
      } catch {
        // The stream could not be opened or broke off: it is opened again below, after the link has looked.
      }
      const was = stream.open;
      stream.open = false;
      this.s.streams.delete(id);
      if (this.s.stopped || stream.ctrl.signal.aborted) return;
      // A stream that lasted is opened again at once; one that keeps ending is opened further and further apart.
      this.s.liveFailures = was && Date.now() - started > 30_000 ? 0 : this.s.liveFailures + 1;
      this.s.liveAfter = Date.now() + Math.min(30_000, 500 * 2 ** Math.min(this.s.liveFailures, 6));
      // An open stream that ended says the host may be gone; one that never opened was counted by the link already.
      if (was) link.lost();
      this.home.emit("sync/status");
    })();
  }

  /** "Software that does not hold that record compares the sets the record belongs to." */
  private heard(event: LiveEvent): void {
    if (this.home.store.has(event.cid)) return;
    const record: SyncSet = { by: event.by, type: event.type, ...(event.to === undefined ? {} : { to: event.to }) };
    for (const run of this.s.runs.values()) if (run.syncedAt !== undefined && covers(run.set, record)) this.rerun(run);
  }

  /** Runs a set once more: after the run that is going on now, which may have started before what is new. */
  private rerun(run: Run): void {
    if (run.running) run.again = true;
    else void this.run(run);
  }

  // --------------------------------------------------------------- queue

  /** Delivers what is waiting, in order, one loop at a time. */
  private drain(): void {
    if (this.s.draining || this.s.stopped) return;
    this.s.draining = true;
    void this.deliverAll()
      .catch((err: unknown) => this.home.logger("sync").warn(err))
      .finally(() => {
        this.s.draining = false;
        this.home.emit("sync/status");
      });
  }

  private async deliverAll(): Promise<void> {
    const store = this.home.store;
    await store.ready();
    for (;;) {
      const next = store.pending()[0];
      if (!next || this.s.stopped) return;
      const word = await this.deliver(next);
      if (word === "pending") {
        // The host cannot take it now: everything behind it waits too.
        this.release("pending");
        return;
      }
      await store.settle(next.id, word);
      // A write that still waits for this word forgets a refused record itself and says so; one that
      // had gone on, or was written while the host could not be reached, leaves it for the person.
      const waiting = this.s.waiting.get(next.id);
      waiting?.(word);
      if (word === "ok") this.delivered(next.header);
      else if (!waiting) this.home.emit("sync/refused", next.header, word);
      this.home.emit("sync/status");
    }
  }

  private async deliver(e: Entry): Promise<string> {
    const body = await this.home.store.bodyOf(e);
    const blocks: ValueMap = body && e.header.body ? { [e.header.body.toString()]: body } : {};
    try {
      const res = await this.home.link.request(
        "/.well-known/zu-recs",
        { method: "POST", headers: { "content-type": "application/cbor" }, body: encode({ recs: [e.header], blocks }).slice() },
        // Not tried again here: what is not delivered stays in the queue, and the queue goes on when the link is up.
        { retry: false, always: true },
      );
      const answer = decode(new Uint8Array(await res.arrayBuffer()));
      const word = isMap(answer) && isMap(answer.stat) ? answer.stat[recordCid(e.header).toString()] : undefined;
      if (typeof word !== "string") return "bad";
      // `want`: the host holds the header and wants a body this device does not have to give. The header is delivered.
      if (word === "want") return "ok";
      // `busy`: "software may deliver it again later".
      return word === "busy" ? "pending" : word;
    } catch (err) {
      if (!(err instanceof LinkError)) throw err;
      return err.step === "wait" ? "pending" : err.word;
    }
  }

  /** The host kept a record of this device and may have answered it with records of its own (a city admits a join). */
  private delivered(header: Header): void {
    const record: SyncSet = { by: header.by, type: header.type, ...(header.to === undefined ? {} : { to: header.to }) };
    for (const run of this.s.runs.values()) {
      if (run.syncedAt !== undefined && covers(run.set, record) && !this.watched(run.set)) this.rerun(run);
    }
  }

  /** Answers every write that still waits for the host's word. */
  private release(word: string): void {
    for (const answer of this.s.waiting.values()) answer(word);
  }
}
