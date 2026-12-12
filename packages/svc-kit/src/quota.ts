import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { type Live, readLive } from "@pol/boot/config";
import { QUOTA_GRANT_TYPE } from "@pol/contract/svc/quota";
import { type AiAccounts, AiBudget } from "./ai-budget.ts";
import { SvcFailure } from "./provider.ts";
import { StateFile } from "./state-file.ts";

/** A numeric knob that may be fixed, held in a `Volatile` box, or computed dynamically. */
export type MeterNumber = Live<number> | (() => number);

export function readMeterNumber(value: MeterNumber): number {
  return typeof value === "function" ? value() : readLive(value);
}

/** How long a meter counts before it starts again: a UTC day, a UTC month, or never. */
export type QuotaWindow = "day" | "month" | "total";

export const QUOTA_WINDOWS: readonly QuotaWindow[] = ["day", "month", "total"];

const DAY_MS = 86_400_000;

/** How many days of the daily rollup the ledger keeps. */
export const QUOTA_HISTORY_DAYS = 400;

/** How long an ended grant stays in a person's grant history, as ZuTalk keeps its own. */
export const QUOTA_GRANT_HISTORY_MS = 30 * DAY_MS;

/** The UTC day `ms` falls in, counted from 1970-01-01. */
export function utcDayOf(ms: number): number {
  return Math.floor(ms / DAY_MS);
}

/** The UTC month `ms` falls in, as year * 12 + month. */
export function utcMonthOf(ms: number): number {
  const d = new Date(ms);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
}

