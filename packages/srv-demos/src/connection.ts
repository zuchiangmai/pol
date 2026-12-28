import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";
import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, EntryId, Storage } from "@earendil-works/pi-durable";
import { type SqliteExecutor, SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { NodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import * as sqliteVec from "sqlite-vec";
import { TransactionNotifications } from "./transaction-notifications.ts";

type Authorization = (action: number, operation: string | null, name: string | null) => number;
type AuthorizingDatabase = DatabaseSync & { setAuthorizer(callback: Authorization): void };

export type SqliteWriteGate = <T>(work: () => T) => Promise<T>;
type Level = { name: string; start: number };
const owners = new WeakMap<DemosConnection, SqliteWriteGate>();
const accessByStorage = new WeakMap<Storage, SqliteWriteGate>();
const connectionSettings = "PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;";

export function withDemosAccess<T>(storage: Storage, work: () => T): Promise<T> {
  const access = accessByStorage.get(storage);
  if (!access) throw new Error("Unknown Demos storage");
  return access(work);
}

export function assertOwned(db: DemosConnection, gate?: SqliteWriteGate): void {
  if (!owners.has(db) || (gate !== undefined && owners.get(db) !== gate)) throw new Error("Uncontrolled Demos connection or write queue");
  db.requireAccess();
}

function sync<T>(result: T): T {
  if (result && typeof (result as { then?: unknown }).then === "function") throw new Error("Asynchronous Demos transaction body");
  return result;
}

export class DemosStatement {
  readonly #db: DemosConnection;
  readonly #stmt: StatementSync;
  constructor(db: DemosConnection, stmt: StatementSync) {
    this.#db = db;
    this.#stmt = stmt;
  }
  get(...params: SQLInputValue[]) {
    return this.#db.execute(() => this.#stmt.get(...params));
  }
  all(...params: SQLInputValue[]) {
    return this.#db.execute(() => this.#stmt.all(...params));
  }
  run(...params: SQLInputValue[]) {
    return this.#db.execute(() => this.#stmt.run(...params));
  }
  *iterate(...params: SQLInputValue[]) {
    const finish = this.#db.enterStatement();
    try {
      yield* this.#stmt.iterate(...params);
    } finally {
      finish();
    }
  }
  setReturnArrays(value: boolean) {
    this.#stmt.setReturnArrays(value);
  }
  close() {
    const statement = this.#stmt;
    if (!("close" in statement) || typeof statement.close !== "function") throw new Error("StatementSync.close required");
    statement.close();
  }
}

class StorageDatabase extends NodeSqliteDatabase {
  override async transaction<T>(callback: (transaction: SqliteExecutor) => Promise<T>): Promise<T> {
    await nextTurn();
    return super.transaction(callback);
  }
}

export class DemosConnection {
  readonly #native: DatabaseSync;
  readonly #readOnly: boolean;
  readonly #levels: Level[] = [];
  readonly #notifications = new TransactionNotifications();
  #busy = false;
  #isolated = false;
  #closing = false;
  #generation = {};
  #schemaGeneration = {};
  #admitted = false;
  #queue: Promise<void> = Promise.resolve();
  #driver: DatabaseSync | undefined;
  #close: Promise<void> | undefined;

  constructor(path: string, options?: { readOnly: boolean }) {
    if (typeof path !== "string") throw new Error("Expected Demos database path");
    this.#readOnly = options?.readOnly ?? false;
    this.#native = new DatabaseSync(path, { readOnly: this.#readOnly });
    try {
      (this.#native as AuthorizingDatabase).setAuthorizer((action) => (this.#busy && (action === 22 || action === 32) ? 1 : 0));
      owners.set(this, this.writeGate);
    } catch (error) {
      this.#native.close();
      throw error;
    }
  }

  get isOpen() {
    return !this.#isolated && this.#native.isOpen;
  }

  get isTransaction() {
    return this.#native.isTransaction;
  }

  get schemaGeneration() {
    return this.#schemaGeneration;
  }

  runSync<T>(work: () => T) {
    this.requireAccess(true);
    return sync(work());
  }

  dataVersion() {
    const version = this.prepare("PRAGMA data_version").get()?.data_version;
    if (typeof version !== "number") throw new Error("Unknown Demos data version");
    return version;
  }

  get generation() {
    return this.#generation;
  }

  requireAccess(inTransaction = false) {
    if (!this.isOpen || this.#busy || this.#driver?.isTransaction || (this.#closing && !this.#admitted && !this.#levels.length))
      throw new Error("Inactive or busy Demos connection");
    if (this.isTransaction !== (this.#levels.length !== 0) || (inTransaction && !this.isTransaction)) {
      throw new Error("Uncontrolled Demos transaction");
    }
  }

  enterStatement() {
    this.requireAccess();
    this.#busy = true;
    return () => {
      this.#busy = false;
    };
  }

  execute<T>(work: () => T): T {
    this.requireAccess();
    this.#busy = true;
    try {
      return work();
    } finally {
      this.#busy = false;
      if (this.isTransaction !== !!this.#levels.length) this.#quarantine();
    }
  }

  exec(sql: string) {
    this.execute(() => this.#native.exec(sql));
  }

  prepare(sql: string) {
    return new DemosStatement(
      this,
      this.execute(() => this.#native.prepare(sql)),
    );
  }

  loadVector() {
    this.execute(() => {
      this.#native.enableLoadExtension(true);
      sqliteVec.load(this.#native);
    });
  }

  #invalidate() {
    this.#generation = {};
  }

  #quarantine() {
    this.#isolated = true;
    this.#invalidate();
    this.#notifications.discard(0);
    throw new Error("Unknown Demos transaction outcome");
  }

  begin(name: string) {
    this.requireAccess();
    if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name)) throw new Error("Invalid savepoint name");
    this.#native.exec("SAVEPOINT " + name);
    if (!this.isTransaction) this.#quarantine();
    this.#levels.push({ name, start: this.#notifications.cursor });
  }

  #top(name: string) {
    this.requireAccess(true);
    const level = this.#levels.at(-1);
    if (!level || level.name !== name) throw new Error("Unexpected Demos savepoint");
    return level;
  }

  rollbackTo(name: string) {
    this.#rollbackTo(name);
  }

  #rollbackTo(name: string) {
    this.requireAccess(true);
    if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name)) throw new Error("Invalid savepoint name");
    const key = name.toLowerCase();
    const index = this.#levels.findLastIndex((entry) => entry.name.toLowerCase() === key);
    const level = this.#levels[index];
    if (!level) throw new Error("Unexpected Demos savepoint");
    try {
      this.#native.exec("ROLLBACK TO SAVEPOINT " + level.name);
    } catch {
      this.#quarantine();
    }
    if (!this.isTransaction) this.#quarantine();
    this.#levels.length = index + 1;
    this.#schemaGeneration = {};
    this.#notifications.discard(level.start);
    this.#invalidate();
    return level;
  }

  cancel(name: string) {
    const level = this.#rollbackTo(name);
    this.release(level.name);
  }

  release(name: string) {
    this.#top(name);
    this.#native.exec("RELEASE SAVEPOINT " + name);
    this.#levels.pop();
    if (this.isTransaction !== !!this.#levels.length) this.#quarantine();
    if (!this.#levels.length) {
      this.#invalidate();
      this.#notifications.committed();
    }
  }

  notify(item: Parameters<TransactionNotifications["record"]>[0]) {
    this.requireAccess();
    this.#notifications.record(item);
    if (!this.#levels.length) this.#notifications.committed();
  }

  transaction<T>(work: () => T): T {
    this.requireAccess();
    if (this.isTransaction) throw new Error("Unexpected enclosing transaction");
    this.#native.exec("BEGIN IMMEDIATE");
    if (!this.isTransaction) this.#quarantine();
    const root = { name: "", start: 0 };
    this.#levels.push(root);
    let result: T;
    try {
      result = sync(work());
      this.requireAccess(true);
      if (this.#levels.at(-1) !== root) throw new Error("Unclosed Demos savepoint");
      this.#native.exec("COMMIT");
    } catch (error) {
      this.#notifications.discard(0);
      if (!this.isTransaction) this.#quarantine();
      try {
        this.#native.exec("ROLLBACK");
        this.#schemaGeneration = {};
      } catch {
        this.#quarantine();
      }
      throw error;
    } finally {
      this.#levels.length = 0;
      this.#invalidate();
    }
    if (this.isTransaction) this.#quarantine();
    this.#notifications.committed();
    return result;
  }

  #enqueue<T>(work: () => Promise<T> | T): Promise<T> {
    if (this.#busy || this.#closing || !this.isOpen || this.#levels.length || this.#driver?.isTransaction) {
      return Promise.reject(new Error("Demos connection busy or closing"));
    }
    const result = this.#queue.then(() => {
      this.#admitted = true;
      try {
        this.requireAccess();
        if (this.isTransaction) throw new Error("Unexpected enclosing transaction");
        return work();
      } finally {
        this.#admitted = false;
      }
    });
    this.#queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  readonly writeGate: SqliteWriteGate = (work) => this.#enqueue(() => this.transaction(work));

  #storageOperation<T>(work: () => Promise<T>): Promise<T> {
    return this.#enqueue(async () => {
      try {
        return await work();
      } finally {
        if (!this.#driver?.isOpen || this.#driver.isTransaction) this.#quarantine();
      }
    });
  }

  async openStorage(): Promise<Storage> {
    this.requireAccess();
    if (this.#driver) throw new Error("Demos storage already open");
    if (this.isTransaction) throw new Error("Unexpected enclosing transaction");
    let store: SqliteStorage;
    try {
      const driver = new DatabaseSync(this.#native.location() ?? ":memory:", { readOnly: this.#readOnly });
      this.#driver = driver;
      if (!this.#readOnly) driver.exec(connectionSettings);
      const database = new StorageDatabase(driver, this.#readOnly ? "read-only" : "read-write");
      store = await SqliteStorage.open(database, { prefix: "pi_" });
    } catch (error) {
      if (this.#driver?.isOpen) this.#driver.close();
      this.#native.close();
      throw error;
    }
    const access = <T>(work: () => Promise<T>) => this.#storageOperation(work);
    const api: Storage = {
      commit: (...args) => access(() => store.commit(...args)),
      mintId: store.mintId.bind(store),
      conversation: (...args) => access(() => store.conversation(...args)),
      scanConversations: (...args) => access(() => store.scanConversations(...args)),
      entry: (...args: [EntryId, Context] | [ConversationId, EntryId, Context]) =>
        access(() => (args.length === 2 ? store.entry(args[0], args[1]) : store.entry(args[0], args[1], args[2]))),
      findLatestHeadMarker: (...args) => access(() => store.findLatestHeadMarker(...args)),
      scanEntries: (...args) => access(() => store.scanEntries(...args)),
      task: (...args) => access(() => store.task(...args)),
      scanTasks: (...args) => access(() => store.scanTasks(...args)),
      submission: (...args) => access(() => store.submission(...args)),
      scanSubmissions: (...args) => access(() => store.scanSubmissions(...args)),
      submissionByRequest: (...args) => access(() => store.submissionByRequest(...args)),
      findDocument: (...args) => access(() => store.findDocument(...args)),
      document: (...args) => access(() => store.document(...args)),
      scanDocuments: (...args) => access(() => store.scanDocuments(...args)),
      close: (context) => {
        if (this.#busy || this.#levels.length) return Promise.reject(new Error("Demos connection in use"));
        this.#closing = true;
        this.#close ??= this.#queue.then(async () => {
          try {
            await store.close(context);
          } finally {
            this.#native.close();
          }
        });
        return this.#close;
      },
    };
    accessByStorage.set(api, (work) => this.#enqueue(() => sync(work())));
    return Object.freeze(api);
  }

  close() {
    if (!this.#native.isOpen) return;
    if (this.#driver || this.#busy || this.isTransaction) throw new Error("Demos connection has outstanding operations");
    this.#closing = true;
    this.#native.close();
  }
}

export function openDatabase(path: string) {
  const db = new DemosConnection(path);
  try {
    db.exec(`PRAGMA journal_mode = WAL; ${connectionSettings}`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
