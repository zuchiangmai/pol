// One person's store: a folder named after the DID, holding one SQLite file
// (zumind 0098: "每人一个sqlite"). The path's first segment is the folder; its
// type and key are columns, because one path holds a history, and queries and
// comparisons read records in the order of `at`.
//
// The host keeps every header it accepted (specs/record.md), the bodies it
// holds, and marks the bodies it discarded after a removal so it does not take
// them again. Bodies may be ciphertext; the host stores bytes either way. For
// each held body it notes the blobs the body refers to (specs/blob.md); the
// blobs themselves are files under <root>/blobs (blobs.ts).

import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  type BlobRef,
  Cid,
  DecodeError,
  decode,
  decodeHeader,
  findBlobRefs,
  type Header,
  type Held,
  type Lookup,
  resolvePath,
} from "@pol/zu";
import type { Catalog } from "./catalog.ts";

/** `actors/<first two hex digits of sha256(did)>/<did>`, the layout of the atproto PDS. */
export function personDir(root: string, did: string): string {
  const prefix = createHash("sha256").update(did).digest("hex").slice(0, 2);
  return join(root, "actors", prefix, did);
}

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

/** The blob references in a stored body. A body that is not DRISL (ciphertext, say) has none the host can read. */
function blobRefsOf(bytes: Uint8Array): BlobRef[] {
  try {
    return findBlobRefs(decode(bytes));
  } catch (err) {
    if (err instanceof DecodeError) return [];
    throw err;
  }
}

export class PersonStore {
  readonly did: string;
  private readonly dbPath: string;
  private db: DatabaseSync | undefined;
  private closed = false;
  /** The city-wide catalog, told of every header and body this store keeps for the first time. */
  private readonly catalog: Catalog | undefined;
  private readonly onAdded: ((cid: Cid, h: Header) => void) | undefined;
  private readonly onOpen: ((store: PersonStore) => void) | undefined;

  constructor(
    root: string,
    did: string,
    catalog?: Catalog,
    onAdded?: (cid: Cid, h: Header) => void,
    onOpen?: (store: PersonStore) => void,
  ) {
    this.did = did;
    this.catalog = catalog;
    this.onAdded = onAdded;
    this.onOpen = onOpen;
    const dir = personDir(root, did);
    mkdirSync(dir, { recursive: true });
    this.dbPath = join(dir, "store.sqlite");
    this.conn();
  }

  private conn(): DatabaseSync {
    if (this.closed) throw new Error(`person store for ${this.did} is closed`);
    if (!this.db) {
      const db = new DatabaseSync(this.dbPath);
      db.exec("pragma journal_mode = wal; pragma foreign_keys = on;");
      db.exec(SCHEMA);
      this.db = db;
    }
    this.onOpen?.(this);
    return this.db;
  }

  /** Closes the underlying SQLite handle while allowing future operations to reopen it on demand. */
  park(): void {
    if (!this.db) return;
    this.db.close();
    this.db = undefined;
  }

  close(): void {
    this.closed = true;
    this.park();
  }

  private header(bytes: Uint8Array): Header {
    const h = decodeHeader(bytes);
    if (typeof h === "string") throw new Error(`stored header no longer decodes: ${h}`);
    return h;
  }

  private held(row: Record<string, unknown>): Held {
    return { cid: Cid.fromBytes(row.cid as Uint8Array), header: this.header(row.header as Uint8Array) };
  }

  get(cid: Cid): Header | undefined {
    const row = this.conn().prepare("select header from records where cid = ?").get(cid.bytes);
    return row ? this.header(row.header as Uint8Array) : undefined;
  }

  /** The bytes of a held header, as they were signed and hashed. */
  headerBytes(cid: Cid): Uint8Array | undefined {
    const row = this.conn().prepare("select header from records where cid = ?").get(cid.bytes);
    return row ? (row.header as Uint8Array) : undefined;
  }

  /** Stores a header that has been verified. Returns false when it was held already. */
  put(cid: Cid, bytes: Uint8Array, h: Header): boolean {
    const res = this.conn()
      .prepare(
        "insert into records (cid, type, key, to_did, at, header, body_cid) values (?, ?, ?, ?, ?, ?, ?) on conflict (cid) do nothing",
      )
      .run(cid.bytes, h.type, h.key, h.to ?? null, BigInt(h.at), bytes, h.body?.bytes ?? null);
    const isNew = Number(res.changes) > 0;
    if (isNew) {
      this.catalog?.add(cid, bytes, h);
      if (this.onAdded) this.onAdded(cid, h);
      else if (this.catalog)
        this.syncCurrentPath(h.type, h.key, (id) => {
          try {
            return this.get(Cid.parse(id));
          } catch {
            return undefined;
          }
        });
    }
    return isNew;
  }

  /** Re-evaluates `resolvePath` for `(type, key)` and updates `catalog.current`. */
  syncCurrentPath(type: string, key: string, lookup: Lookup): void {
    if (!this.catalog) return;
    const rows = this.conn().prepare("select cid, header from records where type = ? and key = ?").all(type, key);
    const byId = new Map<string, Uint8Array>();
    const held: Held[] = rows.map((row) => {
      const cid = Cid.fromBytes(row.cid as Uint8Array);
      const bytes = row.header as Uint8Array;
      byId.set(cid.toString(), bytes);
      return { cid, header: this.header(bytes) };
    });
    const { refersTo } = resolvePath(held, lookup);
    if (refersTo && refersTo.header.body !== null) {
      const bytes = byId.get(refersTo.cid.toString());
      if (bytes) {
        this.catalog.setCurrent(this.did, type, key, { cid: refersTo.cid, header: refersTo.header, bytes });
        return;
      }
    }
    this.catalog.setCurrent(this.did, type, key, undefined);
  }

