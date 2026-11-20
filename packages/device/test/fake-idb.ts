// A stand-in for the browser's IndexedDB, as far as record-db.ts uses it: one
// database for each name, object stores with or without a key path, and
// transactions whose writes all stay when the transaction completes and are
// all taken back when it aborts. It counts the transactions it was asked for,
// so a test can say how many a piece of work took.

type Heard = (() => void) | null;

class FakeRequest<T> {
  result!: T;
  error: unknown = null;
  onsuccess: Heard = null;
  onerror: Heard = null;
  onupgradeneeded: Heard = null;
}

type Rows = Map<string, unknown>;

interface Kept {
  readonly stores: Map<string, Rows>;
  readonly keyPaths: Map<string, string | undefined>;
}

class FakeStore {
  private readonly rows: Rows;
  private readonly keyPath: string | undefined;
  private readonly tx: FakeTransaction;

  constructor(rows: Rows, keyPath: string | undefined, tx: FakeTransaction) {
    this.rows = rows;
    this.keyPath = keyPath;
    this.tx = tx;
  }

  private answer<T>(result: T): FakeRequest<T> {
    const request = new FakeRequest<T>();
    request.result = result;
    queueMicrotask(() => request.onsuccess?.());
    return request;
  }
  /** Writes at once, so a later transaction reads it, and notes how to take the write back. */
  private write(key: string, value: unknown, keep: boolean): FakeRequest<undefined> {
    const had = this.rows.has(key);
    const was = this.rows.get(key);
    this.tx.undo.push(() => (had ? this.rows.set(key, was) : this.rows.delete(key)));
    if (keep) this.rows.set(key, value);
    else this.rows.delete(key);
    return this.answer(undefined);
  }
  put(value: unknown, key?: string): FakeRequest<undefined> {
    return this.write(key ?? String((value as Record<string, unknown>)[this.keyPath as string]), value, true);
  }
  delete(key: string): FakeRequest<undefined> {
    return this.write(key, undefined, false);
  }
  get(key: string): FakeRequest<unknown> {
    return this.answer(this.rows.get(key));
  }
  getKey(key: string): FakeRequest<string | undefined> {
    return this.answer(this.rows.has(key) ? key : undefined);
  }
  getAll(): FakeRequest<unknown[]> {
    return this.answer([...this.rows.values()]);
  }
}

class FakeTransaction {
  readonly undo: (() => void)[] = [];
  error: unknown = null;
  oncomplete: Heard = null;
  onabort: Heard = null;
  private over = false;
  private readonly kept: Kept;

  constructor(kept: Kept, fails: boolean) {
    this.kept = kept;
    // A transaction completes once the task that opened it, and the requests made in it, are done.
    setTimeout(() => {
      if (fails) {
        this.error = new Error("the transaction was aborted");
        this.abort();
      } else if (!this.over) {
        this.over = true;
        this.oncomplete?.();
      }
    }, 0);
  }
  objectStore(name: string): FakeStore {
    return new FakeStore(this.kept.stores.get(name) as Rows, this.kept.keyPaths.get(name), this);
  }
  abort(): void {
    if (this.over) return;
    this.over = true;
    for (const back of this.undo.reverse()) back();
    queueMicrotask(() => this.onabort?.());
  }
}

export class FakeIndexedDb {
  private readonly databases = new Map<string, Kept>();
  /** Every transaction asked for, as its mode and the stores it covers. */
  readonly transactions: { mode: string; stores: string[] }[] = [];
  /** The next transaction that writes aborts instead of completing. */
  failNextWrite = false;

  open(name: string): FakeRequest<unknown> {
    const request = new FakeRequest<unknown>();
    const isNew = !this.databases.has(name);
    const kept: Kept = this.databases.get(name) ?? { stores: new Map(), keyPaths: new Map() };
    this.databases.set(name, kept);
    request.result = {
      objectStoreNames: { contains: (store: string) => kept.stores.has(store) },
      createObjectStore: (store: string, options?: { keyPath?: string }) => {
        kept.stores.set(store, new Map());
        kept.keyPaths.set(store, options?.keyPath);
      },
      transaction: (stores: string | string[], mode: string) => {
        this.transactions.push({ mode, stores: [stores].flat() });
        const fails = mode === "readwrite" && this.failNextWrite;
        if (fails) this.failNextWrite = false;
        return new FakeTransaction(kept, fails);
      },
      close: () => {},
    };
    queueMicrotask(() => {
      if (isNew) request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  }

  /** The transactions that write, asked for since the `from`-th transaction. */
  writesSince(from: number): { mode: string; stores: string[] }[] {
    return this.transactions.slice(from).filter((tx) => tx.mode === "readwrite");
  }
}
