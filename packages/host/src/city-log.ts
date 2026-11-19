// The city's log (zumind 0148): the originals of the city's public data,
// collected in one place for the city. An original is the record a person
// signed, its header and its body byte for byte as they arrived; the city
// signs nothing of its own here, and each person's store keeps its own copy
// as before (person.ts). The log holds the records written to the city whose
// type is of one of the city's public classes, and numbers them in the order
// the host received them (`seq`).
//
// Queries and comparisons of the city's public data are answered from here,
// bodies included, so they open no person's store; pol-log hands the log out
// as a stream from a number on, so a device asks only for what came after
// what it read last.
//
// The person stores stay the record of truth: the log is written in the same
// step as them (Storage's StoreWatch), and filled again from the catalog and
// the person stores when it is new, when its layout or its list of classes
// changed, or when the host did not close it.
//
// One thing the log alone cannot say is which record a path refers to when a
// record at that path is written somewhere else (an update or a removal to
// another city, or to none): specs/query.md applies the filter to the record
// the path refers to, whatever it is written to. Such paths are noted in
// `apart`, and a query reads them from the writer's store.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { Cid, decodeHeader, type Header, type Held } from "@pol/zu";
import { type Catalog, type CatalogHead, classOf } from "./catalog.ts";
import type { PersonStore } from "./person.ts";

/** Bump when the layout changes: an older log is filled again. */
const LAYOUT = "1";

/** A class as the city's config names it: "ev", the part of a type before its slash. */
export const CLASS_NAME = /^[a-z][a-z0-9-]{0,31}$/;

const SCHEMA = `
  create table if not exists log (
    seq       integer primary key autoincrement,  -- the order the host received it
    cid       blob not null,     -- CID of the header, 36 bytes
    by_did    text not null,
    type      text not null,
    cls       text not null,     -- the type's class with its slash, "ev/" for "ev/event"
    key       text not null,
    at        integer not null,
    body_cid  blob,              -- null for a removal
    header    blob not null,     -- the DRISL bytes that were signed
    body      blob,              -- the body's DRISL bytes: null until it arrives, for a removal, and once discarded
    body_gone integer not null default 0, -- the body was discarded because a removal follows this record
    got       integer            -- when the host received it, in ms; null when not known (filled or repaired from the catalog)
  ) strict;
  create unique index if not exists log_cid on log(cid);
  create index if not exists log_cls on log(cls, at, cid);
  create index if not exists log_type on log(type, at, cid);
  create index if not exists log_type_key on log(type, key, at, cid);
  create index if not exists log_cls_seq on log(cls, seq);
  create index if not exists log_type_seq on log(type, seq);
  create index if not exists log_path on log(by_did, type, key);
  create index if not exists log_body on log(body_cid) where body_cid is not null;
  create index if not exists log_waiting on log(by_did) where body is null and body_gone = 0 and body_cid is not null;
  -- Paths of the log that also hold a record written somewhere else.
  create table if not exists apart (
    by_did text not null,
    type   text not null,
    key    text not null,
    primary key (by_did, type, key)
  ) strict, without rowid;
  create table if not exists meta (k text primary key, v text not null) strict;
`;

/** Where a log is filled from: the catalog's headers and the person stores' bodies. */
export interface LogSource {
  readonly catalog: Catalog;
  existing(did: string): PersonStore | undefined;
}

/** What narrows a question to the log; `to` is the log's city. */
export interface LogFilter {
  /** A type, or a class with a star such as `ev/*`. */
  type?: string;
  key?: string;
  since?: number | bigint;
  until?: number | bigint;
}

export interface LogRow {
  seq: bigint;
  cid: Uint8Array;
  by: string;
  type: string;
  key: string;
  at: bigint;
  bodyCid: Uint8Array | null;
  header: Uint8Array;
  body: Uint8Array | null;
  /** When the host received it, in ms: null for a row filled or repaired from the catalog, where that is not known. */
  got: number | null;
}

/** How a log came to be whole when it was opened. */
export type LogOpening =
  /** New, or its layout or list of classes changed: filled from the catalog. */
  | "filled"
  /** The host did not close it, or the catalog started over: what it lacked was added. */
  | "repaired"
  /** Closed cleanly: only what came while it was closed was added. */
  | "kept";

const COLUMNS = "seq, cid, by_did, type, key, at, body_cid, header, body, got";

function rowOf(r: Record<string, unknown>): LogRow {
  return {
    seq: r.seq as bigint,
    cid: r.cid as Uint8Array,
    by: r.by_did as string,
    type: r.type as string,
    key: r.key as string,
    at: r.at as bigint,
    bodyCid: (r.body_cid as Uint8Array | null) ?? null,
    header: r.header as Uint8Array,
    body: (r.body as Uint8Array | null) ?? null,
    got: r.got === null || r.got === undefined ? null : Number(r.got),
  };
}

