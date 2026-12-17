import { isPublicCopy } from "./kept-names.ts";
import { OpfsUnsupported } from "./opfs-serve.ts";
import type { SqlDriver, SqlStatement, SqlValue } from "./sqlite-core.ts";

export function recordPragmas(name: string): string {
  const pages = isPublicCopy(name) ? "pragma page_size = 32768; " : "";
  return `${pages}pragma journal_mode = truncate; pragma synchronous = normal; pragma temp_store = memory; pragma cache_size = -8000;`;
}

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
]);

const PERMANENT_OPFS_ERROR_TEXT =
  /\(unsupported\)|OpfsUnsupported|SecurityError|NotAllowedError|NotSupportedError|QuotaExceededError|Missing required OPFS APIs|too old for opfs-sahpool|not allowed|permission|security|insecure/i;

const BUSY_OPFS_ERROR_NAMES: ReadonlySet<string> = new Set(["NoModificationAllowedError", "InvalidStateError"]);
const BUSY_OPFS_ERROR_TEXT = /\b(?:NoModificationAllowedError|InvalidStateError)\b/;

function opfsErrorName(err: unknown): string {
  return err !== null && typeof err === "object" && "name" in err && typeof err.name === "string" ? err.name : "";
}

export function isPermanentOpfsError(err: unknown): boolean {
  const name = opfsErrorName(err);
  if (err instanceof OpfsUnsupported || PERMANENT_OPFS_ERROR_NAMES.has(name)) return true;
  const text = err instanceof Error ? err.message : String(err);
  if (BUSY_OPFS_ERROR_NAMES.has(name) || BUSY_OPFS_ERROR_TEXT.test(text)) return false;
  return PERMANENT_OPFS_ERROR_TEXT.test(text);
}

interface PoolFile extends FileSystemFileHandle {
  createSyncAccessHandle?(): Promise<{ close(): void | Promise<void> }>;
}

async function checkPoolReleased(directory: string, onBusyFile: () => void): Promise<void> {
  const storage = globalThis.navigator?.storage;
  if (typeof storage?.getDirectory !== "function") return;
  let dir = await storage.getDirectory();
  try {
    for (const part of [...directory.split("/").filter(Boolean), ".opaque"]) dir = await dir.getDirectoryHandle(part);
  } catch (err) {
    if (opfsErrorName(err) === "NotFoundError") return;
    throw err;
  }
  for await (const entry of dir.values()) {
    if (entry.kind !== "file") continue;
    const file: PoolFile = entry;
    if (!file.createSyncAccessHandle) throw new OpfsUnsupported("this worker cannot open an OPFS sync access handle");
    let handle: { close(): void | Promise<void> };
    try {
      handle = await file.createSyncAccessHandle();
    } catch (err) {
      if (opfsErrorName(err) === "NotFoundError") continue;
      onBusyFile();
      throw err;
    }
    await handle.close();
  }
}

export async function installOpfsSahPool(sqlite3: WasmSqlite3Module, options: OpfsSahPoolInstallOptions): Promise<WasmOpfsPool> {
  const install = sqlite3.installOpfsSAHPoolVfs;
  if (typeof install !== "function") throw new OpfsUnsupported("this SQLite build has no OPFS SAHPool VFS");
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 1; ; attempt++) {
    let busyPoolFile = false;
    try {
      await checkPoolReleased(options.directory, () => {
        busyPoolFile = true;
      });
      return await install.call(sqlite3, {
        name: options.name,
        directory: options.directory,
        initialCapacity: options.initialCapacity,
        clearOnInit: false,
        forceReinitIfPreviouslyFailed: true,
      });
    } catch (err) {
      if (isPermanentOpfsError(err)) throw err;
      const busy = busyPoolFile || BUSY_OPFS_ERROR_NAMES.has(opfsErrorName(err));
      const tries = options.tries ?? (busy ? 10 : 4);
      if (attempt >= tries || !Number.isFinite(tries)) throw err instanceof Error ? err : new Error(String(err));
      await sleep(100 * attempt);
    }
  }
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
