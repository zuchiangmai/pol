// The city-wide catalog: one SQLite file beside the person stores that answers
// the questions which cross people (zumind 0098 left open how; this is the
// shared index it named). Each person's records and bodies stay in their own
// store (person.ts), which already answers everything asked of one person.
// What one person's store cannot answer is "everyone's records of this type
// (or this class) written to this city", "the record with this CID, whoever
// wrote it", and "who holds this body or this blob". So the catalog keeps a
// copy of every header with the columns those questions name: to, type, the
// type's class, key, at.
//
// Each index below makes one shape of question one contiguous range, already
// in the order of query answers and of Negentropy items (at, then the CID):
// a city and a type, a city and a class, a type, a class, a type and a key.
// The class is a column of its own so that `ev/*` is one range rather than a
// merge of `ev/event`, `ev/join`, ...: no order of the type alone makes every
// class contiguous (the observation behind Willow's AreaScopeIndex, Amparore
// 2026).
//
// The catalog is derived. Everything in it can be worked out again from the
// person stores, and it is: when it is new, when its layout changed, or when
// the host did not close it cleanly, since a record might then be in a person
// store and not here.

import { randomUUID } from "node:crypto";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import type { Cid, Header } from "@pol/zu";

/** Bump when the layout changes: an older catalog is rebuilt. */
const LAYOUT = "1";

const SCHEMA = `
  create table if not exists heads (
    cid      blob not null,  -- CID of the header, 36 bytes
    by_did   text not null,
    to_did   text,
    type     text not null,
    cls      text not null,  -- the type's class with its slash, "ev/" for "ev/event"
    key      text not null,
    at       integer not null,
    body_cid blob,
    header   blob not null   -- the DRISL bytes that were signed
  ) strict;
  create unique index if not exists heads_cid on heads(cid);
  create index if not exists heads_to_type on heads(to_did, type, at, cid);
  create index if not exists heads_to_cls on heads(to_did, cls, at, cid);
  create index if not exists heads_type on heads(type, at, cid);
  create index if not exists heads_cls on heads(cls, at, cid);
  create index if not exists heads_type_key on heads(type, key, at, cid);
  create index if not exists heads_body on heads(body_cid) where body_cid is not null;
  create table if not exists blob_holders (
    blob   blob not null,
    by_did text not null,
    primary key (blob, by_did)
  ) strict, without rowid;
  create table if not exists meta (k text primary key, v text not null) strict;
`;

/** What can narrow a question to the catalog. `by` is not here: one person's records are asked of their own store. */
export interface CatalogFilter {
  to?: string;
  /** A type, or a class with a star such as `ev/*`. */
  type?: string;
  key?: string;
  since?: number | bigint;
  until?: number | bigint;
}

export interface CatalogRow {
  cid: Uint8Array;
  by: string;
  at: bigint;
  header: Uint8Array;
}

/** A header with the columns a city's log keeps (city-log.ts). */
export interface CatalogHead {
  cid: Uint8Array;
  by: string;
  to: string | null;
  type: string;
  key: string;
  at: bigint;
  bodyCid: Uint8Array | null;
  header: Uint8Array;
}

function headOf(r: Record<string, unknown>): CatalogHead {
  return {
    cid: r.cid as Uint8Array,
    by: r.by_did as string,
    to: (r.to_did as string | null) ?? null,
    type: r.type as string,
    key: r.key as string,
    at: r.at as bigint,
    bodyCid: (r.body_cid as Uint8Array | null) ?? null,
    header: r.header as Uint8Array,
  };
}

/** The class of a type, with its slash: "ev/" for "ev/event". */
export function classOf(type: string): string {
  return type.slice(0, type.indexOf("/") + 1);
}