/** The classes of a config, each checked, without repeats, in one order. */
export function normalClasses(classes: readonly string[]): string[] {
  for (const c of classes) if (!CLASS_NAME.test(c)) throw new Error(`${JSON.stringify(c)} is not a class such as "ev"`);
  return [...new Set(classes)].sort();
}

export class CityLog {
  readonly did: string;
  /** The city's public classes, as its config names them: "ev". */
  readonly classes: readonly string[];
  readonly opened: LogOpening;
  private readonly db: DatabaseSync;
  private readonly source: LogSource;
  /** The classes with their slash, as the `cls` column has them: "ev/". */
  private readonly cls: ReadonlySet<string>;
  private readonly stmts = new Map<string, StatementSync>();

  constructor(path: string, did: string, classes: readonly string[], source: LogSource) {
    this.did = did;
    this.classes = normalClasses(classes);
    this.cls = new Set(this.classes.map((c) => `${c}/`));
    this.source = source;
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("pragma journal_mode = wal;");
    this.db.exec(SCHEMA);
    // A log made before `got` existed: the column is added, its rows' times unknown.
    if (
      !this.db
        .prepare("pragma table_info(log)")
        .all()
        .some((c) => c.name === "got")
    )
      this.db.exec("alter table log add column got integer");
    const meta = (k: string): string | undefined => {
      const row = this.db.prepare("select v from meta where k = ?").get(k);
      return row ? String(row.v) : undefined;
    };
    const catalog = source.catalog;
    if (meta("layout") !== LAYOUT || meta("classes") !== JSON.stringify(this.classes)) {
      this.startOver();
      this.batch(() => this.fill());
      this.opened = "filled";
    } else if (meta("state") !== "closed" || meta("catalog") !== catalog.generation) {
      this.batch(() => this.repair());
      this.opened = "repaired";
    } else {
      this.batch(() => this.catchUp(BigInt(meta("mark") ?? "0")));
      this.opened = "kept";
    }
    this.setMeta("state", "open");
  }

  private setMeta(k: string, v: string): void {
    this.db.prepare("insert into meta (k, v) values (?, ?) on conflict (k) do update set v = excluded.v").run(k, v);
  }

