// Shared SQLite storage engine for device `RecordDb` drivers (`node:sqlite` in
// `sqlite-db.ts`, and OPFS WASM SQLite in the browser Worker).
//
// Keeps zero `node:*` or DOM imports so the exact same schema, binary-CID
// indexing, causal `resolvePath` winner maintenance, future-clock holdback
// release, and range-reconciliation queries run in Node CLI and browser tabs.

import { asHeader, Cid, decode, type Header, type Held, isHeldBack, type NegentropyItem, resolvePath } from "@pol/zu";
import {
  type HeldBackRelease,
  inSlice,
  type PagedQuery,
  type PurgeForeignResult,
  type SetFilter,
  type Slice,
  type StoredBatch,
  type StoredRecord,
  type StoredSet,
} from "./record-db.ts";

export type SqlValue = number | bigint | string | Uint8Array | null;

export interface SqlStatement {
  run(...args: SqlValue[]): void;
  get(...args: SqlValue[]): Record<string, unknown> | undefined;
  all(...args: SqlValue[]): Record<string, unknown>[];
}

export interface SqlDriver {
  readonly isOpen: boolean;
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
  close(): void;
}

const MAX_CLOCK_SKEW_MS = 300_000n;
const BATCH_CHUNK = 64;
const BATCH_PLACEHOLDERS = Array.from({ length: BATCH_CHUNK }, () => "?").join(", ");

const SCHEMA = `
  create table if not exists meta (
    k text primary key,
    v text not null
  ) strict;

  create table if not exists records (
    cid      text primary key,
    cid_bin  blob not null,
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
  create index if not exists records_type on records(type, at desc, cid_bin desc);
  create index if not exists records_cls on records(cls, at desc, cid_bin desc);
  create index if not exists records_to_type on records(to_did, type, at desc, cid_bin desc);
  create index if not exists records_to_cls on records(to_did, cls, at desc, cid_bin desc);
  create index if not exists records_by_recent on records(by_did, at desc, cid_bin desc);
  create index if not exists records_recent on records(at desc, cid_bin desc);
  create index if not exists records_body on records(body) where body != '';
  create index if not exists records_delivery on records(delivery) where delivery is not null;

  create table if not exists prev_refs (
    prev_cid text not null,
    by_did   text not null,
    type     text not null,
    key      text not null,
    primary key (prev_cid, by_did, type, key)
  ) strict, without rowid;

  create table if not exists held_back_paths (
    by_did     text not null,
    type       text not null,
    key        text not null,
    release_at integer not null,
    primary key (by_did, type, key)
  ) strict;
  create index if not exists held_back_release on held_back_paths(release_at);

  create table if not exists current (
    by_did   text not null,
    type     text not null,
    key      text not null,
    to_did   text not null,
    cls      text not null,
    cid      text not null,
    cid_bin  blob not null,
    at       integer not null,
    body     text not null,
    delivery text,
    header   blob not null,
    primary key (by_did, type, key)
  ) strict;
  create index if not exists current_to_cls on current(to_did, cls, at desc, cid_bin desc);
  create index if not exists current_to_type on current(to_did, type, at desc, cid_bin desc);
  create index if not exists current_type on current(type, at desc, cid_bin desc);
  create index if not exists current_cls on current(cls, at desc, cid_bin desc);
  create index if not exists current_by on current(by_did, at desc, cid_bin desc);
  create index if not exists current_recent on current(at desc, cid_bin desc);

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
    cursor    text,
    used_at   integer
  ) strict;
`;

function classOf(type: string): string {
  const idx = type.indexOf("/");
  return idx >= 0 ? type.slice(0, idx + 1) : type;
}

function asText(val: unknown): string {
  return typeof val === "string" ? val : "";
}

function asOptionalText(val: unknown): string | undefined {
  return typeof val === "string" ? val : undefined;
}

function asIntBig(val: unknown): bigint {
  if (typeof val === "bigint") return val;
  if (typeof val === "number") return BigInt(Math.trunc(val));
  return 0n;
}

function asBytes(val: unknown): Uint8Array {
  if (val instanceof Uint8Array) return new Uint8Array(val);
  if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength).slice();
  if (val instanceof ArrayBuffer) return new Uint8Array(val.slice(0));
  return new Uint8Array(0);
}

function cidBytesOf(cid: string): Uint8Array {
  try {
    return Cid.parse(cid).bytes;
  } catch {
    return new TextEncoder().encode(cid);
  }
}

