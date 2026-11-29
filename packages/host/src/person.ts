import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import {
  type BlobRef,
  Cid,
  DecodeError,
  decode,
  decodeHeader,
  findBlobRefs,
  type Header,
  type Held,
  HOLD_BACK_MS,
  isHeldBack,
  type Lookup,
  resolvePath,
} from "@pol/zu";
import type { Catalog } from "./catalog.ts";

/** `actors/<first two hex digits of sha256(did)>/<did>`, the layout of the atproto PDS. */
export function personDir(root: string, did: string): string {
  const prefix = createHash("sha256").update(did).digest("hex").slice(0, 2);
  return join(root, "actors", prefix, did);
}

const SCHEMA_VERSION = 1;

const SCHEMA = `
  create table if not exists records (
    cid       blob primary key,  -- CID of the header, 36 bytes
    type      text not null,
    key       text not null,
    to_did    text,              -- the header's "to"
    at        integer not null,  -- the header's "at"; SQLite integers are signed 64-bit, as in Zu
    header    blob not null,     -- the DRISL bytes that were signed and hashed
    body_cid  blob,              -- null for a removal
    body_gone integer not null default 0  -- body discarded because a removal follows this record
  ) strict;
  create index if not exists records_path on records(type, key);
  create index if not exists records_recent on records(at desc, cid desc);
  create index if not exists records_body on records(body_cid);
  create table if not exists bodies (
    cid   blob primary key,
    bytes blob not null
  ) strict;
  -- The blob references in each held body (specs/blob.md), found once when the
  -- body is stored, and gone with the body.
  create table if not exists blob_refs (
    body_cid blob not null references bodies(cid) on delete cascade,
    blob_cid blob not null,
    size     integer not null,  -- the largest size the body states for it
    primary key (body_cid, blob_cid)
  ) strict;
  create index if not exists blob_refs_blob on blob_refs(blob_cid);
  pragma user_version = ${SCHEMA_VERSION};
`;

export interface Filter {
  by?: string;
  to?: string;
  /** A type, or a class with a star such as `ev/*`. */
  type?: string;
  key?: string;
  since?: number | bigint;
  until?: number | bigint;
}

/** How far a store has got: its largest rowid and its number of headers. */
export interface Extent {
  readonly top: number;
  readonly n: number;
}

/** A header as this store kept it, with its place in the order kept. */
export interface KeptRow {
  readonly seq: number;
  readonly cid: Cid;
  readonly bytes: Uint8Array;
  readonly header: Header;
}

/** What a person store asks of the storage that holds it (storage.ts). */
export interface StoreRoom {
  readonly catalog: Catalog;
  /** The store is used now: it is open, and the most recently used. */
  use(store: PersonStore): void;
  /** Runs `work` as one write: each database it writes to commits once, the catalog last. */
  write<T>(work: () => T): T;
  /** Inside a write: the store's changes are part of it. */
  enlist(store: PersonStore): void;
  /** A header the store kept for the first time, `seq` its rowid. */
  added(store: PersonStore, cid: Cid, bytes: Uint8Array, header: Header, seq: number): void;
}

/** The blob references in a stored body. A body that is not DRISL (ciphertext, say) has none the host can read. */
function blobRefsOf(bytes: Uint8Array): BlobRef[] {
  try {
    return findBlobRefs(decode(bytes));
  } catch (err) {
    if (err instanceof DecodeError) return [];
    throw err;
  }
}

/**
 * One person's store: a folder named after the DID holding one SQLite file (zumind 0098). It keeps every header it
 * accepted, the bodies it holds, and marks the bodies it discarded after a removal; for each held body, the blobs it
 * refers to. A header's rowid is its place in the order kept: rows are only added, so the largest rowid and the row
 * count say how far the catalog has taken the store in (storage.ts). The database is open only while the storage
 * keeps it among the recently used; any use opens it again.
 */
export class PersonStore {
  readonly did: string;
  private readonly file: string;
  private readonly room: StoreRoom | undefined;
  private db: DatabaseSync | undefined;
  private readonly stmts = new Map<string, StatementSync>();
  private held = 0;

