import type { Db } from "./engine.ts";

export interface LibSub {
  pack: string;
  picked: "all" | string[] | null;
}

const PACK = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const TOPIC = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_PICKED = 1000;

export const hasLibSub = (db: Db, schema = "main"): boolean =>
  db.all(`SELECT 1 FROM ${schema}.sqlite_schema WHERE type = 'table' AND name = 'lib_sub'`).length > 0;

function pickedOf(s: string | null): LibSub["picked"] {
  if (s === null) return null;
  try {
    const v: unknown = JSON.parse(s);
    if (v === "all") return "all";
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string" && TOPIC.test(x)).slice(0, MAX_PICKED);
  } catch {}
  return [];
}

export function listSubs(db: Db): LibSub[] {
  return db
    .all<{ pack: string; picked: string | null }>("SELECT pack, picked FROM lib_sub ORDER BY pack")
    .map((r) => ({ pack: r.pack, picked: pickedOf(r.picked) }));
}

export function setSub(db: Db, pack: string, picked: LibSub["picked"], at: bigint): void {
  if (!PACK.test(pack) || pack.length > 80) throw new RangeError("pack");
  const body = picked === null ? null : JSON.stringify(picked === "all" ? "all" : [...new Set(picked.filter((t) => TOPIC.test(t)))].sort());
  db.exec(
    `INSERT INTO lib_sub (pack, at, picked) VALUES (?, CAST(? AS INTEGER), ?)
     ON CONFLICT (pack) DO UPDATE SET at = excluded.at, picked = excluded.picked`,
    [pack, at.toString(), body],
  );
}

export function mergeLibSub(db: Db, schema: string, maxAt: string): void {
  if (!hasLibSub(db, schema)) return;
  db.exec(
    `INSERT INTO lib_sub (pack, at, picked)
     SELECT pack, at, picked FROM ${schema}.lib_sub
      WHERE at <= CAST(? AS INTEGER) AND length(pack) <= 80 AND (picked IS NULL OR (json_valid(picked) AND length(picked) <= 100000))
     ON CONFLICT (pack) DO UPDATE SET at = excluded.at, picked = excluded.picked
      WHERE (excluded.at, excluded.picked IS NOT NULL, coalesce(excluded.picked, ''))
          > (lib_sub.at, lib_sub.picked IS NOT NULL, coalesce(lib_sub.picked, ''))`,
    [maxAt],
  );
}