export function rowToStored(row: Record<string, unknown>): StoredRecord {
  const delivery = asOptionalText(row.delivery);
  const rawQueued = row.queued;
  const queued = typeof rawQueued === "number" ? rawQueued : typeof rawQueued === "bigint" ? Number(rawQueued) : undefined;
  const rawAt = asIntBig(row.at);
  const at = rawAt <= BigInt(Number.MAX_SAFE_INTEGER) && rawAt >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(rawAt) : rawAt;
  return {
    cid: asText(row.cid),
    header: asBytes(row.header),
    by: asText(row.by_did),
    to: asText(row.to_did),
    type: asText(row.type),
    key: asText(row.key),
    at,
    body: asText(row.body),
    ...(delivery === undefined ? {} : { delivery }),
    ...(queued === undefined ? {} : { queued }),
  };
}

export class SqliteCore {
  private readonly driver: SqlDriver;
  private readonly stmts = new Map<string, SqlStatement>();
  private nextHeldBackReleaseAt: bigint | undefined;
  /** Counter incremented per record row returned by `open()`, `slices()`, `since()`, `records()`, `queryCurrentPage()`, `queryAllPage()`. */
  rowsRead = 0;

  constructor(driver: SqlDriver) {
    this.driver = driver;
    this.migrateIfNeeded();
    this.driver.exec(SCHEMA);
    const setCols = new Set(
      this.driver
        .prepare("pragma table_info(sets)")
        .all()
        .map((r) => asText(r.name)),
    );
    if (!setCols.has("since_at")) this.driver.exec("alter table sets add column since_at integer;");
    if (!setCols.has("until_at")) this.driver.exec("alter table sets add column until_at integer;");
    if (!setCols.has("used_at")) this.driver.exec("alter table sets add column used_at integer;");
    this.refreshNextHeldBack();
  }

  private migrateIfNeeded(): void {
    const recCols = new Set(
      this.driver
        .prepare("pragma table_info(records)")
        .all()
        .map((r) => asText(r.name)),
    );
    if (recCols.size === 0 || recCols.has("cid_bin")) return;
    const oldRows = this.driver.prepare("select * from records").all();
    this.driver.exec(`
      begin;
      drop table if exists current;
      drop table if exists records;
    `);
    try {
      this.driver.exec(SCHEMA);
      const paths = new Map<string, { by: string; type: string; key: string }>();
      const nowMs = Date.now();
      for (const raw of oldRows) {
        const stored = rowToStored(raw);
        this.writeRecordRow(stored);
        paths.set(`${stored.by}\u0000${stored.type}\u0000${stored.key}`, {
          by: stored.by,
          type: stored.type,
          key: stored.key,
        });
      }
      for (const p of paths.values()) this.refreshCurrentPath(p.by, p.type, p.key, nowMs);
      this.driver.exec("commit;");
    } catch (err) {
      this.driver.exec("rollback;");
      throw err;
    }
  }

