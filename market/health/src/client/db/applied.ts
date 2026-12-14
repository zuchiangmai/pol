import type { Db } from "../lib/health/db/engine.ts";
import { opSpec } from "./ops.ts";
import { dispatch, errorCode, type HandlerMap, type Reply, type Wire } from "./rpc.ts";

const KEEP_MS = 86_400_000;
const LATE_MS = KEEP_MS - 3_600_000;

const TABLE =
  "CREATE TABLE IF NOT EXISTS rpc_applied (tab TEXT NOT NULL, seq INTEGER NOT NULL, result TEXT, at INTEGER NOT NULL, PRIMARY KEY (tab, seq)) STRICT, WITHOUT ROWID";

export function prepareApplied(db: Db, now: number): void {
  db.exec(TABLE);
  db.exec("DELETE FROM rpc_applied WHERE at < ?", [now - KEEP_MS]);
}

export interface Dbs {
  main: Db;
  lib?: Db | undefined;
}

export async function dispatchOnce(handlers: HandlerMap, msg: Wire, dbs: Dbs, now: number): Promise<Reply> {
  const from = msg.from;
  if (!from) return dispatch(handlers, msg);
  const spec = opSpec(msg.op);
  const fn = Object.hasOwn(handlers, msg.op) ? handlers[msg.op] : undefined;
  if (!spec || !fn) return { id: msg.id, ok: false, code: "no_op" };
  if (spec.kind === "read") return dispatch(handlers, msg);
  if (spec.kind === "heavy") return { id: msg.id, ok: false, code: "heavy" };
  const db = spec.db === "lib" ? dbs.lib : dbs.main;
  if (!db) return dispatch(handlers, msg);
  try {
    const seen = db.all<{ result: string | null }>("SELECT result FROM rpc_applied WHERE tab = ? AND seq = ?", [from.tab, from.seq])[0];
    if (seen) return { id: msg.id, ok: true, value: seen.result === null ? undefined : JSON.parse(seen.result) };
    if (from.at < now - LATE_MS) return { id: msg.id, ok: false, code: "stale" };
    if (spec.fkOff) db.exec("PRAGMA foreign_keys = OFF");
    try {
      const value = db.tx(() => {
        const out = fn(msg.args);
        if (out instanceof Promise) throw new Error("a forwarded write must finish at once");
        const text = out === undefined ? null : JSON.stringify(out);
        db.exec("INSERT INTO rpc_applied (tab, seq, result, at) VALUES (?, ?, ?, ?)", [from.tab, from.seq, text, now]);
        return out;
      });
      return { id: msg.id, ok: true, value };
    } finally {
      if (spec.fkOff) db.exec("PRAGMA foreign_keys = ON");
    }
  } catch (e) {
    return { id: msg.id, ok: false, ...errorCode(e) };
  }
}
