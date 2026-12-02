import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import {
  type BlobRef,
  Cid,
  DecodeError,
  decode,
  decodeCell,
  decodeHeader,
  findBlobRefs,
  type Header,
  type Held,
  HOLD_BACK_MS,
  isHeldBack,
  type Lookup,
  resolvePath,
  type StateCell,
  toHex,
  vvOrder,
} from "@pol/zu";

const LAYOUT = "2";
const ITER_STEP = 500;

const TRUTH_SCHEMA = `
  create table if not exists heads (
    cid      blob not null,
    by_did   text not null,
    to_did   text,
    type     text not null,
    cls      text not null,
    key      text not null,
    at       integer not null,
    body_cid blob,
    is_gone  integer not null default 0,
    header   blob not null
  ) strict;
  create unique index if not exists heads_cid on heads(cid);
  create index if not exists heads_path on heads(by_did, type, key, at desc, cid desc);
  create index if not exists heads_to_type on heads(to_did, type, at desc, cid desc);
  create index if not exists heads_to_cls on heads(to_did, cls, at desc, cid desc);
  create index if not exists heads_type on heads(type, at desc, cid desc);
  create index if not exists heads_cls on heads(cls, at desc, cid desc);
  create index if not exists heads_type_key on heads(type, key, at desc, cid desc);
  create index if not exists heads_by_type on heads(by_did, type, at desc, cid desc);
  create index if not exists heads_by_cls on heads(by_did, cls, at desc, cid desc);
  create index if not exists heads_by_recent on heads(by_did, at desc, cid desc);
  create index if not exists heads_body on heads(body_cid, by_did) where body_cid is not null;

  create table if not exists bodies (
    cid   blob primary key,
    bytes blob not null
  ) strict;

  create table if not exists body_owners (
    by_did   text not null,
    body_cid blob not null,
    size     integer not null,
    primary key (by_did, body_cid)
  ) strict, without rowid;
  create index if not exists body_owners_cid on body_owners(body_cid);

  create table if not exists blob_refs (
    by_did   text not null,
    body_cid blob not null,
    blob_cid blob not null,
    size     integer not null,
    primary key (by_did, body_cid, blob_cid)
  ) strict, without rowid;
  create index if not exists blob_refs_blob on blob_refs(blob_cid, by_did);

  create table if not exists cells (
    by_did   text not null,
    slot     text not null,
    cid      blob not null,
    seq      integer not null,
    at       integer not null,
    is_gone  integer not null default 0,
    bytes    blob not null,
    primary key (by_did, slot, cid)
  ) strict;
  create index if not exists cells_by_seq on cells(by_did, seq);

  create table if not exists cell_seq (
    by_did   text primary key,
    last_seq integer not null
  ) strict, without rowid;

  create table if not exists cell_blob_refs (
    by_did   text not null,
    slot     text not null,
    cell_cid blob not null,
    blob_cid blob not null,
    size     integer not null,
    primary key (by_did, slot, cell_cid, blob_cid)
  ) strict, without rowid;
  create index if not exists cell_blob_refs_blob on cell_blob_refs(blob_cid, by_did);

  create table if not exists meta (k text primary key, v text not null) strict;
`;

const DERIVED_SCHEMA = `
  create table if not exists prev_refs (
    prev_cid  blob not null,
    child_cid blob not null,
    by_did    text not null,
    type      text not null,
    key       text not null,
    primary key (prev_cid, child_cid)
  ) strict, without rowid;

  create table if not exists current (
    by_did   text not null,
    type     text not null,
    key      text not null,
    to_did   text,
    cls      text not null,
    cid      blob not null,
    at       integer not null,
    body_cid blob not null,
    header   blob not null,
    primary key (by_did, type, key)
  ) strict;
  create index if not exists current_to_type on current(to_did, type, at desc, cid desc);
  create index if not exists current_to_cls on current(to_did, cls, at desc, cid desc);
  create index if not exists current_type on current(type, at desc, cid desc);
  create index if not exists current_cls on current(cls, at desc, cid desc);
  create index if not exists current_type_key on current(type, key, at desc, cid desc);
  create index if not exists current_by_type on current(by_did, type, at desc, cid desc);
  create index if not exists current_by_cls on current(by_did, cls, at desc, cid desc);
  create index if not exists current_by_recent on current(by_did, at desc, cid desc);

  create table if not exists frontier (
    by_did   text not null,
    type     text not null,
    key      text not null,
    cid      blob not null,
    to_did   text,
    cls      text not null,
    at       integer not null,
    body_cid blob,
    is_held  integer not null default 0,
    header   blob not null,
    primary key (by_did, type, key, cid)
  ) strict;
  create index if not exists frontier_to_type on frontier(to_did, type, at desc, cid desc);
  create index if not exists frontier_to_cls on frontier(to_did, cls, at desc, cid desc);
  create index if not exists frontier_type on frontier(type, at desc, cid desc);
  create index if not exists frontier_cls on frontier(cls, at desc, cid desc);
  create index if not exists frontier_type_key on frontier(type, key, at desc, cid desc);
  create index if not exists frontier_by_type on frontier(by_did, type, at desc, cid desc);
  create index if not exists frontier_by_cls on frontier(by_did, cls, at desc, cid desc);
  create index if not exists frontier_by_recent on frontier(by_did, at desc, cid desc);

  create table if not exists held_back_paths (
    by_did     text not null,
    type       text not null,
    key        text not null,
    release_at integer not null,
    primary key (by_did, type, key)
  ) strict;
  create index if not exists held_back_release on held_back_paths(release_at);
`;

/** What can narrow a question to the catalog. */
export interface CatalogFilter {
  by?: string;
  to?: string;
  /** A type, or a class with a star such as `ev/*`. */
  type?: string;
  key?: string;
  since?: number | bigint;
  until?: number | bigint;
  /** Whether private `me/*` records are visible to an authenticated owner request. */
  includePrivate?: boolean;
}

/** Row returned from a contiguous range scan over `current` or `heads`, joined with its held body when present. */
export interface CatalogRow {
  readonly cid: Uint8Array;
  readonly by: string;
  readonly at: bigint;
  readonly header: Uint8Array;
  readonly body: Uint8Array | null;
}

interface CurrentWinner {
  readonly cid: Cid;
  readonly header: Header;
  readonly bytes: Uint8Array;
}

