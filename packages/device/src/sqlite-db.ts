// SQLite-backed `RecordDb` implementation for Node.js / CLI devices (`@pol/device/sqlite`).
//
// Kept on a dedicated subpath export so browser bundles (`@pol/web`) never pull in `node:sqlite`.
// Inside one SQLite file, maintains:
// - `records` (shadow header metadata table, including replaced and removed headers, indexed for slices and `since`);
// - `current` (winning live path state table, one row per `(by, type, key)` with zero tombstones, indexed by `(to_did, cls, at desc, cid desc)`);
// - `bodies` (DRISL body blocks keyed by CID);
// - `sets` (host sync cursors and timestamps).

import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { asHeader, Cid, decode, type Header, type Held, resolvePath } from "@pol/zu";
import { inSlice, type RecordDb, type Slice, type StoredBatch, type StoredRecord, type StoredSet } from "./record-db.ts";

const SCHEMA = `
  create table if not exists records (
    cid      text primary key,
    by_did   text not null,
    to_did   text not null,
    cls      text not null,
    type     text not null,
    key      text not null,
    at       integer not null,
    body     text not null,
    delivery text,
    queued   integer,
    header   blob not null
  ) strict;
  create index if not exists records_path on records(by_did, type, key);
  create index if not exists records_type on records(type);
  create index if not exists records_cls on records(cls);
  create index if not exists records_to_cls on records(to_did, cls, at, cid);
  create index if not exists records_time on records(by_did, at);
  create index if not exists records_body on records(body) where body != '';
  create index if not exists records_delivery on records(delivery) where delivery is not null;

  create table if not exists current (
    by_did   text not null,
    type     text not null,
    key      text not null,
    to_did   text not null,
    cls      text not null,
    cid      text not null,
    at       integer not null,
    body     text not null,
    delivery text,
    header   blob not null,
    primary key (by_did, type, key)
  ) strict;
  create index if not exists current_to_cls on current(to_did, cls, at desc, cid desc);
  create index if not exists current_to_type on current(to_did, type, at desc, cid desc);
  create index if not exists current_type on current(type, at desc, cid desc);
  create index if not exists current_cls on current(cls, at desc, cid desc);
  create index if not exists current_by on current(by_did, at desc, cid desc);

  create table if not exists bodies (
    cid   text primary key,
    bytes blob not null
  ) strict;

  create table if not exists sets (
    id        text primary key,
    by_did    text,
    to_did    text,
    type      text,
    since_at  integer,
    until_at  integer,
    synced_at integer not null,
    cursor    text
  ) strict;
`;

function classOf(type: string): string {
  const idx = type.indexOf("/");
  return idx >= 0 ? type.slice(0, idx + 1) : type;
}

function rowToStored(row: Record<string, unknown>): StoredRecord {
  const delivery = typeof row.delivery === "string" ? row.delivery : undefined;
  const queued = typeof row.queued === "number" ? row.queued : typeof row.queued === "bigint" ? Number(row.queued) : undefined;
  const rawAt = row.at;
  const at =
    typeof rawAt === "bigint"
      ? rawAt <= BigInt(Number.MAX_SAFE_INTEGER) && rawAt >= BigInt(Number.MIN_SAFE_INTEGER)
        ? Number(rawAt)
        : rawAt
      : (rawAt as number);
  const bytes = row.header as Uint8Array;
  return {
    cid: row.cid as string,
    header: new Uint8Array(bytes),
    by: row.by_did as string,
    to: row.to_did as string,
    type: row.type as string,
    key: row.key as string,
    at,
    body: row.body as string,
    ...(delivery === undefined ? {} : { delivery }),
    ...(queued === undefined ? {} : { queued }),
  };
}

export interface LiveRangeQuery {
  readonly by?: string;
  readonly to?: string;
  readonly type?: string;
  readonly key?: string;
  readonly since?: number | bigint;
  readonly until?: number | bigint;
  readonly limit?: number;
}

