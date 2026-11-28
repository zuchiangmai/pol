import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { Cid, type Header, HOLD_BACK_MS, toHex } from "@pol/zu";

/** Bump when the layout changes: an older catalog is rebuilt from person stores. */
const LAYOUT = "3";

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
  create index if not exists heads_by_type on heads(by_did, type, at desc, cid desc);
  create index if not exists heads_by_cls on heads(by_did, cls, at desc, cid desc);
  create index if not exists heads_by_recent on heads(by_did, at desc, cid desc);
  create index if not exists heads_body on heads(body_cid) where body_cid is not null;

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
  create index if not exists current_recent on current(at desc, cid desc);

  create table if not exists held_back_paths (
    by_did     text not null,
    type       text not null,
    key        text not null,
    release_at integer not null,
    primary key (by_did, type, key)
  ) strict;
  create index if not exists held_back_release on held_back_paths(release_at);

  create table if not exists blob_holders (
    blob   blob not null,
    by_did text not null,
    primary key (blob, by_did)
  ) strict, without rowid;
  create table if not exists marks (
    by_did text primary key,
    top    integer not null,  -- the largest rowid of the person store taken in
    n      integer not null   -- how many of its headers were taken in
  ) strict, without rowid;
  create table if not exists meta (k text primary key, v text not null) strict;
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
}

export interface CatalogRow {
  cid: Uint8Array;
  by: string;
  at: bigint;
  header: Uint8Array;
}

interface Mark {
  readonly top: number;
  readonly n: number;
}

export interface CurrentWinner {
  readonly cid: Cid;
  readonly header: Header;
  readonly bytes: Uint8Array;
}

/** The class of a type, with its slash: "ev/" for "ev/event". */
export function classOf(type: string): string {
  return type.slice(0, type.indexOf("/") + 1);
}

/**
 * The city-wide catalog (zumind 0098, 0146, 0158): `heads` holds every verified header with `prev_refs` reverse
 * edges; `current` holds the one record each path refers to now, so ordinary queries are one range scan; `marks`
 * says for each person store how far the catalog has taken it in, written in the same transaction as what it took.
 */
export class Catalog {
  private readonly db: DatabaseSync;
  /** Whether the catalog was closed cleanly when it was last open: its marks are those of the person stores then. */
  readonly clean: boolean;
  /** Whether the catalog was empty when opened (a new file, an older layout, or a fill that did not finish): it is filled from every store. */
  readonly fresh: boolean;
  /** How often records of one city and type were added or got their body, since the catalog was opened. */
  private readonly versions = new Map<string, number>();
  private readonly moved = new Set<string>();
  private readonly stmts = new Map<string, StatementSync>();
  private nextHeldBackReleaseAt: bigint | undefined;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("pragma journal_mode = wal; pragma synchronous = normal;");
    this.db.exec(SCHEMA);
    const meta = (k: string): string | undefined => {
      const row = this.db.prepare("select v from meta where k = ?").get(k);
      return row ? String(row.v) : undefined;
    };
    this.fresh = meta("layout") !== LAYOUT || meta("filled") !== "yes";
    this.clean = !this.fresh && meta("state") === "closed";
    if (this.fresh) {
      this.db.exec(
        "drop table if exists heads; drop table if exists prev_refs; drop table if exists current; drop table if exists held_back_paths; drop table if exists blob_holders; drop table if exists marks; delete from meta;",
      );
      this.db.exec(SCHEMA);
      this.setMeta("layout", LAYOUT);
      this.setMeta("filled", "no");
    }
    this.setMeta("state", "open");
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

  /** That the catalog holds every person store, once a fresh catalog is filled. */
  filled(): void {
    this.setMeta("filled", "yes");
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
    this.move(`${to ?? ""}|${type}`);
  }

  private move(k: string): void {
    this.versions.set(k, (this.versions.get(k) ?? 0) + 1);
    if (this.db.isTransaction) this.moved.add(k);
  }

  /**
   * A number that changes whenever a record of this type written to this city
   * is added, or its body arrives. Something worked out from those records
   * may be kept for as long as the number stays the same.
   */
  version(to: string, type: string): number {
    return this.versions.get(`${to}|${type}`) ?? 0;
  }

