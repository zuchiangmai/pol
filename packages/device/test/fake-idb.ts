type Heard = (() => void) | null;

class FakeRequest<T> {
  result!: T;
  error: unknown = null;
  transaction: FakeTransaction | null = null;
  onsuccess: Heard = null;
  onerror: Heard = null;
  onupgradeneeded: ((event: { oldVersion: number }) => void) | null = null;
}

type Key = string | number | readonly Key[];
type Rows = Map<string, unknown>;

function compare(a: Key, b: Key): number {
  const rank = (k: Key): number => (typeof k === "number" ? 0 : typeof k === "string" ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a !== "object" || typeof b !== "object") return a < b ? -1 : a > b ? 1 : 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const by = compare(a[i] as Key, b[i] as Key);
    if (by !== 0) return by;
  }
  return a.length - b.length;
}

/** The browser's IDBKeyRange, as far as record-db.ts and idb-migrate.ts ask for one: a key, the keys between two, or above one. */
export class FakeKeyRange {
  readonly lower: Key;
  readonly upper: Key | undefined;
  readonly lowerOpen: boolean;
  private constructor(lower: Key, upper: Key | undefined, lowerOpen = false) {
    this.lower = lower;
    this.upper = upper;
    this.lowerOpen = lowerOpen;
  }
  static only(key: Key): FakeKeyRange {
    return new FakeKeyRange(key, key);
  }
  static bound(lower: Key, upper: Key): FakeKeyRange {
    return new FakeKeyRange(lower, upper);
  }
  static lowerBound(lower: Key, open = false): FakeKeyRange {
    return new FakeKeyRange(lower, undefined, open);
  }
  includes(key: Key): boolean {
    const low = compare(key, this.lower);
    if (low < 0 || (low === 0 && this.lowerOpen)) return false;
    return this.upper === undefined || compare(key, this.upper) <= 0;
  }
}

interface Table {
  readonly rows: Rows;
  readonly keyPath: string | undefined;
  readonly indexes: Map<string, string | string[]>;
}

interface Kept {
  readonly stores: Map<string, Table>;
  version: number;
  activeWrite: FakeTransaction | null;
  activeReads: number;
  readonly queue: FakeTransaction[];
}

function indexKey(row: unknown, keyPath: string | string[]): Key | undefined {
  const field = (name: string): Key | undefined => {
    const value = (row as Record<string, unknown>)[name];
    return typeof value === "string" || typeof value === "number" ? value : undefined;
  };
  if (typeof keyPath === "string") return field(keyPath);
  const parts = keyPath.map(field);
  return parts.every((part) => part !== undefined) ? (parts as Key[]) : undefined;
}

class FakeIndex {
  private readonly table: Table;
  private readonly keyPath: string | string[];
  private readonly store: FakeStore;

  constructor(table: Table, keyPath: string | string[], store: FakeStore) {
    this.table = table;
    this.keyPath = keyPath;
    this.store = store;
  }
  private within(range?: FakeKeyRange): [string, unknown][] {
    const found: { key: Key; primary: string; row: unknown }[] = [];
    for (const [primary, row] of this.table.rows) {
      const key = indexKey(row, this.keyPath);
      if (key !== undefined && (range === undefined || range.includes(key))) found.push({ key, primary, row });
    }
    return found.sort((a, b) => compare(a.key, b.key) || compare(a.primary, b.primary)).map((f) => [f.primary, f.row]);
  }
  getAll(range?: FakeKeyRange): FakeRequest<unknown[]> {
    const request = new FakeRequest<unknown[]>();
    this.store.run(() => {
      const result = this.store.gave(this.within(range).map(([, row]) => row));
      request.result = result;
      queueMicrotask(() => request.onsuccess?.());
    });
    return request;
  }
  getAllKeys(range?: FakeKeyRange): FakeRequest<string[]> {
    const request = new FakeRequest<string[]>();
    this.store.run(() => {
      request.result = this.within(range).map(([primary]) => primary);
      queueMicrotask(() => request.onsuccess?.());
    });
    return request;
  }
}