/** The first UTC day of the month `ms` falls in. */
export function monthStartDay(ms: number): number {
  const d = new Date(ms);
  return utcDayOf(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

/** The window `ms` falls in for `window`; 0 for a total. */
export function windowOf(window: QuotaWindow, ms: number): number {
  return window === "day" ? utcDayOf(ms) : window === "month" ? utcMonthOf(ms) : 0;
}

/** When a count of `window` starts again after `ms`; undefined for a total. */
export function nextResetMs(window: QuotaWindow, ms: number): number | undefined {
  if (window === "day") return (utcDayOf(ms) + 1) * DAY_MS;
  if (window === "month") {
    const d = new Date(ms);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  }
  return undefined;
}

/** A coordinator's grant as the host found it: it adds `amount` to the person's limit of one meter until `until`. */
export interface QuotaGrant {
  /** The CID of the record. */
  readonly id: string;
  /** The record type: pol/grant, or the service's own (talk/grant). */
  readonly type: string;
  readonly by: string;
  readonly key: string;
  readonly at: number;
  readonly to: string;
  readonly service: string;
  readonly meter: string;
  /** In the meter's unit. */
  readonly amount: number;
  readonly until: number;
}

/**
 * Counts a meter keeps itself, for a service that already has its own ledger (ZuTalk's money) or that reads its
 * use from elsewhere (stored bytes). The registry shows them; the service enforces them.
 */
export interface MeterSource {
  used(person: string, now: number): number;
  cityUsed(now: number): number;
  /** The people with a count in the current window. */
  people(now: number): Iterable<string>;
  /** Micro-dollars spent this UTC month, by `person` or by the whole city; absent when the service pays nothing outside. */
  spentMicros?(person: string | undefined, now: number): number;
  /** Grants of the service's own record type, with amounts in the meter's unit: active, or ended within `QUOTA_GRANT_HISTORY_MS`. */
  grants?(now: number): readonly QuotaGrant[];
  /** A person's limit before grants when it is not the meter's own, such as a visitor's smaller storage; coordinators' limits leave it alone. */
  baseOf?(person: string): number | undefined;
  /** The record type the service's own grants are written as. */
  readonly grantType?: string;
}

/** What a service registers: one quota of one person, in one unit, over one window. */
export interface MeterSpec {
  /** The service's name, as zu-svc lists it. */
  readonly service: string;
  /** The meter's id within the service: lowercase letters, digits and dashes. */
  readonly id: string;
  /** An English name for people, translated by the page. */
  readonly label: string;
  /** What is counted: tokens, seconds, images, posts, calls, bytes, usd-micros. */
  readonly unit: string;
  readonly window: QuotaWindow;
  /** What one person may use in a window, before grants. */
  readonly perPerson: MeterNumber;
  /** What the whole city may use in a window; none when absent. */
  readonly perCity?: MeterNumber;
  /** What one unit costs outside, in micro-dollars; absent when the service pays nothing outside. */
  readonly costMicrosPerUnit?: MeterNumber;
  /** Whether coordinators may change the limits; true when absent. */
  readonly editable?: boolean;
  readonly source?: MeterSource;
  /** Counts of a usage book from before the ledger, carried over once: `<root>/svc-usage/<city>/<book>.sqlite`, allowance `name`. */
  readonly carry?: { readonly book: string; readonly name: string };
}

/** One person's quota of one service, as the service uses it. */
export interface Meter {
  /** `<service>.<id>` */
  readonly key: string;
  readonly spec: MeterSpec;
  /** What one person may use in a window before grants: the coordinators' limit, else the code's. */
  perPerson(): number;
  /** What `person` may use in the current window: the limit in force, and their active grants. */
  limit(person: string): number;
  /** What the city may use in the current window; undefined when there is no limit. */
  cityLimit(): number | undefined;
  used(person: string): number;
  /** `full` when `person` or the city has less than `n` left; takes nothing. */
  check(person: string, n?: number): void;
  /** Takes `n` for `person` and the city when both have room, else `full` and nothing is taken. */
  take(person: string, n?: number, costMicros?: number): void;
  /** Counts `n` that were used already, room or not: an answer whose size is known only afterwards. */
  add(person: string, n: number, costMicros?: number): void;
  /** Gives back `n` taken in the current window, when the work failed. */
  giveBack(person: string, n: number, costMicros?: number): void;
}

/** A coordinator's limits for one meter, over what the code and the deploy layer give. */
export interface LimitOverride {
  readonly perPerson?: number;
  readonly perCity?: number;
}

/** Where coordinators' limits are kept. */
export interface LimitStore {
  read(): Readonly<Record<string, LimitOverride>>;
  write(all: Readonly<Record<string, LimitOverride>>): void;
}

function readLimits(value: unknown): Record<string, LimitOverride> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, LimitOverride> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (raw === null || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const perPerson = typeof o.perPerson === "number" && Number.isSafeInteger(o.perPerson) && o.perPerson >= 0 ? o.perPerson : undefined;
    const perCity = typeof o.perCity === "number" && Number.isSafeInteger(o.perCity) && o.perCity >= 0 ? o.perCity : undefined;
    out[key] = { ...(perPerson === undefined ? {} : { perPerson }), ...(perCity === undefined ? {} : { perCity }) };
  }
  return out;
}

/** Coordinators' limits in `<dir>/<city>.limits.json`, written as the other state files are. */
export function fileLimits(file: string, warn?: (message: string) => void): LimitStore {
  const state = new StateFile<Record<string, LimitOverride>>(file, { read: readLimits, empty: () => ({}), ...(warn ? { warn } : {}) });
  return { read: () => state.load(), write: (all) => state.save({ ...all }) };
}

/** Limits kept in memory, for tests. */
export function memoryLimits(): LimitStore {
  let all: Readonly<Record<string, LimitOverride>> = {};
  return {
    read: () => all,
    write: (next) => {
      all = { ...next };
    },
  };
}

const CITY_ROW = "";

/**
 * One city's quota ledger in SQLite: the count of the current window of each meter and person, and a rollup of
 * units and micro-dollars by meter, person and UTC day, kept for QUOTA_HISTORY_DAYS.
 */
export class QuotaLedger {
  private readonly db: DatabaseSync;
  private readonly getUsed: StatementSync;
  private readonly putUsed: StatementSync;
  private readonly listUsed: StatementSync;
  private readonly addDaily: StatementSync;
  private readonly subDaily: StatementSync;
  private readonly sumMicros: StatementSync;
  private readonly sumMicrosByWho: StatementSync;
  private readonly dropDaily: StatementSync;
  private readonly isCarried: StatementSync;
  private readonly markCarried: StatementSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec("pragma journal_mode = wal; pragma synchronous = normal;");
    this.db.exec(`
      create table if not exists used (meter text not null, who text not null, win integer not null, n integer not null, primary key (meter, who)) strict;
      create table if not exists daily (meter text not null, who text not null, day integer not null, n integer not null, micros integer not null, primary key (meter, who, day)) strict;
      create index if not exists daily_day on daily (day);
      create table if not exists carried (meter text primary key, at integer not null) strict;
    `);
    this.getUsed = this.db.prepare("select n from used where meter = ? and who = ? and win = ?");
    this.putUsed = this.db.prepare(
      "insert into used (meter, who, win, n) values (?, ?, ?, ?) on conflict (meter, who) do update set win = excluded.win, n = excluded.n",
    );
    this.listUsed = this.db.prepare("select who, n from used where meter = ? and win = ? and who <> '' and n > 0");
    this.addDaily = this.db.prepare(
      "insert into daily (meter, who, day, n, micros) values (?, ?, ?, ?, ?) on conflict (meter, who, day) do update set n = n + excluded.n, micros = micros + excluded.micros",
    );
    this.subDaily = this.db.prepare(
      "update daily set n = max(0, n - ?), micros = max(0, micros - ?) where meter = ? and who = ? and day = ?",
    );
    this.sumMicros = this.db.prepare(
      "select coalesce(sum(micros), 0) as m from daily where meter = ? and who = ? and day >= ? and day <= ?",
    );
    this.sumMicrosByWho = this.db.prepare(
      "select who, sum(micros) as m from daily where who <> '' and day >= ? and day <= ? group by who having m > 0",
    );
    this.dropDaily = this.db.prepare("delete from daily where day < ?");
    this.isCarried = this.db.prepare("select 1 from carried where meter = ?");
    this.markCarried = this.db.prepare("insert or ignore into carried (meter, at) values (?, ?)");
  }

  /** What `who` (empty: the city) counted in `win` of `meter`. */
  used(meter: string, who: string, win: number): number {
    const row = this.getUsed.get(meter, who, win);
    return row === undefined ? 0 : Number(row.n);
  }

  /** Everyone with a count in `win` of `meter`. */
  people(meter: string, win: number): Map<string, number> {
    const out = new Map<string, number>();
    for (const row of this.listUsed.all(meter, win)) out.set(String(row.who), Number(row.n));
    return out;
  }

  /** Changes the counts of `who` and of the city by `n` in `win`, and the rollup of `day` by `n` and `micros`, together. */
  count(meter: string, who: string, win: number, day: number, n: number, micros: number): void {
    this.tx(() => {
      for (const w of who === CITY_ROW ? [CITY_ROW] : [who, CITY_ROW]) {
        this.putUsed.run(meter, w, win, Math.max(0, this.used(meter, w, win) + n));
        if (n >= 0 && micros >= 0) this.addDaily.run(meter, w, day, n, micros);
        else this.subDaily.run(Math.max(0, -n), Math.max(0, -micros), meter, w, day);
      }
    });
  }

  /** Sets the count of `who` in `win` to zero and takes it off the city's count; the rollup keeps what was used. */
  clear(meter: string, who: string, win: number): number {
    let had = 0;
    this.tx(() => {
      had = this.used(meter, who, win);
      if (had === 0) return;
      this.putUsed.run(meter, who, win, 0);
      this.putUsed.run(meter, CITY_ROW, win, Math.max(0, this.used(meter, CITY_ROW, win) - had));
    });
    return had;
  }

  /** Micro-dollars `meter` spent from day `from` to day `to`, by `who` (empty: the city). */
  spent(meter: string, who: string, from: number, to: number): number {
    return Number(this.sumMicros.get(meter, who, from, to)?.m ?? 0);
  }

  /** Micro-dollars each person spent on every meter from day `from` to day `to`. */
  spentByPerson(from: number, to: number): Map<string, number> {
    const out = new Map<string, number>();
    for (const row of this.sumMicrosByWho.all(from, to)) out.set(String(row.who), Number(row.m));
    return out;
  }

  /** Drops the rollup of days before `day`. */
  prune(day: number): void {
    this.dropDaily.run(day);
  }

  /** Whether the counts of an older book were carried into `meter` already. */
  carried(meter: string): boolean {
    return this.isCarried.get(meter) !== undefined;
  }

  /** Carries counts of `win` into `meter` once: each count is kept only where the ledger has none yet. */
  carry(meter: string, win: number, day: number, counts: ReadonlyMap<string, number>, at: number): void {
    this.tx(() => {
      if (this.carried(meter)) return;
      for (const [who, n] of counts) {
        if (n <= 0 || this.used(meter, who, win) > 0) continue;
        this.putUsed.run(meter, who, win, n);
        this.addDaily.run(meter, who, day, n, 0);
      }
      this.markCarried.run(meter, at);
    });
  }

  aiBudget(accounts: AiAccounts, now: () => number, credits: (now: number) => readonly QuotaGrant[]) {
    return new AiBudget({ db: this.db, accounts, now, credits });
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  private tx(work: () => void): void {
    this.db.exec("begin immediate");
    try {
      work();
      this.db.exec("commit");
    } catch (err) {
      this.db.exec("rollback");
      throw err;
    }
  }
}

/** Reads the current window of allowance `name` from a usage book of before the ledger, keyed to people and the city (""). */
export function readOldBook(file: string, name: string, win: number): Map<string, number> {
  const out = new Map<string, number>();
  if (!existsSync(file)) return out;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare("select who, n from used where name = ? and win = ?").all(name, win);
    for (const row of rows) {
      const who = String(row.who);
      const n = Number(row.n);
      const person = who.startsWith("p:")
        ? who.slice(2)
        : who.startsWith("did:")
          ? who
          : who === "city" || who.startsWith("city:")
            ? CITY_ROW
            : undefined;
      if (person !== undefined && Number.isSafeInteger(n) && n > 0) out.set(person, (out.get(person) ?? 0) + n);
    }
  } catch {
    return out;
  } finally {
    db.close();
  }
  return out;
}