function classOf(type: string): string {
  return type.slice(0, type.indexOf("/") + 1);
}

function blobRefsOf(bytes: Uint8Array): BlobRef[] {
  try {
    return findBlobRefs(decode(bytes));
  } catch (err) {
    if (err instanceof DecodeError) return [];
    throw err;
  }
}

function parseHeader(bytes: Uint8Array): Header {
  const h = decodeHeader(bytes);
  if (typeof h === "string") throw new Error(`stored header no longer decodes: ${h}`);
  return h;
}

/**
 * Unified single-SQLite WAL storage and range-index catalog (`host.sqlite`): stores `heads`, content-addressed
 * `bodies`, per-person `body_owners` and `blob_refs`, `prev_refs`, `held_back_paths`, and `0146` `current` indexes.
 */
export class Catalog {
  private readonly db: DatabaseSync;
  /** Whether the database was closed cleanly when it was last open. */
  readonly clean: boolean;
  /** Whether the database was freshly created or had its derived layout rebuilt on open. */
  readonly fresh: boolean;
  private readonly versions = new Map<string, number>();
  private readonly moved = new Set<string>();
  private readonly bytesByDid = new Map<string, number>();
  private readonly stmts = new Map<string, StatementSync>();
  private nextHeldBackReleaseAt: bigint | undefined;

  constructor(path: string, nowMs = Date.now()) {
    this.db = new DatabaseSync(path);
    this.db.exec("pragma journal_mode = wal; pragma synchronous = normal; pragma busy_timeout = 5000;");
    this.db.exec(TRUTH_SCHEMA);
    this.db.exec(DERIVED_SCHEMA);
    const layout = this.meta("layout");
    const filled = this.meta("filled");
    const state = this.meta("state");
    this.fresh = layout !== LAYOUT || filled !== "yes";
    this.clean = !this.fresh && state === "closed";
    if (this.fresh) {
      const hasTruth = Number(this.db.prepare("select count(*) as n from heads").get()?.n ?? 0) > 0;
      if (hasTruth) {
        this.rebuildDerived(nowMs);
      } else {
        this.setMeta("layout", LAYOUT);
        this.setMeta("filled", "yes");
      }
    }
    this.setMeta("state", "open");
    this.refreshHeldBack();
  }

  /** Whether the underlying `host.sqlite` connection is currently open. */
  get isOpen(): boolean {
    return this.db.isOpen;
  }

  /** Reads metadata key `k` from `meta`, or `undefined` when absent. */
  meta(k: string): string | undefined {
    const row = this.stmt("select v from meta where k = ?").get(k);
    return row ? String(row.v) : undefined;
  }

  /** Writes metadata key `k` in `meta`. */
  setMeta(k: string, v: string): void {
    this.stmt("insert into meta (k, v) values (?, ?) on conflict (k) do update set v = excluded.v").run(k, v);
  }

  /** Rebuilds derived `prev_refs`, `current`, `frontier`, and `held_back_paths` tables from `heads` in one transaction. */
  rebuildDerived(nowMs = Date.now()): void {
    this.stmts.clear();
    const run = (): void => {
      this.db.exec(
        "drop table if exists prev_refs; drop table if exists current; drop table if exists frontier; drop table if exists held_back_paths;",
      );
      this.db.exec(DERIVED_SCHEMA);
      const addPrev = this.stmt(
        `insert into prev_refs (prev_cid, child_cid, by_did, type, key)
         values (?, ?, ?, ?, ?) on conflict do nothing`,
      );
      for (const row of this.stmt("select cid, header from heads").all()) {
        const cidBytes = row.cid as Uint8Array;
        const h = parseHeader(row.header as Uint8Array);
        for (const prev of h.prev) {
          addPrev.run(prev.bytes, cidBytes, h.by, h.type, h.key);
        }
      }
      const lookup: Lookup = (id) => {
        let cid: Cid;
        try {
          cid = Cid.parse(id);
        } catch {
          return undefined;
        }
        const got = this.get(cid);
        if (!got) return undefined;
        const h = decodeHeader(got.header);
        return typeof h === "string" ? undefined : h;
      };
      for (const p of this.stmt("select distinct by_did, type, key from heads").all()) {
        this.syncCurrentPath(p.by_did as string, p.type as string, p.key as string, lookup, nowMs);
      }
      this.setMeta("layout", LAYOUT);
      this.setMeta("filled", "yes");
    };
    if (this.db.isTransaction) run();
    else this.batch(run);
    this.refreshHeldBack();
  }

  /** Re-reads the earliest pending hold-back release timestamp from SQLite. */
  refreshHeldBack(): void {
    const s = this.stmt("select min(release_at) as m from held_back_paths");
    s.setReadBigInts(true);
    const m = s.get()?.m;
    this.nextHeldBackReleaseAt = typeof m === "bigint" ? m : typeof m === "number" ? BigInt(Math.trunc(m)) : undefined;
  }

  /** Records or clears the earliest hold-back release timestamp for `(by, type, key)`. */
  setHeldBackPath(by: string, type: string, key: string, releaseAt: bigint | undefined): void {
    if (releaseAt === undefined) {
      if (this.nextHeldBackReleaseAt === undefined) return;
      const res = this.stmt("delete from held_back_paths where by_did = ? and type = ? and key = ?").run(by, type, key);
      if (Number(res.changes) > 0) this.refreshHeldBack();
      return;
    }
    this.stmt(
      `insert into held_back_paths (by_did, type, key, release_at)
       values (?, ?, ?, ?)
       on conflict (by_did, type, key) do update set release_at = excluded.release_at`,
    ).run(by, type, key, releaseAt);
    this.refreshHeldBack();
  }