class FakeStore {
  private readonly table: Table;
  private readonly tx: FakeTransaction;
  private readonly idb: FakeIndexedDb;

  constructor(table: Table, tx: FakeTransaction, idb: FakeIndexedDb) {
    this.table = table;
    this.tx = tx;
    this.idb = idb;
  }

  get indexNames(): { contains(name: string): boolean } {
    return { contains: (name) => this.table.indexes.has(name) };
  }
  createIndex(name: string, keyPath: string | string[]): void {
    this.table.indexes.set(name, keyPath);
  }
  index(name: string): FakeIndex {
    const keyPath = this.table.indexes.get(name);
    if (keyPath === undefined) throw new Error(`no index ${name}`);
    return new FakeIndex(this.table, keyPath, this);
  }
  gave<T>(rows: T[]): T[] {
    this.idb.rowsRead += rows.length;
    return rows;
  }
  run(work: () => void): void {
    this.tx.enqueue(work);
  }
  private write(key: string, value: unknown, keep: boolean): FakeRequest<undefined> {
    const request = new FakeRequest<undefined>();
    this.tx.enqueue(() => {
      const rows = this.table.rows;
      const had = rows.has(key);
      const was = rows.get(key);
      this.tx.undo.push(() => (had ? rows.set(key, was) : rows.delete(key)));
      if (keep) rows.set(key, value);
      else rows.delete(key);
      request.result = undefined;
      queueMicrotask(() => request.onsuccess?.());
    });
    return request;
  }
  put(value: unknown, key?: string): FakeRequest<undefined> {
    return this.write(key ?? String((value as Record<string, unknown>)[this.table.keyPath as string]), value, true);
  }
  delete(key: string): FakeRequest<undefined> {
    return this.write(key, undefined, false);
  }
  get(key: string): FakeRequest<unknown> {
    const request = new FakeRequest<unknown>();
    this.tx.enqueue(() => {
      const row = this.table.rows.get(key);
      if (row !== undefined) this.idb.rowsRead += 1;
      request.result = row;
      queueMicrotask(() => request.onsuccess?.());
    });
    return request;
  }
  getKey(key: string): FakeRequest<string | undefined> {
    const request = new FakeRequest<string | undefined>();
    this.tx.enqueue(() => {
      request.result = this.table.rows.has(key) ? key : undefined;
      queueMicrotask(() => request.onsuccess?.());
    });
    return request;
  }
  private ordered(range?: FakeKeyRange, count?: number): [string, unknown][] {
    const rows = [...this.table.rows].filter(([key]) => range === undefined || range.includes(key)).sort(([a], [b]) => compare(a, b));
    return count === undefined ? rows : rows.slice(0, count);
  }
  getAll(range?: FakeKeyRange, count?: number): FakeRequest<unknown[]> {
    const request = new FakeRequest<unknown[]>();
    this.tx.enqueue(() => {
      if (this.idb.failReads > 0) {
        this.idb.failReads -= 1;
        request.error = new Error("the read failed");
        queueMicrotask(() => request.onerror?.());
        return;
      }
      const rows = this.gave(this.ordered(range, count).map(([, row]) => row));
      request.result = rows;
      if (this.idb.slowMs === 0) {
        queueMicrotask(() => request.onsuccess?.());
      } else {
        setTimeout(() => request.onsuccess?.(), this.idb.slowMs);
      }
    });
    return request;
  }
  getAllKeys(range?: FakeKeyRange, count?: number): FakeRequest<string[]> {
    const request = new FakeRequest<string[]>();
    this.tx.enqueue(() => {
      request.result = this.ordered(range, count).map(([key]) => key);
      queueMicrotask(() => request.onsuccess?.());
    });
    return request;
  }
  fail<T>(error: Error): FakeRequest<T> {
    const request = new FakeRequest<T>();
    request.error = error;
    queueMicrotask(() => request.onerror?.());
    return request;
  }
  count(): FakeRequest<number> {
    const request = new FakeRequest<number>();
    this.tx.enqueue(() => {
      request.result = this.table.rows.size;
      queueMicrotask(() => request.onsuccess?.());
    });
    return request;
  }
  openCursor(): FakeRequest<{ value: unknown; update(value: unknown): void; continue(): void } | null> {
    const request = new FakeRequest<{ value: unknown; update(value: unknown): void; continue(): void } | null>();
    this.tx.enqueue(() => {
      const keys = [...this.table.rows.keys()];
      queueMicrotask(() => {
        let at = 0;
        let on = true;
        while (on) {
          on = false;
          const key = keys[at];
          if (key === undefined) {
            request.result = null;
            request.onsuccess?.();
            return;
          }
          request.result = {
            value: this.table.rows.get(key),
            update: (value) => void this.table.rows.set(key, value),
            continue: () => {
              at += 1;
              on = true;
            },
          };
          request.onsuccess?.();
        }
      });
    });
    return request;
  }
}

