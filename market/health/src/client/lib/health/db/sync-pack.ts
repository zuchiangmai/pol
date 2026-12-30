import { hasChat } from "./chat.ts";
import type { Db } from "./engine.ts";
import { hasLibSub } from "./lib-sub.ts";
import { type Cursor, exportPart, exportSubset } from "./subset.ts";
import { HealthDbError } from "./write.ts";

export type Job =
  | { kind: "subset"; uids: string[]; corrections: boolean; chat?: boolean; blobs: string[] }
  | { kind: "part"; uid: string; after: Cursor | null };

export interface PackCheck {
  want: string[];
  shownErased: string[];
  part: string | null;
  chat?: boolean;
}

export function exportJob(db: Db, job: Job, batchRows: number, path: string): { next: Cursor | null } {
  if (job.kind === "subset") {
    exportSubset(db, job.uids, job.corrections, path, job.chat === true);
    return { next: null };
  }
  return { next: exportPart(db, job.uid, job.after, batchRows, path) };
}

export function packCheck(c: PackCheck): (db: Db, schema: string) => void {
  const want = new Set(c.want);
  const shown = new Set(c.shownErased);
  return (db, schema) => {
    if (!c.chat && hasChat(db, schema))
      for (const t of ["chat_message", "chat_erased", "api_key", ...(hasLibSub(db, schema) ? ["lib_sub"] : [])])
        if (db.all(`SELECT 1 FROM ${schema}."${t}" LIMIT 1`).length)
          throw new HealthDbError("sync_pack", "a pack with chat nobody asked for");
    const rows = db.all<{ uid: string; status: string }>(`SELECT uid, status FROM ${schema}.import`);
    if (c.part !== null && (rows.length !== 1 || rows[0]?.uid !== c.part))
      throw new HealthDbError("sync_pack", "a part holding another import");
    for (const r of rows) {
      if (!want.has(r.uid)) throw new HealthDbError("sync_pack", "a pack with an import nobody asked for");
      if (r.status !== "erased" || shown.has(r.uid)) continue;
      const owned = Number(
        db.all<{ n: number }>(
          `SELECT (SELECT count(*) FROM main.observation WHERE import_id = i.id)
                + (SELECT count(*) FROM main.genotype WHERE import_id = i.id)
                + (SELECT count(*) FROM main.meal WHERE import_id = i.id) AS n
             FROM main.import i WHERE i.uid = ?`,
          [r.uid],
        )[0]?.n ?? 0,
      );
      if (owned > 0) throw new HealthDbError("sync_changed", "the other device changed during the session");
    }
  };
}