  /** Earliest epoch-ms at which a held-back record matures, or `undefined` when none are waiting. */
  earliestHeldBackReleaseAt(): number | undefined {
    if (this.nextHeldBackReleaseAt === undefined) return undefined;
    if (this.nextHeldBackReleaseAt <= BigInt(Number.MIN_SAFE_INTEGER)) return Number.MIN_SAFE_INTEGER;
    if (this.nextHeldBackReleaseAt >= BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
    return Number(this.nextHeldBackReleaseAt);
  }

  /** Whether at least one held-back path has `release_at <= nowMs`. */
  hasMaturedHeldBack(nowMs: number): boolean {
    return this.nextHeldBackReleaseAt !== undefined && BigInt(Math.trunc(nowMs)) >= this.nextHeldBackReleaseAt;
  }

  /** Held-back paths whose `release_at <= nowMs`, with the minimum held-back `at` recorded for each. */
  maturedHeldBackPaths(nowMs: number): { by: string; type: string; key: string; minAt: bigint }[] {
    const nowBig = BigInt(Math.trunc(nowMs));
    if (this.nextHeldBackReleaseAt === undefined || nowBig < this.nextHeldBackReleaseAt) return [];
    const s = this.stmt("select by_did, type, key, release_at from held_back_paths where release_at <= ?");
    s.setReadBigInts(true);
    return s.all(nowBig).map((r) => ({
      by: r.by_did as string,
      type: r.type as string,
      key: r.key as string,
      minAt: (r.release_at as bigint) + BigInt(HOLD_BACK_MS),
    }));
  }

  /** Advances the catalog stamp for `(to, type)` when a held-back record matures. */
  touchVersion(to: string | null, type: string): void {
    this.bump(to, type);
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
    this.move(`${to ?? ""}|${type}`);
  }

  private move(k: string): void {
    this.versions.set(k, (this.versions.get(k) ?? 0) + 1);
    if (this.db.isTransaction) this.moved.add(k);
  }

  /**
   * A number that changes whenever a record of this type written to this city
   * is added, or its body arrives.
   */
  version(to: string, type: string): number {
    return this.versions.get(`${to}|${type}`) ?? 0;
  }

  /** Inserts a verified header into `heads` and `prev_refs`; returns `false` when already held. */
  add(cid: Cid, bytes: Uint8Array, h: Header, isGone = false): boolean {
    const res = this.stmt(
      `insert into heads (cid, by_did, to_did, type, cls, key, at, body_cid, is_gone, header)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (cid) do nothing`,
    ).run(cid.bytes, h.by, h.to ?? null, h.type, classOf(h.type), h.key, BigInt(h.at), h.body?.bytes ?? null, isGone ? 1 : 0, bytes);
    if (Number(res.changes) === 0) return false;
    const cachedBytes = this.bytesByDid.get(h.by);
    if (cachedBytes !== undefined) this.bytesByDid.set(h.by, cachedBytes + bytes.byteLength);
    if (h.prev.length > 0) {
      const addPrev = this.stmt(
        `insert into prev_refs (prev_cid, child_cid, by_did, type, key)
         values (?, ?, ?, ?, ?) on conflict do nothing`,
      );
      for (const prev of h.prev) {
        addPrev.run(prev.bytes, cid.bytes, h.by, h.type, h.key);
      }
    }
    this.bump(h.to ?? null, h.type);
    return true;
  }

  /** Re-evaluates `resolvePath` for `(by, type, key)` at `nowMs`, updates `current`, `frontier`, and `held_back_paths`, and returns newly replaced active CIDs whose bodies are still present. */
  syncCurrentPath(by: string, type: string, key: string, lookup: Lookup, nowMs = Date.now()): Cid[] {
    const nowInt = Math.trunc(nowMs);
    const s = this.stmt("select cid, at, is_gone, header from heads where by_did = ? and type = ? and key = ?");
    s.setReadBigInts(true);
    const rows = s.all(by, type, key);
    const byId = new Map<string, Uint8Array>();
    const goneIds = new Set<string>();
    const held: Held[] = [];
    const heldBack: { cid: Cid; header: Header; bytes: Uint8Array }[] = [];
    let minFutureAt: bigint | undefined;
    for (const row of rows) {
      const rowAt = row.at as bigint;
      const cid = Cid.fromBytes(row.cid as Uint8Array);
      const bytes = row.header as Uint8Array;
      const header = parseHeader(bytes);
      if (isHeldBack(rowAt, nowInt)) {
        if (minFutureAt === undefined || rowAt < minFutureAt) minFutureAt = rowAt;
        heldBack.push({ cid, header, bytes });
        continue;
      }
      const id = cid.toString();
      byId.set(id, bytes);
      if (Number(row.is_gone) === 1) goneIds.add(id);
      held.push({ cid, header });
    }
    this.setHeldBackPath(by, type, key, minFutureAt !== undefined ? minFutureAt - BigInt(HOLD_BACK_MS) : undefined);
    const activeLookup: Lookup = (id) => {
      const h = lookup(id);
      return h && !isHeldBack(h.at, nowInt) ? h : undefined;
    };
    const { current, refersTo } = resolvePath(held, activeLookup);
    const currentIds = new Set(current.map((r) => r.cid.toString()));
    this.setFrontier(by, type, key, current, byId, heldBack);
    if (refersTo && refersTo.header.body !== null) {
      const bytes = byId.get(refersTo.cid.toString());
      if (bytes) this.setCurrent(by, type, key, { cid: refersTo.cid, header: refersTo.header, bytes });
      else this.setCurrent(by, type, key, undefined);
    } else {
      this.setCurrent(by, type, key, undefined);
    }
    const replaced: Cid[] = [];
    for (const r of held) {
      const id = r.cid.toString();
      if (!currentIds.has(id) && r.header.body !== null && !goneIds.has(id)) replaced.push(r.cid);
    }
    return replaced;
  }

  private setFrontier(
    by: string,
    type: string,
    key: string,
    current: readonly Held[],
    byId: ReadonlyMap<string, Uint8Array>,
    heldBack: readonly { cid: Cid; header: Header; bytes: Uint8Array }[],
  ): void {
    this.stmt("delete from frontier where by_did = ? and type = ? and key = ?").run(by, type, key);
    if (current.length === 0 && heldBack.length === 0) return;
    const cls = classOf(type);
    const ins = this.stmt(
      `insert into frontier (by_did, type, key, cid, to_did, cls, at, body_cid, is_held, header)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of current) {
      const bytes = byId.get(r.cid.toString());
      if (!bytes) continue;
      ins.run(by, type, key, r.cid.bytes, r.header.to ?? null, cls, BigInt(r.header.at), r.header.body?.bytes ?? null, 0, bytes);
    }
    for (const hb of heldBack) {
      ins.run(by, type, key, hb.cid.bytes, hb.header.to ?? null, cls, BigInt(hb.header.at), hb.header.body?.bytes ?? null, 1, hb.bytes);
    }
  }

  /** Updates or deletes the single winning live row for `(by, type, key)` in `current`. */
  setCurrent(by: string, type: string, key: string, winner: CurrentWinner | undefined): void {
    const bodyCid = winner?.header.body ?? null;
    if (!winner || bodyCid === null) {
      this.stmt("delete from current where by_did = ? and type = ? and key = ?").run(by, type, key);
      return;
    }
    const { cid, header: h, bytes } = winner;
    this.stmt(
      `insert into current (by_did, type, key, to_did, cls, cid, at, body_cid, header)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (by_did, type, key) do update set
         to_did = excluded.to_did,
         cls = excluded.cls,
         cid = excluded.cid,
         at = excluded.at,
         body_cid = excluded.body_cid,
         header = excluded.header`,
    ).run(by, type, key, h.to ?? null, classOf(type), cid.bytes, BigInt(h.at), bodyCid.bytes, bytes);
  }

  private didsFrom(sql: string, ...args: SQLInputValue[]): string[] {
    return this.stmt(sql)
      .all(...args)
      .map((r) => r.by_did as string);
  }

  private headRows(sql: string, ...args: SQLInputValue[]): { cid: Uint8Array; header: Uint8Array }[] {
    return this.stmt(sql)
      .all(...args)
      .map((r) => ({ cid: r.cid as Uint8Array, header: r.header as Uint8Array }));
  }

  /** Whether `host.sqlite` holds at least one record by `by`. */
  hasPerson(by: string): boolean {
    return this.stmt("select 1 from heads where by_did = ? limit 1").get(by) !== undefined;
  }

  /** Every sorted DID for which `host.sqlite` holds at least one record. */
  dids(): string[] {
    return this.didsFrom("select distinct by_did from heads order by by_did");
  }

  /** Exact total bytes of stored headers and owned bodies for `by`. */
  recordBytes(by: string): number {
    const hit = this.bytesByDid.get(by);
    if (hit !== undefined) return hit;
    const row = this.stmt(
      `select
         coalesce((select sum(length(header)) from heads where by_did = ?), 0) +
         coalesce((select sum(size) from body_owners where by_did = ?), 0) as n`,
    ).get(by, by);
    const total = Number(row?.n ?? 0);
    this.bytesByDid.set(by, total);
    return total;
  }

  /** Drops everything held of `by`, cleaning unshared bodies, and returns affected downstream paths of others. */
  forget(by: string): { by: string; type: string; key: string }[] {
    const cids: Cid[] = [];
    const ownHeaders = this.stmt("select cid, to_did, type, header from heads where by_did = ?").all(by);
    for (const head of ownHeaders) {
      this.bump((head.to_did as string | null) ?? null, head.type as string);
      cids.push(Cid.fromBytes(head.cid as Uint8Array));
    }
    const paths = this.dependents(cids).filter((dep) => dep.by !== by);
    const dropPrev = this.stmt("delete from prev_refs where prev_cid = ? and child_cid = ?");
    for (const head of ownHeaders) {
      const childBytes = head.cid as Uint8Array;
      const h = parseHeader(head.header as Uint8Array);
      for (const prev of h.prev) dropPrev.run(prev.bytes, childBytes);
    }
    const ownedBodies = this.stmt("select body_cid from body_owners where by_did = ?")
      .all(by)
      .map((r) => r.body_cid as Uint8Array);
    for (const table of [
      "blob_refs",
      "body_owners",
      "current",
      "frontier",
      "held_back_paths",
      "heads",
      "cell_blob_refs",
      "cells",
      "cell_seq",
    ]) {
      this.stmt(`delete from ${table} where by_did = ?`).run(by);
    }
    const dropBody = this.stmt("delete from bodies where cid = ? and not exists (select 1 from body_owners where body_cid = ?)");
    for (const body of ownedBodies) dropBody.run(body, body);
    this.bytesByDid.delete(by);
    this.refreshHeldBack();
    return paths;
  }

  private walkChildren(roots: readonly Uint8Array[], visit: (hex: string, row: Record<string, unknown>) => void): void {
    const step = this.stmt("select child_cid, by_did, type, key from prev_refs where prev_cid = ?");
    const seen = new Set<string>();
    const queue = [...roots];
    while (queue.length > 0) {
      for (const row of step.all(queue.pop() as Uint8Array)) {
        const child = row.child_cid as Uint8Array;
        const hex = toHex(child);
        if (seen.has(hex)) continue;
        seen.add(hex);
        visit(hex, row);
        queue.push(child);
      }
    }
  }

  /** Returns downstream paths `(by, type, key)` whose held records follow `from` directly or transitively via `prev`. */
  dependents(from: Cid | readonly Cid[]): { by: string; type: string; key: string }[] {
    const paths = new Map<string, { by: string; type: string; key: string }>();
    const roots = from instanceof Cid ? [from.bytes] : from.map((cid) => cid.bytes);
    this.walkChildren(roots, (_hex, row) => {
      const by = row.by_did as string;
      const type = row.type as string;
      const key = row.key as string;
      paths.set(`${by}\u0000${type}\u0000${key}`, { by, type, key });
    });
    return [...paths.values()];
  }

  /** The CIDs (bytes in hex) of every held record that follows `cid` through `prev`. */
  followers(cid: Cid): Set<string> {
    const out = new Set<string>();
    this.walkChildren([cid.bytes], (hex) => out.add(hex));
    return out;
  }

  /** The header with this CID, whoever wrote it. */
  get(cid: Cid): { by: string; header: Uint8Array } | undefined {
    const row = this.stmt("select by_did, header from heads where cid = ?").get(cid.bytes);
    return row ? { by: row.by_did as string, header: row.header as Uint8Array } : undefined;
  }

  /** Header bytes of `cid` written by `by`, or `undefined`. */
  headerOf(by: string, cid: Cid): Uint8Array | undefined {
    const row = this.stmt("select header from heads where cid = ? and by_did = ?").get(cid.bytes, by);
    return row ? (row.header as Uint8Array) : undefined;
  }

  /** Whether record `cid` of `by` has had its body discarded after a removal. */
  isGone(by: string, cid: Cid): boolean {
    const row = this.stmt("select is_gone from heads where cid = ? and by_did = ?").get(cid.bytes, by);
    return row !== undefined && Number(row.is_gone) === 1;
  }

  /** Largest `rowid` and header count for `by` in `heads`. */
  extent(by: string): { top: number; n: number } {
    const row = this.stmt("select coalesce(max(rowid), 0) as top, count(*) as n from heads where by_did = ?").get(by);
    return { top: Number(row?.top ?? 0), n: Number(row?.n ?? 0) };
  }

  /** Snapshot generator of headers of `by` with `rowid > seq`, in arrival order, without holding a statement across yields. */
  *keptAfter(by: string, seq: number): Generator<{ seq: number; cid: Uint8Array; header: Uint8Array }> {
    const maxRow = Number(this.stmt("select coalesce(max(rowid), 0) as top from heads where by_did = ?").get(by)?.top ?? 0);
    let cursor = seq;
    while (cursor < maxRow) {
      const batch = this.stmt(
        "select rowid, cid, header from heads where by_did = ? and rowid > ? and rowid <= ? order by rowid limit ?",
      ).all(by, cursor, maxRow, ITER_STEP);
      if (batch.length === 0) break;
      for (const row of batch) {
        const rowSeq = Number(row.rowid);
        cursor = rowSeq;
        yield { seq: rowSeq, cid: row.cid as Uint8Array, header: row.header as Uint8Array };
      }
    }
  }

  /** Distinct `(type, key)` paths held for `by`. */
  pathsOf(by: string): { type: string; key: string }[] {
    return this.stmt("select distinct type, key from heads where by_did = ?")
      .all(by)
      .map((row) => ({ type: row.type as string, key: row.key as string }));
  }

  /** Raw `{ cid, header }` rows at `(by, type, key)`. */
  atPathRows(by: string, type: string, key: string): { cid: Uint8Array; header: Uint8Array }[] {
    return this.headRows("select cid, header from heads where by_did = ? and type = ? and key = ?", by, type, key);
  }

  /** Raw `{ cid, header }` rows at `(by, type, key)` with `at` in `[minAt, maxAt]`, oldest first. */
  maturedAtPathRows(by: string, type: string, key: string, minAt: bigint, maxAt: bigint): { cid: Uint8Array; header: Uint8Array }[] {
    return this.headRows(
      "select cid, header from heads where by_did = ? and type = ? and key = ? and at >= ? and at <= ? order by at asc, cid asc",
      by,
      type,
      key,
      minAt,
      maxAt,
    );
  }

  /** Raw `{ cid, header }` rows of `by` matching `f`, most recent first. */
  selectByRows(by: string, f: CatalogFilter): { cid: Uint8Array; header: Uint8Array }[] {
    const { sql, args } = this.where({ ...f, by });
    return this.headRows(`select cid, header from heads where ${sql} order by at desc, cid desc`, ...args);
  }

  /** Whether `by` currently owns `bodyCid`. */
  hasBody(by: string, bodyCid: Cid): boolean {
    return this.stmt("select 1 from body_owners where by_did = ? and body_cid = ?").get(by, bodyCid.bytes) !== undefined;
  }

  /** Returns the bytes of `bodyCid` when owned by `by`, or `undefined`. */
  getBody(by: string, bodyCid: Cid): Uint8Array | undefined {
    const row = this.stmt(
      "select b.bytes from body_owners o join bodies b on b.cid = o.body_cid where o.by_did = ? and o.body_cid = ?",
    ).get(by, bodyCid.bytes);
    return row ? (row.bytes as Uint8Array) : undefined;
  }

  /** Returns the bytes of `bodyCid` if owned by anyone on the host, or `undefined`. */
  anyBody(bodyCid: Cid): Uint8Array | undefined {
    const row = this.stmt("select bytes from bodies where cid = ? and exists (select 1 from body_owners where body_cid = ?)").get(
      bodyCid.bytes,
      bodyCid.bytes,
    );
    return row ? (row.bytes as Uint8Array) : undefined;
  }

  /** Stores content-addressed `bytes` for `bodyCid` under owner `by`, indexing any blob references. */
  putBody(by: string, bodyCid: Cid, bytes: Uint8Array): boolean {
    const ownerRes = this.stmt(
      "insert into body_owners (by_did, body_cid, size) values (?, ?, ?) on conflict (by_did, body_cid) do nothing",
    ).run(by, bodyCid.bytes, bytes.byteLength);
    if (Number(ownerRes.changes) === 0) return false;
    this.stmt("insert into bodies (cid, bytes) values (?, ?) on conflict (cid) do nothing").run(bodyCid.bytes, bytes);
    const cachedBytes = this.bytesByDid.get(by);
    if (cachedBytes !== undefined) this.bytesByDid.set(by, cachedBytes + bytes.byteLength);

    const sizes = new Map<string, { cid: Cid; size: bigint }>();
    for (const ref of blobRefsOf(bytes)) {
      const id = ref.ref.toString();
      const size = BigInt(ref.size);
      if ((sizes.get(id)?.size ?? -1n) < size) sizes.set(id, { cid: ref.ref, size });
    }
    if (sizes.size > 0) {
      const addRef = this.stmt(
        `insert into blob_refs (by_did, body_cid, blob_cid, size) values (?, ?, ?, ?)
         on conflict (by_did, body_cid, blob_cid) do update set size = max(size, excluded.size)`,
      );
      for (const { cid, size } of sizes.values()) addRef.run(by, bodyCid.bytes, cid.bytes, size);
    }
    for (const row of this.stmt("select distinct to_did, type from heads where body_cid = ? and by_did = ?").all(bodyCid.bytes, by)) {
      this.bump((row.to_did as string | null) ?? null, row.type as string);
    }
    return true;
  }

  /** Whether `by` holds a non-gone record referencing `bodyCid` without yet owning its body. */
  wantsBody(by: string, bodyCid: Cid): boolean {
    const row = this.stmt("select 1 from heads where body_cid = ? and by_did = ? and is_gone = 0 limit 1").get(bodyCid.bytes, by);
    return row !== undefined && !this.hasBody(by, bodyCid);
  }

  /** Records of `by` whose held body refers to `blob`, with the stated blob size. */
  referring(by: string, blob: Cid): { cid: Cid; type: string; key: string; size: bigint }[] {
    const query = this.stmt(
      `select h.cid, h.type, h.key, b.size
       from blob_refs b
       join heads h on h.body_cid = b.body_cid and h.by_did = b.by_did
       where b.blob_cid = ? and b.by_did = ? and h.is_gone = 0`,
    );
    query.setReadBigInts(true);
    return query.all(blob.bytes, by).map((row) => ({
      cid: Cid.fromBytes(row.cid as Uint8Array),
      type: row.type as string,
      key: row.key as string,
      size: row.size as bigint,
    }));
  }

  /** Blobs referred to by the currently held bodies of `records` written by `by`. */
  blobsOf(by: string, records: readonly Cid[]): Cid[] {
    const query = this.stmt(
      `select b.blob_cid
       from heads h
       join blob_refs b on b.by_did = h.by_did and b.body_cid = h.body_cid
       where h.cid = ? and h.by_did = ? and h.is_gone = 0`,
    );
    const out = new Map<string, Cid>();
    for (const record of records) {
      for (const row of query.all(record.bytes, by)) {
        const cid = Cid.fromBytes(row.blob_cid as Uint8Array);
        out.set(cid.toString(), cid);
      }
    }
    return [...out.values()];
  }

  /** Distinct blobs referred to by all held bodies of `by`. */
  referredBlobs(by: string): Cid[] {
    return this.stmt("select distinct blob_cid from blob_refs where by_did = ?")
      .all(by)
      .map((row) => Cid.fromBytes(row.blob_cid as Uint8Array));
  }

  /** Marks `cids` of `by` as `is_gone = 1`, dropping `body_owners`, `blob_refs`, and unshared `bodies`. */
  discardBodies(by: string, cids: readonly Cid[]): void {
    const mark = this.stmt("update heads set is_gone = 1 where cid = ? and by_did = ? and body_cid is not null");
    const bodyOf = this.stmt("select body_cid from heads where cid = ? and by_did = ?");
    const stillKept = this.stmt("select 1 from heads where body_cid = ? and by_did = ? and is_gone = 0 limit 1");
    const ownerSize = this.stmt("select size from body_owners where by_did = ? and body_cid = ?");
    const dropRefs = this.stmt("delete from blob_refs where by_did = ? and body_cid = ?");
    const dropOwner = this.stmt("delete from body_owners where by_did = ? and body_cid = ?");
    const dropBody = this.stmt("delete from bodies where cid = ? and not exists (select 1 from body_owners where body_cid = ?)");
    for (const cid of cids) {
      mark.run(cid.bytes, by);
      const row = bodyOf.get(cid.bytes, by);
      const body = row?.body_cid as Uint8Array | null | undefined;
      if (!body) continue;
      if (stillKept.get(body, by) !== undefined) continue;
      const owned = ownerSize.get(by, body);
      if (owned !== undefined) {
        dropRefs.run(by, body);
        dropOwner.run(by, body);
        const cachedBytes = this.bytesByDid.get(by);
        if (cachedBytes !== undefined) this.bytesByDid.set(by, Math.max(0, cachedBytes - Number(owned.size)));
      }
      dropBody.run(body, body);
    }
  }

  /** Who wrote a record whose body is `body`. */
  bodyHolders(body: Cid): string[] {
    return this.didsFrom("select distinct by_did from heads where body_cid = ?", body.bytes);
  }

  /** Who currently owns a body referring to `blob`. */
  blobHolders(blob: Cid): string[] {
    return this.didsFrom("select distinct by_did from blob_refs where blob_cid = ?", blob.bytes);
  }

  private where(f: CatalogFilter, prefix = ""): { sql: string; args: SQLInputValue[] } {
    const col = (name: string): string => (prefix ? `${prefix}.${name}` : name);
    const where: string[] = [];
    const args: SQLInputValue[] = [];
    if (f.by !== undefined) {
      where.push(`${col("by_did")} = ?`);
      args.push(f.by);
    }
    if (f.to !== undefined) {
      where.push(`${col("to_did")} = ?`);
      args.push(f.to);
    }
    if (f.type?.endsWith("/*")) {
      if (!f.includePrivate && f.type === "me/*") {
        where.push("0");
      } else {
        where.push(`${col("cls")} = ?`);
        args.push(f.type.slice(0, -1));
      }
    } else if (f.type !== undefined) {
      if (!f.includePrivate && (f.type === "me" || f.type.startsWith("me/"))) {
        where.push("0");
      } else {
        where.push(`${col("type")} = ?`);
        args.push(f.type);
      }
    } else if (!f.includePrivate) {
      where.push(`${col("cls")} != 'me/'`);
    }
    if (f.key !== undefined) {
      where.push(`${col("key")} = ?`);
      args.push(f.key);
    }
    if (f.since !== undefined) {
      where.push(`${col("at")} >= ?`);
      args.push(BigInt(f.since));
    }
    if (f.until !== undefined) {
      where.push(`${col("at")} < ?`);
      args.push(BigInt(f.until));
    }
    return { sql: where.length ? where.join(" and ") : "1", args };
  }

  /** Who has written records that match `f`. */
  holders(f: CatalogFilter): string[] {
    const { sql, args } = this.where(f);
    return this.didsFrom(`select distinct by_did from heads where ${sql}`, ...args);
  }

  private scanTable(
    table: "heads" | "current" | "frontier",
    f: CatalogFilter,
    n: number,
    from?: { at: bigint; cid: Uint8Array },
    maxAt?: bigint,
  ): CatalogRow[] {
    const alias = table === "current" ? "c" : table === "frontier" ? "f" : "h";
    const { sql, args } = this.where(f, alias);
    const clauses = [sql];
    if (table === "frontier") clauses.push("f.is_held = 0");
    if (maxAt !== undefined) {
      if (from && from.at <= maxAt) {
        clauses.push(`(${alias}.at, ${alias}.cid) < (?, ?)`);
        args.push(from.at, from.cid);
      } else {
        clauses.push(`${alias}.at <= ?`);
        args.push(maxAt);
      }
    } else if (from) {
      clauses.push(`(${alias}.at, ${alias}.cid) < (?, ?)`);
      args.push(from.at, from.cid);
    }
    args.push(n);
    const ownerJoin =
      table === "current"
        ? "left join body_owners o on o.by_did = c.by_did and o.body_cid = c.body_cid"
        : table === "frontier"
          ? "left join body_owners o on f.body_cid is not null and o.by_did = f.by_did and o.body_cid = f.body_cid"
          : "left join body_owners o on h.is_gone = 0 and o.by_did = h.by_did and o.body_cid = h.body_cid";
    const s = this.stmt(
      `select ${alias}.cid, ${alias}.by_did, ${alias}.at, ${alias}.header, b.bytes as body
       from ${table} ${alias}
       ${ownerJoin}
       left join bodies b on b.cid = o.body_cid
       where ${clauses.join(" and ")}
       order by ${alias}.at desc, ${alias}.cid desc
       limit ?`,
    );
    s.setReadBigInts(true);
    return s.all(...args).map((r) => ({
      cid: r.cid as Uint8Array,
      by: r.by_did as string,
      at: r.at as bigint,
      header: r.header as Uint8Array,
      body: (r.body as Uint8Array | null) ?? null,
    }));
  }

  /**
   * Shadow `heads` scan (`?all`): every matching active record including replaced and
   * removed ones, joined with its held body, most recent first (`at desc, cid desc`), at most `n`.
   */
  recent(f: CatalogFilter, n: number, from?: { at: bigint; cid: Uint8Array }, nowMs = Date.now()): CatalogRow[] {
    const maxAt = BigInt(Math.trunc(nowMs)) + BigInt(HOLD_BACK_MS);
    return this.scanTable("heads", f, n, from, maxAt);
  }

  /**
   * Main `current` scan (without `all`): contiguous `O(n)` range scan over live
   * winning records joined with their held bodies, most recent first (`at desc, cid desc`), at most `n`.
   */
  recentCurrent(f: CatalogFilter, n: number, from?: { at: bigint; cid: Uint8Array }): CatalogRow[] {
    return this.scanTable("current", f, n, from);
  }

  /**
   * Causal `frontier` scan (`?frontier`): active causal-maximal records (live winners, concurrent fork tips,
   * and latest path tombstones), joined with their held bodies, most recent first (`at desc, cid desc`), at most `n`.
   */
  recentFrontier(f: CatalogFilter, n: number, from?: { at: bigint; cid: Uint8Array }): CatalogRow[] {
    return this.scanTable("frontier", f, n, from);
  }

  /** Paths matching `filterType` that currently hold more than one un-discarded body in `heads`. */
  prunableMultiVersionPaths(filterType: (type: string) => boolean): { by: string; type: string; key: string }[] {
    return this.stmt(
      "select by_did, type, key from heads where is_gone = 0 and body_cid is not null group by by_did, type, key having count(*) > 1",
    )
      .all()
      .filter((r) => filterType(r.type as string))
      .map((r) => ({ by: r.by_did as string, type: r.type as string, key: r.key as string }));
  }

  /** How many non-negative-timestamp headers match `f` and are not held back at `nowMs`. */
  activeCount(f: CatalogFilter, nowMs = Date.now()): number {
    const { sql, args } = this.where(f);
    args.push(BigInt(Math.trunc(nowMs)) + BigInt(HOLD_BACK_MS));
    return Number(this.stmt(`select count(*) as n from heads where ${sql} and at >= 0 and at <= ?`).get(...args)?.n ?? 0);
  }

  /** The Negentropy items of everything that matches `f`: `at` and the CID's SHA-256 hash (`at >= 0`). */
  items(f: CatalogFilter): { timestamp: bigint; id: Uint8Array }[] {
    const { sql, args } = this.where(f);
    const s = this.stmt(`select at, cid from heads where ${sql} and at >= 0`);
    s.setReadBigInts(true);
    return s.all(...args).map((r) => ({ timestamp: r.at as bigint, id: (r.cid as Uint8Array).subarray(4) }));
  }

  /** The Negentropy items on the causal `frontier` matching `f`: active maximal tips, tombstones, and held-back arrivals (`at >= 0`). */
  frontierItems(f: CatalogFilter): { timestamp: bigint; id: Uint8Array }[] {
    const { sql, args } = this.where(f);
    const s = this.stmt(`select at, cid from frontier where ${sql} and at >= 0`);
    s.setReadBigInts(true);
    return s.all(...args).map((r) => ({ timestamp: r.at as bigint, id: (r.cid as Uint8Array).subarray(4) }));
  }

  /** How many items `items(f)` gives, without reading them (`at >= 0`). */
  count(f: CatalogFilter): number {
    const { sql, args } = this.where(f);
    return Number(this.stmt(`select count(*) as n from heads where ${sql} and at >= 0`).get(...args)?.n ?? 0);
  }

  /** Runs `work` in one `BEGIN IMMEDIATE` transaction. */
  batch<T>(work: () => T): T {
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

  /** Begins a `BEGIN IMMEDIATE` write transaction on `host.sqlite`. */
  begin(): void {
    this.db.exec("begin immediate");
    this.moved.clear();
  }

  /** Commits the active write transaction on `host.sqlite`. */
  commit(): void {
    this.db.exec("commit");
    this.moved.clear();
  }

  /** Rolls back the active transaction if open, invalidates caches, and bumps moved versions. */
  rollback(): void {
    if (this.db.isTransaction) this.db.exec("rollback");
    this.bytesByDid.clear();
    this.refreshHeldBack();
    const moved = [...this.moved];
    this.moved.clear();
    for (const k of moved) this.move(k);
  }

  /** Closes `host.sqlite`, marking it cleanly closed for the next start. */
  close(): void {
    if (!this.db.isOpen) return;
    this.setMeta("state", "closed");
    this.stmts.clear();
    this.db.close();
  }

  /** Largest `rowid` in `heads`, or `0` when empty. */
  lastAdded(): number {
    const row = this.stmt("select max(rowid) as last from heads").get();
    return Number(row?.last ?? 0);
  }

  /** At most `n` headers added after `after` in `rowid` arrival order. */
  addedAfter(after: number, n: number): { row: number; by: string; to: string | undefined; type: string; at: bigint; id: Uint8Array }[] {
    const s = this.stmt("select rowid as row, by_did, to_did, type, at, cid from heads where rowid > ? order by rowid limit ?");
    s.setReadBigInts(true);
    return s.all(after, n).map((r) => ({
      row: Number(r.row),
      by: r.by_did as string,
      to: (r.to_did as string | null) ?? undefined,
      type: r.type as string,
      at: r.at as bigint,
      id: (r.cid as Uint8Array).subarray(4),
    }));
  }

  /** Decoded `{ row, cid, header }` entries added after `after` in `rowid` arrival order, at most `n`. */
  addedRecordsAfter(after: number, n: number): { row: number; cid: Cid; header: Header }[] {
    return this.stmt("select rowid as row, cid, header from heads where rowid > ? order by rowid limit ?")
      .all(after, n)
      .map((r) => ({
        row: Number(r.row),
        cid: Cid.fromBytes(r.cid as Uint8Array),
        header: parseHeader(r.header as Uint8Array),
      }));
  }

  /** Whether `cells` holds at least one state cell for `by`. */
  hasCells(by: string): boolean {
    return this.stmt("select 1 from cells where by_did = ? limit 1").get(by) !== undefined;
  }

  /** Inserts `cell` into the per-slot antichain, replacing any dominated rows in place and advancing `cell_seq`. */
  putCell(cell: StateCell, cid: Cid, bytes: Uint8Array): { status: "ok" | "dominated"; seq: number; kept: boolean; replacedBlobs: Cid[] } {
    const seqRow = this.stmt("select last_seq from cell_seq where by_did = ?").get(cell.by);
    const currentSeq = Number(seqRow?.last_seq ?? 0);
    const existingRows = this.stmt("select cid, seq, at, bytes from cells where by_did = ? and slot = ?").all(cell.by, cell.slot);
    const replacedCids: Uint8Array[] = [];

    for (const row of existingRows) {
      const existingCidBytes = row.cid as Uint8Array;
      const existingCid = Cid.fromBytes(existingCidBytes);
      if (existingCid.equals(cid)) {
        return { status: "ok", seq: Number(row.seq), kept: false, replacedBlobs: [] };
      }
      const existingCell = decodeCell(row.bytes as Uint8Array);
      if (typeof existingCell === "string") continue;
      const order = vvOrder(cell.vv, existingCell.vv);
      if (order === "dominated") {
        return { status: "dominated", seq: currentSeq, kept: false, replacedBlobs: [] };
      }
      if (order === "equal") {
        const cmpAt = BigInt(cell.at) - BigInt(existingCell.at);
        const wins = cmpAt !== 0n ? cmpAt > 0n : cid.compare(existingCid) > 0;
        if (!wins) return { status: "dominated", seq: currentSeq, kept: false, replacedBlobs: [] };
        replacedCids.push(existingCidBytes);
      } else if (order === "dominates") {
        replacedCids.push(existingCidBytes);
      }
    }

    const replacedBlobs: Cid[] = [];
    if (replacedCids.length > 0) {
      const seenBlobs = new Set<string>();
      const readBlobRefs = this.stmt("select blob_cid from cell_blob_refs where by_did = ? and slot = ? and cell_cid = ?");
      const dropBlobRefs = this.stmt("delete from cell_blob_refs where by_did = ? and slot = ? and cell_cid = ?");
      const dropCell = this.stmt("delete from cells where by_did = ? and slot = ? and cid = ?");
      for (const oldCid of replacedCids) {
        for (const r of readBlobRefs.all(cell.by, cell.slot, oldCid)) {
          const bCid = Cid.fromBytes(r.blob_cid as Uint8Array);
          const id = bCid.toString();
          if (!seenBlobs.has(id)) {
            seenBlobs.add(id);
            replacedBlobs.push(bCid);
          }
        }
        dropBlobRefs.run(cell.by, cell.slot, oldCid);
        dropCell.run(cell.by, cell.slot, oldCid);
      }
    }

    const nextSeq = currentSeq + 1;
    this.stmt("insert into cell_seq (by_did, last_seq) values (?, ?) on conflict(by_did) do update set last_seq = excluded.last_seq").run(
      cell.by,
      nextSeq,
    );
    this.stmt("insert into cells (by_did, slot, cid, seq, at, is_gone, bytes) values (?, ?, ?, ?, ?, ?, ?)").run(
      cell.by,
      cell.slot,
      cid.bytes,
      nextSeq,
      BigInt(cell.at),
      cell.box === null ? 1 : 0,
      bytes,
    );

    if (cell.box !== null && cell.blobs && cell.blobs.length > 0) {
      const putBlobRef = this.stmt("insert or replace into cell_blob_refs (by_did, slot, cell_cid, blob_cid, size) values (?, ?, ?, ?, ?)");
      for (const ref of cell.blobs) {
        putBlobRef.run(cell.by, cell.slot, cid.bytes, ref.ref.bytes, BigInt(ref.size));
      }
    }

    return { status: "ok", seq: nextSeq, kept: true, replacedBlobs };
  }

  /** Lists active antichain cells of `by` with `seq > after`, optionally filtered to one `slot`. */
  listCells(by: string, after = 0, slot?: string): { seq: number; cells: Uint8Array[] } {
    const seqRow = this.stmt("select last_seq from cell_seq where by_did = ?").get(by);
    const seq = Number(seqRow?.last_seq ?? 0);
    const rows =
      slot === undefined
        ? this.stmt("select bytes from cells where by_did = ? and seq > ? order by seq asc, cid asc").all(by, after)
        : this.stmt("select bytes from cells where by_did = ? and slot = ? and seq > ? order by seq asc, cid asc").all(by, slot, after);
    return { seq, cells: rows.map((r) => r.bytes as Uint8Array) };
  }

  /** People whose live state cells refer to `blob`, with the largest stated size per person. */
  cellBlobReferrers(blob: Cid): { did: string; size: bigint }[] {
    const s = this.stmt("select by_did, max(size) as size from cell_blob_refs where blob_cid = ? group by by_did");
    s.setReadBigInts(true);
    return s.all(blob.bytes).map((r) => ({ did: r.by_did as string, size: r.size as bigint }));
  }

  /** Distinct blob CIDs referenced by live state cells of `by`. */
  cellReferredBlobs(by: string): Cid[] {
    return this.stmt("select distinct blob_cid from cell_blob_refs where by_did = ?")
      .all(by)
      .map((r) => Cid.fromBytes(r.blob_cid as Uint8Array));
  }
}
