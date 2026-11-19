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
// stream of events (zu-live) names each new record: "Software that does not
// hold that record compares the sets the record belongs to, or fetches the
// record by its CID". This device fetches it by its CID, one lookup on the
// host, where a comparison has the host go through the whole set once for
// every device that watches it; it compares only when the fetch fails, or when
// more records come at once than are worth fetching one by one. Events are
// hints, so the sets are also compared when a stream opens and again after it
// was interrupted, as specs/sync.md asks.
//
// The city's log (pol's pol-log, zumind 0148). A host keeps the originals of
// its city's public data in one log, numbered in the order it received them.
// This device keeps a copy of that whole log (`logKeep` "all"; the owner,
// 2026-11-19: "本地应保存与公共有关的日志记录"): it reads it from its start
// once, a page at a time, and then only what came after the highest number it
// has taken (one number for the city, kept beside the sets). It reads on when
// an event names a public record of the city, when a stream opens, when the
// link is back, and on the `staleMs` timer while no stream watches. A set
// written to this page's city, of no one writer (`by`), whose type lies in the
// city's public classes, is kept in line from the log instead of by comparing.
// Once the copy has reached the log's end, such a set is answered from here
// with no reading of its own; before that, it is read in full with queries
// first (newest first, so a page fills at once), and the log is read on from
// the number noted before, so what reaches the host during the reading comes
// from the log afterwards. With `logKeep` "sets" only the records of those
// sets are taken, from the log's head at the first contact on. Such a set is
// still compared, far less often (`logCompareMs`), and whenever the log cannot
// be read for a reason other than waiting; then the log is not used again
// while the page lives. A host without the log (404), or a city without one
// (400), is brought in line as before.
//
// To the host. A record written here waits in the store as "pending" and is
// delivered in the order it was written. Delivering is safe to repeat: "a
// record the host already holds succeeds and changes nothing"
// (specs/record.md). What the host answers settles it: `ok` takes it out of
// the queue; `busy`, or no answer, leaves it there; any other word marks it
// refused, for the person to see.

import { ConfigIssue, type Field, field, fields } from "@pol/boot/config";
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
import { logRowId } from "./record-db.ts";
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
  /**
   * How many pages one reading of a set may take; one comparison fetches no
   * more records than these pages hold. A set that has more is held in part
   * and listed in `status().cut`.
   */
  readonly maxPages: number;
  /**
   * How many missing records are fetched by CID at a time after a comparison;
   * a set this device holds nothing of is read with queries instead when more
   * are missing. When more events than this come while earlier ones are still
   * being followed, the sets they name are compared instead of fetching each
   * record.
   */
  readonly fetchLimit: number;
  /** Listen to the host's stream of new records. */
  readonly live: boolean;
  /**
   * The longest wait, chosen at random, before an event of the stream is
   * followed, so that the devices that hear the same event do not all ask the
   * host at the same moment.
   */
  readonly liveJitterMs: number;
  /**
   * How long a stream may be silent before it is taken for dead and opened
   * again. A host writes a line "every 15 seconds or so" while it has nothing
   * to say (specs/sync.md "New Records").
   */
  readonly liveQuietMs: number;
  /**
   * How long a set kept in line from the city's log goes before it is compared
   * with the host's all the same, in milliseconds: a backstop for anything the
   * log did not bring.
   */
  readonly logCompareMs: number;
  /**
   * What this device keeps of the city's log: "all", a copy of the whole log,
   * every public record of the city; "sets", only the records of the sets it
   * is asked for, for a device with little room.
   */
  readonly logKeep: "all" | "sets";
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
  /**
   * While a set is being read for the first time (a new device, a page opened for the first time): how many of the
   * sets asked for are here, of how many. Undefined when nothing is being read for the first time.
   */
  readonly first: { readonly done: number; readonly of: number } | undefined;
  /** Records written here that the host has not kept yet. */
  readonly pending: number;
  readonly refused: readonly RefusedRecord[];
  /** Sets the host holds more of than one reading or comparison takes (`maxPages`): this device holds only part of them. */
  readonly cut: readonly SyncSet[];
}