function drainFakeQueue(kept: Kept): void {
  while (kept.queue.length > 0) {
    const head = kept.queue[0];
    if (!head) break;
    if (head.mode === "readwrite") {
      if (kept.activeWrite !== null || kept.activeReads > 0) break;
      kept.queue.shift();
      head.start();
      break;
    }
    if (kept.activeWrite !== null) break;
    kept.queue.shift();
    head.start();
  }
}

class FakeTransaction {
  readonly undo: (() => void)[] = [];
  readonly mode: string;
  error: unknown = null;
  oncomplete: Heard = null;
  onabort: Heard = null;
  private over = false;
  private started = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly queuedOps: (() => void)[] = [];
  private readonly kept: Kept;
  private readonly fails: boolean;
  private readonly idb: FakeIndexedDb;

  constructor(kept: Kept, mode: string, fails: boolean, idb: FakeIndexedDb) {
    this.kept = kept;
    this.mode = mode;
    this.fails = fails;
    this.idb = idb;
    const canStartImmediately =
      mode === "readwrite"
        ? kept.activeWrite === null && kept.activeReads === 0 && kept.queue.length === 0
        : kept.activeWrite === null && kept.queue.length === 0;
    if (canStartImmediately) {
      this.start();
    } else {
      kept.queue.push(this);
    }
  }
  enqueue(work: () => void): void {
    if (this.over) return;
    if (this.started) work();
    else this.queuedOps.push(work);
  }
  start(): void {
    if (this.started || this.over) return;
    this.started = true;
    if (this.mode === "readwrite") this.kept.activeWrite = this;
    else this.kept.activeReads += 1;
    for (const op of this.queuedOps.splice(0)) op();
    this.timer = setTimeout(() => {
      if (this.fails) {
        this.error = new Error("the transaction was aborted");
        this.abort();
      } else if (!this.over) {
        this.over = true;
        this.release();
        this.oncomplete?.();
      }
    }, 0);
  }
  private release(): void {
    if (this.mode === "readwrite") {
      if (this.kept.activeWrite === this) this.kept.activeWrite = null;
    } else {
      this.kept.activeReads = Math.max(0, this.kept.activeReads - 1);
    }
    drainFakeQueue(this.kept);
  }
  objectStore(name: string): FakeStore {
    return new FakeStore(this.kept.stores.get(name) as Table, this, this.idb);
  }
  abort(): void {
    if (this.over) return;
    this.over = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    const idx = this.kept.queue.indexOf(this);
    if (idx >= 0) this.kept.queue.splice(idx, 1);
    for (const back of this.undo.reverse()) back();
    if (this.started) this.release();
    queueMicrotask(() => this.onabort?.());
  }
}

export class FakeIndexedDb {
  private readonly kept = new Map<string, Kept>();
  /** Every transaction asked for, as its mode and the stores it covers. */
  readonly transactions: { mode: string; stores: string[] }[] = [];
  /** How many rows were given out, by a store or by an index. */
  rowsRead = 0;
  /** The next transaction that writes aborts instead of completing. */
  failNextWrite = false;
  /** How many of the next whole-store reads fail. */
  failReads = 0;
  /** How long a whole-store read takes to answer, to make a move from here take a while. */
  slowMs = 0;

