// SQLite-backed `PagedRecordDb` implementation for Node.js / CLI devices (`@pol/device/sqlite`).
//
// Kept on a dedicated subpath export so browser bundles (`@pol/web`) never pull in `node:sqlite`.
// Delegates all schema, binary-CID B-tree indexing, causal `resolvePath` winner maintenance,
// and paginated query pushdown to `SqliteCore` (`sqlite-core.ts`).

import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { NegentropyItem } from "@pol/zu";
import type {
  HeldBackRelease,
  PagedQuery,
  PagedRecordDb,
  PurgeForeignResult,
  SetFilter,
  Slice,
  StoredBatch,
  StoredRecord,
  StoredSet,
} from "./record-db.ts";
import { type SqlDriver, SqliteCore, type SqlStatement, type SqlValue } from "./sqlite-core.ts";

export interface LiveRangeQuery {
  readonly by?: string;
  readonly to?: string;
  readonly type?: string;
  readonly key?: string;
  readonly since?: number | bigint;
  readonly until?: number | bigint;
  readonly limit?: number;
}

class NodeSqlDriver implements SqlDriver {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    if (path !== ":memory:") {
      this.db.exec("pragma journal_mode = wal;");
    }
  }

  get isOpen(): boolean {
    return this.db.isOpen;
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  prepare(sql: string): SqlStatement {
    const stmt: StatementSync = this.db.prepare(sql);
    stmt.setReadBigInts(true);
    return {
      run: (...args: SqlValue[]) => {
        stmt.run(...args);
      },
      get: (...args: SqlValue[]) => stmt.get(...args) as Record<string, unknown> | undefined,
      all: (...args: SqlValue[]) => stmt.all(...args) as Record<string, unknown>[],
    };
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }
}

export class SqliteRecordDb implements PagedRecordDb {
  readonly paged = true as const;
  private readonly core: SqliteCore;

  constructor(path = ":memory:") {
    this.core = new SqliteCore(new NodeSqlDriver(path));
  }

  /** Number of record rows read from SQLite, exposed for zero-scan / page-bound tests. */
  get rowsRead(): number {
    return this.core.rowsRead;
  }

  set rowsRead(value: number) {
    this.core.rowsRead = value;
  }

  /** Contiguous range scan directly on the materialized `current` table. */
  queryCurrent(q: LiveRangeQuery = {}): StoredRecord[] {
    return this.core.queryCurrentPage({ ...q, nowMs: Date.now() });
  }

  hasSync(cid: string): boolean {
    return this.core.hasSync(cid);
  }

  async hasCids(cids: readonly string[]): Promise<Set<string>> {
    return this.core.hasCids(cids);
  }

  async queryCurrentPage(q: PagedQuery): Promise<StoredRecord[]> {
    return this.core.queryCurrentPage(q);
  }

  async queryAllPage(q: PagedQuery): Promise<StoredRecord[]> {
    return this.core.queryAllPage(q);
  }

  async negentropyItems(filter: {
    readonly by?: string;
    readonly to?: string;
    readonly type?: string;
    readonly since?: number | bigint;
    readonly until?: number | bigint;
  }): Promise<NegentropyItem[]> {
    return this.core.negentropyItems(filter);
  }

  async nextHeldBackReleaseAt(): Promise<number | undefined> {
    return this.core.earliestHeldBackReleaseAt();
  }

  async releaseHeldBack(nowMs: number): Promise<HeldBackRelease> {
    return this.core.releaseHeldBack(nowMs);
  }

  async forgetSets(
    idle: readonly SetFilter[],
    kept: readonly SetFilter[],
    keepAuthorDid: string,
    nowMs?: number,
  ): Promise<PurgeForeignResult> {
    return this.core.forgetSets(idle, kept, keepAuthorDid, nowMs);
  }

  async purgeForeign(cityDid: string, keepAuthorDid: string, nowMs?: number): Promise<PurgeForeignResult> {
    return this.core.purgeForeign(cityDid, keepAuthorDid, nowMs);
  }

  async open(): Promise<{ ids: string[]; sets: StoredSet[]; waiting: StoredRecord[] }> {
    return this.core.open();
  }

  async slices(parts: readonly Slice[]): Promise<StoredRecord[]> {
    return this.core.slices(parts);
  }

  async since(by: string, at: number): Promise<StoredRecord[]> {
    return this.core.since(by, at);
  }

  async records(cids: readonly string[]): Promise<StoredRecord[]> {
    return this.core.records(cids);
  }

  async naming(bodies: readonly string[]): Promise<Map<string, string[]>> {
    return this.core.naming(bodies);
  }

  async putRecord(record: StoredRecord, nowMs?: number): Promise<void> {
    this.core.putRecord(record, nowMs);
  }

  async putAll(batch: StoredBatch, nowMs?: number): Promise<void> {
    this.core.putAll(batch, nowMs);
  }

  async deleteRecord(cid: string, nowMs?: number): Promise<void> {
    this.core.deleteRecord(cid, nowMs);
  }

  async record(cid: string): Promise<StoredRecord | undefined> {
    return this.core.record(cid);
  }

  async putBody(cid: string, bytes: Uint8Array): Promise<void> {
    this.core.putBody(cid, bytes);
  }

  async body(cid: string): Promise<Uint8Array | undefined> {
    return this.core.body(cid);
  }

  async getBodies(cids: readonly string[]): Promise<Map<string, Uint8Array>> {
    return this.core.getBodies(cids);
  }

  async bodiesHeld(cids: readonly string[]): Promise<Set<string>> {
    return this.core.bodiesHeld(cids);
  }

  async deleteBody(cid: string): Promise<void> {
    this.core.deleteBody(cid);
  }

  async putSet(set: StoredSet): Promise<void> {
    this.core.putSet(set);
  }

  async deleteSet(id: string): Promise<void> {
    this.core.deleteSet(id);
  }

  watch(): () => void {
    return () => {};
  }

  close(): void {
    this.core.close();
  }
}
