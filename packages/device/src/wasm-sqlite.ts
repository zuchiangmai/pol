import { OpfsUnsupported } from "./opfs-serve.ts";
import type { SqlDriver, SqlStatement, SqlValue } from "./sqlite-core.ts";

interface WasmPreparedStmt {
  bind(index: number, value: number | bigint | string | Uint8Array | null): WasmPreparedStmt;
  reset(clearBindings?: boolean): WasmPreparedStmt;
  step(): boolean;
  get(target: Record<string, unknown>): Record<string, unknown>;
  finalize(): void;
}

interface WasmDatabase {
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
    forceReinitIfPreviouslyFailed?: boolean;
  }): Promise<WasmOpfsPool>;
}

interface OpfsSahPoolInstallOptions {
  readonly name: string;
  readonly directory: string;
  readonly initialCapacity: number;
  readonly tries?: number | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
}

const PERMANENT_OPFS_ERROR_NAMES: ReadonlySet<string> = new Set([
  "OpfsUnsupported",
  "SecurityError",
  "NotAllowedError",
  "NotSupportedError",
  "QuotaExceededError",
  "TypeError",
  "SyntaxError",
]);

const PERMANENT_OPFS_ERROR_TEXT =
  /\(unsupported\)|OpfsUnsupported|SecurityError|NotAllowedError|NotSupportedError|QuotaExceededError|Missing required OPFS APIs|too old for opfs-sahpool|not allowed|permission|security|insecure/i;

/** True when `err` indicates a permanent OPFS capability or permission failure rather than transient lock contention. */
export function isPermanentOpfsError(err: unknown): boolean {
  if (err instanceof OpfsUnsupported) return true;
  if (err !== null && typeof err === "object" && "name" in err && typeof err.name === "string") {
    if (PERMANENT_OPFS_ERROR_NAMES.has(err.name)) return true;
  }
  const text = err instanceof Error ? err.message : String(err);
  return PERMANENT_OPFS_ERROR_TEXT.test(text);
}

/** Installs an OPFS SAHPool VFS, aborting immediately on permanent errors and retrying transient lock contention. */
export async function installOpfsSahPool(sqlite3: WasmSqlite3Module, options: OpfsSahPoolInstallOptions): Promise<WasmOpfsPool> {
  const install = sqlite3.installOpfsSAHPoolVfs;
  if (typeof install !== "function") throw new OpfsUnsupported("this SQLite build has no OPFS SAHPool VFS");
  const tries = Math.max(1, options.tries ?? 4);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let last: unknown;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      return await install.call(sqlite3, {
        name: options.name,
        directory: options.directory,
        initialCapacity: options.initialCapacity,
        clearOnInit: false,
        forceReinitIfPreviouslyFailed: true,
      });
    } catch (err) {
      if (isPermanentOpfsError(err)) throw err;
      last = err;
      if (attempt + 1 < tries) await sleep(100 * (attempt + 1));
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

interface WasmSqlDriverOptions {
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
  } catch {}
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
            while (st.step()) {}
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
        } catch {}
      }
      statements.clear();
      raw.close();
    },
  };
}