  /** The databases kept, by name and version, as `indexedDB.databases()` lists them. */
  databases(): Promise<{ name: string; version: number }[]> {
    return Promise.resolve([...this.kept].map(([name, kept]) => ({ name, version: kept.version })));
  }

  /** Deletes a database; it is blocked while `blocked` names it, as while a page holds it open. */
  deleteDatabase(name: string): FakeRequest<undefined> & { onblocked: Heard } {
    const request = Object.assign(new FakeRequest<undefined>(), { onblocked: null as Heard });
    queueMicrotask(() => {
      if (this.blocked.has(name)) {
        request.onblocked?.();
        return;
      }
      this.kept.delete(name);
      request.onsuccess?.();
    });
    return request;
  }

  /** Names of databases another page holds open, so that deleting them is blocked. */
  readonly blocked = new Set<string>();

  /** Whether a database is kept. */
  has(name: string): boolean {
    return this.kept.has(name);
  }

  /**
   * Opens a database. With no version named, the one kept is opened at the version it is at, and one that is not
   * kept is made at version 1. One kept at a lower version than asked for is brought up in a transaction of its
   * own first; one kept at a higher version is refused, as a browser refuses it.
   */
  open(name: string, version?: number): FakeRequest<unknown> {
    const request = new FakeRequest<unknown>();
    const kept: Kept = this.kept.get(name) ?? { stores: new Map(), version: 0, activeWrite: null, activeReads: 0, queue: [] };
    this.kept.set(name, kept);
    const wanted = version ?? Math.max(kept.version, 1);
    this.opened.push({ name, version });
    request.result = {
      get version() {
        return kept.version;
      },
      objectStoreNames: { contains: (store: string) => kept.stores.has(store) },
      createObjectStore: (store: string, options?: { keyPath?: string }) => {
        kept.stores.set(store, { rows: new Map(), keyPath: options?.keyPath, indexes: new Map() });
      },
      transaction: (stores: string | string[], mode: string) => {
        this.transactions.push({ mode, stores: [stores].flat() });
        const fails = mode === "readwrite" && this.failNextWrite;
        if (fails) this.failNextWrite = false;
        return new FakeTransaction(kept, mode, fails, this);
      },
      close: () => {},
    };
    queueMicrotask(() => {
      if (kept.version > wanted) {
        request.error = Object.assign(new Error(`the requested version (${wanted}) is less than the existing version (${kept.version})`), {
          name: "VersionError",
        });
        request.onerror?.();
        return;
      }
      if (kept.version < wanted) {
        const oldVersion = kept.version;
        kept.version = wanted;
        request.transaction = new FakeTransaction(kept, "readwrite", false, this);
        request.onupgradeneeded?.({ oldVersion });
      }
      setTimeout(() => request.onsuccess?.(), 0);
    });
    return request;
  }

  /** Every call to open, as the name and the version asked for (undefined when none was named). */
  readonly opened: { name: string; version: number | undefined }[] = [];

  /**
   * A database as the first shape of record-db.ts left it: headers by CID alone, no index, at version 1. For a
   * test of what opening it at a later shape does.
   */
  seedV1(name: string, records: readonly { cid: string; header: Uint8Array; delivery?: string; queued?: number }[]): void {
    const table = (keyPath?: string): Table => ({ rows: new Map(), keyPath, indexes: new Map() });
    const kept: Kept = {
      stores: new Map([
        ["records", table("cid")],
        ["bodies", table()],
        ["sets", table("id")],
      ]),
      version: 1,
      activeWrite: null,
      activeReads: 0,
      queue: [],
    };
    for (const record of records) (kept.stores.get("records") as Table).rows.set(record.cid, record);
    this.kept.set(name, kept);
  }

  /** Says a kept database is at a later version, as after a later page brought it further without taking anything away. */
  raise(name: string, version: number): void {
    const kept = this.kept.get(name);
    if (kept) kept.version = version;
  }

  /** The transactions that write, asked for since the `from`-th transaction. */
  writesSince(from: number): { mode: string; stores: string[] }[] {
    return this.transactions.slice(from).filter((tx) => tx.mode === "readwrite");
  }
}
