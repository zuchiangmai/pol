/* 测试用：node:sqlite 实作的 Db。整数一律绑成 bigint（和 wasm 一样存成 INTEGER，而不是 REAL）。 */
import { checkBindable, checkInt64, type Db, numKind, type SqlValue, txPair, utf8Ok } from "../src/client/lib/health/db/engine.ts";
import { createSchema } from "../src/client/lib/health/db/open.ts";

// pol: taken from Node itself, so that a view test run in happy-dom can use it (Vite will not bundle node:sqlite).
const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
type DatabaseSync = InstanceType<typeof DatabaseSync>;

/* 绑定规则在 engine.ts 的 numKind：整数值存成 INTEGER（绑 bigint），int64 外的整数值存成 REAL */
const bind1 = (v: SqlValue) => {
  checkBindable(v);
  if (typeof v === "number") return numKind(v) === "real" ? v : BigInt(v);
  return typeof v === "bigint" ? checkInt64(v) : v;
};
const bind = (p: readonly SqlValue[] = []) => p.map(bind1) as never[];

export interface NodeDb extends Db {
  raw: DatabaseSync;
  close(): void;
}

export function nodeDb(file = ":memory:"): NodeDb {
  const raw = new DatabaseSync(file);
  raw.function("utf8_ok", { deterministic: true }, (b) => utf8Ok(b));
  const exec = (sql: string, params?: readonly SqlValue[]) => {
    if (params?.length) raw.prepare(sql).run(...bind(params));
    else raw.exec(sql);
  };
  return {
    raw,
    exec,
    all: <T>(sql: string, params?: readonly SqlValue[]) => raw.prepare(sql).all(...bind(params)) as unknown as T[],
    prepare(sql) {
      const st = raw.prepare(sql);
      return {
        run: (params) => void st.run(...bind(params)),
        all: <T>(params?: readonly SqlValue[]) => st.all(...bind(params)) as unknown as T[],
        finalize() {},
      };
    },
    ...txPair((s) => raw.exec(s)),
    close: () => raw.close(),
  };
}

/** 建好 schema 的新库。 */
export function freshDb(file = ":memory:"): NodeDb {
  const db = nodeDb(file);
  createSchema(db);
  return db;
}
