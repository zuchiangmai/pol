import { checkBindable, checkInt64, type Db, numKind, type Row, type SqlValue, type Statement, txPair, utf8Ok } from "./engine.ts";

interface WasmStmt {
  readonly pointer: number;
  bind(idx: number, v: unknown): WasmStmt;
  clearBindings(): WasmStmt;
  reset(alsoClearBinds?: boolean): WasmStmt;
  step(): boolean;
  get(target: object): Row;
  finalize(): void;
}
interface WasmRaw {
  exec(sql: string): void;
  prepare(sql: string): WasmStmt;
  close(): void;
  createFunction(name: string, fn: (ctx: number, ...args: unknown[]) => unknown, opts: { arity: number; deterministic?: boolean }): WasmRaw;
  pointer: number;
}
export interface Sqlite3Like {
  oo1: { DB: new (opts: { filename: string; flags?: string; vfs?: string }) => WasmRaw };
  capi: {
    sqlite3_bind_double(stmt: number, idx: number, v: number): number;
    sqlite3_progress_handler(db: WasmRaw, steps: number, fn: (arg: number) => number, arg: number): void;
    sqlite3_js_db_export(db: number | WasmRaw, schema?: string): Uint8Array;
    sqlite3_js_vfs_create_file(vfs: string | null, filename: string, data: Uint8Array | ArrayBuffer | null, dataLen?: number): void;
    SQLITE_OK: number;
  };
  wasm: { exports: { sqlite3mc_vfs_create(name: string, makeDefault: number): number } };
}

interface WasmOptions {
  filename?: string;
  hexkey?: string;
  cipher?: "chacha20" | "sqlcipher" | "aes256cbc";
  baseVfs?: string;
  working?: () => void;
}

const STEPS = 100_000;
const HEXKEY = /^[0-9a-f]{64}$/;
const made = new WeakMap<object, Set<string>>();

function ensureCipherVfs(sqlite3: Sqlite3Like, base: string): string {
  let done = made.get(sqlite3);
  if (!done) {
    done = new Set();
    made.set(sqlite3, done);
  }
  if (!done.has(base)) {
    const rc = sqlite3.wasm.exports.sqlite3mc_vfs_create(base, 0);
    if (rc !== 0) throw new Error(`sqlite3mc_vfs_create(${base}) failed: ${rc}`);
    done.add(base);
  }
  return `multipleciphers-${base}`;
}

interface WasmDb extends Db {
  raw: WasmRaw;
  close(): void;
}

export function openWasm(sqlite3: Sqlite3Like, o: WasmOptions = {}): WasmDb {
  const key = o.hexkey;
  if (key !== undefined && !HEXKEY.test(key)) throw new RangeError("hexkey must be 64 lowercase hex characters");
  const vfs = key === undefined ? o.baseVfs : ensureCipherVfs(sqlite3, o.baseVfs ?? "unix");
  const raw = new sqlite3.oo1.DB({ filename: o.filename ?? ":memory:", flags: "c", ...(vfs ? { vfs } : {}) });
  if (key !== undefined) {
    try {
      raw.exec(`PRAGMA cipher='${o.cipher ?? "chacha20"}'; PRAGMA hexkey='${key}'`);
      raw.exec("SELECT count(*) FROM sqlite_master");
    } catch (e) {
      raw.close();
      throw e;
    }
  }

  const { working } = o;
  if (working)
    sqlite3.capi.sqlite3_progress_handler(
      raw,
      STEPS,
      () => {
        working();
        return 0;
      },
      0,
    );

  raw.createFunction("utf8_ok", (_ctx, b) => utf8Ok(b), { arity: 1, deterministic: true });

  const bindOne = (st: WasmStmt, idx: number, v: SqlValue) => {
    checkBindable(v);
    if (typeof v === "number") {
      const k = numKind(v);
      if (k === "real") {
        const rc = sqlite3.capi.sqlite3_bind_double(st.pointer, idx, v);
        if (rc !== sqlite3.capi.SQLITE_OK) throw new Error(`bind_double failed: ${rc}`);
      } else st.bind(idx, k === "i64" ? BigInt(v) : v);
    } else st.bind(idx, typeof v === "bigint" ? checkInt64(v) : v);
  };
  const bindAll = (st: WasmStmt, params: readonly SqlValue[]) => {
    try {
      st.reset(true);
    } catch {}
    for (let i = 0; i < params.length; i++) bindOne(st, i + 1, params[i] as SqlValue);
  };
  const rows = <T>(st: WasmStmt): T[] => {
    const out: T[] = [];
    while (st.step()) out.push(st.get({}) as T);
    return out;
  };

  const withStmt = <T>(sql: string, params: readonly SqlValue[], fn: (st: WasmStmt) => T): T => {
    const st = raw.prepare(sql);
    try {
      bindAll(st, params);
      return fn(st);
    } finally {
      st.finalize();
    }
  };

  return {
    raw,
    exec(sql, params) {
      if (params?.length) withStmt(sql, params, (st) => void rows(st));
      else raw.exec(sql);
    },
    all: <T>(sql: string, params: readonly SqlValue[] = []) => withStmt(sql, params, (st) => rows<T>(st)),
    prepare(sql): Statement {
      const st = raw.prepare(sql);
      return {
        run(params = []) {
          bindAll(st, params);
          while (st.step());
          st.reset();
        },
        all<T>(params: readonly SqlValue[] = []) {
          bindAll(st, params);
          const out = rows<T>(st);
          st.reset();
          return out;
        },
        finalize: () => st.finalize(),
      };
    },
    ...txPair((s) => raw.exec(s)),
    close: () => raw.close(),
  };
}