export class SqliteRecordDb implements RecordDb {
  private readonly db: DatabaseSync;
  private readonly stmts = new Map<string, StatementSync>();

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    if (path !== ":memory:") {
      this.db.exec("pragma journal_mode = wal;");
    }
    this.db.exec(SCHEMA);
    const cols = new Set(
      this.db
        .prepare("pragma table_info(sets)")
        .all()
        .map((r) => r.name as string),
    );
    if (!cols.has("since_at")) this.db.exec("alter table sets add column since_at integer;");
    if (!cols.has("until_at")) this.db.exec("alter table sets add column until_at integer;");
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

  private decodeStoredHeader(bytes: Uint8Array): Header | undefined {
    try {
      const h = asHeader(decode(bytes));
      return typeof h === "string" ? undefined : h;
    } catch {
      return undefined;
    }
  }

  private lookupHeader = (id: string): Header | undefined => {
    const row = this.stmt("select header, delivery from records where cid = ?").get(id);
    if (!row) return undefined;
    if (typeof row.delivery === "string" && row.delivery.startsWith("refused:")) return undefined;
    return this.decodeStoredHeader(row.header as Uint8Array);
  };

  /** Recomputes `resolvePath` for `(by, type, key)` from shadow `records` and updates main `current`. */
  private refreshCurrentPath(by: string, type: string, key: string): void {
    const rows = this.stmt("select * from records where by_did = ? and type = ? and key = ?").all(by, type, key);
    const held: Held[] = [];
    const byCid = new Map<string, Record<string, unknown>>();
    for (const r of rows) {
      if (typeof r.delivery === "string" && r.delivery.startsWith("refused:")) continue;
      const cidText = r.cid as string;
      const h = this.decodeStoredHeader(r.header as Uint8Array);
      if (!h) continue;
      byCid.set(cidText, r);
      held.push({ cid: Cid.parse(cidText), header: h });
    }
    const { refersTo } = resolvePath(held, this.lookupHeader);
    if (!refersTo || refersTo.header.body === null) {
      this.stmt("delete from current where by_did = ? and type = ? and key = ?").run(by, type, key);
      return;
    }
    const winRow = byCid.get(refersTo.cid.toString());
    if (!winRow) {
      this.stmt("delete from current where by_did = ? and type = ? and key = ?").run(by, type, key);
      return;
    }
    this.stmt(
      `insert into current (by_did, type, key, to_did, cls, cid, at, body, delivery, header)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (by_did, type, key) do update set
         to_did = excluded.to_did,
         cls = excluded.cls,
         cid = excluded.cid,
         at = excluded.at,
         body = excluded.body,
         delivery = excluded.delivery,
         header = excluded.header`,
    ).run(
      by,
      type,
      key,
      winRow.to_did as string,
      classOf(type),
      winRow.cid as string,
      winRow.at as bigint,
      winRow.body as string,
      (winRow.delivery as string | null) ?? null,
      winRow.header as Uint8Array,
    );
  }

  private writeRecordRow(r: StoredRecord): void {
    this.stmt(
      `insert into records (cid, by_did, to_did, cls, type, key, at, body, delivery, queued, header)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (cid) do update set
         delivery = excluded.delivery,
         queued = excluded.queued`,
    ).run(
      r.cid,
      r.by,
      r.to,
      classOf(r.type),
      r.type,
      r.key,
      BigInt(r.at),
      r.body,
      r.delivery ?? null,
      r.queued !== undefined ? BigInt(r.queued) : null,
      r.header,
    );
  }

