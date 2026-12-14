import { chmodSync, closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { deserializeActionOutcome, serializeActionOutcome } from "@pol/app-kit";
import { field, fields } from "@pol/boot/config";
import type { KeyringKv } from "@pol/contract/identity";
import type { IdempotencyEntry, IdempotencyRecord, IdempotencyStore } from "@pol/contract/outcome";
import { encodeSafeFileSegment, type PodScope, podRecordFileName } from "@pol/contract/pod";
import type { DidStore, KeptDid } from "@pol/zu";
import { type Context, Service } from "cordis";
import type { DataDb, Sealed } from "./data-db.ts";
import { DID_DB } from "./did-cache.ts";
import type { FileDb, StoredFile } from "./file-db.ts";
import { restoreNodePod } from "./node-legacy.ts";
import { importDataCryptoKey, KEYRING_DB, SqliteDataCore, SqliteDidCore, SqliteFilesCore, SqliteKeysCore } from "./sqlite-aux.ts";
import type { SqlDriver, SqlStatement, SqlValue } from "./sqlite-core.ts";
import { SqliteRecordDb } from "./sqlite-db.ts";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    nodeStorage: NodeStorageService;
  }
}

export interface NodeStorageConfig {
  readonly dir: string;
}

export function defaultPolDataDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const xdg = env.XDG_DATA_HOME?.trim();
  const base = xdg && xdg !== "" ? xdg : join(homedir(), ".local", "share");
  return join(base, "pol");
}

function nodeDataDbPath(dir: string, name: string): string {
  return join(dir, `data-${encodeSafeFileSegment(name)}.sqlite`);
}

export function nodeRecordDbPath(dir: string, name: string): string {
  return join(dir, podRecordFileName(name));
}

function ensurePrivateDir(dir: string): void {
  const st = lstatSync(dir, { throwIfNoEntry: false });
  if (!st) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const created = lstatSync(dir);
    if (created.isSymbolicLink() || !created.isDirectory()) {
      throw new Error(`Refusing to use non-directory or symlink as storage directory: ${dir}`);
    }
    chmodSync(dir, 0o700);
  } else if (st.isSymbolicLink()) {
    throw new Error(`Refusing to use symlink as storage directory: ${dir}`);
  } else if (!st.isDirectory()) {
    throw new Error(`Storage path is not a directory: ${dir}`);
  } else if ((st.mode & 0o777) !== 0o700) {
    chmodSync(dir, 0o700);
  }
}

function precreatePrivateFile(path: string): void {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) {
    ensurePrivateDir(dirname(path));
    const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
    const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | noFollow, 0o600);
    try {
      fchmodSync(fd, 0o600);
    } finally {
      closeSync(fd);
    }
  } else if (st.isSymbolicLink()) {
    throw new Error(`Refusing to open symlink in storage directory: ${path}`);
  } else if (!st.isFile()) {
    throw new Error(`Storage path is not a regular file: ${path}`);
  } else if ((st.mode & 0o777) !== 0o600) {
    chmodSync(path, 0o600);
  }
}