  /**
   * A header a person store has kept, `seq` its rowid there (written into shadow `heads` + `prev_refs`, and the
   * store's mark). Returns false when the catalog held it already.
   */
  add(cid: Cid, bytes: Uint8Array, h: Header, seq: number): boolean {
    const res = this.stmt(
      `insert into heads (cid, by_did, to_did, type, cls, key, at, body_cid, header)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (cid) do nothing`,
    ).run(cid.bytes, h.by, h.to ?? null, h.type, classOf(h.type), h.key, BigInt(h.at), h.body?.bytes ?? null, bytes);
    if (Number(res.changes) === 0) return false;
    this.stmt(
      `insert into marks (by_did, top, n) values (?, ?, 1)
       on conflict (by_did) do update set top = max(top, excluded.top), n = n + 1`,
    ).run(h.by, seq);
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

  /** How far the catalog has taken in a person's store; undefined when it holds nothing of theirs. */
  mark(by: string): Mark | undefined {
    const row = this.stmt("select top, n from marks where by_did = ?").get(by);
    return row ? { top: Number(row.top), n: Number(row.n) } : undefined;
  }

  /** Everyone the catalog holds headers of. */
  marked(): string[] {
    return this.stmt("select by_did from marks")
      .all()
      .map((r) => r.by_did as string);
  }

  /**
   * Drops everything the catalog holds of one person, to be taken in again from their store or not at all. Returns
   * the paths of other people with a record that follows one of the dropped ones, whose `current` may change.
   */
  forget(by: string): { by: string; type: string; key: string }[] {
    const cids: Cid[] = [];
    for (const head of this.stmt("select cid, to_did, type from heads where by_did = ?").all(by)) {
      this.bump((head.to_did as string | null) ?? null, head.type as string);
      cids.push(Cid.fromBytes(head.cid as Uint8Array));
    }
    const paths = this.dependents(cids).filter((dep) => dep.by !== by);
    for (const table of ["heads", "prev_refs", "current", "held_back_paths", "blob_holders", "marks"]) {
      this.stmt(`delete from ${table} where by_did = ?`).run(by);
    }
    this.refreshHeldBack();
    return paths;
  }

  /** Updates or deletes the single winning live row for `(by, type, key)` in main table `current`. */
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

  /**
   * Returns all downstream paths `(by, type, key)` whose already-held records follow one of `cids`
   * directly or transitively via `prev`, so out-of-order bridge arrivals update `current`.
   */
  dependents(from: Cid | readonly Cid[]): { by: string; type: string; key: string }[] {
    const step = this.stmt("select child_cid, by_did, type, key from prev_refs where prev_cid = ?");
    const seenCids = new Set<string>();
    const paths = new Map<string, { by: string; type: string; key: string }>();
    const queue: Uint8Array[] = from instanceof Cid ? [from.bytes] : from.map((cid) => cid.bytes);
    while (queue.length > 0) {
      const cur = queue.pop() as Uint8Array;
      const rows = step.all(cur);
      for (const row of rows) {
        const child = row.child_cid as Uint8Array;
        const hex = toHex(child);
        if (seenCids.has(hex)) continue;
        seenCids.add(hex);
        const by = row.by_did as string;
        const type = row.type as string;
        const key = row.key as string;
        paths.set(`${by}\u0000${type}\u0000${key}`, { by, type, key });
        queue.push(child);
      }
    }
    return [...paths.values()];
  }

  /** The CIDs (bytes in hex) of every held record that follows `cid` through `prev`, read from the reverse edges. */
  followers(cid: Cid): Set<string> {
    const step = this.stmt("select child_cid from prev_refs where prev_cid = ?");
    const seen = new Set<string>();
    const queue: Uint8Array[] = [cid.bytes];
    while (queue.length > 0) {
      for (const row of step.all(queue.pop() as Uint8Array)) {
        const child = row.child_cid as Uint8Array;
        const hex = toHex(child);
        if (seen.has(hex)) continue;
        seen.add(hex);
        queue.push(child);
      }
    }
    return seen;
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
    if (f.by !== undefined) {
      where.push("by_did = ?");
      args.push(f.by);
    }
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

  private scanTable(
    table: "heads" | "current",
    f: CatalogFilter,
    n: number,
    from?: { at: bigint; cid: Uint8Array },
    maxAt?: bigint,
  ): CatalogRow[] {
    const { sql, args } = this.where(f);
    const clauses = [sql];
    if (maxAt !== undefined) {
      clauses.push("at <= ?");
      args.push(maxAt);
    }
    if (from) {
      clauses.push("(at, cid) < (?, ?)");
      args.push(from.at, from.cid);
    }
    args.push(n);
    const s = this.stmt(`select cid, by_did, at, header from ${table} where ${clauses.join(" and ")} order by at desc, cid desc limit ?`);
    s.setReadBigInts(true);
    return s.all(...args).map((r) => ({
      cid: r.cid as Uint8Array,
      by: r.by_did as string,
      at: r.at as bigint,
      header: r.header as Uint8Array,
    }));
  }

  /**
   * Shadow `heads` scan (`?all`): every matching active record including replaced and
   * removed ones, most recent first (`at desc, cid desc`), at most `n`.
   */
  recent(f: CatalogFilter, n: number, from?: { at: bigint; cid: Uint8Array }, nowMs = Date.now()): CatalogRow[] {
    const maxAt = BigInt(Math.trunc(nowMs)) + BigInt(HOLD_BACK_MS);
    return this.scanTable("heads", f, n, from, maxAt);
  }

  /**
   * Main `current` scan (without `all`): contiguous `O(n)` range scan over live
   * winning records only, most recent first (`at desc, cid desc`), at most `n`.
   */
  recentCurrent(f: CatalogFilter, n: number, from?: { at: bigint; cid: Uint8Array }): CatalogRow[] {
    return this.scanTable("current", f, n, from);
  }

  /** How many non-negative-timestamp headers match `f` and are not held back at `nowMs`. */
  activeCount(f: CatalogFilter, nowMs = Date.now()): number {
    const { sql, args } = this.where(f);
    args.push(BigInt(Math.trunc(nowMs)) + BigInt(HOLD_BACK_MS));
    return Number(this.stmt(`select count(*) as n from heads where ${sql} and at >= 0 and at <= ?`).get(...args)?.n ?? 0);
  }

  /** The Negentropy items of everything that matches: `at` and the CID's SHA-256 hash; a negative `at` cannot be one. */
  items(f: CatalogFilter): { timestamp: bigint; id: Uint8Array }[] {
    const { sql, args } = this.where(f);
    const s = this.stmt(`select at, cid from heads where ${sql} and at >= 0`);
    s.setReadBigInts(true);
    return s.all(...args).map((r) => ({ timestamp: r.at as bigint, id: (r.cid as Uint8Array).subarray(4) }));
  }

  /** How many items `items(f)` gives, without reading them: the matching headers whose `at` is not negative. */
  count(f: CatalogFilter): number {
    const { sql, args } = this.where(f);
    return Number(this.stmt(`select count(*) as n from heads where ${sql} and at >= 0`).get(...args)?.n ?? 0);
  }

  /** Runs `work` in one transaction. */
  batch(work: () => void): void {
    this.begin();
    try {
      work();
    } catch (err) {
      this.rollback();
      throw err;
    }
    this.commit();
  }

  begin(): void {
    this.db.exec("begin");
    this.moved.clear();
  }

  commit(): void {
    this.db.exec("commit");
    this.moved.clear();
  }

  /** Undoes the open transaction, if one is still open, and moves again every version it moved. */
  rollback(): void {
    if (this.db.isTransaction) this.db.exec("rollback");
    this.refreshHeldBack();
    const moved = [...this.moved];
    this.moved.clear();
    for (const k of moved) this.move(k);
  }

  /** Closes the catalog, marking it whole for the next start. */
  close(): void {
    if (!this.db.isOpen) return;
    this.setMeta("state", "closed");
    this.db.close();
  }

  /**
   * The row of the header added last to `heads`, 0 when there is none. Headers are only ever added while the catalog
   * is open (nothing deletes from `heads`), so each one added gets a larger row: a larger number says something was
   * added, and `addedAfter` says what.
   */
  lastAdded(): number {
    const row = this.stmt("select max(rowid) as last from heads").get();
    return Number(row?.last ?? 0);
  }

  /** At most `n` headers added after row `after`, in the order they were added: what a range of the set is made of. */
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
}