  /** Contiguous range scan directly on the materialized `current` table. */
  queryCurrent(q: LiveRangeQuery = {}): StoredRecord[] {
    const where: string[] = [];
    const args: SQLInputValue[] = [];
    if (q.by !== undefined) {
      where.push("by_did = ?");
      args.push(q.by);
    }
    if (q.to !== undefined) {
      where.push("to_did = ?");
      args.push(q.to);
    }
    if (q.type?.endsWith("/*")) {
      where.push("cls = ?");
      args.push(q.type.slice(0, -1));
    } else if (q.type !== undefined) {
      where.push("type = ?");
      args.push(q.type);
    }
    if (q.key !== undefined) {
      where.push("key = ?");
      args.push(q.key);
    }
    if (q.since !== undefined) {
      where.push("at >= ?");
      args.push(BigInt(q.since));
    }
    if (q.until !== undefined) {
      where.push("at < ?");
      args.push(BigInt(q.until));
    }
    const filterSql = where.length > 0 ? ` where ${where.join(" and ")}` : "";
    const limitSql = q.limit !== undefined ? " limit ?" : "";
    if (q.limit !== undefined) args.push(Math.max(0, q.limit));
    const rows = this.stmt(`select * from current${filterSql} order by at desc, cid desc${limitSql}`).all(...args);
    return rows.map((r) => rowToStored(r));
  }

  async open(): Promise<{ ids: string[]; sets: StoredSet[]; waiting: StoredRecord[] }> {
    const ids = this.stmt("select cid from records")
      .all()
      .map((r) => r.cid as string);
    const sets: StoredSet[] = this.stmt("select * from sets")
      .all()
      .map((r) => ({
        id: r.id as string,
        ...(typeof r.by_did === "string" ? { by: r.by_did } : {}),
        ...(typeof r.to_did === "string" ? { to: r.to_did } : {}),
        ...(typeof r.type === "string" ? { type: r.type } : {}),
        ...(typeof r.since_at === "bigint" ? { since: Number(r.since_at) } : {}),
        ...(typeof r.until_at === "bigint" ? { until: Number(r.until_at) } : {}),
        syncedAt: Number(r.synced_at as bigint),
        ...(typeof r.cursor === "string" ? { from: r.cursor } : {}),
      }));
    const waiting = this.stmt("select * from records where delivery is not null")
      .all()
      .map((r) => rowToStored(r));
    return { ids, sets, waiting };
  }

  async slices(parts: readonly Slice[]): Promise<StoredRecord[]> {
    if (parts.length === 0) return [];
    const seen = new Map<string, StoredRecord>();
    for (const part of parts) {
      const where: string[] = [];
      const args: SQLInputValue[] = [];
      if (part.by !== undefined) {
        where.push("by_did = ?");
        args.push(part.by);
      }
      if (part.type?.endsWith("/*")) {
        where.push("cls = ?");
        args.push(part.type.slice(0, -1));
      } else if (part.type !== undefined) {
        where.push("type = ?");
        args.push(part.type);
      }
      if (part.key !== undefined) {
        where.push("key = ?");
        args.push(part.key);
      }
      const sql = `select * from records${where.length > 0 ? ` where ${where.join(" and ")}` : ""}`;
      for (const raw of this.stmt(sql).all(...args)) {
        const stored = rowToStored(raw);
        if (inSlice(part, stored)) seen.set(stored.cid, stored);
      }
    }
    return [...seen.values()];
  }

  async since(by: string, at: number): Promise<StoredRecord[]> {
    return this.stmt("select * from records where by_did = ? and at >= ?")
      .all(by, BigInt(at))
      .map((r) => rowToStored(r));
  }

  async records(cids: readonly string[]): Promise<StoredRecord[]> {
    const out: StoredRecord[] = [];
    const get = this.stmt("select * from records where cid = ?");
    for (const cid of new Set(cids)) {
      const row = get.get(cid);
      if (row) out.push(rowToStored(row));
    }
    return out;
  }

  async naming(bodies: readonly string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    const ask = this.stmt("select cid from records where body = ?");
    for (const body of new Set(bodies)) {
      out.set(
        body,
        ask.all(body).map((r) => r.cid as string),
      );
    }
    return out;
  }

