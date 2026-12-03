import { hasChat } from "./chat.ts";
import type { Db } from "./engine.ts";
import { type Cursor, exportPart, exportSubset } from "./subset.ts";
import { HealthDbError } from "./write.ts";

export type Job =
  | { kind: "subset"; uids: string[]; corrections: boolean; chat?: boolean; blobs: string[] }
  | { kind: "part"; uid: string; after: Cursor | null };

/** What a pack may hold */
export interface PackCheck {
  want: string[];
  /** Imports the peer's inventory showed erased */
  shownErased: string[];
  /** A part holds exactly this import */
  part: string | null;
  /** This side asked for the chat tables and API keys; a pack it didn't ask them of must not carry them */
  chat?: boolean;
}

/** Exports a job into the plain database at `path` (which must not exist); a part says where the next starts */
export function exportJob(db: Db, job: Job, batchRows: number, path: string): { next: Cursor | null } {
  if (job.kind === "subset") {
    exportSubset(db, job.uids, job.corrections, path, job.chat === true);
    return { next: null };
  }
  return { next: exportPart(db, job.uid, job.after, batchRows, path) };
}

/**
 * A pack holds only imports this side asked for (a part: exactly its import), and erases rows here only for imports
 * the peer's inventory showed erased, which the large-erase question counted (§10). A tombstone it didn't show is
 * taken when the import owns no rows here now (earlier packs of this session count): the peer's own merge can erase
 * one during the session (R7b). Otherwise sync_changed, and the next session sees the tombstone and asks if it must.
 */
export function packCheck(c: PackCheck): (db: Db, schema: string) => void {
  const want = new Set(c.want);
  const shown = new Set(c.shownErased);
  return (db, schema) => {
    if (!c.chat && hasChat(db, schema))
      for (const t of ["chat_message", "chat_erased", "api_key"])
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
                + (SELECT count(*) FROM main.genotype WHERE import_id = i.id) AS n
             FROM main.import i WHERE i.uid = ?`,
          [r.uid],
        )[0]?.n ?? 0,
      );
      if (owned > 0) throw new HealthDbError("sync_changed", "the other device changed during the session");
    }
  };
}