export class Catalog {
  private readonly db: DatabaseSync;
  /** Whether the catalog already held every record of the person stores when it was opened. */
  readonly whole: boolean;
  /**
   * Names this filling of the catalog: a new one each time it starts over. Within one generation
   * a header's rowid is the order the host kept it, so `mark()` says how far a reader has come.
   */
  readonly generation: string;
  /** How often records of one city and type were added or got their body, since the catalog was opened. */
  private readonly versions = new Map<string, number>();
  private readonly stmts = new Map<string, StatementSync>();

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("pragma journal_mode = wal;");
    this.db.exec(SCHEMA);
    const meta = (k: string): string | undefined => {
      const row = this.db.prepare("select v from meta where k = ?").get(k);
      return row ? String(row.v) : undefined;
    };
    this.whole = meta("layout") === LAYOUT && meta("state") === "closed";
    if (!this.whole) {
      // Started over: a catalog of an older layout, or one the host did not close.
      this.db.exec("drop table if exists heads; drop table if exists blob_holders; delete from meta;");
      this.db.exec(SCHEMA);
      this.setMeta("layout", LAYOUT);
    }
    let generation = this.whole ? meta("generation") : undefined;
    if (generation === undefined) {
      generation = randomUUID();
      this.setMeta("generation", generation);
    }
    this.generation = generation;
    this.setMeta("state", "open");
  }

  private setMeta(k: string, v: string): void {
    this.db.prepare("insert into meta (k, v) values (?, ?) on conflict (k) do update set v = excluded.v").run(k, v);
  }

  private stmt(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  private bump(to: string | null, type: string): void {
    const k = `${to ?? ""}|${type}`;
    this.versions.set(k, (this.versions.get(k) ?? 0) + 1);
  }

  /**
   * A number that changes whenever a record of this type written to this city
   * is added, or its body arrives. Something worked out from those records
   * may be kept for as long as the number stays the same.
   */
  version(to: string, type: string): number {
    return this.versions.get(`${to}|${type}`) ?? 0;
  }

  /** A header the person store has just kept for the first time. */
  add(cid: Cid, bytes: Uint8Array, h: Header): void {
    this.stmt(
      `insert into heads (cid, by_did, to_did, type, cls, key, at, body_cid, header)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (cid) do nothing`,
    ).run(cid.bytes, h.by, h.to ?? null, h.type, classOf(h.type), h.key, BigInt(h.at), h.body?.bytes ?? null, bytes);
    this.bump(h.to ?? null, h.type);
  }

  /** That a body of this person refers to these blobs. */
  holdBlobs(by: string, blobs: readonly Cid[]): void {
    const hold = this.stmt("insert into blob_holders (blob, by_did) values (?, ?) on conflict do nothing");
    for (const blob of blobs) hold.run(blob.bytes, by);
  }

  /** A body a person store has just kept, and the blobs it refers to. */
  bodyKept(by: string, body: Cid, blobs: readonly Cid[]): void {
    this.holdBlobs(by, blobs);
    for (const row of this.stmt("select distinct to_did, type from heads where body_cid = ?").all(body.bytes)) {
      this.bump((row.to_did as string | null) ?? null, row.type as string);
    }
  }

  /** The header with this CID, whoever wrote it. */
  get(cid: Cid): { by: string; header: Uint8Array } | undefined {
    const row = this.stmt("select by_did, header from heads where cid = ?").get(cid.bytes);
    return row ? { by: row.by_did as string, header: row.header as Uint8Array } : undefined;
  }

  /** Who wrote a record whose body is this one. */
  bodyHolders(body: Cid): string[] {
    return this.stmt("select distinct by_did from heads where body_cid = ?")
      .all(body.bytes)
      .map((r) => r.by_did as string);
  }

  /** Who kept a body that referred to this blob. A holder may since have dropped that body: ask their store. */
  blobHolders(blob: Cid): string[] {
    return this.stmt("select by_did from blob_holders where blob = ?")
      .all(blob.bytes)
      .map((r) => r.by_did as string);
  }

  private where(f: CatalogFilter): { sql: string; args: SQLInputValue[] } {
    const where: string[] = [];
    const args: SQLInputValue[] = [];
    if (f.to !== undefined) {
      where.push("to_did = ?");
      args.push(f.to);
    }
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

  /** Who has written records that match. */
  holders(f: CatalogFilter): string[] {
    const { sql, args } = this.where(f);
    return this.stmt(`select distinct by_did from heads where ${sql}`)
      .all(...args)
      .map((r) => r.by_did as string);
  }

  /**
   * The records that match, most recent first (greater `at`, then greater CID:
   * the order of query answers), at most `n`, after `from` when given.
   */
  recent(f: CatalogFilter, n: number, from?: { at: bigint; cid: Uint8Array }): CatalogRow[] {
    const { sql, args } = this.where(f);
    const after = from ? " and (at, cid) < (?, ?)" : "";
    if (from) args.push(from.at, from.cid);
    args.push(n);
    const s = this.stmt(`select cid, by_did, at, header from heads where ${sql}${after} order by at desc, cid desc limit ?`);
    s.setReadBigInts(true);
    return s.all(...args).map((r) => ({
      cid: r.cid as Uint8Array,
      by: r.by_did as string,
      at: r.at as bigint,
      header: r.header as Uint8Array,
    }));
  }

  /** The Negentropy items of everything that matches: `at` and the CID's SHA-256 hash; a negative `at` cannot be one. */
  items(f: CatalogFilter): { timestamp: bigint; id: Uint8Array }[] {
    const { sql, args } = this.where(f);
    const s = this.stmt(`select at, cid from heads where ${sql} and at >= 0`);
    s.setReadBigInts(true);
    return s.all(...args).map((r) => ({ timestamp: r.at as bigint, id: (r.cid as Uint8Array).subarray(4) }));
  }

  /** How far the catalog has come: the rowid of the header it kept last, 0 when it holds none. Rows are never deleted. */
  mark(): bigint {
    const s = this.stmt("select coalesce(max(rowid), 0) as m from heads");
    s.setReadBigInts(true);
    return (s.get()?.m as bigint | undefined) ?? 0n;
  }

  /** The headers kept after `mark`, in the order they were kept: what a city's log missed while it was closed. */
  *since(mark: bigint): Generator<CatalogHead> {
    const s = this.db.prepare("select cid, by_did, to_did, type, key, at, body_cid, header from heads where rowid > ? order by rowid");
    s.setReadBigInts(true);
    for (const r of s.iterate(mark)) yield headOf(r);
  }

  /** The headers written to `to` in these classes ("ev/"), oldest first (`at`, then the CID): for filling a city's log. */
  *toCity(to: string, classes: readonly string[]): Generator<CatalogHead> {
    if (classes.length === 0) return;
    const s = this.db.prepare(
      `select cid, by_did, to_did, type, key, at, body_cid, header from heads
       where to_did = ? and cls in (${classes.map(() => "?").join(", ")}) order by at, cid`,
    );
    s.setReadBigInts(true);
    for (const r of s.iterate(to, ...classes)) yield headOf(r);
  }

  /** The paths (writer, type, key) of a class that hold a record not written to `to`. */
  pathsAwayFrom(to: string, cls: string): { by: string; type: string; key: string }[] {
    return this.stmt("select distinct by_did, type, key from heads where cls = ? and (to_did is null or to_did <> ?)")
      .all(cls, to)
      .map((r) => ({ by: r.by_did as string, type: r.type as string, key: r.key as string }));
  }

  /** Runs `work` in one transaction: for filling a catalog from the person stores. */
  batch(work: () => void): void {
    this.db.exec("begin");
    try {
      work();
      this.db.exec("commit");
    } catch (err) {
      this.db.exec("rollback");
      throw err;
    }
  }

  /** Closes the catalog, marking it whole for the next start. */
  close(): void {
    if (!this.db.isOpen) return;
    this.setMeta("state", "closed");
    this.db.close();
  }
}