function tightenSqliteFiles(basePath: string): void {
  for (const suffix of ["", "-wal", "-shm", ".views.db", ".views.db-wal", ".views.db-shm"]) {
    const candidate = `${basePath}${suffix}`;
    const st = lstatSync(candidate, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to modify symlink in storage directory: ${candidate}`);
    }
    if ((st.mode & 0o777) !== 0o600) chmodSync(candidate, 0o600);
  }
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }
}

export class NodeAuxSqlDriver implements SqlDriver {
  private readonly db: DatabaseSync;
  private readonly filePath: string | undefined;

  constructor(path: string) {
    if (path !== ":memory:") {
      precreatePrivateFile(path);
      this.filePath = path;
    }
    this.db = new DatabaseSync(path);
    if (path !== ":memory:") {
      this.db.exec("pragma journal_mode = wal; pragma busy_timeout = 5000;");
      tightenSqliteFiles(path);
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
    if (this.filePath !== undefined) tightenSqliteFiles(this.filePath);
  }
}

export class NodeRecordDb extends SqliteRecordDb {
  private readonly basePath: string;
  private readonly onClosed: (() => void) | undefined;
  private closed = false;

  constructor(path: string, onClosed?: () => void) {
    if (path !== ":memory:") {
      precreatePrivateFile(path);
      precreatePrivateFile(`${path}.views.db`);
    }
    super(path);
    this.basePath = path;
    this.onClosed = onClosed;
    if (path !== ":memory:") tightenSqliteFiles(path);
  }

  restorePod(dir: string, scope: PodScope, city: string, restoreFile: (file: StoredFile, bytes: Uint8Array) => void): void {
    restoreNodePod(dir, scope, city, this.core, restoreFile);
  }

  override async recoverViews(): Promise<void> {
    if (this.basePath !== ":memory:") precreatePrivateFile(`${this.basePath}.views.db`);
    await super.recoverViews();
    if (this.basePath !== ":memory:") tightenSqliteFiles(this.basePath);
  }

  override close(): void {
    if (this.closed) return;
    this.closed = true;
    super.close();
    if (this.basePath !== ":memory:") tightenSqliteFiles(this.basePath);
    this.onClosed?.();
  }
}

export class NodeDataDb implements DataDb {
  private readonly core: SqliteDataCore;
  private readonly onClosed: (() => void) | undefined;
  private cryptoKey: Promise<CryptoKey> | undefined;
  private closed = false;

  constructor(path: string, onClosed?: () => void) {
    this.core = new SqliteDataCore(new NodeAuxSqlDriver(path));
    this.onClosed = onClosed;
  }

  key(_make: () => Promise<CryptoKey>): Promise<CryptoKey> {
    this.cryptoKey ??= importDataCryptoKey(this.core.ensureRawKey()).catch((err: unknown) => {
      this.cryptoKey = undefined;
      throw err;
    });
    return this.cryptoKey;
  }

  load(): Promise<Sealed[]> {
    return Promise.resolve(this.core.load());
  }

  put(item: Sealed): Promise<void> {
    this.core.put({
      type: item.type,
      key: item.key,
      iv: item.iv.slice(),
      ciphertext: item.ciphertext.slice(),
    });
    return Promise.resolve();
  }

  remove(type: string, key: string): Promise<void> {
    this.core.remove(type, key);
    return Promise.resolve();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.core.close();
    this.onClosed?.();
  }
}

export class NodeFileDb implements FileDb {
  private readonly core: SqliteFilesCore;
  private readonly watchers = new Set<(cid: string) => void>();
  private readonly onClosed: (() => void) | undefined;
  private closed = false;

  constructor(path: string, onClosed?: () => void) {
    this.core = new SqliteFilesCore(new NodeAuxSqlDriver(path));
    this.onClosed = onClosed;
  }

  load(): Promise<StoredFile[]> {
    return Promise.resolve(this.core.load());
  }

  putMissing(file: StoredFile, bytes: Uint8Array): void {
    this.core.putMissing(file, bytes);
  }

  put(file: StoredFile, bytes: Uint8Array): Promise<void> {
    this.core.put(file, bytes.slice());
    this.notify(file.cid);
    return Promise.resolve();
  }

  update(file: StoredFile): Promise<void> {
    this.core.update(file);
    this.notify(file.cid);
    return Promise.resolve();
  }

  file(cid: string): Promise<StoredFile | undefined> {
    return Promise.resolve(this.core.file(cid));
  }

  bytes(cid: string): Promise<Uint8Array | undefined> {
    return Promise.resolve(this.core.bytes(cid));
  }

  remove(cid: string): Promise<void> {
    this.core.remove(cid);
    this.notify(cid);
    return Promise.resolve();
  }

  watch(changed: (cid: string) => void): () => void {
    this.watchers.add(changed);
    return () => {
      this.watchers.delete(changed);
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.watchers.clear();
    this.core.close();
    this.onClosed?.();
  }

  private notify(cid: string): void {
    for (const fn of [...this.watchers]) fn(cid);
  }
}

export class NodeKeyringKv implements KeyringKv {
  private readonly core: SqliteKeysCore;
  private readonly onClosed: (() => void) | undefined;
  private closed = false;

  constructor(path: string, onClosed?: () => void) {
    this.core = new SqliteKeysCore(new NodeAuxSqlDriver(path));
    this.onClosed = onClosed;
  }

  get(key: string): Promise<Uint8Array | undefined> {
    return Promise.resolve(this.core.get(key));
  }

  entries(): Promise<readonly (readonly [string, Uint8Array])[]> {
    return Promise.resolve(this.core.entries());
  }

  put(key: string, value: Uint8Array): Promise<void> {
    this.core.put(key, value.slice());
    return Promise.resolve();
  }

  delete(key: string): Promise<void> {
    this.core.delete(key);
    return Promise.resolve();
  }

  batch(puts: readonly (readonly [string, Uint8Array])[], deletes: readonly string[]): Promise<void> {
    this.core.batch(
      puts.map(([k, v]) => [k, v.slice()] as const),
      deletes,
    );
    return Promise.resolve();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.core.close();
    this.onClosed?.();
  }
}

export class NodeDidStore implements DidStore {
  private readonly core: SqliteDidCore;
  private readonly onClosed: (() => void) | undefined;
  private closed = false;

  constructor(path: string, onClosed?: () => void) {
    this.core = new SqliteDidCore(new NodeAuxSqlDriver(path));
    this.onClosed = onClosed;
  }

  get(did: string): Promise<unknown> {
    return Promise.resolve(this.core.get(did));
  }

  put(kept: KeptDid): Promise<void> {
    this.core.flush([[kept.did, kept]]);
    return Promise.resolve();
  }

  delete(did: string): Promise<void> {
    this.core.flush([[did, null]]);
    return Promise.resolve();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.core.close();
    this.onClosed?.();
  }
}

const IDEMPOTENCY_SCHEMA = `
  create table if not exists command_idempotency (
    app             text not null,
    command         text not null,
    idempotency_key text not null,
    request_hash    text not null,
    outcome_json    text not null,
    created_at      integer not null,
    primary key (app, command, idempotency_key)
  ) strict;
`;

function asInt(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number") return Math.trunc(value);
  return 0;
}

export class NodeIdempotencyStore implements IdempotencyStore {
  private readonly driver: NodeAuxSqlDriver;
  private readonly getStmt: SqlStatement;
  private readonly insertStmt: SqlStatement;
  private readonly onClosed: (() => void) | undefined;
  private closed = false;

  constructor(path: string, onClosed?: () => void) {
    this.driver = new NodeAuxSqlDriver(path);
    this.driver.exec(IDEMPOTENCY_SCHEMA);
    this.getStmt = this.driver.prepare(
      "select request_hash, outcome_json, created_at from command_idempotency where app = ? and command = ? and idempotency_key = ?",
    );
    this.insertStmt = this.driver.prepare(
      `insert or ignore into command_idempotency (app, command, idempotency_key, request_hash, outcome_json, created_at)
       values (?, ?, ?, ?, ?, ?)`,
    );
    this.onClosed = onClosed;
  }

  get(app: string, command: string, key: string): IdempotencyEntry | undefined {
    const row = this.getStmt.get(app, command, key);
    if (!row || typeof row.request_hash !== "string" || typeof row.outcome_json !== "string") return undefined;
    return {
      requestHash: row.request_hash,
      outcome: deserializeActionOutcome(row.outcome_json),
      createdAt: asInt(row.created_at),
    };
  }

  set(record: IdempotencyRecord): void {
    const outcomeJson = serializeActionOutcome(record.outcome);
    this.driver.exec("begin immediate;");
    try {
      this.insertStmt.run(record.app, record.command, record.key, record.requestHash, outcomeJson, BigInt(Math.trunc(record.createdAt)));
      this.driver.exec("commit;");
    } catch (err) {
      try {
        this.driver.exec("rollback;");
      } catch {}
      throw err;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.driver.close();
    this.onClosed?.();
  }
}

export function openNodeIdempotencyStore(path: string): NodeIdempotencyStore {
  return new NodeIdempotencyStore(path);
}

export function openNodeRecordDb(path: string): NodeRecordDb {
  return new NodeRecordDb(path);
}

export function openNodeDataDb(path: string): NodeDataDb {
  return new NodeDataDb(path);
}

export function openNodeFileDb(path: string): NodeFileDb {
  return new NodeFileDb(path);
}

export function openNodeKeyringKv(path: string): NodeKeyringKv {
  return new NodeKeyringKv(path);
}

export function openNodeDidStore(path: string): NodeDidStore {
  return new NodeDidStore(path);
}

const FLUSH_DEBOUNCE_MS = 25;

export class NodeStorageService extends Service {
  static readonly about = {
    title: "Node Storage",
    summary: "Persist device records, data, files, and keyrings in local SQLite WAL databases",
    version: VERSION,
  };

  static readonly Config = fields<NodeStorageConfig>({
    dir: field.string(""),
  });

  readonly dir: string;
  private readonly home: Context;
  private readonly m = {
    recordDbs: new Map<string, NodeRecordDb>(),
    dataDbs: new Map<string, NodeDataDb>(),
    fileDbs: new Map<string, NodeFileDb>(),
    didStores: new Map<string, NodeDidStore>(),
    idempotencyStores: new Map<string, NodeIdempotencyStore>(),
    ownedKeyring: undefined as NodeKeyringKv | undefined,
    sharedKeyringHandle: undefined as KeyringKv | undefined,
    flushTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    disposed: false,
  };

  constructor(ctx: Context, config: Partial<NodeStorageConfig> = {}) {
    super(ctx, "nodeStorage");
    this.home = ctx;
    const rawDir = config.dir?.trim() ?? "";
    this.dir = resolve(rawDir !== "" ? rawDir : defaultPolDataDir());
    ensurePrivateDir(this.dir);

    ctx.on("store/db", (name, keep) => (keep === "memory" ? undefined : this.recordDb(name)));
    ctx.on("data/db", (name, keep) => (keep === "memory" ? undefined : openNodeDataDb(nodeDataDbPath(this.dir, name))));
    ctx.on("files/db", (name, keep) => (keep === "memory" ? undefined : this.fileDb(name)));
    ctx.on("keys/keyring", () => this.keyring());
    ctx.on("identity/keyring", () => this.keyring());
    ctx.on("store/batch", () => this.scheduleProjectionFlush());

    ctx.effect(
      () => () => {
        this.m.disposed = true;
        if (this.m.flushTimer !== undefined) {
          clearTimeout(this.m.flushTimer);
          this.m.flushTimer = undefined;
        }
        for (const db of [...this.m.recordDbs.values()]) db.close();
        this.m.recordDbs.clear();
        for (const db of [...this.m.dataDbs.values()]) db.close();
        this.m.dataDbs.clear();
        for (const db of [...this.m.fileDbs.values()]) db.close();
        this.m.fileDbs.clear();
        for (const store of [...this.m.didStores.values()]) store.close();
        this.m.didStores.clear();
        for (const store of [...this.m.idempotencyStores.values()]) store.close();
        this.m.idempotencyStores.clear();
        this.m.ownedKeyring?.close();
        this.m.ownedKeyring = undefined;
        this.m.sharedKeyringHandle = undefined;
      },
      "nodeStorage.lifecycle",
    );
  }

  restorePod(scope: PodScope, city: string) {
    this.recordDb(scope.store.name).restorePod(this.dir, scope, city, (file, bytes) =>
      this.fileDb(scope.files.name).putMissing(file, bytes),
    );
  }

  recordDb(name: string): NodeRecordDb {
    const existing = this.m.recordDbs.get(name);
    if (existing) return existing;
    const path = nodeRecordDbPath(this.dir, name);
    const db = new NodeRecordDb(path, () => {
      if (this.m.recordDbs.get(name) === db) this.m.recordDbs.delete(name);
    });
    this.m.recordDbs.set(name, db);
    return db;
  }

  dataDb(name: string): NodeDataDb {
    const existing = this.m.dataDbs.get(name);
    if (existing) return existing;
    const path = nodeDataDbPath(this.dir, name);
    const db = new NodeDataDb(path, () => {
      if (this.m.dataDbs.get(name) === db) this.m.dataDbs.delete(name);
    });
    this.m.dataDbs.set(name, db);
    return db;
  }

  fileDb(name: string): NodeFileDb {
    const existing = this.m.fileDbs.get(name);
    if (existing) return existing;
    const path = join(this.dir, `files-${encodeSafeFileSegment(name)}.sqlite`);
    const db = new NodeFileDb(path, () => {
      if (this.m.fileDbs.get(name) === db) this.m.fileDbs.delete(name);
    });
    this.m.fileDbs.set(name, db);
    return db;
  }

  keyring(): KeyringKv {
    if (this.m.sharedKeyringHandle && this.m.ownedKeyring) return this.m.sharedKeyringHandle;
    const path = join(this.dir, `keys-${encodeSafeFileSegment(KEYRING_DB)}.sqlite`);
    const kv = new NodeKeyringKv(path, () => {
      if (this.m.ownedKeyring === kv) {
        this.m.ownedKeyring = undefined;
        this.m.sharedKeyringHandle = undefined;
      }
    });
    this.m.ownedKeyring = kv;
    this.m.sharedKeyringHandle = {
      get: (key) => kv.get(key),
      entries: () => kv.entries(),
      put: (key, value) => kv.put(key, value),
      delete: (key) => kv.delete(key),
      batch: (puts, deletes) => kv.batch(puts, deletes),
      close: () => {},
    };
    return this.m.sharedKeyringHandle;
  }

  didStore(name: string = DID_DB): NodeDidStore {
    const existing = this.m.didStores.get(name);
    if (existing) return existing;
    const path = join(this.dir, `did-${encodeSafeFileSegment(name)}.sqlite`);
    const store = new NodeDidStore(path, () => {
      if (this.m.didStores.get(name) === store) this.m.didStores.delete(name);
    });
    this.m.didStores.set(name, store);
    return store;
  }

  idempotencyStore(name = "views.db"): NodeIdempotencyStore {
    const existing = this.m.idempotencyStores.get(name);
    if (existing) return existing;
    const filename = name === "views.db" ? "views.db" : `views-${encodeSafeFileSegment(name)}.db`;
    const path = join(this.dir, filename);
    const store = new NodeIdempotencyStore(path, () => {
      if (this.m.idempotencyStores.get(name) === store) this.m.idempotencyStores.delete(name);
    });
    this.m.idempotencyStores.set(name, store);
    return store;
  }

  closeIdempotencyStores(keep?: string): void {
    for (const [name, store] of [...this.m.idempotencyStores.entries()]) {
      if (keep !== undefined && name === keep) continue;
      store.close();
    }
  }

  async flush(): Promise<void> {
    if (this.m.flushTimer !== undefined) {
      clearTimeout(this.m.flushTimer);
      this.m.flushTimer = undefined;
    }
    await this.home.get("projections")?.flushSnapshots();
  }

  private scheduleProjectionFlush(): void {
    if (this.m.disposed || this.m.flushTimer !== undefined) return;
    const timer = setTimeout(() => {
      this.m.flushTimer = undefined;
      if (this.m.disposed) return;
      void this.home
        .get("projections")
        ?.flushSnapshots()
        .catch(() => undefined);
    }, FLUSH_DEBOUNCE_MS);
    unrefTimer(timer);
    this.m.flushTimer = timer;
  }
}

export default NodeStorageService;
