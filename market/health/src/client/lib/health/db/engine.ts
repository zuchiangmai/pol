/* 数据库引擎接口。所有 SQL 逻辑只依赖它：浏览器里用 wasm 实作，测试里用 node:sqlite 实作。
   两者都是同步的。整数列（如 correction.at）超过 2^53 时，调用方绑定 bigint、读取时用 CAST(... AS TEXT)。 */

import { type UuidGen, uuidv7Gen } from "../uuidv7.ts";

export type SqlValue = null | number | bigint | string | Uint8Array;
export type Row = Record<string, SqlValue>;

/** 预编译语句：同一条 SQL 反复执行时省掉每次重新解析（导入 100 万行时是大头）。用完要 finalize。 */
export interface Statement {
  /** 执行一次（不要结果行） */
  run(params?: readonly SqlValue[]): void;
  /** 执行一次，返回全部行 */
  all<T = Row>(params?: readonly SqlValue[]): T[];
  finalize(): void;
}

export interface Db {
  /** 执行一条或多条语句（带参数时只能一条）。 */
  exec(sql: string, params?: readonly SqlValue[]): void;
  /** 执行一条查询，返回全部行。 */
  all<T = Row>(sql: string, params?: readonly SqlValue[]): T[];
  /** 预编译一条语句。没 finalize 的会占着连接，关库前要收掉 */
  prepare(sql: string): Statement;
  /** 在事务里运行 fn：抛错就回滚。可嵌套（内层用 SAVEPOINT）。 */
  tx<T>(fn: () => T): T;
  /** 同 tx，但 fn 是异步的（中间要等读文件）：整个过程一个事务，里面的 tx 变成 SAVEPOINT。
      等待期间别的请求不能碰这个连接——db.worker 的请求是一个一个来的，所以成立。页面关了、worker 没了：事务没提交，下次开库自动回滚 */
  txAsync<T>(fn: () => Promise<T>): Promise<T>;
  /** Mints this database's import uids (write.ts begin): the connection owns the generator, not the module. */
  readonly uids: UuidGen;
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
/**
 * pol: the SQL function utf8_ok(b), which both engines register: 1 when b (text read as a BLOB) is valid UTF-8 or
 * NULL, else 0. A merge refuses a pack holding text that isn't (R11): decoding it would store U+FFFD instead.
 */
export function utf8Ok(b: unknown): number {
  if (b == null) return 1;
  if (!(b instanceof Uint8Array)) return typeof b === "string" ? 1 : 0;
  try {
    strictUtf8.decode(b);
    return 1;
  } catch {
    return 0;
  }
}

/** 给只会 exec 的引擎配一个可嵌套的 tx 和 txAsync（共用同一个深度）。每个连接建一次。 */
export function makeTx(exec: (sql: string) => void): (<T>(fn: () => T) => T) & { async: <T>(fn: () => Promise<T>) => Promise<T> } {
  let depth = 0;
  const txAsync = async <T>(fn: () => Promise<T>): Promise<T> => {
    const level = depth;
    const name = `health_tx_${level}`;
    exec(level === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${name}`);
    depth = level + 1;
    try {
      const out = await fn();
      exec(level === 0 ? "COMMIT" : `RELEASE ${name}`);
      depth = level;
      return out;
    } catch (e) {
      depth = level;
      try {
        exec(level === 0 ? "ROLLBACK" : `ROLLBACK TO ${name}; RELEASE ${name}`);
      } catch {
        /* 回滚本身失败时保留原始错误 */
      }
      throw e;
    }
  };
  const tx = <T>(fn: () => T): T => {
    const level = depth;
    const name = `health_tx_${level}`;
    exec(level === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${name}`);
    depth = level + 1;
    try {
      const out = fn();
      exec(level === 0 ? "COMMIT" : `RELEASE ${name}`);
      depth = level;
      return out;
    } catch (e) {
      /* 深度只在这里和成功路径各恢复一次：COMMIT / RELEASE 本身失败（磁盘满、OPFS 配额）时也走到这里，要回滚，
         而且 depth 不能再被减第二次，否则之后每个事务都发出 SAVEPOINT health_tx_-1（语法错误），直到 worker 重启（审核 C3） */
      depth = level;
      try {
        exec(level === 0 ? "ROLLBACK" : `ROLLBACK TO ${name}; RELEASE ${name}`);
      } catch {
        /* 回滚本身失败时保留原始错误 */
      }
      throw e;
    }
  };
  return Object.assign(tx, { async: txAsync });
}

/** 给 Db 对象用：{ tx, txAsync } 一起配好，和这个连接自己的 uid 生成器 */
export function txPair(exec: (sql: string) => void): Pick<Db, "tx" | "txAsync" | "uids"> {
  const tx = makeTx(exec);
  return { tx, txAsync: tx.async, uids: uuidv7Gen() };
}

/** 取单行单值的小工具。 */
export function one<T = SqlValue>(db: Db, sql: string, params?: readonly SqlValue[]): T | undefined {
  const rows = db.all<Record<string, T>>(sql, params);
  if (!rows.length) return undefined;
  return Object.values(rows[0] as Record<string, T>)[0];
}

/* 绑定规则（两个引擎共用，免得各写各的）：
   JS 的整数值一律存成 INTEGER（不是 REAL）。超过 2^53 的 Number 已经是近似值，但只要落在 int64 里就当整数存（i64，要转 bigint 才绑得精确）；
   落在 int64 外的（如 1e20）存成 REAL。wasm 的 oo1 绑定对后者会静默按 2^64 取模（1e20 变成 7766279631452241920），
   node:sqlite 则抛错，所以两边都要先过这一关。 */
export function numKind(n: number): "int" | "i64" | "real" {
  if (!Number.isInteger(n)) return "real";
  if (Number.isSafeInteger(n)) return "int";
  return n >= -(2 ** 63) && n < 2 ** 63 ? "i64" : "real";
}

/** bigint 必须落在 int64 里，否则抛 RangeError（两边都不静默取模或丢精度）。 */
export function checkInt64(v: bigint): bigint {
  if (v < -(2n ** 63n) || v >= 2n ** 63n) throw new RangeError("bigint out of int64 range");
  return v;
}

/** 绑定的值只许 SqlValue 里的类型；boolean、undefined 之类两边都抛 TypeError，不各自悄悄转成 1 或 NULL。 */
export function checkBindable(v: unknown): asserts v is SqlValue {
  if (v === null || typeof v === "number" || typeof v === "bigint" || typeof v === "string" || v instanceof Uint8Array) return;
  throw new TypeError(`cannot bind ${v === undefined ? "undefined" : typeof v}`);
}
