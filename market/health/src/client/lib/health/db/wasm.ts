/* wasm 引擎：用 @aztec/sqlite3mc-wasm 实作 Db（engine.ts）。同步，在 worker 里用。
   这里不 import 那个包，也不碰 node:fs / OPFS：调用方（worker 或测试）把初始化好的 sqlite3 模块交进来，
   所以同一份代码在浏览器 worker 和 Node 测试里都能跑。

   和 node:sqlite 引擎（test/health-sqlite.ts）对齐的几处：
   - 整数绑定：见 engine.ts 的 numKind。oo1 对 int64 外的整数 Number 会静默取模，这里改成存 REAL；boolean、undefined 抛 TypeError。
   - 读出：INTEGER 在 2^53 以内是 number，超出是 bigint（node:sqlite 此时是抛错），所以大整数列一律读 CAST(… AS TEXT)。
   - tx 用 engine.ts 的 makeTx（最外层 BEGIN IMMEDIATE，内层 SAVEPOINT）。 */
import { checkBindable, checkInt64, type Db, numKind, type Row, type SqlValue, type Statement, txPair, utf8Ok } from "./engine.ts";

/** 本文件用到的 sqlite3 模块的最小形状（取自 @sqlite.org/sqlite-wasm 的 oo1 / capi / wasm）。 */
export interface WasmStmt {
  readonly pointer: number;
  bind(idx: number, v: unknown): WasmStmt;
  clearBindings(): WasmStmt;
  reset(alsoClearBinds?: boolean): WasmStmt;
  step(): boolean;
  get(target: object): Row;
  finalize(): void;
}
export interface WasmRaw {
  exec(sql: string): void;
  prepare(sql: string): WasmStmt;
  close(): void;
  /** pol: a scalar SQL function; the callback gets the call's context pointer first, then the arguments */
  createFunction(name: string, fn: (ctx: number, ...args: unknown[]) => unknown, opts: { arity: number; deterministic?: boolean }): WasmRaw;
  /** 打开着的库的指针，给 capi.sqlite3_js_db_export 用 */
  pointer: number;
}
export interface Sqlite3Like {
  oo1: { DB: new (opts: { filename: string; flags?: string; vfs?: string }) => WasmRaw };
  capi: {
    sqlite3_bind_double(stmt: number, idx: number, v: number): number;
    /** schema 默认 main；传 attach 的名字可以导出那个库（明文库字节就是这样取的） */
    sqlite3_js_db_export(db: number | WasmRaw, schema?: string): Uint8Array;
    /** 把字节写成某个 VFS 里的文件（Node 测试里把磁盘上的明文库放进内存文件系统） */
    sqlite3_js_vfs_create_file(vfs: string | null, filename: string, data: Uint8Array | ArrayBuffer | null, dataLen?: number): void;
    SQLITE_OK: number;
  };
  wasm: { exports: { sqlite3mc_vfs_create(name: string, makeDefault: number): number } };
}

export interface WasmOptions {
  /** 库文件名；默认内存库。浏览器里是 OPFS 上的路径（如 "file:/health.db"） */
  filename?: string;
  /** 加密：32 字节密钥的十六进制（64 个小写十六进制字符）。设了就走 multipleciphers VFS，并立刻验一次密钥 */
  hexkey?: string;
  /** 加密套件，默认 chacha20（原型验过） */
  cipher?: "chacha20" | "sqlcipher" | "aes256cbc";
  /** 加密时包在外面的底层 VFS 名：opfs-sahpool 装出来的名字；Node 测试里用默认的 "unix"（内存文件系统） */
  baseVfs?: string;
}

const HEXKEY = /^[0-9a-f]{64}$/;
const made = new WeakMap<object, Set<string>>();

/** 建出名为 multipleciphers-<base> 的加密 VFS，包在 base 外面（原型证实：直接在 sahpool 上设钥匙会失败）。每个 base 只建一次。 */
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

export interface WasmDb extends Db {
  raw: WasmRaw;
  close(): void;
}

export function openWasm(sqlite3: Sqlite3Like, o: WasmOptions = {}): WasmDb {
  const key = o.hexkey;
  if (key !== undefined && !HEXKEY.test(key)) throw new RangeError("hexkey must be 64 lowercase hex characters");
  const vfs = key === undefined ? undefined : ensureCipherVfs(sqlite3, o.baseVfs ?? "unix");
  const raw = new sqlite3.oo1.DB({ filename: o.filename ?? ":memory:", flags: "c", ...(vfs ? { vfs } : {}) });
  if (key !== undefined) {
    try {
      raw.exec(`PRAGMA cipher='${o.cipher ?? "chacha20"}'; PRAGMA hexkey='${key}'`);
      /* 钥匙不对时这里就抛 SQLITE_NOTADB，不等到第一次读 */
      raw.exec("SELECT count(*) FROM sqlite_master");
    } catch (e) {
      raw.close();
      throw e;
    }
  }

  raw.createFunction("utf8_ok", (_ctx, b) => utf8Ok(b), { arity: 1, deterministic: true });

  const bindOne = (st: WasmStmt, idx: number, v: SqlValue) => {
    checkBindable(v);
    if (typeof v === "number") {
      const k = numKind(v);
      if (k === "real") {
        /* 整数值的 REAL 只能走 bind_double：oo1 的 bind 对整数 Number 一律走 int64 */
        const rc = sqlite3.capi.sqlite3_bind_double(st.pointer, idx, v);
        if (rc !== sqlite3.capi.SQLITE_OK) throw new Error(`bind_double failed: ${rc}`);
      } else st.bind(idx, k === "i64" ? BigInt(v) : v);
    } else st.bind(idx, typeof v === "bigint" ? checkInt64(v) : v);
  };
  const bindAll = (st: WasmStmt, params: readonly SqlValue[]) => {
    /* 上一次 step 失败时，reset 会把那个旧错误再抛一遍：它已经报给过调用方了，这里只要把语句复位 */
    try {
      st.reset(true);
    } catch {
      /* 复位本身成功，抛的是旧错误 */
    }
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