  async putRecord(record: StoredRecord): Promise<void> {
    this.db.exec("begin");
    try {
      this.writeRecordRow(record);
      this.refreshCurrentPath(record.by, record.type, record.key);
      this.db.exec("commit");
    } catch (err) {
      this.db.exec("rollback");
      throw err;
    }
  }

  async putAll(batch: StoredBatch): Promise<void> {
    const paths = new Map<string, { by: string; type: string; key: string }>();
    const putBody = this.stmt("insert into bodies (cid, bytes) values (?, ?) on conflict (cid) do update set bytes = excluded.bytes");
    const delBody = this.stmt("delete from bodies where cid = ?");
    this.db.exec("begin");
    try {
      for (const [cid, bytes] of batch.bodies) putBody.run(cid, bytes);
      for (const cid of batch.dropped) delBody.run(cid);
      for (const rec of batch.records) {
        this.writeRecordRow(rec);
        paths.set(`${rec.by}\u0000${rec.type}\u0000${rec.key}`, { by: rec.by, type: rec.type, key: rec.key });
      }
      for (const p of paths.values()) this.refreshCurrentPath(p.by, p.type, p.key);
      this.db.exec("commit");
    } catch (err) {
      this.db.exec("rollback");
      throw err;
    }
  }

  async deleteRecord(cid: string): Promise<void> {
    const prev = this.stmt("select by_did, type, key from records where cid = ?").get(cid);
    this.db.exec("begin");
    try {
      this.stmt("delete from records where cid = ?").run(cid);
      if (prev) this.refreshCurrentPath(prev.by_did as string, prev.type as string, prev.key as string);
      this.db.exec("commit");
    } catch (err) {
      this.db.exec("rollback");
      throw err;
    }
  }

  async record(cid: string): Promise<StoredRecord | undefined> {
    const row = this.stmt("select * from records where cid = ?").get(cid);
    return row ? rowToStored(row) : undefined;
  }

  async putBody(cid: string, bytes: Uint8Array): Promise<void> {
    this.stmt("insert into bodies (cid, bytes) values (?, ?) on conflict (cid) do update set bytes = excluded.bytes").run(cid, bytes);
  }

  async body(cid: string): Promise<Uint8Array | undefined> {
    const row = this.stmt("select bytes from bodies where cid = ?").get(cid);
    return row ? new Uint8Array(row.bytes as Uint8Array) : undefined;
  }

  async getBodies(cids: readonly string[]): Promise<Map<string, Uint8Array>> {
    const out = new Map<string, Uint8Array>();
    const ask = this.stmt("select bytes from bodies where cid = ?");
    for (const cid of new Set(cids)) {
      const row = ask.get(cid);
      if (row) out.set(cid, new Uint8Array(row.bytes as Uint8Array));
    }
    return out;
  }

  async bodiesHeld(cids: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    const ask = this.stmt("select 1 from bodies where cid = ?");
    for (const cid of new Set(cids)) {
      if (ask.get(cid) !== undefined) out.add(cid);
    }
    return out;
  }

  async deleteBody(cid: string): Promise<void> {
    this.stmt("delete from bodies where cid = ?").run(cid);
  }

  async putSet(set: StoredSet): Promise<void> {
    this.stmt(
      `insert into sets (id, by_did, to_did, type, since_at, until_at, synced_at, cursor)
       values (?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (id) do update set
         by_did = excluded.by_did,
         to_did = excluded.to_did,
         type = excluded.type,
         since_at = excluded.since_at,
         until_at = excluded.until_at,
         synced_at = excluded.synced_at,
         cursor = excluded.cursor`,
    ).run(
      set.id,
      set.by ?? null,
      set.to ?? null,
      set.type ?? null,
      set.since !== undefined ? BigInt(set.since) : null,
      set.until !== undefined ? BigInt(set.until) : null,
      BigInt(set.syncedAt),
      set.from ?? null,
    );
  }

  async deleteSet(id: string): Promise<void> {
    this.stmt("delete from sets where id = ?").run(id);
  }

  watch(): () => void {
    return () => {};
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }
}