  private stmt(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      s.setReadBigInts(true);
      this.stmts.set(sql, s);
    }
    return s;
  }

  private batch(work: () => void): void {
    this.db.exec("begin");
    try {
      work();
      this.db.exec("commit");
    } catch (err) {
      this.db.exec("rollback");
      throw err;
    }
  }

  /**
   * Empties the log for a new layout or list of classes. Numbering goes on
   * after the highest number given before, so that a reader who remembers
   * where it stopped reads the new log from its start and skips nothing.
   */
  private startOver(): void {
    const last = this.db.prepare("select seq from sqlite_sequence where name = 'log'").get();
    this.db.exec("drop table if exists log; drop table if exists apart; delete from meta;");
    this.db.exec(SCHEMA);
    if (last) this.db.prepare("insert into sqlite_sequence (name, seq) values ('log', ?)").run(last.seq as number);
    this.setMeta("layout", LAYOUT);
    this.setMeta("classes", JSON.stringify(this.classes));
  }

  /** Whether a type is of one of the city's public classes. */
  takes(type: string): boolean {
    return this.cls.has(classOf(type));
  }

  /** Whether a query's `type`, a type or a class with a star, lies within the city's public classes. */
  covers(type: string): boolean {
    return type.endsWith("/*") ? this.cls.has(type.slice(0, -1)) : this.takes(type);
  }

  // ------------------------------------------------------------------ writing

  /** Appends a record, its body and whether it was discarded as its writer's store has them. False when held already. */
  private append(
    cid: Uint8Array,
    by: string,
    type: string,
    key: string,
    at: bigint,
    bodyCid: Uint8Array | null,
    header: Uint8Array,
    got: number | null = null,
  ): boolean {
    let body: Uint8Array | null = null;
    let gone = 0;
    if (bodyCid) {
      const store = this.source.existing(by);
      if (store?.isGone(Cid.fromBytes(cid))) gone = 1;
      else body = store?.getBody(Cid.fromBytes(bodyCid)) ?? null;
    }
    const res = this.stmt(
      `insert into log (cid, by_did, type, cls, key, at, body_cid, header, body, body_gone, got)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (cid) do nothing`,
    ).run(cid, by, type, classOf(type), key, at, bodyCid, header, body, gone, got);
    return Number(res.changes) > 0;
  }

  private appendHead(h: CatalogHead): boolean {
    return this.append(h.cid, h.by, h.type, h.key, h.at, h.bodyCid, h.header);
  }

  private hasPath(by: string, type: string, key: string): boolean {
    return this.stmt("select 1 from log where by_did = ? and type = ? and key = ? limit 1").get(by, type, key) !== undefined;
  }

  private setApart(by: string, type: string, key: string): void {
    this.stmt("insert into apart (by_did, type, key) values (?, ?, ?) on conflict do nothing").run(by, type, key);
  }

  /** Whether a path of the log also holds a record written somewhere else: then its writer's store says what it refers to. */
  isApart(by: string, type: string, key: string): boolean {
    return this.stmt("select 1 from apart where by_did = ? and type = ? and key = ?").get(by, type, key) !== undefined;
  }

  /** Notes a path as apart when a header of a public class not written to the city lands on a path of the log. */
  private noteAway(by: string, type: string, key: string): void {
    if (this.hasPath(by, type, key)) this.setApart(by, type, key);
  }

  /** A header a person store has just kept for the first time, whoever it is written to. */
  headerKept(store: PersonStore, cid: Cid, bytes: Uint8Array, h: Header): void {
    if (!this.takes(h.type)) return;
    if (h.to !== this.did) {
      this.noteAway(h.by, h.type, h.key);
      return;
    }
    this.append(cid.bytes, h.by, h.type, h.key, BigInt(h.at), h.body?.bytes ?? null, bytes, Date.now());
    if (store.hasAwayFrom(h.type, h.key, this.did)) this.setApart(h.by, h.type, h.key);
  }

  /** A body a person store has just kept: the records of that person waiting for it get it, unless theirs was discarded. */
  bodyKept(by: string, body: Cid, bytes: Uint8Array): void {
    this.stmt("update log set body = ? where body_cid = ? and by_did = ? and body is null and body_gone = 0").run(bytes, body.bytes, by);
  }

  /** The bodies of these records were discarded after a removal (zumind 0053). */
  discarded(records: readonly Cid[]): void {
    const mark = this.stmt("update log set body = null, body_gone = 1 where cid = ? and body_cid is not null");
    for (const cid of records) mark.run(cid.bytes);
  }

  // ------------------------------------------------------- filling and repair

  /** Every record written to the city in its public classes, oldest first: the best order of receipt the host still knows. */
  private fill(): void {
    for (const h of this.source.catalog.toCity(this.did, [...this.cls])) this.appendHead(h);
    this.findApart();
  }

  /** After a host that did not close the log: what it lacks is added, and bodies are brought in line with the person stores. */
  private repair(): void {
    this.fill();
    const writers = this.stmt("select distinct by_did from log where body_cid is not null")
      .all()
      .map((r) => r.by_did as string);
    for (const by of writers) this.discarded(this.source.existing(by)?.discarded() ?? []);
    this.fillWaiting();
  }

  /** After a clean close: the headers the host kept since, in the order it kept them, and the bodies that came meanwhile. */
  private catchUp(mark: bigint): void {
    for (const h of this.source.catalog.since(mark)) {
      if (!this.takes(h.type)) continue;
      if (h.to !== this.did) {
        this.noteAway(h.by, h.type, h.key);
        this.alignPath(h.by, h.type, h.key);
        continue;
      }
      this.appendHead(h);
      if (this.source.existing(h.by)?.hasAwayFrom(h.type, h.key, this.did)) this.setApart(h.by, h.type, h.key);
      // A removal discards bodies of earlier records at its path.
      if (h.bodyCid === null) this.alignPath(h.by, h.type, h.key);
    }
    this.fillWaiting();
  }

  /** The paths of the log that also hold a record written somewhere else, from the catalog. */
  private findApart(): void {
    for (const cls of this.cls) {
      for (const p of this.source.catalog.pathsAwayFrom(this.did, cls)) this.noteAway(p.by, p.type, p.key);
    }
  }

  /** Marks the bodies at a path that the writer's store has discarded. */
  private alignPath(by: string, type: string, key: string): void {
    const store = this.source.existing(by);
    if (!store) return;
    const rows = this.stmt("select cid from log where by_did = ? and type = ? and key = ? and body is not null").all(by, type, key);
    this.discarded(rows.map((r) => Cid.fromBytes(r.cid as Uint8Array)).filter((cid) => store.isGone(cid)));
  }

  /** Records still waiting for a body: from their writer's store, if it has the body now, or marked if it discarded it. */
  private fillWaiting(): void {
    const waiting = this.stmt("select cid, by_did, body_cid from log where body is null and body_gone = 0 and body_cid is not null").all();
    for (const r of waiting) {
      const store = this.source.existing(r.by_did as string);
      if (!store) continue;
      const cid = Cid.fromBytes(r.cid as Uint8Array);
      if (store.isGone(cid)) {
        this.discarded([cid]);
        continue;
      }
      const bytes = store.getBody(Cid.fromBytes(r.body_cid as Uint8Array));
      if (bytes) this.stmt("update log set body = ? where cid = ?").run(bytes, cid.bytes);
    }
  }

  // ------------------------------------------------------------------ reading

  private where(f: LogFilter): { sql: string; args: SQLInputValue[] } {
    const where: string[] = [];
    const args: SQLInputValue[] = [];
    if (f.type?.endsWith("/*")) {
      where.push("cls = ?");
      args.push(f.type.slice(0, -1));
    } else if (f.type !== undefined) {
      where.push("type = ?");
      args.push(f.type);
    }
    if (f.key !== undefined) {
      where.push("key = ?");
      args.push(f.key);
    }
    if (f.since !== undefined) {
      where.push("at >= ?");
      args.push(BigInt(f.since));
    }
    if (f.until !== undefined) {
      where.push("at < ?");
      args.push(BigInt(f.until));
    }
    return { sql: where.length ? where.join(" and ") : "1", args };
  }

  /**
   * The records that match, most recent first (greater `at`, then greater CID:
   * the order of query answers), at most `n`, after `from` when given.
   */
  recent(f: LogFilter, n: number, from?: { at: bigint; cid: Uint8Array }): LogRow[] {
    const { sql, args } = this.where(f);
    const after = from ? " and (at, cid) < (?, ?)" : "";
    if (from) args.push(from.at, from.cid);
    args.push(n);
    return this.stmt(`select ${COLUMNS} from log where ${sql}${after} order by at desc, cid desc limit ?`)
      .all(...args)
      .map(rowOf);
  }

  /** Every record of the log at one path. */
  atPath(by: string, type: string, key: string): Held[] {
    return this.stmt("select cid, header from log where by_did = ? and type = ? and key = ?")
      .all(by, type, key)
      .map((r) => {
        const header = decodeHeader(r.header as Uint8Array);
        if (typeof header === "string") throw new Error(`stored header no longer decodes: ${header}`);
        return { cid: Cid.fromBytes(r.cid as Uint8Array), header };
      });
  }

  /**
   * A body of this writer, as their store would give it: the body a record of
   * the log keeps. A record whose body was discarded may still be answered with
   * it while another record of the same writer keeps the same body.
   */
  body(row: Pick<LogRow, "by" | "bodyCid" | "body">): Uint8Array | undefined {
    if (row.body) return row.body;
    if (!row.bodyCid) return undefined;
    const r = this.stmt("select body from log where body_cid = ? and by_did = ? and body is not null limit 1").get(row.bodyCid, row.by);
    return r ? (r.body as Uint8Array) : undefined;
  }

  /** The Negentropy items of everything that matches: `at` and the CID's SHA-256 hash; a negative `at` cannot be one. */
  items(f: LogFilter): { timestamp: bigint; id: Uint8Array }[] {
    const { sql, args } = this.where(f);
    return this.stmt(`select at, cid from log where ${sql} and at >= 0`)
      .all(...args)
      .map((r) => ({ timestamp: r.at as bigint, id: (r.cid as Uint8Array).subarray(4) }));
  }

  /** The records numbered after `seq`, in the order received, at most `n`; of one type or class (`ev/*`) when given. */
  after(seq: bigint, n: number, type?: string): LogRow[] {
    if (type === undefined) return this.stmt(`select ${COLUMNS} from log where seq > ? order by seq limit ?`).all(seq, n).map(rowOf);
    const column = type.endsWith("/*") ? "cls" : "type";
    const value = type.endsWith("/*") ? type.slice(0, -1) : type;
    return this.stmt(`select ${COLUMNS} from log where ${column} = ? and seq > ? order by seq limit ?`).all(value, seq, n).map(rowOf);
  }

  /** The highest number given to a record of the log; 0 when it holds none. */
  head(): bigint {
    return (this.stmt("select coalesce(max(seq), 0) as m from log").get()?.m as bigint | undefined) ?? 0n;
  }

  /** Closes the log, marking it whole up to where the catalog is now, for the next start. */
  close(): void {
    if (!this.db.isOpen) return;
    this.setMeta("catalog", this.source.catalog.generation);
    this.setMeta("mark", String(this.source.catalog.mark()));
    this.setMeta("state", "closed");
    this.db.close();
  }
}