/** The file of the city's quota ledger, `<root>/quota/<city>.sqlite`, and of the coordinators' limits beside it. */
export function quotaFiles(
  root: string,
  city: string,
): { readonly ledger: string; readonly limits: string; readonly oldBook: (book: string) => string } {
  const safe = city.replace(/[^A-Za-z0-9._-]/g, "_");
  const dir = join(root, "quota");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return {
    ledger: join(dir, `${safe}.sqlite`),
    limits: join(dir, `${safe}.limits.json`),
    oldBook: (book) => join(root, "svc-usage", safe, `${book.replace(/[^A-Za-z0-9._-]/g, "_")}.sqlite`),
  };
}

/** One meter as the coordinators see it. */
export interface MeterView {
  readonly key: string;
  readonly service: string;
  readonly id: string;
  readonly label: string;
  readonly unit: string;
  readonly window: QuotaWindow;
  readonly perPerson: number;
  readonly perCity?: number;
  /** The limits the code and the deploy layer give, before coordinators changed them. */
  readonly basePerPerson: number;
  readonly basePerCity?: number;
  readonly overridden: boolean;
  readonly editable: boolean;
  /** The record type a grant of this meter is written as. */
  readonly grantType: string;
  readonly cityUsed: number;
  /** People at their limit now. */
  readonly full: number;
  /** Micro-dollars this UTC month; absent when the service pays nothing outside. */
  readonly monthMicros?: number;
  /** When the count starts again; absent for a total. */
  readonly resetsAt?: number;
}

