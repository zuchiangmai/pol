export type SqlValue = null | number | bigint | string | Uint8Array;
export type Row = Record<string, SqlValue>;

export interface Statement {
  run(params?: readonly SqlValue[]): void;
  all<T = Row>(params?: readonly SqlValue[]): T[];
  finalize(): void;
}

export interface Db {
  exec(sql: string, params?: readonly SqlValue[]): void;
  all<T = Row>(sql: string, params?: readonly SqlValue[]): T[];
  prepare(sql: string): Statement;
  tx<T>(fn: () => T): T;
  txAsync<T>(fn: () => Promise<T>): Promise<T>;
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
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
      } catch {}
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
      depth = level;
      try {
        exec(level === 0 ? "ROLLBACK" : `ROLLBACK TO ${name}; RELEASE ${name}`);
      } catch {}
      throw e;
    }
  };
  return Object.assign(tx, { async: txAsync });
}

export function txPair(exec: (sql: string) => void): Pick<Db, "tx" | "txAsync"> {
  const tx = makeTx(exec);
  return { tx, txAsync: tx.async };
}

export function numKind(n: number): "int" | "i64" | "real" {
  if (!Number.isInteger(n)) return "real";
  if (Number.isSafeInteger(n)) return "int";
  return n >= -(2 ** 63) && n < 2 ** 63 ? "i64" : "real";
}

export function checkInt64(v: bigint): bigint {
  if (v < -(2n ** 63n) || v >= 2n ** 63n) throw new RangeError("bigint out of int64 range");
  return v;
}

export function checkBindable(v: unknown): asserts v is SqlValue {
  if (v === null || typeof v === "number" || typeof v === "bigint" || typeof v === "string" || v instanceof Uint8Array) return;
  throw new TypeError(`cannot bind ${v === undefined ? "undefined" : typeof v}`);
}