interface Run {
  readonly id: string;
  readonly set: SyncSet;
  syncedAt: number | undefined;
  running: Promise<void> | undefined;
  /** Something arrived while it ran: run once more. */
  again: boolean;
  /** The host declined this set ("answers with status 400"): it is not asked for again while the page lives. */
  declined: boolean;
  /** The last reading or comparison stopped at `maxPages` with more left on the host. */
  cut: boolean;
  /** The city's log keeps this set in line from `log.cursor` on: it was read or compared after that number was noted. */
  joined: boolean;
  /** When it was last read in full or compared with the host's. */
  comparedAt: number | undefined;
}

/** One reading of the city's log, from the cursor to its end or `maxPages` pages. */
interface Pull {
  /** It has sent its first request: what reaches the host after that needs one more pull. */
  asked: boolean;
  done: Promise<void>;
}

/** The city's log as this device knows it, for the page's life. */
interface CityLogState {
  /** The DID of the city this page is in, from ctx.city; empty until known. */
  city: string;
  /** Not asked yet; the host keeps none for the city (or would not say); open. */
  state: "unknown" | "none" | "open";
  /** The city's public classes with their slash, "ev/". */
  classes: ReadonlySet<string>;
  /** The probe on its way. */
  asking: Promise<void> | undefined;
  /** The highest number in the log this device has taken; undefined before the log is open. */
  cursor: bigint | undefined;
  /**
   * "growing": every record of the log from its start up to the cursor is
   * here; "whole": that, and a pull has reached the log's end, so a set of the
   * log needs no reading of its own; "none": records were skipped ("sets").
   */
  copy: "none" | "growing" | "whole";
  /** The classes the copy was made for, as the city's config names them, in order. */
  named: readonly string[];
  pulling: Pull | undefined;
  /** The one pull asked for while another had already asked: it starts when that one ends. */
  next: { jitter: boolean; done: Promise<void> } | undefined;
  /** A pull is owed: the link went down, or the last pull could not finish. */
  due: boolean;
  /** When the last pull reached the log's end, or the cut it stopped at. */
  pulledAt: number;
  /** The last pull stopped at `maxPages` with more left in the log. */
  cut: boolean;
}

interface LogPage {
  readonly recs: readonly Value[];
  readonly blocks: ValueMap;
  readonly head: bigint;
  readonly next: bigint | undefined;
  readonly classes: readonly string[];
}

interface Stream {
  readonly ctrl: AbortController;
  open: boolean;
  /** When the host last wrote anything to it, an event or its idle line. */
  heardAt: number;
  /** It went silent and was closed here, to be opened again. */
  quiet: boolean;
}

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

const keepField: Field<"all" | "sets"> = (value) => {
  const v = value ?? "all";
  if (v !== "all" && v !== "sets") throw new ConfigIssue('must be "all" or "sets"');
  return v;
};

/** The most records one page of pol-log holds. */
const LOG_PAGE = 1000;
/** The highest number pol-log takes: asking for what comes after it gives only the head and the classes. */
const LAST_SEQ = 2n ** 63n - 1n;

/** A number of the city's log, written as pol-log writes it; undefined when it is not one. */
function seqOf(v: Value | undefined): bigint | undefined {
  return typeof v === "string" && /^(0|[1-9][0-9]*)$/.test(v) ? BigInt(v) : undefined;
}