  private stmt(sql: string): SqlStatement {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.driver.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  getMeta(key: string): string | undefined {
    const row = this.stmt("select v from meta where k = ?").get(key);
    return row ? asOptionalText(row.v) : undefined;
  }

  setMeta(key: string, value: string): void {
    this.stmt("insert into meta (k, v) values (?, ?) on conflict (k) do update set v = excluded.v").run(key, value);
  }

  private refreshNextHeldBack(): void {
    const row = this.stmt("select min(release_at) as m from held_back_paths").get();
    this.nextHeldBackReleaseAt = row && (typeof row.m === "bigint" || typeof row.m === "number") ? asIntBig(row.m) : undefined;
  }

  /** Earliest epoch-ms at which a currently held-back record matures, or `undefined` when none are waiting. */
  earliestHeldBackReleaseAt(): number | undefined {
    if (this.nextHeldBackReleaseAt === undefined) return undefined;
    if (this.nextHeldBackReleaseAt <= BigInt(Number.MIN_SAFE_INTEGER)) return Number.MIN_SAFE_INTEGER;
    if (this.nextHeldBackReleaseAt >= BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
    return Number(this.nextHeldBackReleaseAt);
  }

  /** Releases held-back paths whose `release_at <= nowMs`, refreshing `current` and returning newly matured records. */
  releaseHeldBack(nowMs: number): HeldBackRelease {
    const nowBig = BigInt(Math.trunc(nowMs));
    if (this.nextHeldBackReleaseAt === undefined || nowBig < this.nextHeldBackReleaseAt) {
      return { released: [], nextReleaseAt: this.earliestHeldBackReleaseAt() };
    }
    const matured = this.stmt("select by_did, type, key, release_at from held_back_paths where release_at <= ?").all(nowBig);
    if (matured.length === 0) {
      this.refreshNextHeldBack();
      return { released: [], nextReleaseAt: this.earliestHeldBackReleaseAt() };
    }
    const releasedByCid = new Map<string, StoredRecord>();
    const selectMatured = this.stmt(
      `select * from records
       where by_did = ? and type = ? and key = ?
         and (delivery is null or delivery not like 'refused:%')
         and at >= ? and at <= ?`,
    );
    const maxActiveAt = nowBig + MAX_CLOCK_SKEW_MS;
    this.driver.exec("begin");
    try {
      for (const row of matured) {
        const by = asText(row.by_did);
        const type = asText(row.type);
        const key = asText(row.key);
        const minMaturedAt = asIntBig(row.release_at) + MAX_CLOCK_SKEW_MS;
        for (const rec of selectMatured.all(by, type, key, minMaturedAt, maxActiveAt)) {
          const stored = rowToStored(rec);
          releasedByCid.set(stored.cid, stored);
        }
        this.refreshCurrentPath(by, type, key, nowMs);
      }
      this.driver.exec("commit");
    } catch (err) {
      this.driver.exec("rollback");
      throw err;
    }
    this.refreshNextHeldBack();
    return { released: [...releasedByCid.values()], nextReleaseAt: this.earliestHeldBackReleaseAt() };
  }

  private decodeStoredHeader(bytes: Uint8Array): Header | undefined {
    try {
      const h = asHeader(decode(bytes));
      return typeof h === "string" ? undefined : h;
    } catch {
      return undefined;
    }
  }

  private lookupActiveHeader(id: string, nowMs: number): Header | undefined {
    const row = this.stmt("select at, header, delivery from records where cid = ?").get(id);
    if (!row) return undefined;
    const delivery = asOptionalText(row.delivery);
    if (delivery?.startsWith("refused:")) return undefined;
    if (isHeldBack(asIntBig(row.at), nowMs)) return undefined;
    return this.decodeStoredHeader(asBytes(row.header));
  }

  /** Recomputes `resolvePath` for `(by, type, key)` from shadow `records` and updates `current` + `held_back_paths`. */
  private refreshCurrentPath(by: string, type: string, key: string, nowMs: number): void {
    const rows = this.stmt("select * from records where by_did = ? and type = ? and key = ?").all(by, type, key);
    const held: Held[] = [];
    const byCid = new Map<string, Record<string, unknown>>();
    let minFutureAt: bigint | undefined;

    for (const r of rows) {
      const delivery = asOptionalText(r.delivery);
      if (delivery?.startsWith("refused:")) continue;
      const rowAt = asIntBig(r.at);
      if (isHeldBack(rowAt, nowMs)) {
        if (minFutureAt === undefined || rowAt < minFutureAt) minFutureAt = rowAt;
        continue;
      }
      const cidText = asText(r.cid);
      const h = this.decodeStoredHeader(asBytes(r.header));
      if (!h) continue;
      byCid.set(cidText, r);
      held.push({ cid: Cid.parse(cidText), header: h });
    }

    if (minFutureAt !== undefined) {
      const releaseAt = minFutureAt - MAX_CLOCK_SKEW_MS;
      this.stmt(
        `insert into held_back_paths (by_did, type, key, release_at)
         values (?, ?, ?, ?)
         on conflict (by_did, type, key) do update set release_at = excluded.release_at`,
      ).run(by, type, key, releaseAt);
      if (this.nextHeldBackReleaseAt === undefined || releaseAt < this.nextHeldBackReleaseAt) {
        this.nextHeldBackReleaseAt = releaseAt;
      }
    } else {
      this.stmt("delete from held_back_paths where by_did = ? and type = ? and key = ?").run(by, type, key);
    }

    const { refersTo } = resolvePath(held, (id) => this.lookupActiveHeader(id, nowMs));
    if (!refersTo || refersTo.header.body === null) {
      this.stmt("delete from current where by_did = ? and type = ? and key = ?").run(by, type, key);
      return;
    }
    const winRow = byCid.get(refersTo.cid.toString());
    if (!winRow) {
      this.stmt("delete from current where by_did = ? and type = ? and key = ?").run(by, type, key);
      return;
    }
    const cidText = asText(winRow.cid);
    this.stmt(
      `insert into current (by_did, type, key, to_did, cls, cid, cid_bin, at, body, delivery, header)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (by_did, type, key) do update set
         to_did = excluded.to_did,
         cls = excluded.cls,
         cid = excluded.cid,
         cid_bin = excluded.cid_bin,
         at = excluded.at,
         body = excluded.body,
         delivery = excluded.delivery,
         header = excluded.header`,
    ).run(
      by,
      type,
      key,
      asText(winRow.to_did),
      classOf(type),
      cidText,
      asBytes(winRow.cid_bin),
      asIntBig(winRow.at),
      asText(winRow.body),
      asOptionalText(winRow.delivery) ?? null,
      asBytes(winRow.header),
    );
  }

  private writeRecordRow(r: StoredRecord): void {
    const cidBin = cidBytesOf(r.cid);
    this.stmt(
      `insert into records (cid, cid_bin, by_did, to_did, cls, type, key, at, body, delivery, queued, header)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (cid) do update set
         delivery = excluded.delivery,
         queued = excluded.queued`,
    ).run(
      r.cid,
      cidBin,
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
    const decoded = this.decodeStoredHeader(r.header);
    if (decoded && decoded.prev.length > 0) {
      const addPrev = this.stmt("insert into prev_refs (prev_cid, by_did, type, key) values (?, ?, ?, ?) on conflict do nothing");
      for (const prev of decoded.prev) {
        addPrev.run(prev.toString(), r.by, r.type, r.key);
      }
    }
  }

  private dependentPaths(cid: string): { by: string; type: string; key: string }[] {
    return this.stmt("select by_did, type, key from prev_refs where prev_cid = ?")
      .all(cid)
      .map((r) => ({ by: asText(r.by_did), type: asText(r.type), key: asText(r.key) }));
  }

  open(): { ids: string[]; sets: StoredSet[]; waiting: StoredRecord[] } {
    const sets: StoredSet[] = this.stmt("select * from sets")
      .all()
      .map((r) => ({
        id: asText(r.id),
        ...(typeof r.by_did === "string" ? { by: r.by_did } : {}),
        ...(typeof r.to_did === "string" ? { to: r.to_did } : {}),
        ...(typeof r.type === "string" ? { type: r.type } : {}),
        ...(typeof r.since_at === "bigint" || typeof r.since_at === "number" ? { since: Number(r.since_at) } : {}),
        ...(typeof r.until_at === "bigint" || typeof r.until_at === "number" ? { until: Number(r.until_at) } : {}),
        syncedAt: Number(asIntBig(r.synced_at)),
        ...(typeof r.cursor === "string" ? { from: r.cursor } : {}),
        ...(typeof r.used_at === "bigint" || typeof r.used_at === "number" ? { usedAt: Number(r.used_at) } : {}),
      }));
    const waiting = this.stmt("select * from records where delivery is not null")
      .all()
      .map((r) => rowToStored(r));
    this.rowsRead += waiting.length;
    return { ids: [], sets, waiting };
  }

  hasSync(cid: string): boolean {
    return this.stmt("select 1 from records where cid = ?").get(cid) !== undefined;
  }

  hasCids(cids: readonly string[]): Set<string> {
    const unique = [...new Set(cids)];
    const out = new Set<string>();
    if (unique.length === 0) return out;
    if (unique.length < 8) {
      const ask = this.stmt("select 1 from records where cid = ?");
      for (const cid of unique) if (ask.get(cid) !== undefined) out.add(cid);
      return out;
    }
    const batchAsk = this.stmt(`select cid from records where cid in (${BATCH_PLACEHOLDERS})`);
    for (let i = 0; i < unique.length; i += BATCH_CHUNK) {
      const slice = unique.slice(i, i + BATCH_CHUNK);
      const last = slice[slice.length - 1] ?? "";
      while (slice.length < BATCH_CHUNK) slice.push(last);
      for (const r of batchAsk.all(...slice)) out.add(asText(r.cid));
    }
    return out;
  }

  private buildRangeWhere(q: PagedQuery, includeActiveFilter: boolean): { whereSql: string; args: SqlValue[]; limitSql: string } {
    const where: string[] = [];
    const args: SqlValue[] = [];
    if (includeActiveFilter) {
      where.push("(delivery is null or delivery not like 'refused:%')");
      where.push("at <= ?");
      args.push(BigInt(Math.trunc(q.nowMs)) + MAX_CLOCK_SKEW_MS);
    }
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
    if (q.cursor !== undefined) {
      where.push("at <= ?");
      args.push(q.cursor.at);
      where.push("(at < ? or (at = ? and cid_bin < ?))");
      args.push(q.cursor.at, q.cursor.at, q.cursor.cidBytes);
    }
    const whereSql = where.length > 0 ? ` where ${where.join(" and ")}` : "";
    const limitSql = q.limit !== undefined ? " limit ?" : "";
    if (q.limit !== undefined) args.push(Math.max(0, q.limit));
    return { whereSql, args, limitSql };
  }

  queryCurrentPage(q: PagedQuery): StoredRecord[] {
    this.releaseHeldBack(q.nowMs);
    if (q.limit !== undefined && q.limit <= 0) return [];
    const { whereSql, args, limitSql } = this.buildRangeWhere(q, false);
    const rows = this.stmt(`select * from current${whereSql} order by at desc, cid_bin desc${limitSql}`).all(...args);
    this.rowsRead += rows.length;
    return rows.map((r) => rowToStored(r));
  }

  queryAllPage(q: PagedQuery): StoredRecord[] {
    if (q.limit !== undefined && q.limit <= 0) return [];
    const { whereSql, args, limitSql } = this.buildRangeWhere(q, true);
    const rows = this.stmt(`select * from records${whereSql} order by at desc, cid_bin desc${limitSql}`).all(...args);
    this.rowsRead += rows.length;
    return rows.map((r) => rowToStored(r));
  }

  negentropyItems(filter: {
    readonly by?: string;
    readonly to?: string;
    readonly type?: string;
    readonly since?: number | bigint;
    readonly until?: number | bigint;
  }): NegentropyItem[] {
    const where: string[] = ["(delivery is null or delivery not like 'refused:%')", "at >= 0"];
    const args: SqlValue[] = [];
    if (filter.by !== undefined) {
      where.push("by_did = ?");
      args.push(filter.by);
    }
    if (filter.to !== undefined) {
      where.push("to_did = ?");
      args.push(filter.to);
    }
    if (filter.type?.endsWith("/*")) {
      where.push("cls = ?");
      args.push(filter.type.slice(0, -1));
    } else if (filter.type !== undefined) {
      where.push("type = ?");
      args.push(filter.type);
    }
    if (filter.since !== undefined) {
      where.push("at >= ?");
      args.push(BigInt(filter.since));
    }
    if (filter.until !== undefined) {
      where.push("at < ?");
      args.push(BigInt(filter.until));
    }
    const rows = this.stmt(`select at, cid_bin from records where ${where.join(" and ")} order by at asc, cid_bin asc`).all(...args);
    return rows.map((r) => {
      const rawAt = asIntBig(r.at);
      const timestamp = rawAt <= BigInt(Number.MAX_SAFE_INTEGER) && rawAt >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(rawAt) : rawAt;
      const cidBin = asBytes(r.cid_bin);
      return { timestamp, id: cidBin.slice(4) };
    });
  }

  purgeForeign(cityDid: string, keepAuthorDid: string, nowMs = Date.now()): PurgeForeignResult {
    if (cityDid === "") return { removed: [], droppedBodies: [], deletedSetIds: [] };
    const where = keepAuthorDid === "" ? "to_did = ? and delivery is null" : "to_did = ? and delivery is null and by_did != ?";
    const args: SqlValue[] = keepAuthorDid === "" ? [cityDid] : [cityDid, keepAuthorDid];
    const victimRows = this.stmt(`select * from records where ${where}`).all(...args);
    const setRows = this.stmt("select id, by_did, to_did from sets where to_did = ?").all(cityDid);
    const deletedSetIds = setRows
      .filter((r) => keepAuthorDid === "" || asOptionalText(r.by_did) !== keepAuthorDid)
      .map((r) => asText(r.id));

    if (victimRows.length === 0 && deletedSetIds.length === 0) {
      return { removed: [], droppedBodies: [], deletedSetIds: [] };
    }

    const removed = victimRows.map((r) => rowToStored(r));
    const droppedBodies: string[] = [];
    const paths = new Map<string, { by: string; type: string; key: string }>();
    const candidateBodies = new Set<string>();
    for (const rec of removed) {
      paths.set(`${rec.by}\u0000${rec.type}\u0000${rec.key}`, { by: rec.by, type: rec.type, key: rec.key });
      if (rec.body !== "") candidateBodies.add(rec.body);
    }

    const checkBodyRef = this.stmt("select 1 from records where body = ? limit 1");
    const delBody = this.stmt("delete from bodies where cid = ?");
    const delSet = this.stmt("delete from sets where id = ?");

    this.driver.exec("begin");
    try {
      if (removed.length > 0) {
        this.stmt(`delete from records where ${where}`).run(...args);
        for (const p of paths.values()) this.refreshCurrentPath(p.by, p.type, p.key, nowMs);
        for (const bodyCid of candidateBodies) {
          if (checkBodyRef.get(bodyCid) === undefined) {
            delBody.run(bodyCid);
            droppedBodies.push(bodyCid);
          }
        }
      }
      for (const id of deletedSetIds) delSet.run(id);
      this.driver.exec("commit");
    } catch (err) {
      this.driver.exec("rollback");
      throw err;
    }
    this.refreshNextHeldBack();
    return { removed, droppedBodies, deletedSetIds };
  }

  private setWhere(set: SetFilter, args: SqlValue[]): string {
    const where: string[] = [];
    if (set.by !== undefined) {
      where.push("by_did = ?");
      args.push(set.by);
    }
    if (set.to !== undefined) {
      where.push("to_did = ?");
      args.push(set.to);
    }
    if (set.type?.endsWith("/*")) {
      const prefix = set.type.slice(0, -1);
      where.push("type >= ? and type < ?");
      args.push(prefix, `${prefix}\uffff`);
    } else if (set.type !== undefined) {
      where.push("type = ?");
      args.push(set.type);
    }
    if (set.since !== undefined) {
      where.push("at >= ?");
      args.push(BigInt(set.since));
    }
    if (set.until !== undefined) {
      where.push("at < ?");
      args.push(BigInt(set.until));
    }
    return where.length === 0 ? "1" : `(${where.join(" and ")})`;
  }

  forgetSets(idle: readonly SetFilter[], kept: readonly SetFilter[], keepAuthorDid: string, nowMs = Date.now()): PurgeForeignResult {
    if (idle.length === 0 || keepAuthorDid === "") return { removed: [], droppedBodies: [], deletedSetIds: [] };
    const args: SqlValue[] = [keepAuthorDid];
    const inIdle = idle.map((set) => this.setWhere(set, args)).join(" or ");
    const inKept = kept.map((set) => this.setWhere(set, args)).join(" or ");
    const where = `delivery is null and by_did != ? and (${inIdle})${kept.length > 0 ? ` and not (${inKept})` : ""}`;
    const removed = this.stmt(`select * from records where ${where}`)
      .all(...args)
      .map((r) => rowToStored(r));
    if (removed.length === 0) return { removed: [], droppedBodies: [], deletedSetIds: [] };
    const paths = new Map<string, { by: string; type: string; key: string }>();
    const candidateBodies = new Set<string>();
    for (const rec of removed) {
      paths.set(`${rec.by}\u0000${rec.type}\u0000${rec.key}`, { by: rec.by, type: rec.type, key: rec.key });
      if (rec.body !== "") candidateBodies.add(rec.body);
    }
    const droppedBodies: string[] = [];
    const checkBodyRef = this.stmt("select 1 from records where body = ? limit 1");
    const delBody = this.stmt("delete from bodies where cid = ?");
    const delRecord = this.stmt("delete from records where cid = ?");
    this.driver.exec("begin");
    try {
      for (const rec of removed) delRecord.run(rec.cid);
      for (const p of paths.values()) this.refreshCurrentPath(p.by, p.type, p.key, nowMs);
      for (const bodyCid of candidateBodies) {
        if (checkBodyRef.get(bodyCid) === undefined) {
          delBody.run(bodyCid);
          droppedBodies.push(bodyCid);
        }
      }
      this.driver.exec("commit");
    } catch (err) {
      this.driver.exec("rollback");
      throw err;
    }
    this.refreshNextHeldBack();
    return { removed, droppedBodies, deletedSetIds: [] };
  }

  slices(parts: readonly Slice[]): StoredRecord[] {
    if (parts.length === 0) return [];
    const seen = new Map<string, StoredRecord>();
    for (const part of parts) {
      const where: string[] = [];
      const args: SqlValue[] = [];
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
        if (inSlice(part, stored) && !seen.has(stored.cid)) {
          seen.set(stored.cid, stored);
        }
      }
    }
    const out = [...seen.values()];
    this.rowsRead += out.length;
    return out;
  }

  since(by: string, at: number): StoredRecord[] {
    const rows = this.stmt("select * from records where by_did = ? and at >= ?")
      .all(by, BigInt(at))
      .map((r) => rowToStored(r));
    this.rowsRead += rows.length;
    return rows;
  }

  records(cids: readonly string[]): StoredRecord[] {
    const unique = [...new Set(cids)];
    if (unique.length === 0) return [];
    const out: StoredRecord[] = [];
    if (unique.length < 8) {
      const get = this.stmt("select * from records where cid = ?");
      for (const cid of unique) {
        const row = get.get(cid);
        if (row) out.push(rowToStored(row));
      }
      this.rowsRead += out.length;
      return out;
    }
    const byId = new Map<string, StoredRecord>();
    const batchGet = this.stmt(`select * from records where cid in (${BATCH_PLACEHOLDERS})`);
    for (let i = 0; i < unique.length; i += BATCH_CHUNK) {
      const slice = unique.slice(i, i + BATCH_CHUNK);
      const last = slice[slice.length - 1] ?? "";
      while (slice.length < BATCH_CHUNK) slice.push(last);
      for (const row of batchGet.all(...slice)) {
        const stored = rowToStored(row);
        byId.set(stored.cid, stored);
      }
    }
    for (const cid of unique) {
      const found = byId.get(cid);
      if (found) out.push(found);
    }
    this.rowsRead += out.length;
    return out;
  }

  naming(bodies: readonly string[]): Map<string, string[]> {
    const out = new Map<string, string[]>();
    const ask = this.stmt("select cid from records where body = ?");
    for (const body of new Set(bodies)) {
      if (body === "") {
        out.set(body, []);
        continue;
      }
      out.set(
        body,
        ask.all(body).map((r) => asText(r.cid)),
      );
    }
    return out;
  }

  putRecord(record: StoredRecord, nowMs = Date.now()): void {
    this.driver.exec("begin");
    try {
      this.writeRecordRow(record);
      const paths = new Map<string, { by: string; type: string; key: string }>();
      paths.set(`${record.by}\u0000${record.type}\u0000${record.key}`, {
        by: record.by,
        type: record.type,
        key: record.key,
      });
      for (const dep of this.dependentPaths(record.cid)) {
        paths.set(`${dep.by}\u0000${dep.type}\u0000${dep.key}`, dep);
      }
      for (const p of paths.values()) this.refreshCurrentPath(p.by, p.type, p.key, nowMs);
      this.driver.exec("commit");
    } catch (err) {
      this.driver.exec("rollback");
      throw err;
    }
    this.refreshNextHeldBack();
  }

  putAll(batch: StoredBatch, nowMs = Date.now()): void {
    const paths = new Map<string, { by: string; type: string; key: string }>();
    const putBody = this.stmt("insert into bodies (cid, bytes) values (?, ?) on conflict (cid) do update set bytes = excluded.bytes");
    const delBody = this.stmt("delete from bodies where cid = ?");
    this.driver.exec("begin");
    try {
      for (const [cid, bytes] of batch.bodies) putBody.run(cid, bytes);
      for (const cid of batch.dropped) delBody.run(cid);
      for (const rec of batch.records) {
        this.writeRecordRow(rec);
        paths.set(`${rec.by}\u0000${rec.type}\u0000${rec.key}`, { by: rec.by, type: rec.type, key: rec.key });
        for (const dep of this.dependentPaths(rec.cid)) {
          paths.set(`${dep.by}\u0000${dep.type}\u0000${dep.key}`, dep);
        }
      }
      for (const p of paths.values()) this.refreshCurrentPath(p.by, p.type, p.key, nowMs);
      this.driver.exec("commit");
    } catch (err) {
      this.driver.exec("rollback");
      throw err;
    }
    this.refreshNextHeldBack();
  }

  deleteRecord(cid: string, nowMs = Date.now()): void {
    const prev = this.stmt("select by_did, type, key from records where cid = ?").get(cid);
    const deps = this.dependentPaths(cid);
    this.driver.exec("begin");
    try {
      this.stmt("delete from records where cid = ?").run(cid);
      const paths = new Map<string, { by: string; type: string; key: string }>();
      if (prev) {
        const by = asText(prev.by_did);
        const type = asText(prev.type);
        const key = asText(prev.key);
        paths.set(`${by}\u0000${type}\u0000${key}`, { by, type, key });
      }
      for (const dep of deps) paths.set(`${dep.by}\u0000${dep.type}\u0000${dep.key}`, dep);
      for (const p of paths.values()) this.refreshCurrentPath(p.by, p.type, p.key, nowMs);
      this.driver.exec("commit");
    } catch (err) {
      this.driver.exec("rollback");
      throw err;
    }
    this.refreshNextHeldBack();
  }

  record(cid: string): StoredRecord | undefined {
    const row = this.stmt("select * from records where cid = ?").get(cid);
    if (!row) return undefined;
    this.rowsRead += 1;
    return rowToStored(row);
  }

  putBody(cid: string, bytes: Uint8Array): void {
    this.stmt("insert into bodies (cid, bytes) values (?, ?) on conflict (cid) do update set bytes = excluded.bytes").run(cid, bytes);
  }

  body(cid: string): Uint8Array | undefined {
    const row = this.stmt("select bytes from bodies where cid = ?").get(cid);
    return row ? asBytes(row.bytes) : undefined;
  }

  getBodies(cids: readonly string[]): Map<string, Uint8Array> {
    const unique = [...new Set(cids)];
    const out = new Map<string, Uint8Array>();
    if (unique.length === 0) return out;
    if (unique.length < 8) {
      const ask = this.stmt("select bytes from bodies where cid = ?");
      for (const cid of unique) {
        const row = ask.get(cid);
        if (row) out.set(cid, asBytes(row.bytes));
      }
      return out;
    }
    const batchAsk = this.stmt(`select cid, bytes from bodies where cid in (${BATCH_PLACEHOLDERS})`);
    for (let i = 0; i < unique.length; i += BATCH_CHUNK) {
      const slice = unique.slice(i, i + BATCH_CHUNK);
      const last = slice[slice.length - 1] ?? "";
      while (slice.length < BATCH_CHUNK) slice.push(last);
      for (const row of batchAsk.all(...slice)) {
        out.set(asText(row.cid), asBytes(row.bytes));
      }
    }
    return out;
  }

  bodiesHeld(cids: readonly string[]): Set<string> {
    const unique = [...new Set(cids)];
    const out = new Set<string>();
    if (unique.length === 0) return out;
    if (unique.length < 8) {
      const ask = this.stmt("select 1 from bodies where cid = ?");
      for (const cid of unique) if (ask.get(cid) !== undefined) out.add(cid);
      return out;
    }
    const batchAsk = this.stmt(`select cid from bodies where cid in (${BATCH_PLACEHOLDERS})`);
    for (let i = 0; i < unique.length; i += BATCH_CHUNK) {
      const slice = unique.slice(i, i + BATCH_CHUNK);
      const last = slice[slice.length - 1] ?? "";
      while (slice.length < BATCH_CHUNK) slice.push(last);
      for (const row of batchAsk.all(...slice)) out.add(asText(row.cid));
    }
    return out;
  }

  deleteBody(cid: string): void {
    this.stmt("delete from bodies where cid = ?").run(cid);
  }

  putSet(set: StoredSet): void {
    this.stmt(
      `insert into sets (id, by_did, to_did, type, since_at, until_at, synced_at, cursor, used_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (id) do update set
         by_did = excluded.by_did,
         to_did = excluded.to_did,
         type = excluded.type,
         since_at = excluded.since_at,
         until_at = excluded.until_at,
         synced_at = excluded.synced_at,
         cursor = excluded.cursor,
         used_at = excluded.used_at`,
    ).run(
      set.id,
      set.by ?? null,
      set.to ?? null,
      set.type ?? null,
      set.since !== undefined ? BigInt(set.since) : null,
      set.until !== undefined ? BigInt(set.until) : null,
      BigInt(set.syncedAt),
      set.from ?? null,
      set.usedAt !== undefined ? BigInt(Math.trunc(set.usedAt)) : null,
    );
  }

  deleteSet(id: string): void {
    this.stmt("delete from sets where id = ?").run(id);
  }

  close(): void {
    if (this.driver.isOpen) this.driver.close();
  }
}