  /** Every header this store holds, as it was signed: for filling the city-wide catalog. */
  *headers(): Generator<{ cid: Cid; bytes: Uint8Array; header: Header }> {
    for (const row of this.conn().prepare("select cid, header from records").iterate()) {
      const bytes = row.header as Uint8Array;
      yield { cid: Cid.fromBytes(row.cid as Uint8Array), bytes, header: this.header(bytes) };
    }
  }

  /** Every record held at one path of this person. */
  atPath(type: string, key: string): Held[] {
    return this.conn()
      .prepare("select cid, header from records where type = ? and key = ?")
      .all(type, key)
      .map((row) => this.held(row));
  }

  /** The records matching a filter (not `by`, which is this store), most recent first. */
  select(filter: Filter): Held[] {
    const { where, args } = this.where(filter);
    const sql = `select cid, header from records${where.length ? ` where ${where.join(" and ")}` : ""} order by at desc, cid desc`;
    return this.conn()
      .prepare(sql)
      .all(...args)
      .map((row) => this.held(row));
  }

  /**
   * The `at` and the CID's SHA-256 hash of every record matching a filter (not `by`), replaced and
   * removed ones included: the items of a comparison (specs/sync.md "The Set", "The Items"). Headers
   * are not decoded. A record whose `at` is negative cannot be a Negentropy item and is left out.
   */
  items(filter: Filter): { timestamp: bigint; id: Uint8Array }[] {
    const { where, args } = this.where(filter);
    where.push("at >= 0");
    const stmt = this.conn().prepare(`select at, cid from records where ${where.join(" and ")}`);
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
    return this.conn().prepare("select 1 from bodies where cid = ?").get(bodyCid.bytes) !== undefined;
  }

  getBody(bodyCid: Cid): Uint8Array | undefined {
    const row = this.conn().prepare("select bytes from bodies where cid = ?").get(bodyCid.bytes);
    return row ? (row.bytes as Uint8Array) : undefined;
  }

  putBody(bodyCid: Cid, bytes: Uint8Array): void {
    const sizes = new Map<string, { cid: Cid; size: bigint }>();
    for (const ref of blobRefsOf(bytes)) {
      const id = ref.ref.toString();
      const size = BigInt(ref.size);
      if ((sizes.get(id)?.size ?? -1n) < size) sizes.set(id, { cid: ref.ref, size });
    }
    const db = this.conn();
    const index = db.prepare("insert into blob_refs (body_cid, blob_cid, size) values (?, ?, ?) on conflict do nothing");
    let kept = false;
    db.exec("begin");
    try {
      const res = db.prepare("insert into bodies (cid, bytes) values (?, ?) on conflict (cid) do nothing").run(bodyCid.bytes, bytes);
      kept = Number(res.changes) > 0;
      if (kept) for (const { cid, size } of sizes.values()) index.run(bodyCid.bytes, cid.bytes, size);
      db.exec("commit");
    } catch (err) {
      db.exec("rollback");
      throw err;
    }
    if (kept)
      this.catalog?.bodyKept(
        this.did,
        bodyCid,
        [...sizes.values()].map((x) => x.cid),
      );
  }

  /** The records whose body is held and refers to this blob, with the size the body states for it. */
  referring(blob: Cid): { cid: Cid; type: string; key: string; size: bigint }[] {
    const query = this.conn().prepare(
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
    const query = this.conn().prepare("select b.blob_cid from records r join blob_refs b on b.body_cid = r.body_cid where r.cid = ?");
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
    return this.conn()
      .prepare("select distinct blob_cid from blob_refs")
      .all()
      .map((row) => Cid.fromBytes(row.blob_cid as Uint8Array));
  }

  /** Whether a record held here refers to this body, and the body is neither held nor discarded. */
  wants(bodyCid: Cid): boolean {
    const row = this.conn().prepare("select 1 from records where body_cid = ? and body_gone = 0").get(bodyCid.bytes);
    return row !== undefined && !this.hasBody(bodyCid);
  }

  isGone(cid: Cid): boolean {
    const row = this.conn().prepare("select body_gone from records where cid = ?").get(cid.bytes);
    return row !== undefined && Number(row.body_gone) === 1;
  }

  /**
   * After a removal: mark the bodies of these records as discarded, and delete
   * each body that no record still keeping its body refers to (specs/record.md
   * "Updating and Removing").
   */
  discardBodies(cids: Cid[]): void {
    const db = this.conn();
    const mark = db.prepare("update records set body_gone = 1 where cid = ? and body_cid is not null");
    const bodyOf = db.prepare("select body_cid from records where cid = ?");
    const drop = db.prepare("delete from bodies where cid = ? and not exists (select 1 from records where body_cid = ? and body_gone = 0)");
    db.exec("begin");
    try {
      for (const cid of cids) {
        mark.run(cid.bytes);
        const row = bodyOf.get(cid.bytes);
        const body = row?.body_cid as Uint8Array | null | undefined;
        if (body) drop.run(body, body);
      }
      db.exec("commit");
    } catch (err) {
      db.exec("rollback");
      throw err;
    }
  }
}