/** One person's count of one meter. */
export interface PersonMeterView {
  readonly key: string;
  readonly used: number;
  readonly limit: number;
  readonly granted: number;
  readonly full: boolean;
  readonly monthMicros?: number;
}

/** One person in the coordinators' list. */
export interface PersonRow {
  readonly did: string;
  readonly resident: boolean;
  /** The meters they are at the limit of. */
  readonly full: string[];
  readonly grants: number;
  readonly monthMicros: number;
}

export interface QuotaOptions {
  readonly ai?: AiAccounts;
  readonly ledger: QuotaLedger;
  readonly limits: LimitStore;
  /** Active and expired grants of pol/grant the host found, signed by coordinators. */
  readonly grants?: (now: number) => readonly QuotaGrant[];
  /** The city's residents. */
  readonly residents?: () => ReadonlySet<string>;
  /** Where an older usage book of `book` is, to carry its counts over once. */
  readonly oldBook?: (book: string) => string;
  readonly now?: () => number;
}

function checkSpec(spec: MeterSpec): void {
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(spec.service)) throw new Error(`quota: bad service name ${spec.service}`);
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(spec.id)) throw new Error(`quota: bad meter id ${spec.id}`);
  if (!QUOTA_WINDOWS.includes(spec.window)) throw new Error(`quota: bad window ${spec.window}`);
  const ok = (n: number | undefined) => n === undefined || (Number.isSafeInteger(n) && n >= 0);
  const perPerson = readMeterNumber(spec.perPerson);
  const perCity = spec.perCity === undefined ? undefined : readMeterNumber(spec.perCity);
  if (!ok(perPerson) || !ok(perCity)) throw new Error(`quota: ${spec.service}.${spec.id} limits are whole numbers from 0`);
  if (spec.costMicrosPerUnit !== undefined && !(readMeterNumber(spec.costMicrosPerUnit) >= 0))
    throw new Error("quota: a cost is not negative");
}