function detailOf(err: unknown): string {
  return err instanceof LinkError ? err.detail : err instanceof Error ? err.message : String(err);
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
    live: field.boolean(true),
    liveJitterMs: field.integer(0, 60_000, 250),
    liveQuietMs: field.integer(100, 3_600_000, 45_000),
    logCompareMs: field.integer(0, 2_592_000_000, 86_400_000),
    logKeep: keepField,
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
    /** Records the stream told of that are not followed yet, by CID, each with the set it names. */
    hints: new Map<string, SyncSet>(),
    following: false,
    /** Records being fetched by CID now, so that a hint and a comparison that want the same one ask for it once. */
    fetching: new Map<string, Promise<boolean | "none">>(),
    draining: false,
    stopped: false,
    /** No stream is opened before this time: streams that keep ending are opened further and further apart. */
    liveAfter: 0,
    liveFailures: 0,
    log: {
      city: "",
      state: "unknown",
      classes: new Set<string>(),
      asking: undefined,
      cursor: undefined,
      copy: "none",
      named: [],
      pulling: undefined,
      next: undefined,
      due: false,
      pulledAt: 0,
      cut: false,
    } as CityLogState,
  };

  constructor(ctx: Context, config: SyncConfig) {
    super(ctx, "sync");
    this.home = ctx;
    this.config = config;
    ctx.on("link/state", (state) => {
      if (state === "up") this.kick();
      else if (state === "down") {
        this.release("pending");
        // What the host told of meanwhile was not heard: the log is read on once the link is back.
        this.s.log.due = true;
      }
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
          const { id, syncedAt, logged, comparedAt, by, to, type } = set;
          this.s.runs.set(id, {
            id,
            set: { ...(by === undefined ? {} : { by }), ...(to === undefined ? {} : { to }), ...(type === undefined ? {} : { type }) },
            syncedAt,
            running: undefined,
            again: false,
            declined: false,
            cut: false,
            // Checked against the city's log row when the log is opened (`ask`).
            joined: logged === true,
            comparedAt: comparedAt ?? syncedAt,
          });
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
    if (run.declined) return;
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
    const asked = runs.filter((run) => !run.declined);
    const unread = asked.filter((run) => run.syncedAt === undefined);
    return {
      first:
        this.home.link.state !== "down" && unread.some((run) => run.running !== undefined)
          ? { done: asked.length - unread.length, of: asked.length }
          : undefined,
      link: this.home.link.state,
      live: [...this.s.streams.values()].some((stream) => stream.open),
      syncing: runs.some((run) => run.running !== undefined) || this.s.log.pulling !== undefined,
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
      cut: runs.filter((run) => run.cut || (this.s.log.cut && this.inLog(run))).map((run) => run.set),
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
    const run: Run = {
      id: idOf(set),
      set,
      syncedAt: undefined,
      running: undefined,
      again: false,
      declined: false,
      cut: false,
      joined: false,
      comparedAt: undefined,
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
      if (stream.open && Date.now() - stream.heardAt > this.config.liveQuietMs) {
        stream.quiet = true;
        stream.ctrl.abort();
      }
    }
    this.watch();
    for (const run of this.s.runs.values()) {
      if (!run.declined && (run.syncedAt === undefined || this.stale(run))) void this.run(run);
    }
    // The city's log: a device that keeps all of it asks for it without waiting for a set, and reads on when due.
    const log = this.s.log;
    if (this.config.logKeep === "all" && log.state === "unknown" && this.city() !== "") void this.ask().catch(() => undefined);
    if (this.logDue()) void this.pull(false);
  }

  private stale(run: Run): boolean {
    if (run.syncedAt === undefined) return true;
    if (this.inLog(run)) return this.compareDue(run) || this.logDue();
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
    const log = this.s.log;
    if (log.state === "unknown" && this.candidate(run.set)) await this.ask();
    if (!this.serves(run.set)) {
      if (run.syncedAt === undefined) await this.read(run);
      else await this.compare(run);
      run.joined = false;
      run.syncedAt = Date.now();
      await this.keep(run);
      return;
    }
    // The city's log keeps this set in line: it is read on from where this device stopped.
    if (run.joined && !this.compareDue(run)) return this.pull(false);
    // The whole log is here up to the cursor: so is every record of the set. Nothing is read for it.
    if (!run.joined && log.copy === "whole") {
      run.joined = true;
      run.cut = false;
      run.syncedAt = log.pulledAt || Date.now();
      run.comparedAt = Date.now();
      await this.keep(run);
      return;
    }
    // Read in full the first time, or compared now and then. The number this device stands at in the log
    // was noted before this began (when the log was opened here), so what reaches the host meanwhile comes
    // from the log afterwards; the pull after a first reading is not waited for.
    const joining = !run.joined;
    if (run.syncedAt === undefined) await this.read(run);
    else await this.compare(run);
    run.joined = true;
    run.syncedAt = Date.now();
    run.comparedAt = run.syncedAt;
    await this.keep(run);
    if (joining) void this.pull(false);
  }

  /** Writes down where a set stands; a set the city's log keeps in line is in line as far as the log's row says. */
  private keep(run: Run): Promise<void> {
    const logged = this.inLog(run);
    return this.home.store.markSynced({
      id: run.id,
      ...run.set,
      syncedAt: run.syncedAt ?? Date.now(),
      ...(logged ? { logged, comparedAt: run.comparedAt ?? run.syncedAt ?? Date.now() } : {}),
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
   * to `maxPages` pages. A set that has more is kept as far as it was read and
   * listed as cut short: it is not read again on its own, which would only
   * read the same pages again.
   */
  private async read(run: Run): Promise<void> {
    let from: string | undefined;
    let more = false;
    let whole = true;
    for (let page = 0; page < this.config.maxPages; page++) {
      const params = paramsOf(run.set);
      params.set("all", "");
      params.set("n", String(this.config.page));
      if (from !== undefined) params.set("from", from);
      const res = await this.home.link.request(`/.well-known/zu-recs?${params}`, {}, { always: true });
      const answer = decode(new Uint8Array(await res.arrayBuffer()));
      if (!isMap(answer) || !Array.isArray(answer.recs))
        throw new LinkError("broken", res.status, "the answer to a query is not a map with `recs`");
      const blocks = isMap(answer.blocks) ? answer.blocks : {};
      whole = (await this.takeAll(answer.recs, blocks)) && whole;
      more = typeof answer.next === "string";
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
   * `fetchLimit` records at a time, at most as many as `maxPages` pages hold;
   * only a device that holds nothing of the set reads it with queries instead.
   */
  private async compare(run: Run): Promise<void> {
    const store = this.home.store;
    const link = this.home.link;
    const items = store.items(run.set);
    let diff: Awaited<ReturnType<typeof diffWithHost>>;
    try {
      diff = await diffWithHost(`${link.origin}/.well-known/zu-diff`, run.set, items, { fetch: link.fetch });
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
    const batch = this.config.fetchLimit;
    if (diff.need.length > batch && (items.length === 0 || batch === 0)) return this.read(run);
    const most = this.config.maxPages * this.config.page;
    const need = diff.need.slice(0, most);
    let given = false;
    let whole = true;
    for (let i = 0; i < need.length; i += batch) {
      const got = await Promise.all(need.slice(i, i + batch).map((id) => this.fetch(recordCidOfId(id))));
      if (got.some((one) => one !== "none")) given = true;
      // A host that gives none of them by CID: the set is read with queries instead. One the host
      // no longer gives, among others it does give, is left out.
      else if (!given) return this.read(run);
      whole = !got.includes(false) && whole;
    }
    this.cutShort(run, diff.need.length > most);
    if (!whole) throw new LinkError("busy", 0, "some records could not be checked now");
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
  private fetch(cid: Cid): Promise<boolean | "none"> {
    const id = cid.toString();
    const going = this.s.fetching.get(id);
    if (going) return going;
    const work = this.fetchNow(cid).finally(() => this.s.fetching.delete(id));
    this.s.fetching.set(id, work);
    return work;
  }

  private async fetchNow(cid: Cid): Promise<boolean | "none"> {
    const bytes = await this.rasl(cid);
    if (!bytes) return "none";
    let value: Value;
    try {
      value = decode(bytes);
    } catch {
      return true;
    }
    return this.takeAll([value], {});
  }

  /**
   * Checks records from the host and keeps them, those `wanted` takes when it
   * is given; then fetches the bodies that did not come along. False when one
   * could not be checked now and has to be asked for again.
   */
  private async takeAll(values: readonly Value[], blocks: ValueMap, wanted?: (header: Header) => boolean): Promise<boolean> {
    const store = this.home.store;
    let whole = true;
    const bare: Header[] = [];
    for (const value of values) {
      const header = asHeader(value);
      if (typeof header === "string" || (wanted && !wanted(header))) continue;
      const block = header.body === null ? undefined : blocks[header.body.toString()];
      try {
        await store.accept(header, isMap(block) ? block : undefined);
      } catch (err) {
        if (err instanceof ResolveError && err.failure === "unavailable") {
          whole = false;
          continue;
        }
        throw err;
      }
      if (header.body !== null && !isMap(block)) bare.push(header);
    }
    // "Software that receives none fetches the bodies by CID" (specs/query.md). Not for a record a held
    // removal follows: its body is discarded everywhere. The headers of the page are all here first, so a
    // removal later in the page counts.
    for (const header of bare) {
      const id = recordCid(header).toString();
      if (!store.has(id) || store.isRemoved(id) || (await store.hasBody(id))) continue;
      const body = await this.body(header);
      if (body) await store.keepBody(header, body);
    }
    return whole;
  }

  // ------------------------------------------------------- the city's log

  /** The DID of the city this page is in; empty when it is in none. */
  private city(): string {
    const log = this.s.log;
    if (log.city === "") log.city = this.home.get("city")?.now().did ?? "";
    return log.city;
  }

  /** A set the city's log may hold whole: written to this page's city, of no one writer, of a type or a class. */
  private candidate(set: SyncSet): boolean {
    const city = this.city();
    return city !== "" && set.to === city && set.by === undefined && set.type !== undefined;
  }

  /** Whether the city's log holds every record of this set: its type or class is one of the city's public classes. */
  private serves(set: SyncSet): boolean {
    return this.s.log.state === "open" && this.candidate(set) && this.isPublic(set.type as string);
  }

  /** Whether a type, or a class such as `ev/*`, is of the city's public classes. */
  private isPublic(type: string): boolean {
    return this.s.log.classes.has(type.endsWith("/*") ? type.slice(0, -1) : type.slice(0, type.indexOf("/") + 1));
  }

  /** Whether the city's log keeps this set in line now. */
  private inLog(run: Run): boolean {
    return run.joined && !run.declined && this.serves(run.set);
  }

  private compareDue(run: Run): boolean {
    return Date.now() - (run.comparedAt ?? 0) > this.config.logCompareMs;
  }

  /**
   * Whether the log is to be read on now, though no event asked: a pull that
   * stopped at `maxPages`, a copy not whole yet, a pull owed, or nothing
   * watches and it is old. With `logKeep` "sets", only while it keeps a set.
   */
  private logDue(): boolean {
    const log = this.s.log;
    if (log.pulling || log.state !== "open" || log.cursor === undefined) return false;
    if (this.config.logKeep !== "all" && ![...this.s.runs.values()].some((run) => this.inLog(run))) return false;
    if (log.cut || log.copy === "growing") return true;
    const stream = this.s.streams.get(idOf({ to: this.city() }));
    // Owed: now, unless a stream is being opened, which reads the log on as it opens.
    if (log.due) return stream === undefined || stream.open;
    return stream?.open !== true && Date.now() - log.pulledAt > this.config.staleMs;
  }

  /**
   * Asks the host once whether it keeps the city's log, for its public classes
   * and its head: the records after the highest number there can be, which are
   * none.
   */
  private ask(): Promise<void> {
    const log = this.s.log;
    log.asking ??= (async () => {
      try {
        await this.openLog(await this.logPage(LAST_SEQ, 1));
      } catch (err) {
        if (err instanceof LinkError && err.step === "wait") throw err;
        // 404, a host without the log; 400, a city without one: the sets are brought in line as before.
        log.state = "none";
        if (!(err instanceof LinkError && err.step === "no")) {
          this.home.logger("sync").warn("the city's log could not be asked about: %s", detailOf(err));
        }
      }
    })().finally(() => {
      log.asking = undefined;
    });
    return log.asking;
  }

  /**
   * Where this device starts in a log the host keeps: where it stopped before,
   * from the log's row. A device that keeps the whole log and has no copy of
   * it starts at the log's start; with `logKeep` "sets", a device that never
   * read the log starts at its head, before any set is read.
   */
  private async openLog(page: LogPage): Promise<void> {
    const log = this.s.log;
    const city = this.city();
    const named = [...new Set(page.classes)].sort();
    log.classes = new Set(named.map((c) => `${c}/`));
    log.state = "open";
    const row = this.home.store.cityLog(city);
    const kept = seqOf(row?.seq);
    // No row: no set is in line from the log yet, whatever was written of it.
    if (kept === undefined) for (const run of this.s.runs.values()) if (run.set.to === city) run.joined = false;
    const all = this.config.logKeep === "all";
    let copy: CityLogState["copy"] = all && kept !== undefined ? (row?.copy ?? "none") : "none";
    // A host fills its log again when the classes change, numbering on after the old: read on to the end once more.
    if (copy === "whole" && (row?.classes ?? []).join(" ") !== named.join(" ")) copy = "growing";
    if (all && copy === "none") {
      // The copy is made from the log's start. A set already in line gets its records again, which changes nothing.
      log.cursor = 0n;
      copy = "growing";
    } else log.cursor = kept ?? page.head;
    log.copy = copy;
    log.named = named;
    log.pulledAt = row?.syncedAt ?? 0;
    await this.keepRow();
    if (copy === "growing") void this.pull(false);
  }

  /** Writes down where this device stands in the city's log. */
  private keepRow(): Promise<void> {
    const log = this.s.log;
    const city = this.city();
    if (log.cursor === undefined) return Promise.resolve();
    return this.home.store.markSynced({
      id: logRowId(city),
      to: city,
      syncedAt: log.pulledAt,
      seq: String(log.cursor),
      ...(log.copy === "none" ? {} : { copy: log.copy }),
      classes: log.named,
    });
  }

  /** One page of the city's log after `after` (pol-log). */
  private async logPage(after: bigint, n: number): Promise<LogPage> {
    const params = new URLSearchParams({ to: this.city(), after: String(after), n: String(n) });
    // Not `always`: "not found" is a host without the log.
    const res = await this.home.link.request(`/.well-known/pol-log?${params}`);
    const answer = decode(new Uint8Array(await res.arrayBuffer()));
    const head = isMap(answer) ? seqOf(answer.head) : undefined;
    const next = isMap(answer) ? seqOf(answer.next) : undefined;
    if (!isMap(answer) || !Array.isArray(answer.recs) || !Array.isArray(answer.classes) || head === undefined) {
      throw new LinkError("broken", res.status, "the answer of pol-log is not a map with `recs`, `head` and `classes`");
    }
    if (answer.next !== undefined && next === undefined) throw new LinkError("broken", res.status, "`next` of pol-log is not a number");
    return {
      recs: answer.recs,
      blocks: isMap(answer.blocks) ? answer.blocks : {},
      head,
      next,
      classes: answer.classes.filter((c): c is string => typeof c === "string"),
    };
  }

  /**
   * Reads the city's log on from the cursor. One at a time: a call before the
   * pull going on has asked joins it, since it will see what is new; a call
   * after that gets one more pull when it ends, however many calls there are.
   * With `jitter` it first waits a moment of its own, up to `liveJitterMs`.
   * Never fails: what goes wrong is dealt with here.
   */
  private pull(jitter: boolean): Promise<void> {
    const log = this.s.log;
    const going = log.pulling;
    if (!going) return this.startPull(jitter);
    if (!going.asked) return going.done;
    if (log.next) {
      log.next.jitter ||= jitter;
      return log.next.done;
    }
    const next = { jitter, done: Promise.resolve() };
    next.done = going.done.then(() => {
      log.next = undefined;
      return this.pull(next.jitter);
    });
    log.next = next;
    return next.done;
  }

  private startPull(jitter: boolean): Promise<void> {
    const log = this.s.log;
    const pull: Pull = { asked: false, done: Promise.resolve() };
    pull.done = (async () => {
      // Every device that hears the same event hears it at the same moment: each waits a moment of its own.
      // Calls made meanwhile, from the same moment, join this pull.
      await sleep(jitter ? Math.random() * this.config.liveJitterMs : 0);
      pull.asked = true;
      await this.pullNow();
    })()
      .catch((err: unknown) => this.pullFailed(err))
      .finally(() => {
        if (log.pulling === pull) log.pulling = undefined;
        this.home.emit("sync/status");
      });
    log.pulling = pull;
    this.home.emit("sync/status");
    return pull.done;
  }

  /**
   * Takes the records of the log after the cursor, page by page, up to
   * `maxPages` pages: every one with `logKeep` "all", else those a set of the
   * log holds; the cursor moves on with each page taken whole. A pull that
   * stops at `maxPages` lists the sets of the log as cut short, and the next
   * goes on at the next tick. A copy made from the log's start is whole once
   * a pull reaches the log's end.
   */
  private async pullNow(): Promise<void> {
    const log = this.s.log;
    if (this.s.stopped || log.state !== "open" || log.cursor === undefined) return;
    // Nothing is asked while the link is down: the pull is owed, and made when the link is back.
    if (this.home.link.state === "down") {
      log.due = true;
      return;
    }
    log.due = false;
    const from = log.cursor;
    let more = false;
    try {
      for (let page = 0; page < this.config.maxPages && !this.s.stopped; page++) {
        const after = log.cursor;
        const answer = await this.logPage(after, Math.min(this.config.page, LOG_PAGE));
        const reached = answer.next ?? answer.head;
        if (reached < after) return this.startedOver(answer.head);
        const wanted = this.config.logKeep === "all" ? undefined : (header: Header) => this.fromLog(header);
        if (!(await this.takeAll(answer.recs, answer.blocks, wanted))) {
          throw new LinkError("busy", 0, "some records of the city's log could not be checked now");
        }
        log.cursor = reached;
        more = answer.next !== undefined;
        if (!more) break;
      }
    } catch (err) {
      // What was taken stays taken: the cursor is kept where it got to.
      if (log.cursor !== from) await this.keepLog(false);
      throw err;
    }
    if (more && !log.cut) {
      const most = this.config.maxPages * Math.min(this.config.page, LOG_PAGE);
      this.home.logger("sync").warn("more than %d new records in the city's log: the rest comes at the next pull (maxPages)", most);
    }
    log.cut = more;
    if (!more && log.copy === "growing") {
      log.copy = "whole";
      // Every record of every set of the log is here now, however far a set's own reading got.
      for (const run of this.s.runs.values()) if (this.serves(run.set)) run.cut = false;
    }
    log.pulledAt = Date.now();
    await this.keepLog(true);
  }

  /** Whether a set of the log holds a record of the log, whether the log keeps that set in line yet or it is being read. */
  private fromLog(header: Header): boolean {
    const record: SyncSet = { by: header.by, type: header.type, ...(header.to === undefined ? {} : { to: header.to }) };
    for (const run of this.s.runs.values()) if (!run.declined && this.serves(run.set) && covers(run.set, record)) return true;
    return false;
  }

  /** Writes down where this device stands in the log, and each set of the log; `agreed`, they agree with the host as of now. */
  private async keepLog(agreed: boolean): Promise<void> {
    await this.keepRow();
    const now = Date.now();
    for (const run of this.s.runs.values()) {
      if (!this.inLog(run)) continue;
      if (agreed) run.syncedAt = now;
      await this.keep(run);
    }
  }

  /**
   * The log ends before the cursor: it is not the log this device read (the
   * host's data started over). A device that keeps the whole log reads it
   * again from its start; one that keeps sets reads on from its head and
   * compares its sets for what it lacks of them.
   */
  private startedOver(head: bigint): void {
    const log = this.s.log;
    this.home.logger("sync").warn("the city's log ends at %s, before this device's %s: it is read again", head, log.cursor);
    if (this.config.logKeep === "all") {
      log.cursor = 0n;
      log.copy = "growing";
      void this.keepRow();
      return;
    }
    log.cursor = head;
    for (const run of this.s.runs.values()) {
      if (!this.inLog(run)) continue;
      run.comparedAt = undefined;
      this.rerun(run);
    }
  }

  /**
   * A pull that failed. One that waits is owed, and made when it can be. Any
   * other failure: the log is not used again while the page lives, and the
   * sets it kept are compared, as on a host without it.
   */
  private pullFailed(err: unknown): void {
    const log = this.s.log;
    if (err instanceof LinkError && err.step === "wait") {
      log.due = true;
      return;
    }
    this.home.logger("sync").warn("the city's log could not be read: %s; its sets are compared instead", detailOf(err));
    const kept = [...this.s.runs.values()].filter((run) => this.inLog(run));
    log.state = "none";
    log.cut = false;
    for (const run of kept) this.rerun(run);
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
      this.home.emit("sync/status");
      for (const run of this.s.runs.values()) if (covers(filter, run.set)) this.rerun(run);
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
        for await (const event of liveEvents(liveUrl(link.origin, filter), stream.ctrl.signal, opening)) this.heard(event);
      } catch {
        // The stream could not be opened or broke off: it is opened again below, after the link has looked.
      }
      const was = stream.open;
      stream.open = false;
      this.s.streams.delete(id);
      if (this.s.stopped || (stream.ctrl.signal.aborted && !stream.quiet)) return;
      // A stream that lasted is opened again at once; one that keeps ending is opened further and further apart.
      this.s.liveFailures = was && !stream.quiet && Date.now() - started > 30_000 ? 0 : this.s.liveFailures + 1;
      this.s.liveAfter = Date.now() + Math.min(30_000, 500 * 2 ** Math.min(this.s.liveFailures, 6));
      // An open stream that ended says the host may be gone; one that never opened was counted by the link already.
      if (was) link.lost();
      this.home.emit("sync/status");
    })();
  }

  /** "Software that does not hold that record compares the sets the record belongs to, or fetches the record by its CID." */
  private heard(event: LiveEvent): void {
    if (this.home.store.has(event.cid)) return;
    const record: SyncSet = { by: event.by, type: event.type, ...(event.to === undefined ? {} : { to: event.to }) };
    const runs = this.covering([record]);
    // A public record of the city, for a device that keeps the whole log, or a record of a set the log keeps
    // in line: the log is read on from where this device stopped.
    const log = this.s.log;
    const kept = this.config.logKeep === "all" && log.state === "open" && event.to === this.city() && this.isPublic(event.type);
    if (kept || runs.some((run) => this.inLog(run))) {
      void this.pull(true);
      return;
    }
    if (runs.length === 0) return;
    this.s.hints.set(event.cid, record);
    this.follow();
  }

  /** The sets this device has read that hold any of these records. */
  private covering(records: readonly SyncSet[]): Run[] {
    return [...this.s.runs.values()].filter((run) => run.syncedAt !== undefined && records.some((record) => covers(run.set, record)));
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
      const round = [...this.s.hints].filter(([cid]) => !store.has(cid));
      this.s.hints.clear();
      if (round.length === 0) continue;
      // More come than are worth fetching one by one: one comparison of each set finds them all.
      if (taken + round.length > this.config.fetchLimit) {
        taken = 0;
        await this.compareNow(round.map(([, record]) => record));
        continue;
      }
      taken += round.length;
      const missed: SyncSet[] = [];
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
  private async compareNow(records: readonly SyncSet[]): Promise<void> {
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
