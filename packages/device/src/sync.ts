// The device's agreement with its city's host, `ctx.sync` (ARCHITECTURE.md
// "Kernel and default plugins": device-sync; specs/sync.md). The record store answers from what the
// device holds (records.ts); this service keeps that in line with the host,
// in both directions, whenever the host can be reached, and waits when it
// cannot.
//
// From the host. A set is named as a query names it (`by`, `to`, `type`). The
// first time a set is wanted it is read with queries, every record of it,
// replaced and removed ones included ("A device that holds nothing of a set
// should fetch it with queries instead of comparing"). After that it is
// compared (zu-diff), and only what is missing is fetched: by CID, or, when
// many records of a stretch of time are missing (a device that was away), with
// queries from where that stretch begins, the bodies coming along. The host's
// stream of events (zu-live) names each new record: "Software that does not
// hold that record compares the sets the record belongs to, or fetches the
// record by its CID". This device asks the host to carry the record in the
// event (@pol/zu live.ts) and keeps it from there, with no request; from a host
// that does not, it fetches it by its CID, one lookup on the host, where a
// comparison has the host go through the whole set once for every device that
// watches it. It compares only when that fails, or when more records come at
// once than are worth fetching one by one. Events are hints, so the sets are
// also compared when a stream opens and again after it was interrupted, as
// specs/sync.md asks: each after a wait of its own, and not one that a
// comparison begun since the stream opened has brought in line. A stream that
// ended is opened again after a wait chosen at random, longer each time it
// fails, so that the devices of a host that restarted come back spread out.
//
// Records that come together are kept together: a page of an answer, or the
// records one round of a comparison fetches by CID, go to the store as one
// batch (records.ts), which keeps them in one write and tells the device of
// them once. So a set of thousands of records is read in as many steps as it
// has pages, and a page that draws from the store draws once for each.
//
// A first reading goes newest first, as answers are ordered: once its first
// page is kept, the query that asked for the set answers, and the rest is
// read behind it, page by page. Where it stands is kept with the set after
// each page, so a reading cut off, or a page opened again, goes on from
// there and compares the set once it reaches the end, for what reached the
// host meanwhile.
//
// A city's public data is no different (zumind 0158, which dropped the
// city's log and the copy of it this device kept): a set written to the city
// in a type or a class, of no one writer (`to` the city, `type` "ev/*"), is
// read with queries the first time and compared after that, and a record the
// stream tells of is fetched by its CID, as above; the host answers such a
// set from its city-wide catalog. The city is a user like anyone: its own
// records are the set `by` the city.
//
// To the host. A record written here waits in the store as "pending" and is
// delivered in the order it was written. Delivering is safe to repeat: "a
// record the host already holds succeeds and changes nothing"
// (specs/record.md). What the host answers settles it: `ok` takes it out of
// the queue; `busy`, or no answer, leaves it there; any other word marks it
// refused, for the person to see.
//
// What waits goes to the host together: one request carries the records at
// the front of the queue, in their order, up to `deliverLimit` of them and
// `deliverBytes` of headers and bodies ("the headers of the records
// delivered", a list; the host answers a word for each and takes them in the
// order given). The words of one request are kept in one write and told of
// once, as a page from the host is. So a queue of thousands (a host that lost
// records this device took for delivered) goes out in as many steps as it has
// such batches, and a page that draws from the store draws once for each. A
// record written alone is a batch of one, answered as it was before.