/** The city's meters: registered by services, counted in one ledger, limited by code, coordinators and grants. */
export class Quota {
  readonly ai?: AiBudget;
  readonly ledger: QuotaLedger;
  private readonly limits: LimitStore;
  private readonly grantsOf: (now: number) => readonly QuotaGrant[];
  private readonly residents: () => ReadonlySet<string>;
  private readonly oldBook: ((book: string) => string) | undefined;
  readonly now: () => number;
  private readonly meters = new Map<string, Meter>();
  private prunedDay = -1;

  constructor(opts: QuotaOptions) {
    this.ledger = opts.ledger;
    this.limits = opts.limits;
    this.grantsOf = opts.grants ?? (() => []);
    this.residents = opts.residents ?? (() => new Set());
    this.oldBook = opts.oldBook;
    this.now = opts.now ?? Date.now;
    if (opts.ai) {
      this.ai = this.ledger.aiBudget(opts.ai, this.now, (now) => this.activeGrants(now));
      this.register(this.ai.meter());
    }
  }

  /** Registers a meter; the returned function takes it off the list again. Its counts stay in the ledger. */
  register(spec: MeterSpec): { readonly meter: Meter; readonly dispose: () => void } {
    checkSpec(spec);
    const key = `${spec.service}.${spec.id}`;
    if (this.meters.has(key)) throw new Error(`quota: the meter ${key} is registered already`);
    const meter = this.build(key, spec);
    this.meters.set(key, meter);
    this.carry(key, spec);
    return {
      meter,
      dispose: () => {
        if (this.meters.get(key) === meter) this.meters.delete(key);
      },
    };
  }

