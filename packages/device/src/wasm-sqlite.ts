// `@aztec/sqlite3mc-wasm` adapter implementing `SqlDriver` (`sqlite-core.ts`).
//
// Keeps zero Worker, OPFS, or DOM dependencies so the exact same WASM SQLite
// driver runs inside the browser Dedicated Worker (`record-db.worker.ts`) and
// directly inside Node Vitest tests.

import type { SqlDriver, SqlStatement, SqlValue } from "./sqlite-core.ts";

export interface WasmPreparedStmt {
  bind(index: number, value: number | bigint | string | Uint8Array | null): WasmPreparedStmt;
  reset(clearBindings?: boolean): WasmPreparedStmt;
  step(): boolean;
  get(target: Record<string, unknown>): Record<string, unknown>;
  finalize(): void;
}

export interface WasmDatabase {
  exec(sql: string): void;
  prepare(sql: string): WasmPreparedStmt;
  close(): void;
}

export interface WasmOpfsPool {
  pauseVfs(): unknown;
  unlink(name: string): boolean;
}

export interface WasmSqlite3Module {
  readonly oo1: {
    readonly DB: new (options: { filename: string; flags?: string; vfs?: string }) => WasmDatabase;
  };
  installOpfsSAHPoolVfs?(options: {
    name: string;
    directory: string;
    initialCapacity: number;
    clearOnInit: boolean;
  }): Promise<WasmOpfsPool>;
}

export interface WasmSqlDriverOptions {
  readonly filename?: string;
  readonly vfs?: string;
  readonly pragmas?: string;
}

const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;

function bindParam(st: WasmPreparedStmt, index: number, value: SqlValue): void {
  if (value === null) {
    st.bind(index, null);
    return;
  }
  if (typeof value === "bigint") {
    if (value < INT64_MIN || value > INT64_MAX) {
      throw new RangeError(`SQLite int64 out of range: ${value}`);
    }
    st.bind(index, value);
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new RangeError(`SQLite numeric parameter must be finite: ${value}`);
    }
    if (Number.isInteger(value) && value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER) {
      st.bind(index, BigInt(value));
    } else {
      st.bind(index, value);
    }
    return;
  }
  if (typeof value === "string") {
    st.bind(index, value);
    return;
  }
  if (value instanceof Uint8Array) {
    st.bind(index, value);
    return;
  }
  throw new TypeError("Unsupported SQLite parameter value");
}

function resetStmt(st: WasmPreparedStmt, clearBindings: boolean): void {
  try {
    st.reset(clearBindings);
  } catch {
    // `sqlite3_reset` re-surfaces an error from the previous `step()` after resetting the VM.
  }
}

export function openWasmSqlDriver(sqlite3: WasmSqlite3Module, options: WasmSqlDriverOptions = {}): SqlDriver {
  const raw = new sqlite3.oo1.DB({
    filename: options.filename ?? ":memory:",
    flags: "c",
    ...(options.vfs === undefined ? {} : { vfs: options.vfs }),
  });
  if (options.pragmas) {
    try {
      raw.exec(options.pragmas);
    } catch (err) {
      raw.close();
      throw err;
    }
  }

  let open = true;
  const statements = new Set<WasmPreparedStmt>();

  return {
    get isOpen(): boolean {
      return open;
    },
    exec(sql: string): void {
      raw.exec(sql);
    },
    prepare(sql: string): SqlStatement {
      const st = raw.prepare(sql);
      statements.add(st);
      const bindAll = (args: readonly SqlValue[]): void => {
        resetStmt(st, true);
        for (let i = 0; i < args.length; i++) {
          bindParam(st, i + 1, args[i] ?? null);
        }
      };
      return {
        run(...args: SqlValue[]): void {
          bindAll(args);
          try {
            while (st.step()) {
              // Advance until SQLITE_DONE.
            }
          } finally {
            resetStmt(st, true);
          }
        },
        get(...args: SqlValue[]): Record<string, unknown> | undefined {
          bindAll(args);
          try {
            return st.step() ? st.get({}) : undefined;
          } finally {
            resetStmt(st, true);
          }
        },
        all(...args: SqlValue[]): Record<string, unknown>[] {
          bindAll(args);
          try {
            const out: Record<string, unknown>[] = [];
            while (st.step()) {
              out.push(st.get({}));
            }
            return out;
          } finally {
            resetStmt(st, true);
          }
        },
      };
    },
    close(): void {
      if (!open) return;
      open = false;
      for (const st of statements) {
        try {
          st.finalize();
        } catch {
          // Ignore already-finalized statement handles.
        }
      }
      statements.clear();
      raw.close();
    },
  };
}