import { field, fields } from "@pol/boot/config";
import {
  asHeader,
  Cid,
  compareRecent,
  type Diff,
  DiffRequestError,
  DRISL,
  decode,
  diffWithHost,
  encode,
  type Header,
  type LiveEvent,
  liveEvents,
  liveUrl,
  NegentropyStorage,
  type NegentropyView,
  recordCid,
  recordCidOfId,
  type Value,
  type ValueMap,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { LinkError, wordOfStatus } from "./link.ts";
import type { Arrival, Entry, RecordQuery } from "./records.ts";
import {
  covers,
  idOf,
  isMap,
  mayHoldRecord,
  paramsOf,
  type RecordHint,
  type RefusedRecord,
  type Run,
  type Stream,
  type SyncConfig,
  type SyncSet,
  type SyncStatus,
  setOf,
  setsOverlap,
  sleep,
} from "./sync-set.ts";
import { VERSION } from "./version.ts";

export { covers, mayHoldRecord, type RefusedRecord, type SyncConfig, type SyncSet, type SyncStatus, setOf, setsOverlap };

declare module "cordis" {
  interface Context {
    sync: SyncService;
  }
  interface Events {
    /** A run event: what `ctx.sync.status()` says has changed. */
    "sync/status"(): void;
    /** A record event: the host would not keep a record written on this device. */
    "sync/refused"(header: Header, word: string): void;
    /**
     * A capability event: a plugin that knows the host would keep nothing this person signs now answers with a word
     * for why (registration.ts: "unregistered", their identity is not in the directory, or "registering", it is being
     * put back). The queue then waits, as it does with no way to the host, and nothing in it is refused meanwhile.
     * Undefined lets the queue go.
     */
    "sync/held"(): string | undefined;
    /** A run event: whoever held the queue has let it go, or holds it now: what waits goes on, and the status is told again. */
    "sync/go"(): void;
  }
}

export class SyncService extends Service {
  static readonly about = { title: "同步", summary: "把本机的记录和本城的主机对齐；连不上时先存着，连上了再送", version: VERSION };

  static readonly inject = ["link", "store"];

  static readonly Config = fields<SyncConfig>({
    firstReadMs: field.integer(0, 600_000, 8_000),
    settleMs: field.integer(0, 600_000, 1_500),
    staleMs: field.integer(0, 86_400_000, 30_000),
    tickMs: field.integer(10, 600_000, 5_000),
    page: field.integer(1, 10_000, 100),
    maxPages: field.integer(1, 1_000_000, 1_000),
    fetchLimit: field.integer(0, 100_000, 64),
    deliverLimit: field.integer(1, 10_000, 100),
    deliverBytes: field.integer(1, 1_073_741_824, 512 * 1024),
    live: field.boolean(true),
    liveJitterMs: field.integer(0, 60_000, 250),
    liveQuietMs: field.integer(100, 3_600_000, 45_000),
    liveCarry: field.boolean(true),
    liveRetryMs: field.integer(1, 600_000, 500),
    liveRetryMaxMs: field.integer(1, 3_600_000, 30_000),
    liveSpreadMs: field.integer(0, 600_000, 3_000),
    liveResumeMs: field.integer(0, 600_000, 2_000),
    keepSorted: field.integer(0, 100_000_000, 200_000),
    city: field.string(""),
  });

  private readonly config: SyncConfig;
  /** The context this service was made in: its events and its work belong to it, not to a caller. */
  private readonly home: Context;
  // One object for what changes, so that a call made for another plugin (on
  // an object derived from this one) reads and writes the same state.
  private readonly s = {
    runs: new Map<string, Run>(),
    streams: new Map<string, Stream>(),
    /** Filters the host declined to watch: their sets are compared on a timer instead. */
    unwatched: new Set<string>(),
    /** Writes waiting for the host's first word on their record. */
    waiting: new Map<string, (word: string) => void>(),
    /** Records the stream told of that are not followed yet, by CID, each with the record hint it names. */
    hints: new Map<string, RecordHint>(),
    following: false,
    /** Records the stream carried that are not kept yet, by CID. */
    carried: new Map<string, Carried>(),
    keeping: false,
    /** Records being fetched by CID now, so that a hint and a comparison that want the same one ask for it once. */
    fetching: new Map<string, Promise<boolean | "none">>(),
    draining: false,
    /** How many records the next request to the host may carry: `deliverLimit`, or fewer after one that failed as a whole. */
    lot: 1,
    stopped: false,
    /** No stream is opened before this time: streams that keep ending are opened further and further apart. */
    liveAfter: 0,
    liveFailures: 0,
    /** For each stream that was open and ended, by its filter, when it ended; gone once it is open again. */
    lost: new Map<string, number>(),
    /** The waits after which the sets of a stream that opened are compared. */
    due: new Set<ReturnType<typeof setTimeout>>(),
    /** The items of sets as they were compared last, sorted, by the set; dropped when something in the set changes. */
    sorted: new Map<string, NegentropyView>(),
    sortedItems: 0,
    /** How often something changed in each set, so that items read while it changed are not kept. */
    touched: new Map<string, number>(),
  };

  constructor(ctx: Context, config: SyncConfig) {
    super(ctx, "sync");
    this.home = ctx;
    this.config = config;
    this.s.lot = config.deliverLimit;
    ctx.on("link/state", (state, _was, origin) => {
      // A page that keeps several cities has a link for each (zumind 0157); only this one's own counts here.
      if (origin !== undefined && origin !== this.home.link.origin) return;
      if (state === "up") this.kick();
      else if (state === "down") this.release("pending");
      this.home.emit("sync/status");
    });
    ctx.on("sync/go", () => {
      this.kick();
      this.home.emit("sync/status");
    });
    ctx.on("store/batch", (headers) => this.changed(headers));
    ctx.effect(() => {
      const timer = setInterval(() => this.kick(), config.tickMs);
      const target = globalThis as { addEventListener?: typeof addEventListener; removeEventListener?: typeof removeEventListener };
      let resumed: ReturnType<typeof setTimeout> | undefined;
      const seen = (): void => {
        if ((globalThis as { document?: { visibilityState?: string } }).document?.visibilityState === "hidden") return;
        this.resume();
        // The streams that were given time to show they are alive are looked at again once it is up.
        clearTimeout(resumed);
        resumed = setTimeout(() => this.kick(), config.liveResumeMs);
      };
      target.addEventListener?.("visibilitychange", seen);
      void ctx.store.ready().then(() => {
        for (const set of ctx.store.sets()) {
          const { id, syncedAt, from, by, to, type, since, until } = set;
          // A row that names neither a writer nor a type is no set this service reads, since a query names one:
          // the row in which device 0.3.15 to 0.3.23 noted how far it had read its city's log is such a row
          // (zumind 0158 dropped that log). It is left where it is and not read.
          if (by === undefined && type === undefined) continue;
          // Another city's set is kept in line by that city's own service (zumind 0157).
          if (!this.carries(to, false)) continue;
          this.s.runs.set(id, {
            id,
            set: {
              ...(by === undefined ? {} : { by }),
              ...(to === undefined ? {} : { to }),
              ...(type === undefined ? {} : { type }),
              ...(since === undefined ? {} : { since }),
              ...(until === undefined ? {} : { until }),
            },
            // A first reading not finished: the set is not read yet, and its reading goes on from `from`.
            syncedAt: from === undefined ? syncedAt : undefined,
            running: undefined,
            again: false,
            begunAt: undefined,
            agreedFrom: undefined,
            declined: false,
            cut: false,
            from,
            paged: [],
          });
        }
        this.kick();
      });
      return () => {
        this.s.stopped = true;
        clearInterval(timer);
        clearTimeout(resumed);
        for (const wait of this.s.due) clearTimeout(wait);
        this.s.due.clear();
        target.removeEventListener?.("visibilitychange", seen);
        for (const stream of this.s.streams.values()) stream.ctrl.abort();
        this.release("pending");
      };
    }, "sync");
    // The page's places (zumind 0157) send this city's records here; this service is gone with its row.
    ctx.effect(() => ctx.get("places")?.attach(this.city(), "sync", this) ?? (() => undefined), "sync places");
  }

  /** Kernel only: the link through which this sync reaches its city's host. */
  get link(): Context["link"] {
    return this.home.link;
  }

  /** The DID of the city this service keeps in line: its config's, else the shown city's (ctx.places, ctx.city); empty when none. */
  private city(): string {
    return this.config.city || this.home.get("places")?.shown || (this.home.get("city")?.now().did ?? "");
  }

  /**
   * Whether this service carries a record or a set written to `to` (none: a person's own): on a page of one city,
   * everything; on one that keeps several, what the page's places give to this service's city.
   */
  private carries(to: string | undefined, write: boolean): boolean {
    const places = this.home.get("places");
    if (places && places.shown !== "") return places.carrier(to, write) === this.city();
    // No places yet (in a browser it may come up after this row) or a page that shows no city. A service told its
    // city carries that city's records and, to read, the sets of no city; a person's own records wait for the places
    // to say where they go. One told nothing carries everything, as on a page of one city.
    if (this.config.city === "") return true;
    return to === undefined ? !write : to === this.config.city;
  }

  // ------------------------------------------------------- for the store

  /**
   * Makes sure the set a query reads from is known here. A set that was read
   * before is answered at once. A new one is read from the host now, until its
   * first page is here (the newest records) or for as long as `firstReadMs`;
   * the rest is read behind the answer. If the host cannot be reached, the
   * query goes on with what the device holds, and the set is read when the
   * host is back. A set whose first reading has kept a page already is
   * answered at once, and its reading goes on.
   */
  async want(q: RecordQuery): Promise<void> {
    const set = setOf(q);
    if (!set || this.s.stopped) return;
    const known = [...this.s.runs.values()].find((run) => run.syncedAt !== undefined && covers(run.set, set));
    if (known) {
      if (this.stale(known)) void this.run(known);
      return;
    }
    const covering = [...this.s.runs.values()].find(
      (r) => !r.declined && r.id !== idOf(set) && r.running !== undefined && covers(r.set, set),
    );
    if (covering) {
      if (covering.from !== undefined) return;
      const limit = this.home.link.state === "up" ? this.config.firstReadMs : Math.min(this.config.firstReadMs, 1_500);
      const paged = new Promise<void>((resolve) => covering.paged.push(resolve));
      await Promise.race([covering.running, paged, sleep(limit)]);
      return;
    }
    const run = this.s.runs.get(idOf(set)) ?? this.add(set);
    if (run.declined) return;
    if (run.from !== undefined) {
      void this.run(run);
      return;
    }
    const limit = this.home.link.state === "up" ? this.config.firstReadMs : Math.min(this.config.firstReadMs, 1_500);
    const paged = new Promise<void>((resolve) => run.paged.push(resolve));
    await Promise.race([this.run(run), paged, sleep(limit)]);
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
    // Held: the record waits in the queue; one that only counts with the host's word is not written, and says why.
    const held = this.held();
    if (held !== undefined) return must ? held : "pending";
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
    const asked = runs.filter((run) => !run.declined);
    const unread = asked.filter((run) => run.syncedAt === undefined);
    return {
      first:
        this.home.link.state !== "down" && unread.some((run) => run.running !== undefined)
          ? { done: asked.length - unread.length, of: asked.length }
          : undefined,
      link: this.home.link.state,
      live: [...this.s.streams.values()].some((stream) => stream.open),
      syncing: runs.some((run) => run.running !== undefined),
      syncedAt:
        runs.length > 0 && runs.every((run) => run.syncedAt !== undefined)
          ? Math.min(...runs.map((run) => run.syncedAt as number))
          : undefined,
      pending: store.pending().filter((e) => this.carries(e.header.to, true)).length,
      held: this.held(),
      refused: store
        .refused()
        .filter(({ entry }) => this.carries(entry.header.to, true))
        .map(({ entry, word }) => ({
          cid: entry.id,
          type: entry.header.type,
          key: entry.header.key,
          at: Number(entry.header.at),
          word,
        })),
      cut: runs.filter((run) => run.cut).map((run) => run.set),
    };
  }

  /** Compares now: the sets that overlap `q`, or every set. Resolves when they have been compared, or could not be. */
  async now(q?: RecordQuery): Promise<void> {
    const set = q && setOf(q);
    const runs = [...this.s.runs.values()].filter((run) => !set || setsOverlap(run.set, set));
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
    const run: Run = {
      id: idOf(set),
      set,
      syncedAt: undefined,
      running: undefined,
      again: false,
      begunAt: undefined,
      agreedFrom: undefined,
      declined: false,
      cut: false,
      from: undefined,
      paged: [],
    };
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
    // A stream the host has not written to for long enough is dead, though nothing closed it: open it again.
    for (const stream of this.s.streams.values()) {
      if (stream.open && Date.now() - stream.heardAt >= this.config.liveQuietMs) {
        stream.quiet = true;
        stream.ctrl.abort();
      }
    }
    this.watch();
    for (const run of this.s.runs.values()) {
      if (!run.declined && (run.syncedAt === undefined || this.stale(run))) void this.run(run);
    }
  }

  /**
   * Whether a set is to be compared on the timer: one no stream watches, not brought in line for `staleMs`. A set whose
   * stream is being opened is compared once it opens; one whose stream was open and ended is given `staleMs` from then
   * for the stream to open again.
   */
  private stale(run: Run): boolean {
    if (run.syncedAt === undefined) return true;
    if (this.watched(run.set)) return false;
    const id = idOf(this.streamOf(run.set));
    if (this.s.streams.has(id)) return false;
    return Date.now() - Math.max(run.syncedAt, this.s.lost.get(id) ?? 0) > this.config.staleMs;
  }

  /** One at a time for each set; a call while it runs gets the same run. */
  private run(run: Run): Promise<void> {
    if (run.running) return run.running;
    run.begunAt = Date.now();
    const work = this.agree(run)
      .catch((err: unknown) => this.report(run, err))
      .finally(() => {
        run.running = undefined;
        // A query that waited for a first page the reading did not bring answers with what is here.
        for (const done of run.paged.splice(0)) done();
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
    const began = run.begunAt ?? Date.now();
    await this.home.store.ready();
    if (run.syncedAt === undefined) {
      const resumed = run.from !== undefined;
      await this.read(run);
      // A reading that went on from where it stopped did not see what reached the host meanwhile, newer than
      // its first page: the set is compared once it is read.
      if (resumed) run.again = true;
    } else await this.compare(run);
    run.from = undefined;
    run.syncedAt = Date.now();
    run.agreedFrom = began;
    await this.keep(run);
  }

  /** Writes down where a set stands: when it was last in line with the host, or how far its first reading has come. */
  private keep(run: Run): Promise<void> {
    return this.home.store.markSynced({
      id: run.id,
      ...run.set,
      syncedAt: run.syncedAt ?? Date.now(),
      ...(run.from === undefined ? {} : { from: run.from }),
    });
  }

  private report(run: Run, err: unknown): void {
    // The host cannot be reached, or cannot say now: the set is tried again when the link is up.
    if (err instanceof LinkError && err.step === "wait") return;
    // "A host that declines to compare a set, or cannot parse a request, answers with status 400", as it may
    // decline a query: the set is answered from what the device holds and the host is not asked again.
    if (err instanceof LinkError && err.step === "no") run.declined = true;
    const detail = err instanceof LinkError ? err.detail : err instanceof Error ? err.message : String(err);
    this.home.logger("sync").warn("the set %s was not brought in line: %s", run.id, detail);
  }

  /**
   * Reads a whole set with queries (specs/query.md), every record of it, up
   * to `maxPages` pages, newest first. A first reading lets the queries that
   * wait for the set answer once its first page is kept, and notes where it
   * stands after each page, so it goes on from there when it is cut off. A
   * set that has more is kept as far as it was read and listed as cut short:
   * it is not read again on its own, which would only read the same pages
   * again.
   */
  private async read(run: Run): Promise<void> {
    const first = run.syncedAt === undefined;
    let from = first ? run.from : undefined;
    let more = false;
    let whole = true;
    for (let page = 0; page < this.config.maxPages; page++) {
      const params = paramsOf(run.set);
      params.set("all", "");
      params.set("n", String(this.config.page));
      if (from !== undefined) params.set("from", from);
      let res: Response;
      try {
        res = await this.home.link.request(`/.well-known/zu-recs?${params}`, {}, { always: true });
      } catch (err) {
        // A cursor kept from before that the host does not take (another host, say): the reading starts again.
        if (page === 0 && from !== undefined && err instanceof LinkError && err.step === "no") {
          run.from = undefined;
          return this.read(run);
        }
        throw err;
      }
      const answer = decode(new Uint8Array(await res.arrayBuffer()));
      if (!isMap(answer) || !Array.isArray(answer.recs))
        throw new LinkError("broken", res.status, "the answer to a query is not a map with `recs`");
      const blocks = isMap(answer.blocks) ? answer.blocks : {};
      whole = (await this.takeAll(answer.recs, blocks)).every((settled) => settled) && whole;
      more = typeof answer.next === "string";
      // Where the first reading stands, while every page so far was taken whole: a record that could not be
      // checked is read again.
      if (first && whole && more) {
        run.from = answer.next as string;
        await this.keep(run);
      }
      for (const done of run.paged.splice(0)) done();
      if (!more) break;
      from = answer.next as string;
    }
    this.cutShort(run, more);
    // A record whose signer's keys could not be read is not here yet: the set is read again later.
    if (!whole) throw new LinkError("busy", 0, "some records could not be checked now");
  }

  /**
   * Compares a set with the host's (specs/sync.md), fetches what is missing
   * here, and queues what is missing there. What is missing is fetched by CID,
   * `fetchLimit` records at a time, at most as many as `maxPages` pages hold. A
   * device that holds nothing of the set reads it with queries instead; one
   * that lacks more than `fetchLimit` reads the latest stretch of them with
   * queries, from where it begins (`stretchOf`), and fetches the rest by CID.
   */
  private async compare(run: Run): Promise<void> {
    const store = this.home.store;
    const link = this.home.link;
    const pendingBefore = new Set(store.pending().map((e) => e.id));
    const items = await this.itemsOf(run, pendingBefore);
    let diff: Diff;
    try {
      diff = await diffWithHost(`${link.origin}/.well-known/zu-diff`, run.set, items, { fetch: link.fetch });
    } catch (err) {
      if (err instanceof DiffRequestError) throw new LinkError(wordOfStatus(err.status, true), err.status, err.message);
      throw err;
    }
    const lacked: Entry[] = [];
    for (const id of diff.have) {
      const cidText = recordCidOfId(id).toString();
      if (pendingBefore.has(cidText)) continue;
      const e = await store.entryOf(cidText);
      if (e && e.delivery === undefined) lacked.push(e);
    }
    if (lacked.length > 0) {
      await store.queueAll(lacked.sort((a, b) => compareRecent(b, a)).map((e) => e.id));
      this.drain();
    }
    const batch = this.config.fetchLimit;
    if (diff.need.length > batch && (items.size === 0 || batch === 0)) return this.read(run);
    const most = this.config.maxPages * this.config.page;
    let given = false;
    let whole = true;
    let byCid = diff.need;
    const since = diff.need.length > batch ? this.stretchOf(items, diff) : undefined;
    if (since !== undefined) {
      const wanted = new Map<string, Uint8Array>();
      const rest: Uint8Array[] = [];
      for (const [i, id] of diff.need.entries()) {
        if ((diff.needSince[i] as bigint) >= since) wanted.set(recordCidOfId(id).toString(), id);
        else rest.push(id);
      }
      whole = await this.readSince(run, since, wanted);
      given = true;
      // What the pages did not bring, the host no longer gives that way or it reached the host meanwhile.
      byCid = [...rest, ...wanted.values()];
    }
    const need = byCid.slice(0, most);
    for (let i = 0; i < need.length; i += batch) {
      const got = await this.fetchAll(need.slice(i, i + batch).map((id) => recordCidOfId(id)));
      if (got.some((one) => one !== "none")) given = true;
      // A host that gives none of them by CID: the set is read with queries instead. One the host
      // no longer gives, among others it does give, is left out.
      else if (!given) return this.read(run);
      whole = !got.includes(false) && whole;
    }
    this.cutShort(run, diff.need.length > most);
    if (!whole) throw new LinkError("busy", 0, "some records could not be checked now");
  }

  /**
   * The items of a set as a comparison reads them, sorted: kept from the last comparison while nothing in the set
   * has changed since (`keepSorted`), read from the store otherwise.
   */
  private async itemsOf(run: Run, pending: ReadonlySet<string>): Promise<NegentropyView> {
    const kept = this.s.sorted.get(run.id);
    if (kept) {
      this.s.sorted.delete(run.id);
      this.s.sorted.set(run.id, kept);
      return kept;
    }
    const touched = this.s.touched.get(run.id) ?? 0;
    const read = await this.home.store.items(run.set);
    const items = NegentropyStorage.of(pending.size === 0 ? read : read.filter((item) => !pending.has(recordCidOfId(item.id).toString())));
    // Kept only when nothing changed in the set while it was read.
    if (items.size <= this.config.keepSorted && (this.s.touched.get(run.id) ?? 0) === touched) {
      this.s.sorted.set(run.id, items);
      this.s.sortedItems += items.size;
      for (const [id, view] of this.s.sorted) {
        if (this.s.sortedItems <= this.config.keepSorted) break;
        if (id === run.id) continue;
        this.s.sorted.delete(id);
        this.s.sortedItems -= view.size;
      }
    }
    return items;
  }

  /** Records changed together in the store: the sorted items of each set they may be in are read again next time. */
  private changed(headers: readonly Header[]): void {
    for (const run of this.s.runs.values()) {
      if (!headers.some((h) => mayHoldRecord(run.set, { by: h.by, type: h.type, at: h.at, ...(h.to === undefined ? {} : { to: h.to }) })))
        continue;
      this.s.touched.set(run.id, (this.s.touched.get(run.id) ?? 0) + 1);
      const kept = this.s.sorted.get(run.id);
      if (kept) {
        this.s.sorted.delete(run.id);
        this.s.sortedItems -= kept.size;
      }
    }
  }

  /**
   * Where to read the missing records of a set from with queries, newest first, rather than fetch each by its CID:
   * the `since` that takes the fewest requests, counting a page for each `page` records the host holds from there
   * (those this device holds and those it lacks) and two requests for each record left to fetch by CID (its header,
   * then its body). Each missing record is at or after the least `at` the comparison gives it (`needSince`).
   * Undefined when fetching each by CID takes fewest.
   */
  private stretchOf(items: NegentropyView, diff: Diff): bigint | undefined {
    const page = this.config.page;
    const floors = [...diff.needSince].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
    const n = floors.length;
    let best = 2 * n;
    let since: bigint | undefined;
    for (let k = 0; k < n; k++) {
      const floor = floors[k] as bigint;
      // The records with the same floor are read together.
      if (k + 1 < n && floors[k + 1] === floor) continue;
      const held = items.size - items.lowerBound(0, items.size, { timestamp: floor, prefix: new Uint8Array(0) });
      const cost = Math.ceil((held + k + 1) / page) + 2 * (n - k - 1);
      if (cost < best) {
        best = cost;
        since = floor;
      }
    }
    return since;
  }

  /**
   * Reads a set with queries from `since` on, newest first, `page` records at a time and at most `maxPages`
   * pages, keeping what this device lacks of each page, bodies along; it stops once every record in `wanted` (by
   * CID) has come by. What came by is taken out of `wanted`. False when a record could not be checked now.
   */
  private async readSince(run: Run, since: bigint, wanted: Map<string, Uint8Array>): Promise<boolean> {
    const store = this.home.store;
    const from = run.set.since !== undefined && BigInt(run.set.since) > since ? BigInt(run.set.since) : since;
    let cursor: string | undefined;
    let whole = true;
    for (let page = 0; page < this.config.maxPages && wanted.size > 0; page++) {
      const params = paramsOf(run.set);
      params.set("since", String(from));
      params.set("all", "");
      params.set("n", String(this.config.page));
      if (cursor !== undefined) params.set("from", cursor);
      const res = await this.home.link.request(`/.well-known/zu-recs?${params}`, {}, { always: true });
      const answer = decode(new Uint8Array(await res.arrayBuffer()));
      if (!isMap(answer) || !Array.isArray(answer.recs))
        throw new LinkError("broken", res.status, "the answer to a query is not a map with `recs`");
      const fresh: Value[] = [];
      for (const rec of answer.recs) {
        const header = asHeader(rec);
        if (typeof header === "string") continue;
        const id = recordCid(header).toString();
        wanted.delete(id);
        // The rest of the page is here already.
        if (!store.has(id)) fresh.push(rec);
      }
      whole = (await this.takeAll(fresh, isMap(answer.blocks) ? answer.blocks : {})).every((settled) => settled) && whole;
      if (typeof answer.next !== "string") break;
      cursor = answer.next;
    }
    return whole;
  }

  /** Says whether the last reading or comparison of a set left records on the host. */
  private cutShort(run: Run, cut: boolean): void {
    if (cut && !run.cut) {
      const most = this.config.maxPages * this.config.page;
      this.home.logger("sync").warn("the set %s holds more than %d records: this device holds part of it (maxPages)", run.id, most);
    }
    run.cut = cut;
  }

  /**
   * One block by its CID (specs/retrieval.md). "The request ... carries no
   * cookies or credentials of any kind", and "software must compute the CID of
   * the content it received": bytes that do not hash to the CID are discarded.
   * Undefined when the host does not give it.
   */
  private async rasl(cid: Cid): Promise<Uint8Array | undefined> {
    let res: Response;
    try {
      res = await this.home.link.request(`/.well-known/rasl/${cid}`, { credentials: "omit" }, { retry: false });
    } catch (err) {
      if (err instanceof LinkError && err.word === "none") return undefined;
      throw err;
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    return cid.matches(bytes) ? bytes : undefined;
  }

  /** The body a header names, by its CID; undefined when the host no longer holds it (a body discarded after a removal). */
  private async body(header: Header): Promise<ValueMap | undefined> {
    if (header.body === null) return undefined;
    const bytes = await this.rasl(header.body);
    if (!bytes) return undefined;
    try {
      const value = decode(bytes);
      return isMap(value) ? value : undefined;
    } catch {
      return undefined; // not DRISL: the header is kept without it
    }
  }

  /**
   * Fetches one record by its CID and keeps it; its body is fetched the same
   * way. "none" when the host does not give it, false when it could not be
   * checked now. A record already being fetched is not asked for twice.
   */
  private async fetch(cid: Cid): Promise<boolean | "none"> {
    const [one] = await this.fetchAll([cid]);
    return one as boolean | "none";
  }

  /**
   * Fetches records by their CIDs and keeps them together, as one batch; their
   * bodies are fetched the same way. For each, in the order given: "none"
   * when the host does not give it, false when it could not be checked now.
   * A record already being fetched is not asked for twice: its answer is the
   * one that fetch gives.
   */
  private fetchAll(cids: readonly Cid[]): Promise<(boolean | "none")[]> {
    const fresh = new Map<string, Cid>();
    for (const cid of cids) if (!this.s.fetching.has(cid.toString())) fresh.set(cid.toString(), cid);
    if (fresh.size > 0) {
      const work = this.fetchNow([...fresh.values()]);
      for (const [i, id] of [...fresh.keys()].entries()) {
        const one: Promise<boolean | "none"> = work
          .then((got) => got[i] as boolean | "none")
          .finally(() => {
            if (this.s.fetching.get(id) === one) this.s.fetching.delete(id);
          });
        this.s.fetching.set(id, one);
      }
    }
    return Promise.all(cids.map((cid) => this.s.fetching.get(cid.toString()) as Promise<boolean | "none">));
  }

  private async fetchNow(cids: readonly Cid[]): Promise<(boolean | "none")[]> {
    const got = await Promise.allSettled(cids.map((cid) => this.rasl(cid)));
    const out: (boolean | "none")[] = cids.map(() => true);
    const values: Value[] = [];
    const from: number[] = [];
    for (const [i, one] of got.entries()) {
      if (one.status === "rejected") continue;
      if (!one.value) {
        out[i] = "none";
        continue;
      }
      try {
        values.push(decode(one.value));
        from.push(i);
      } catch {
        // Not DRISL: there is no record to keep, and the host gives the same bytes when asked again.
      }
    }
    const settled = await this.takeAll(values, {});
    for (const [k, i] of from.entries()) out[i] = settled[k] as boolean;
    // What the host gave is kept; one it could not be asked for fails the fetch, as it does alone.
    for (const one of got) if (one.status === "rejected") throw one.reason;
    return out;
  }

  /**
   * Checks records from the host and keeps them together, as one batch, then
   * fetches the bodies that did not come along and keeps those together too.
   * For each value, in the order given: false when it could not be checked
   * now and has to be asked for again.
   */
  private async takeAll(values: readonly Value[], blocks: ValueMap): Promise<boolean[]> {
    const store = this.home.store;
    const settled = values.map(() => true);
    const arrivals: Arrival[] = [];
    const from: number[] = [];
    for (const [i, value] of values.entries()) {
      const header = asHeader(value);
      if (typeof header === "string") continue;
      const block = header.body === null ? undefined : blocks[header.body.toString()];
      arrivals.push(isMap(block) ? { header, body: block } : { header });
      from.push(i);
    }
    const taken = await store.acceptAll(arrivals);
    for (const [k, i] of from.entries()) settled[i] = taken[k] !== "later";
    // "Software that receives none fetches the bodies by CID" (specs/query.md). Not for a record a held
    // removal follows: its body is discarded everywhere. The headers of the batch are all here first, so a
    // removal later in the page counts. A body two records name is fetched once.
    const bare: Header[] = [];
    const named = new Set<string>();
    for (const [k, { header, body }] of arrivals.entries()) {
      if (header.body === null || body !== undefined || taken[k] === "later") continue;
      const id = recordCid(header).toString();
      if (!(await store.hasHeld(id)) || (await store.isRemoved(id)) || named.has(header.body.toString()) || (await store.hasBody(id)))
        continue;
      named.add(header.body.toString());
      bare.push(header);
    }
    const lot = Math.max(1, this.config.fetchLimit);
    for (let i = 0; i < bare.length; i += lot) {
      const headers = bare.slice(i, i + lot);
      const got = await Promise.allSettled(headers.map((header) => this.body(header)));
      const bodies: Arrival[] = [];
      for (const [k, one] of got.entries()) {
        if (one.status === "fulfilled" && one.value) bodies.push({ header: headers[k] as Header, body: one.value });
      }
      await store.keepBodies(bodies);
      for (const one of got) if (one.status === "rejected") throw one.reason;
    }
    return settled;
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
      if (!this.s.streams.has(id) && !this.s.unwatched.has(id)) this.listen(id, filter);
    }
  }

  private listen(id: string, filter: SyncSet): void {
    const link = this.home.link;
    const stream: Stream = { ctrl: new AbortController(), open: false, heardAt: Date.now(), quiet: false };
    this.s.streams.set(id, stream);
    const started = Date.now();
    // The stream is open once its answer starts: "Software compares the sets it has a use for when it opens the stream."
    const opening: typeof fetch = async (input, init) => {
      const res = await link.fetch(input, init);
      // "A host that declines to watch a filter answers with status 400."
      if (res.status === 400) this.s.unwatched.add(id);
      if (!res.ok || !res.body) return res;
      stream.open = true;
      stream.heardAt = Date.now();
      this.s.lost.delete(id);
      this.home.emit("sync/status");
      const opened = Date.now();
      for (const run of this.s.runs.values()) if (covers(filter, run.set)) this.due(run, opened);
      // Every chunk the host writes, its idle line included, says the stream is alive.
      const heard = new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          stream.heardAt = Date.now();
          controller.enqueue(chunk);
        },
      });
      return new Response(res.body.pipeThrough(heard), { status: res.status, headers: res.headers });
    };
    void (async () => {
      try {
        const events = liveEvents(liveUrl(link.origin, filter), stream.ctrl.signal, opening, { carry: this.config.liveCarry });
        for await (const event of events) this.heard(event);
      } catch {
        // The stream could not be opened or broke off: it is opened again below, after the link has looked.
      }
      const was = stream.open;
      stream.open = false;
      this.s.streams.delete(id);
      // What reaches the host from now until a stream opens again is told of by no event.
      if (was) this.s.lost.set(id, Date.now());
      if (this.s.stopped || (stream.ctrl.signal.aborted && !stream.quiet)) return;
      // A stream that lasted is opened again soon; one that keeps ending is opened further and further apart. The
      // wait is chosen at random up to that ("full jitter"), so that streams that ended together do not open together.
      this.s.liveFailures = was && !stream.quiet && Date.now() - started > 30_000 ? 0 : this.s.liveFailures + 1;
      const ceiling = Math.min(this.config.liveRetryMaxMs, this.config.liveRetryMs * 2 ** Math.min(this.s.liveFailures, 20));
      this.s.liveAfter = Date.now() + Math.random() * ceiling;
      // An open stream that ended says the host may be gone; one that never opened was counted by the link already.
      if (was) link.lost();
      this.home.emit("sync/status");
    })();
  }

  /**
   * "Software that does not hold that record compares the sets the record belongs to, or fetches the record by its
   * CID." One the event carries is kept from the event (`keepCarried`).
   */
  private heard(event: LiveEvent): void {
    if (this.home.store.has(event.cid)) return;
    const record: RecordHint = { by: event.by, type: event.type, ...(event.to === undefined ? {} : { to: event.to }) };
    if (this.covering([record]).length === 0) return;
    const carried = unpack(event);
    if (carried) {
      this.s.carried.set(event.cid, { ...carried, hint: record });
      this.keepCarried();
      return;
    }
    this.s.hints.set(event.cid, record);
    this.follow();
  }

  /** Keeps the records the stream carried, a round at a time, while there are any. */
  private keepCarried(): void {
    if (this.s.keeping || this.s.stopped) return;
    this.s.keeping = true;
    void this.keepAllCarried()
      .catch((err: unknown) => this.home.logger("sync").warn(err))
      .finally(() => {
        this.s.keeping = false;
        if (this.s.carried.size > 0) this.keepCarried();
      });
  }

  /**
   * The records the stream carried, checked as any record from elsewhere and kept together, as one batch: nothing
   * is asked of the host but the bodies too large to come along. One that cannot be kept so is followed as an event
   * that carries nothing: fetched by its CID, or its sets compared.
   */
  private async keepAllCarried(): Promise<void> {
    while (this.s.carried.size > 0 && !this.s.stopped) {
      // The events of one stretch of the stream arrive one after another: they are kept together.
      await sleep(0);
      const round = [...this.s.carried];
      this.s.carried.clear();
      const blocks: ValueMap = {};
      for (const [, c] of round) if (c.body !== undefined && c.header.body !== null) blocks[c.header.body.toString()] = c.body;
      let settled: boolean[];
      try {
        settled = await this.takeAll(
          round.map(([, c]) => c.header),
          blocks,
        );
      } catch (err) {
        if (!(err instanceof LinkError)) throw err;
        settled = round.map(() => false);
      }
      for (const [k, [cid, c]] of round.entries()) if (!settled[k]) this.s.hints.set(cid, c.hint);
      if (this.s.hints.size > 0) this.follow();
    }
  }

  /**
   * The sets this device has read, or is reading, that hold any of these
   * records. A record that reaches the host while a set is read for the first
   * time is newer than the reading's first page, so no later page holds it.
   */
  private covering(records: readonly RecordHint[]): Run[] {
    const begun = (run: Run): boolean => run.syncedAt !== undefined || run.from !== undefined || run.running !== undefined;
    return [...this.s.runs.values()].filter((run) => begun(run) && records.some((record) => mayHoldRecord(run.set, record)));
  }

  /** Follows the hints, one round at a time, while there are any. */
  private follow(): void {
    if (this.s.following || this.s.stopped) return;
    this.s.following = true;
    void this.followAll()
      .catch((err: unknown) => this.home.logger("sync").warn(err))
      .finally(() => {
        this.s.following = false;
        // A hint that came as the last round ended.
        if (this.s.hints.size > 0) this.follow();
      });
  }

  private async followAll(): Promise<void> {
    // Records fetched one by one since this began, or since the last comparison.
    let taken = 0;
    while (this.s.hints.size > 0 && !this.s.stopped) {
      // Every device that watches the set hears the event at the same moment: each waits a moment of its own.
      await sleep(Math.random() * this.config.liveJitterMs);
      if (this.s.stopped) return;
      const store = this.home.store;
      const pendingHints = [...this.s.hints];
      this.s.hints.clear();
      const round: [string, RecordHint][] = [];
      for (const [cid, hint] of pendingHints) {
        if (!(await store.hasHeld(cid))) round.push([cid, hint]);
      }
      if (round.length === 0) continue;
      // More come than are worth fetching one by one: one comparison of each set finds them all.
      if (taken + round.length > this.config.fetchLimit) {
        taken = 0;
        await this.compareNow(round.map(([, record]) => record));
        continue;
      }
      taken += round.length;
      const missed: RecordHint[] = [];
      for (const [cid, record] of round) if ((await this.fetchHinted(cid)) === "missed") missed.push(record);
      if (missed.length > 0) await this.compareNow(missed);
    }
  }

  /**
   * Fetches a record an event named. "missed" when the host does not give it
   * or it could not be checked: then its sets are compared. "left" when the
   * host cannot be reached or is busy now, or would not give it: the sets are
   * compared when the stream opens again, and nothing more is asked of a host
   * in trouble now.
   */
  private async fetchHinted(id: string): Promise<"kept" | "missed" | "left"> {
    let cid: Cid;
    try {
      cid = Cid.parse(id);
    } catch {
      return "missed";
    }
    try {
      return (await this.fetch(cid)) === true ? "kept" : "missed";
    } catch (err) {
      if (!(err instanceof LinkError && err.step === "wait")) {
        const detail = err instanceof LinkError ? err.detail : err instanceof Error ? err.message : String(err);
        this.home.logger("sync").warn("the record %s that the stream told of was not fetched: %s", id, detail);
      }
      return "left";
    }
  }

  /** Compares the sets that hold these records, and waits until they have been compared. */
  private async compareNow(records: readonly RecordHint[]): Promise<void> {
    await Promise.all(
      this.covering(records).map(async (run) => {
        // A run going on now may have started before these records reached the host.
        if (run.running) await run.running;
        await this.run(run);
      }),
    );
  }

  /** Runs a set once more: after the run that is going on now, which may have started before what is new. */
  private rerun(run: Run): void {
    if (run.running) run.again = true;
    else void this.run(run);
  }

  /**
   * Compares a set a stream that opened at `opened` watches ("Software compares the sets it has a use for when it
   * opens the stream"), after a wait chosen at random up to `liveSpreadMs`. Not when a run that began since the
   * stream opened has brought it in line, or is going on: what reached the host before it began is in it, and the
   * stream tells of what came after.
   */
  private due(run: Run, opened: number): void {
    const go = (): void => {
      if (this.s.stopped) return;
      if (run.agreedFrom !== undefined && run.agreedFrom >= opened) return;
      if (run.running !== undefined && run.begunAt !== undefined && run.begunAt >= opened) return;
      this.rerun(run);
    };
    const wait = Math.random() * this.config.liveSpreadMs;
    if (wait <= 0) {
      go();
      return;
    }
    const timer = setTimeout(() => {
      this.s.due.delete(timer);
      go();
    }, wait);
    this.s.due.add(timer);
  }

  /**
   * The page came back to the front. What waits goes on, and a stream that looks silent for longer than
   * `liveQuietMs` is given `liveResumeMs` to show it is alive: a page that was away may hold what the stream sent
   * meanwhile, not read yet, and a stream that is alive has missed nothing, so its sets need no comparison.
   */
  private resume(): void {
    const floor = Date.now() - this.config.liveQuietMs + this.config.liveResumeMs;
    for (const stream of this.s.streams.values()) if (stream.open && stream.heardAt < floor) stream.heardAt = floor;
    this.kick();
  }

  // --------------------------------------------------------------- queue

  /** Why nothing is given to the host now, when a plugin says so (`sync/held`). */
  private held(): string | undefined {
    return this.home.bail("sync/held");
  }

  /** Delivers what is waiting, in order, one loop at a time. */
  private drain(): void {
    if (this.s.draining || this.s.stopped || this.held() !== undefined) return;
    this.s.draining = true;
    void this.deliverAll()
      .catch((err: unknown) => this.home.logger("sync").warn(err))
      .finally(() => {
        this.s.draining = false;
        this.home.emit("sync/status");
      });
  }

  /**
   * Gives the host what waits, a batch in a request, until nothing waits or the host cannot take more now. The
   * words of a request settle its records together: one write, and the device is told once for them all.
   */
  private async deliverAll(): Promise<void> {
    const store = this.home.store;
    await store.ready();
    for (;;) {
      // In the order they were written, this city's own; another city's records wait for that city's service.
      const queue = store.pending().filter((e) => this.carries(e.header.to, true));
      // Held while this loop ran: what is left waits.
      if (queue.length === 0 || this.s.stopped || this.held() !== undefined) return;
      const { batch, blocks } = await this.batchOf(queue);
      const said = await this.deliver(batch, blocks);
      let words: readonly (string | undefined)[];
      if (said instanceof LinkError) {
        // The request got no answer of the host's. Several records in it: none of them is to blame alone, so none
        // is settled, and the next request carries half as many. One record in it: the failure is that record's.
        if (batch.length > 1 && (said.step !== "wait" || said.word === "timeout")) this.s.lot = Math.ceil(batch.length / 2);
        if (said.step !== "wait" && batch.length > 1) continue;
        words = [said.step === "wait" ? "pending" : said.word];
      } else {
        words = said;
        this.s.lot = Math.min(this.config.deliverLimit, this.s.lot * 2);
      }
      // The host cannot take a record now: it and everything behind it wait, whatever the host said of those. A
      // record behind the first that the host gave no word for was not looked at: it leads the next request.
      const stop = words.findIndex((word, i) => word === "pending" || (word === undefined && i > 0));
      // A host that answers for part of a request gets as much in the next.
      if (stop > 0 && words[stop] === undefined) this.s.lot = stop;
      const settled = (stop < 0 ? batch : batch.slice(0, stop)).map((e, i) => ({ e, word: words[i] ?? "bad" }));
      await store.settleAll(settled.map(({ e, word }) => [e.id, word]));
      const kept: Header[] = [];
      for (const { e, word } of settled) {
        // A write that still waits for this word forgets a refused record itself and says so; one that
        // had gone on, or was written while the host could not be reached, leaves it for the person.
        const waiting = this.s.waiting.get(e.id);
        waiting?.(word);
        if (word === "ok") kept.push(e.header);
        else if (!waiting) this.home.emit("sync/refused", e.header, word);
      }
      this.delivered(kept);
      if (settled.length > 0) this.home.emit("sync/status");
      if (stop >= 0 && words[stop] === "pending") {
        this.release("pending");
        return;
      }
    }
  }

  /**
   * The records the next request gives to the host, from the front of the queue, with the bodies this device
   * holds for them: as many as the request may carry (`lot`) and as `deliverBytes` lets through, and at least one.
   */
  private async batchOf(queue: readonly Entry[]): Promise<{ batch: Entry[]; blocks: ValueMap }> {
    const batch: Entry[] = [];
    const blocks: ValueMap = {};
    let bytes = 0;
    for (const e of queue) {
      if (batch.length >= this.s.lot) break;
      const body = await this.home.store.bodyOf(e);
      const id = e.header.body?.toString();
      // A body two records of the batch name is carried once.
      const carried = body !== undefined && id !== undefined && !Object.hasOwn(blocks, id);
      const size = encode(e.header).length + (carried ? encode(body).length : 0);
      if (batch.length > 0 && bytes + size > this.config.deliverBytes) break;
      batch.push(e);
      if (carried) blocks[id] = body;
      bytes += size;
    }
    return { batch, blocks };
  }

  /**
   * Gives records to the host in one request (specs/record.md "Delivering"). The host's word for each, in the
   * order given: "ok", "pending" when the host cannot take it now, its word for refusing it, or undefined when the
   * answer has none for it. A request that got no answer of the host's gives the LinkError that says why.
   */
  private async deliver(batch: readonly Entry[], blocks: ValueMap): Promise<(string | undefined)[] | LinkError> {
    let answer: Value;
    try {
      const res = await this.home.link.request(
        "/.well-known/zu-recs",
        {
          method: "POST",
          headers: { "content-type": "application/cbor" },
          body: encode({ recs: batch.map((e) => e.header), blocks }).slice(),
        },
        // Not tried again here: what is not delivered stays in the queue, and the queue goes on when the link is up.
        { retry: false, always: true },
      );
      answer = decode(new Uint8Array(await res.arrayBuffer()));
    } catch (err) {
      if (!(err instanceof LinkError)) throw err;
      return err;
    }
    const stat = isMap(answer) && isMap(answer.stat) ? answer.stat : {};
    return batch.map((e) => {
      const word = stat[e.id];
      if (typeof word !== "string") return undefined;
      // `want`: the host holds the header and wants a body this device does not have to give. The header is delivered.
      if (word === "want") return "ok";
      // `busy`: "software may deliver it again later".
      return word === "busy" ? "pending" : word;
    });
  }

  /**
   * The host kept records of this device and may have answered them with records of its own (a city admits a
   * join): each set that holds one of them and no stream watches is compared once more, once for them all.
   */
  private delivered(headers: readonly Header[]): void {
    if (headers.length === 0) return;
    const records: RecordHint[] = headers.map((h) => ({
      by: h.by,
      type: h.type,
      at: h.at,
      ...(h.to === undefined ? {} : { to: h.to }),
    }));
    for (const run of this.s.runs.values()) {
      if (run.syncedAt !== undefined && !this.watched(run.set) && records.some((record) => mayHoldRecord(run.set, record))) this.rerun(run);
    }
  }

  /** Answers every write that still waits for the host's word. */
  private release(word: string): void {
    for (const answer of this.s.waiting.values()) answer(word);
  }
}

/** A record a stream carried in its event, checked against the event's CID, with the record hint the event names. */
interface Carried {
  readonly header: Header;
  /** Its body, when it came along and is the one the header names. */
  readonly body: ValueMap | undefined;
  readonly hint: RecordHint;
}

/**
 * The record an event carries: its header when the bytes are the block the event's CID names ("software must
 * compute the CID of the content it received", specs/retrieval.md), and its body when those bytes are the block the
 * header names. Undefined when the event carries none that checks; the signature is checked when it is kept.
 */
function unpack(event: LiveEvent): Omit<Carried, "hint"> | undefined {
  if (event.rec === undefined) return undefined;
  try {
    const cid = Cid.parse(event.cid);
    if (cid.codec !== DRISL || !cid.matches(event.rec)) return undefined;
    const header = asHeader(decode(event.rec));
    if (typeof header === "string") return undefined;
    let body: ValueMap | undefined;
    if (event.block && header.body?.matches(event.block)) {
      const value = decode(event.block);
      if (isMap(value)) body = value;
    }
    return { header, body };
  } catch {
    return undefined; // not a CID, or not DRISL: the event is a hint like any other
  }
}