  /** Without a room the store stands alone: no catalog is told of what it keeps, and each write is its own transaction. */
  constructor(root: string, did: string, room?: StoreRoom) {
    this.did = did;
    this.room = room;
    const dir = personDir(root, did);
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "store.sqlite");
    this.conn();
  }

  /** Whether the database is open now. */
  get isOpen(): boolean {
    return this.db !== undefined;
  }

  /** Closes the database unless a transaction or an iteration holds it; false when one does. Any later use opens it again. */
  shut(): boolean {
    if (this.held > 0) return false;
    this.close();
    return true;
  }

  close(): void {
    this.stmts.clear();
    this.db?.close();
    this.db = undefined;
  }

  private conn(): DatabaseSync {
    this.room?.use(this);
    if (this.db) return this.db;
    const db = new DatabaseSync(this.file);
    db.exec("pragma journal_mode = wal; pragma synchronous = normal; pragma foreign_keys = on;");
    if (Number(db.prepare("pragma user_version").get()?.user_version ?? 0) < SCHEMA_VERSION) db.exec(SCHEMA);
    this.db = db;
    return db;
  }

  private stmt(sql: string): StatementSync {
    const db = this.conn();
    let s = this.stmts.get(sql);
    if (!s) {
      s = db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  /** For the room's write: this store's transaction begins. */
  begin(): void {
    this.conn().exec("begin");
    this.held++;
  }

  /** For the room's write: this store's transaction is committed. */
  commit(): void {
    this.conn().exec("commit");
    this.held--;
  }

  /** For the room's write: this store's transaction is undone, if it is still open. */
  rollback(): void {
    const db = this.db;
    this.held--;
    if (db?.isTransaction) db.exec("rollback");
  }

  private write<T>(work: () => T): T {
    const room = this.room;
    if (room)
      return room.write(() => {
        room.enlist(this);
        return work();
      });
    this.begin();
    let out: T;
    try {
      out = work();
    } catch (err) {
      this.rollback();
      throw err;
    }
    this.commit();
    return out;
  }

  private header(bytes: Uint8Array): Header {
    const h = decodeHeader(bytes);
    if (typeof h === "string") throw new Error(`stored header no longer decodes: ${h}`);
    return h;
  }

  private asHeld(row: Record<string, unknown>): Held {
    return { cid: Cid.fromBytes(row.cid as Uint8Array), header: this.header(row.header as Uint8Array) };
  }

  get(cid: Cid): Header | undefined {
    const row = this.stmt("select header from records where cid = ?").get(cid.bytes);
    return row ? this.header(row.header as Uint8Array) : undefined;
  }

  /** The bytes of a held header, as they were signed and hashed. */
  headerBytes(cid: Cid): Uint8Array | undefined {
    const row = this.stmt("select header from records where cid = ?").get(cid.bytes);
    return row ? (row.header as Uint8Array) : undefined;
  }

  /** Stores a header that has been verified. Returns false when it was held already. */
  put(cid: Cid, bytes: Uint8Array, h: Header): boolean {
    return this.write(() => {
      const res = this.stmt(
        "insert into records (cid, type, key, to_did, at, header, body_cid) values (?, ?, ?, ?, ?, ?, ?) on conflict (cid) do nothing",
      ).run(cid.bytes, h.type, h.key, h.to ?? null, BigInt(h.at), bytes, h.body?.bytes ?? null);
      const isNew = Number(res.changes) > 0;
      if (isNew) this.room?.added(this, cid, bytes, h, Number(res.lastInsertRowid));
      return isNew;
    });
  }

  /** Re-evaluates `resolvePath` for `(type, key)` at `nowMs` and updates `catalog.current` and `held_back_paths`. */
  syncCurrentPath(type: string, key: string, lookup: Lookup, nowMs = Date.now()): void {
    const catalog = this.room?.catalog;
    if (!catalog) return;
    const nowInt = Math.trunc(nowMs);
    const s = this.stmt("select cid, at, header from records where type = ? and key = ?");
    s.setReadBigInts(true);
    const rows = s.all(type, key);
    const byId = new Map<string, Uint8Array>();
    const held: Held[] = [];
    let minFutureAt: bigint | undefined;
    for (const row of rows) {
      const rowAt = row.at as bigint;
      if (isHeldBack(rowAt, nowInt)) {
        if (minFutureAt === undefined || rowAt < minFutureAt) minFutureAt = rowAt;
        continue;
      }
      const cid = Cid.fromBytes(row.cid as Uint8Array);
      const bytes = row.header as Uint8Array;
      byId.set(cid.toString(), bytes);
      held.push({ cid, header: this.header(bytes) });
    }
    catalog.setHeldBackPath(this.did, type, key, minFutureAt !== undefined ? minFutureAt - BigInt(HOLD_BACK_MS) : undefined);
    const activeLookup: Lookup = (id) => {
      const h = lookup(id);
      return h && !isHeldBack(h.at, nowInt) ? h : undefined;
    };
    const { refersTo } = resolvePath(held, activeLookup);
    if (refersTo && refersTo.header.body !== null) {
      const bytes = byId.get(refersTo.cid.toString());
      if (bytes) {
        catalog.setCurrent(this.did, type, key, { cid: refersTo.cid, header: refersTo.header, bytes });
        return;
      }
    }
    catalog.setCurrent(this.did, type, key, undefined);
  }

  /** Records at `(type, key)` whose `at` lies in `[minAt, maxAt]`, oldest first. */
  maturedAtPath(type: string, key: string, minAt: bigint, maxAt: bigint): Held[] {
    return this.stmt("select cid, header from records where type = ? and key = ? and at >= ? and at <= ? order by at asc, cid asc")
      .all(type, key, minAt, maxAt)
      .map((row) => this.asHeld(row));
  }

  /** How far this store has got: what the catalog compares with what it has taken in. */
  extent(): Extent {
    const row = this.stmt("select coalesce(max(rowid), 0) as top, count(*) as n from records").get();
    return { top: Number(row?.top ?? 0), n: Number(row?.n ?? 0) };
  }

  /** The headers kept after `seq`, in the order kept: for bringing the catalog up to this store. */
  *keptAfter(seq: number): Generator<KeptRow> {
    this.held++;
    try {
      for (const row of this.stmt("select rowid, cid, header from records where rowid > ? order by rowid").iterate(seq)) {
        const bytes = row.header as Uint8Array;
        yield { seq: Number(row.rowid), cid: Cid.fromBytes(row.cid as Uint8Array), bytes, header: this.header(bytes) };
      }
    } finally {
      this.held--;
    }
  }

  /** Every header this store holds, as it was signed. */
  *headers(): Generator<{ cid: Cid; bytes: Uint8Array; header: Header }> {
    for (const { cid, bytes, header } of this.keptAfter(0)) yield { cid, bytes, header };
  }

  /** Every path this store holds a record at. */
  paths(): { type: string; key: string }[] {
    return this.stmt("select distinct type, key from records")
      .all()
      .map((row) => ({ type: row.type as string, key: row.key as string }));
  }

  /** Every record held at one path of this person. */
  atPath(type: string, key: string): Held[] {
    return this.stmt("select cid, header from records where type = ? and key = ?")
      .all(type, key)
      .map((row) => this.asHeld(row));
  }

  /** The records matching a filter (not `by`, which is this store), most recent first. */
  select(filter: Filter): Held[] {
    const { where, args } = this.where(filter);
    const sql = `select cid, header from records${where.length ? ` where ${where.join(" and ")}` : ""} order by at desc, cid desc`;
    return this.stmt(sql)
      .all(...args)
      .map((row) => this.asHeld(row));
  }

  /**
   * The `at` and the CID's SHA-256 hash of every record matching a filter (not `by`), replaced and
   * removed ones included: the items of a comparison (specs/sync.md "The Set", "The Items"). Headers
   * are not decoded. A record whose `at` is negative cannot be a Negentropy item and is left out.
   */
  items(filter: Filter): { timestamp: bigint; id: Uint8Array }[] {
    const { where, args } = this.where(filter);
    where.push("at >= 0");
    const stmt = this.stmt(`select at, cid from records where ${where.join(" and ")}`);
    stmt.setReadBigInts(true);
    return stmt.all(...args).map((row) => ({ timestamp: row.at as bigint, id: (row.cid as Uint8Array).subarray(4) }));
  }

  private where(filter: Filter): { where: string[]; args: SQLInputValue[] } {
    const where: string[] = [];
    const args: SQLInputValue[] = [];
    if (filter.to !== undefined) {
      where.push("to_did = ?");
      args.push(filter.to);
    }
    if (filter.type?.endsWith("/*")) {
      const cls = filter.type.slice(0, -1);
      where.push("substr(type, 1, ?) = ?");
      args.push(cls.length, cls);
    } else if (filter.type !== undefined) {
      where.push("type = ?");
      args.push(filter.type);
    }
    if (filter.key !== undefined) {
      where.push("key = ?");
      args.push(filter.key);
    }
    if (filter.since !== undefined) {
      where.push("at >= ?");
      args.push(BigInt(filter.since));
    }
    if (filter.until !== undefined) {
      where.push("at < ?");
      args.push(BigInt(filter.until));
    }
    return { where, args };
  }

  hasBody(bodyCid: Cid): boolean {
    return this.stmt("select 1 from bodies where cid = ?").get(bodyCid.bytes) !== undefined;
  }

  getBody(bodyCid: Cid): Uint8Array | undefined {
    const row = this.stmt("select bytes from bodies where cid = ?").get(bodyCid.bytes);
    return row ? (row.bytes as Uint8Array) : undefined;
  }

  putBody(bodyCid: Cid, bytes: Uint8Array): void {
    const sizes = new Map<string, { cid: Cid; size: bigint }>();
    for (const ref of blobRefsOf(bytes)) {
      const id = ref.ref.toString();
      const size = BigInt(ref.size);
      if ((sizes.get(id)?.size ?? -1n) < size) sizes.set(id, { cid: ref.ref, size });
    }
    this.write(() => {
      const res = this.stmt("insert into bodies (cid, bytes) values (?, ?) on conflict (cid) do nothing").run(bodyCid.bytes, bytes);
      if (Number(res.changes) === 0) return;
      const index = this.stmt("insert into blob_refs (body_cid, blob_cid, size) values (?, ?, ?) on conflict do nothing");
      for (const { cid, size } of sizes.values()) index.run(bodyCid.bytes, cid.bytes, size);
      this.room?.catalog.bodyKept(
        this.did,
        bodyCid,
        [...sizes.values()].map((x) => x.cid),
      );
    });
  }

  /** The records whose body is held and refers to this blob, with the size the body states for it. */
  referring(blob: Cid): { cid: Cid; type: string; key: string; size: bigint }[] {
    const query = this.stmt(
      `select r.cid, r.type, r.key, b.size from records r join blob_refs b on b.body_cid = r.body_cid
       where b.blob_cid = ? and r.body_gone = 0`,
    );
    query.setReadBigInts(true);
    return query.all(blob.bytes).map((row) => ({
      cid: Cid.fromBytes(row.cid as Uint8Array),
      type: row.type as string,
      key: row.key as string,
      size: row.size as bigint,
    }));
  }

  /** The blobs the held bodies of these records refer to. */
  blobsOf(records: Cid[]): Cid[] {
    const query = this.stmt("select b.blob_cid from records r join blob_refs b on b.body_cid = r.body_cid where r.cid = ?");
    const out = new Map<string, Cid>();
    for (const record of records) {
      for (const row of query.all(record.bytes)) {
        const cid = Cid.fromBytes(row.blob_cid as Uint8Array);
        out.set(cid.toString(), cid);
      }
    }
    return [...out.values()];
  }

  /** Every blob a held body of this person refers to, whether or not the host holds the blob. */
  referredBlobs(): Cid[] {
    return this.stmt("select distinct blob_cid from blob_refs")
      .all()
      .map((row) => Cid.fromBytes(row.blob_cid as Uint8Array));
  }

  /** Whether a record held here refers to this body, and the body is neither held nor discarded. */
  wants(bodyCid: Cid): boolean {
    const row = this.stmt("select 1 from records where body_cid = ? and body_gone = 0").get(bodyCid.bytes);
    return row !== undefined && !this.hasBody(bodyCid);
  }

  isGone(cid: Cid): boolean {
    const row = this.stmt("select body_gone from records where cid = ?").get(cid.bytes);
    return row !== undefined && Number(row.body_gone) === 1;
  }

  /**
   * After a removal: mark the bodies of these records as discarded, and delete
   * each body that no record still keeping its body refers to (specs/record.md
   * "Updating and Removing").
   */
  discardBodies(cids: Cid[]): void {
    this.write(() => {
      const mark = this.stmt("update records set body_gone = 1 where cid = ? and body_cid is not null");
      const bodyOf = this.stmt("select body_cid from records where cid = ?");
      const drop = this.stmt(
        "delete from bodies where cid = ? and not exists (select 1 from records where body_cid = ? and body_gone = 0)",
      );
      for (const cid of cids) {
        mark.run(cid.bytes);
        const row = bodyOf.get(cid.bytes);
        const body = row?.body_cid as Uint8Array | null | undefined;
        if (body) drop.run(body, body);
      }
    });
  }
}
