import type { UnitSnapshotRow } from "./record-db.ts";
import type { SqlDriver, SqlStatement } from "./sqlite-core.ts";

/** Hard ceiling for a single serialized projection snapshot in `views.db` (2 MiB). */
export const MAX_UNIT_SNAPSHOT_BYTES = 2 * 1024 * 1024;

const VIEWS_SCHEMA_VERSION = 1;
const VIEWS_PRAGMAS = "pragma views.synchronous = off; pragma views.temp_store = memory; pragma views.cache_size = -2000;";

const VIEWS_SCHEMA = `
  create table if not exists views._unit_snapshots (
    unit_id       text primary key,
    fingerprint   text not null,
    version       integer not null,
    reads_hash    text not null,
    db_epoch      text not null,
    watermark_seq integer not null,
    updated_at    integer not null,
    payload       blob not null
  ) strict;
`;

function asText(val: unknown): string {
  return typeof val === "string" ? val : "";
}

function asInt(val: unknown): number {
  if (typeof val === "bigint") return Number(val);
  if (typeof val === "number") return Math.trunc(val);
  return 0;
}

function asBytes(val: unknown): Uint8Array {
  if (val instanceof Uint8Array) return new Uint8Array(val);
  if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength).slice();
  if (val instanceof ArrayBuffer) return new Uint8Array(val.slice(0));
  return new Uint8Array(0);
}

function escapeSqlString(raw: string): string {
  return raw.replace(/'/g, "''");
}

function isRecoverableViewsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /corrupt|not a database|malformed|disk i\/o|no such table|readonly|sqlite_/i.test(msg);
}

export interface SqliteViewsOptions {
  readonly filename?: string | undefined;
  readonly unlink?: (() => void) | undefined;
}

/**
 * Manages the disposable per-account `views.db` (`ATTACH DATABASE ... AS views`) inside the record
 * worker's SAHPool VFS. Holds only disposable projection snapshots (`<= 2 MiB` each); version
 * mismatch or corruption detaches, unlinks, and recreates `views.db` without touching `records.db`.
 */
export class SqliteViews {
  private readonly driver: SqlDriver;
  private readonly filename: string;
  private readonly unlinkFn: (() => void) | undefined;
  private readonly stmts = new Map<string, SqlStatement>();
  private recoveries = 0;

  constructor(driver: SqlDriver, options: SqliteViewsOptions = {}) {
    this.driver = driver;
    this.filename = options.filename ?? ":memory:";
    this.unlinkFn = options.unlink;
    this.attachWithRecovery();
  }

  get recoveryCount(): number {
    return this.recoveries;
  }

  private attachOnce(): void {
    const escaped = escapeSqlString(this.filename);
    this.driver.exec(`attach database '${escaped}' as views;`);
    this.driver.exec(VIEWS_PRAGMAS);
    const verRow = this.driver.prepare("pragma views.user_version").get();
    const version = verRow ? asInt(verRow.user_version) : 0;
    if (version !== 0 && version !== VIEWS_SCHEMA_VERSION) {
      throw new Error(`sqlite_views_version_mismatch:${version}`);
    }
    this.driver.exec(VIEWS_SCHEMA);
    if (version !== VIEWS_SCHEMA_VERSION) {
      this.driver.exec(`pragma views.user_version = ${VIEWS_SCHEMA_VERSION};`);
    }
  }

  private attachWithRecovery(): void {
    try {
      this.attachOnce();
    } catch (err) {
      if (!isRecoverableViewsError(err)) throw err;
      this.recover();
    }
  }

  /** Detaches, unlinks, and recreates `views.db` without touching `records.db`. */
  recover(): void {
    this.stmts.clear();
    try {
      this.driver.exec("detach database views;");
    } catch {}
    try {
      this.unlinkFn?.();
    } catch {}
    this.attachOnce();
    this.recoveries += 1;
  }

  private stmt(sql: string): SqlStatement {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.driver.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  private runRead<T>(fn: () => T, fallback: T): T {
    try {
      return fn();
    } catch (err) {
      if (!isRecoverableViewsError(err)) throw err;
      this.recover();
      return fallback;
    }
  }

  private runWrite<T>(fn: () => T): T {
    try {
      return fn();
    } catch (err) {
      if (!isRecoverableViewsError(err)) throw err;
      this.recover();
      return fn();
    }
  }

  getUnitSnapshot(unitId: string): UnitSnapshotRow | undefined {
    return this.runRead(() => {
      const row = this.stmt(
        "select unit_id, fingerprint, version, reads_hash, db_epoch, watermark_seq, updated_at, payload from views._unit_snapshots where unit_id = ?",
      ).get(unitId);
      if (!row) return undefined;
      return {
        unitId: asText(row.unit_id),
        fingerprint: asText(row.fingerprint),
        version: asInt(row.version),
        readsHash: asText(row.reads_hash),
        dbEpoch: asText(row.db_epoch),
        watermarkSeq: asInt(row.watermark_seq),
        updatedAt: asInt(row.updated_at),
        payload: asBytes(row.payload),
      };
    }, undefined);
  }

  putUnitSnapshot(row: UnitSnapshotRow): boolean {
    if (row.payload.byteLength > MAX_UNIT_SNAPSHOT_BYTES) {
      this.deleteUnitSnapshot(row.unitId);
      return false;
    }
    return this.runWrite(() => {
      this.stmt(
        `insert into views._unit_snapshots (unit_id, fingerprint, version, reads_hash, db_epoch, watermark_seq, updated_at, payload)
         values (?, ?, ?, ?, ?, ?, ?, ?)
         on conflict (unit_id) do update set
           fingerprint = excluded.fingerprint,
           version = excluded.version,
           reads_hash = excluded.reads_hash,
           db_epoch = excluded.db_epoch,
           watermark_seq = excluded.watermark_seq,
           updated_at = excluded.updated_at,
           payload = excluded.payload`,
      ).run(
        row.unitId,
        row.fingerprint,
        BigInt(row.version),
        row.readsHash,
        row.dbEpoch,
        BigInt(row.watermarkSeq),
        BigInt(Math.trunc(row.updatedAt)),
        row.payload,
      );
      return true;
    });
  }

  deleteUnitSnapshot(unitId: string): void {
    this.runWrite(() => {
      this.stmt("delete from views._unit_snapshots where unit_id = ?").run(unitId);
    });
  }

  snapshotCount(): number {
    return this.runRead(() => {
      const row = this.stmt("select count(*) as n from views._unit_snapshots").get();
      return row ? asInt(row.n) : 0;
    }, 0);
  }

  close(): void {
    this.stmts.clear();
    try {
      this.driver.exec("detach database views;");
    } catch {}
  }
}