  /** Every registered meter, by service and id. */
  list(): Meter[] {
    return [...this.meters.values()]
      .filter((meter) => meter.key !== "ai.spend" || !this.ai || this.ai.active())
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  get(key: string): Meter | undefined {
    return this.meters.get(key);
  }

  /** Every grant now active: pol/grant and the services' own. */
  activeGrants(now = this.now()): QuotaGrant[] {
    return this.grantHistory(now).filter((g) => g.until > now);
  }

  /** Every grant active, or ended within `QUOTA_GRANT_HISTORY_MS`: pol/grant and the services' own. */
  grantHistory(now = this.now()): QuotaGrant[] {
    const since = now - QUOTA_GRANT_HISTORY_MS;
    const out = this.grantsOf(now).filter(
      (g) => g.until > since && this.meters.get(`${g.service}.${g.meter}`)?.spec.source?.grantType === undefined,
    );
    for (const m of this.meters.values()) for (const g of m.spec.source?.grants?.(now) ?? []) if (g.until > since) out.push(g);
    return out.sort((a, b) => a.until - b.until || (a.id < b.id ? -1 : 1));
  }

  /** Sets or clears coordinators' limits of a meter; undefined fields go back to the code's. */
  setLimit(key: string, next: LimitOverride): void {
    const meter = this.meters.get(key);
    if (!meter) throw new SvcFailure("none", `no meter ${key}`);
    if (meter.spec.editable === false) throw new SvcFailure("bad", `the limits of ${key} are set by the host's configuration`);
    const all = { ...this.limits.read() };
    if (next.perPerson === undefined && next.perCity === undefined) delete all[key];
    else all[key] = next;
    this.limits.write(all);
  }

  /** Clears `person`'s count of the current window of one meter, or of all that count in the ledger; answers the meters cleared. */
  reset(person: string, key?: string): string[] {
    const now = this.now();
    const out: string[] = [];
    for (const m of key === undefined ? this.meters.values() : [this.meters.get(key)]) {
      if (!m) throw new SvcFailure("none", `no meter ${key}`);
      if (m.spec.source !== undefined) {
        if (key !== undefined) throw new SvcFailure("bad", `${m.key} is counted by its service and cannot be cleared here`);
        continue;
      }
      if (this.ledger.clear(m.key, person, windowOf(m.spec.window, now)) > 0) out.push(m.key);
    }
    return out;
  }

  /** The meters with their limits, use and spending now. */
  overview(): { meters: MeterView[]; grants: number; monthMicros: number } {
    const now = this.now();
    const grants = this.activeGrants(now);
    const meters = this.list().map((m) => this.viewOf(m, now, grants));
    const monthMicros = meters.reduce((s, m) => s + (m.monthMicros ?? 0), 0);
    return { meters, grants: grants.length, monthMicros };
  }

  /** Everyone with use, spending or grants this month, and every resident; most spending first. */
  people(): PersonRow[] {
    const now = this.now();
    const grants = this.activeGrants(now);
    const residents = this.residents();
    const dids = new Set<string>(residents);
    for (const g of grants) dids.add(g.to);
    const spent = this.ledger.spentByPerson(monthStartDay(now), utcDayOf(now));
    for (const did of spent.keys()) dids.add(did);
    const meters = this.list();
    const used = new Map<string, Map<string, number>>();
    for (const m of meters) {
      const counts = m.spec.source ? this.sourceCounts(m.spec.source, now) : this.ledger.people(m.key, windowOf(m.spec.window, now));
      used.set(m.key, counts);
      for (const did of counts.keys()) dids.add(did);
    }
    for (const m of meters) for (const did of m.spec.source?.people(now) ?? []) dids.add(did);
    const rows: PersonRow[] = [];
    for (const did of dids) {
      const mine = grants.filter((g) => g.to === did);
      const full: string[] = [];
      let micros = spent.get(did) ?? 0;
      for (const m of meters) {
        const n = used.get(m.key)?.get(did) ?? 0;
        if (n > 0 && n >= this.limitOf(m, did, mine)) full.push(m.key);
        micros += m.spec.source?.spentMicros?.(did, now) ?? 0;
      }
      rows.push({ did, resident: residents.has(did), full, grants: mine.length, monthMicros: micros });
    }
    return rows.sort((a, b) => b.monthMicros - a.monthMicros || b.full.length - a.full.length || (a.did < b.did ? -1 : 1));
  }

  /** One person's count of every meter, and their grants: active, or ended within `QUOTA_GRANT_HISTORY_MS`. */
  person(did: string): { meters: PersonMeterView[]; grants: QuotaGrant[]; resident: boolean } {
    const now = this.now();
    const history = this.grantHistory(now).filter((g) => g.to === did);
    const grants = history.filter((g) => g.until > now);
    const meters = this.list().map((m): PersonMeterView => {
      const used = m.spec.source ? m.spec.source.used(did, now) : this.ledger.used(m.key, did, windowOf(m.spec.window, now));
      const limit = this.limitOf(m, did, grants);
      const granted = this.grantedOf(m, grants);
      const micros = m.spec.source?.spentMicros
        ? m.spec.source.spentMicros(did, now)
        : m.spec.costMicrosPerUnit === undefined
          ? undefined
          : this.ledger.spent(m.key, did, monthStartDay(now), utcDayOf(now));
      return {
        key: m.key,
        used,
        limit,
        granted,
        full: used > 0 && used >= limit,
        ...(micros === undefined ? {} : { monthMicros: micros }),
      };
    });
    return { meters, grants: history, resident: this.residents().has(did) };
  }

  private sourceCounts(source: MeterSource, now: number): Map<string, number> {
    const out = new Map<string, number>();
    for (const did of source.people(now)) out.set(did, source.used(did, now));
    return out;
  }

  private override(key: string): LimitOverride {
    return this.limits.read()[key] ?? {};
  }

  private grantedOf(m: Meter, grants: readonly QuotaGrant[]): number {
    let n = 0;
    for (const g of grants) if (g.service === m.spec.service && g.meter === m.spec.id) n += g.amount;
    return n;
  }

  private limitOf(m: Meter, person: string, grants: readonly QuotaGrant[]): number {
    if (m.key === "ai.spend" && this.ai) return this.ai.balance(person).limit ?? Number.MAX_SAFE_INTEGER;
    return (
      (m.spec.source?.baseOf?.(person) ?? this.override(m.key).perPerson ?? readMeterNumber(m.spec.perPerson)) +
      this.grantedOf(
        m,
        grants.filter((g) => g.to === person),
      )
    );
  }

  private viewOf(m: Meter, now: number, grants: readonly QuotaGrant[]): MeterView {
    const { spec } = m;
    const o = this.override(m.key);
    const basePerPerson = readMeterNumber(spec.perPerson);
    const basePerCity = spec.perCity === undefined ? undefined : readMeterNumber(spec.perCity);
    const perCity = o.perCity ?? basePerCity;
    const win = windowOf(spec.window, now);
    const counts = spec.source ? this.sourceCounts(spec.source, now) : this.ledger.people(m.key, win);
    let full = 0;
    for (const [did, n] of counts) if (n > 0 && n >= this.limitOf(m, did, grants)) full++;
    const monthMicros = spec.source?.spentMicros
      ? spec.source.spentMicros(undefined, now)
      : spec.costMicrosPerUnit === undefined
        ? undefined
        : this.ledger.spent(m.key, CITY_ROW, monthStartDay(now), utcDayOf(now));
    const resetsAt = nextResetMs(spec.window, now);
    return {
      key: m.key,
      service: spec.service,
      id: spec.id,
      label: spec.label,
      unit: spec.unit,
      window: spec.window,
      perPerson: o.perPerson ?? basePerPerson,
      ...(perCity === undefined ? {} : { perCity }),
      basePerPerson,
      ...(basePerCity === undefined ? {} : { basePerCity }),
      overridden: o.perPerson !== undefined || o.perCity !== undefined,
      editable: spec.editable !== false,
      grantType: spec.source?.grantType ?? QUOTA_GRANT_TYPE,
      cityUsed: spec.source ? spec.source.cityUsed(now) : this.ledger.used(m.key, CITY_ROW, win),
      full,
      ...(monthMicros === undefined ? {} : { monthMicros }),
      ...(resetsAt === undefined ? {} : { resetsAt }),
    };
  }

  private carry(key: string, spec: MeterSpec): void {
    if (!spec.carry || !this.oldBook || this.ledger.carried(key)) return;
    const now = this.now();
    const win = windowOf(spec.window, now);
    const old = readOldBook(this.oldBook(spec.carry.book), spec.carry.name, win);
    this.ledger.carry(key, win, utcDayOf(now), old, now);
  }

  private turn(now: number): void {
    const day = utcDayOf(now);
    if (day === this.prunedDay) return;
    this.prunedDay = day;
    this.ledger.prune(day - QUOTA_HISTORY_DAYS);
  }

  private build(key: string, spec: MeterSpec): Meter {
    const self = this;
    const source = spec.source;
    const counted = (what: string) => {
      if (source) throw new Error(`quota: ${key} is counted by its service; it does not ${what}`);
    };
    const costOf = (n: number, costMicros: number | undefined): number =>
      Math.round(costMicros ?? (spec.costMicrosPerUnit === undefined ? 0 : n * readMeterNumber(spec.costMicrosPerUnit)));
    const cityLimit = (): number | undefined =>
      self.override(key).perCity ?? (spec.perCity === undefined ? undefined : readMeterNumber(spec.perCity));
    const meter: Meter = {
      key,
      spec,
      perPerson: () => self.override(key).perPerson ?? readMeterNumber(spec.perPerson),
      limit: (person) =>
        self.limitOf(
          meter,
          person,
          self.activeGrants().filter((g) => g.to === person),
        ),
      cityLimit,
      used: (person) => {
        const now = self.now();
        return source ? source.used(person, now) : self.ledger.used(key, person, windowOf(spec.window, now));
      },
      check(person, n = 1) {
        const now = self.now();
        const win = windowOf(spec.window, now);
        const used = source ? source.used(person, now) : self.ledger.used(key, person, win);
        const limit = meter.limit(person);
        if (used + n > limit)
          throw new SvcFailure("full", "the allowance for this period is used up; try again later", {
            kind: "service_limit",
            scope: "personal",
            paused: limit === 0,
          });
        const cap = cityLimit();
        const cityUsed = source ? source.cityUsed(now) : self.ledger.used(key, CITY_ROW, win);
        if (cap !== undefined && cityUsed + n > cap)
          throw new SvcFailure("full", "the city's allowance for this period is used up; try again later", {
            kind: "service_limit",
            scope: "total",
            paused: cap === 0,
          });
      },
      take(person, n = 1, costMicros) {
        counted("take");
        meter.check(person, n);
        meter.add(person, n, costMicros);
      },
      add(person, n, costMicros) {
        counted("add");
        if (n <= 0 && !(costMicros && costMicros > 0)) return;
        const now = self.now();
        self.turn(now);
        self.ledger.count(key, person, windowOf(spec.window, now), utcDayOf(now), Math.max(0, n), costOf(n, costMicros));
      },
      giveBack(person, n, costMicros) {
        counted("giveBack");
        if (n <= 0) return;
        const now = self.now();
        self.ledger.count(key, person, windowOf(spec.window, now), utcDayOf(now), -n, -costOf(n, costMicros));
      },
    };
    return meter;
  }
}

/** A quota in memory with no file, for a service's tests. */
export function memoryQuota(now?: () => number, grants?: (now: number) => readonly QuotaGrant[]): Quota {
  return new Quota({ ledger: new QuotaLedger(":memory:"), limits: memoryLimits(), ...(now ? { now } : {}), ...(grants ? { grants } : {}) });
}
