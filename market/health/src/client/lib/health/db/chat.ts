import type { Db } from "./engine.ts";
import { HealthDbError } from "./write.ts";

export interface ChatRow {
  session_uid: string;
  uid: string;
  role: "user" | "assistant";
  blocks: string;
}

export interface ChatSession {
  session_uid: string;
  title: string;
  first: string;
  last: string;
  count: number;
}

export const hasChat = (db: Db, schema = "main"): boolean =>
  db.all(`SELECT 1 FROM ${schema}.sqlite_schema WHERE type = 'table' AND name = 'chat_message'`).length > 0;

const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_BLOCKS = 256 * 1024;

export function dropCitingAnswers(db: Db): number {
  db.exec(
    `DELETE FROM chat_message WHERE role = 'assistant' AND json_valid(blocks) AND EXISTS (
       SELECT 1 FROM json_each(chat_message.blocks) b, json_each(b.value, '$.map') m, import i
        WHERE json_extract(b.value, '$.type') = 'cites' AND i.uid = json_extract(m.value, '$.import') AND i.status = 'erased'
          AND NOT (json_extract(m.value, '$.kind') = 'obs' AND EXISTS (
            SELECT 1 FROM observation o JOIN metric t ON t.id = o.metric_id JOIN import j ON j.id = o.import_id
             WHERE t.code = json_extract(m.value, '$.code') AND o.start_ms = json_extract(m.value, '$.at')
               AND o.source_id = i.source_id AND j.status IN ('done', 'review'))))`,
  );
  return Number(db.all<{ n: number }>("SELECT changes() AS n")[0]?.n ?? 0);
}

type Obj = Record<string, unknown>;

export function keptOnly<T extends Obj>(b: T): T {
  if (b.kept) return b;
  const got = (b.got && typeof b.got === "object" ? b.got : {}) as Obj;
  const items: unknown[] = Array.isArray(got.items) ? got.items : [];
  const flagged = items.filter((i) => i && typeof i === "object" && (i as Obj).flag).length;
  return { ...b, got: { day: got.day ?? null, text: "", items: [], turns: [] }, kept: { items: items.length, flagged } };
}

const parseBlocks = (s: string): Obj[] => {
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x): x is Obj => !!x && typeof x === "object") : [];
  } catch {
    return [];
  }
};

export function dropDecidedReports(db: Db, sessionUid?: string): number {
  const where = sessionUid ? "AND session_uid = ?" : "";
  const args = sessionUid ? [sessionUid] : [];
  const open = db.all<ChatRow>(
    `SELECT session_uid, uid, role, blocks FROM chat_message
      WHERE role = 'assistant' AND instr(blocks, '"report"') > 0 AND instr(blocks, '"kept"') = 0 ${where}`,
    args,
  );
  let changed = 0;
  for (const m of open) {
    const blocks = parseBlocks(m.blocks);
    const reports = blocks.filter((b) => b.type === "report" && !b.kept);
    if (!reports.length) continue;
    const done = db
      .all<{ uid: string; blocks: string }>(
        `SELECT uid, blocks FROM chat_message WHERE session_uid = ? AND role = 'assistant' AND instr(blocks, '"report_done"') > 0`,
        [m.session_uid],
      )
      .flatMap((r) => parseBlocks(r.blocks).map((d) => ({ d, at: r.uid })))
      .filter(({ d }) => d.type === "report_done");
    const decided = (b: Obj) => done.some(({ d, at }) => d.of === m.uid || (d.of === undefined && d.sha === b.sha && at > m.uid));
    if (!reports.some(decided)) continue;
    const next = blocks.map((b) => (b.type === "report" && decided(b) ? keptOnly(b) : b));
    db.exec("UPDATE chat_message SET blocks = ? WHERE session_uid = ? AND uid = ?", [JSON.stringify(next), m.session_uid, m.uid]);
    changed++;
  }
  return changed;
}

export function mergeChat(db: Db, schema: string, maxAt: string): void {
  if (!hasChat(db, schema)) {
    dropCitingAnswers(db);
    dropDecidedReports(db);
    return;
  }
  db.exec(`INSERT OR IGNORE INTO chat_erased SELECT session_uid FROM ${schema}.chat_erased`);
  db.exec(
    `INSERT OR IGNORE INTO chat_message SELECT session_uid, uid, role, blocks FROM ${schema}.chat_message
      WHERE json_valid(blocks) AND json_type(blocks) = 'array' AND length(blocks) <= ${MAX_BLOCKS}`,
  );
  db.exec("DELETE FROM chat_message WHERE session_uid IN (SELECT session_uid FROM chat_erased)");
  dropCitingAnswers(db);
  dropDecidedReports(db);
  db.exec(
    `INSERT INTO api_key (vendor, at, key, model)
     SELECT vendor, at, key, model FROM ${schema}.api_key WHERE at <= CAST(? AS INTEGER)
     ON CONFLICT (vendor) DO UPDATE SET at = excluded.at, key = excluded.key, model = excluded.model
      WHERE (excluded.at, excluded.key IS NOT NULL, coalesce(excluded.key, ''), excluded.model)
          > (api_key.at, api_key.key IS NOT NULL, coalesce(api_key.key, ''), api_key.model)`,
    [maxAt],
  );
}

export function addMessage(db: Db, m: ChatRow): void {
  if (!UUID7.test(m.session_uid) || !UUID7.test(m.uid)) throw new HealthDbError("bad_uid", "chat");
  let ok = false;
  try {
    ok = Array.isArray(JSON.parse(m.blocks));
  } catch {
    ok = false;
  }
  if (!ok || m.blocks.length > MAX_BLOCKS) throw new HealthDbError("bad_chat", "blocks");
  db.tx(() => {
    if (db.all("SELECT 1 FROM chat_erased WHERE session_uid = ?", [m.session_uid]).length)
      throw new HealthDbError("chat_erased", m.session_uid);
    db.exec("INSERT INTO chat_message (session_uid, uid, role, blocks) VALUES (?, ?, ?, ?)", [m.session_uid, m.uid, m.role, m.blocks]);
    dropDecidedReports(db, m.session_uid);
  });
}

export function listSessions(db: Db): ChatSession[] {
  return db
    .all<{ session_uid: string; first: string; last: string; count: number; blocks: string }>(
      `SELECT session_uid, min(uid) AS first, max(uid) AS last, count(*) AS count,
              (SELECT blocks FROM chat_message f WHERE f.session_uid = c.session_uid AND f.role = 'user' ORDER BY uid LIMIT 1) AS blocks
         FROM chat_message c GROUP BY session_uid ORDER BY last DESC`,
    )
    .map((r) => {
      let title = "";
      try {
        const b = JSON.parse(r.blocks ?? "[]") as { type?: string; text?: string }[];
        title = b.find((x) => x.type === "text")?.text ?? "";
      } catch {
        title = "";
      }
      return { session_uid: r.session_uid, title: title.slice(0, 120), first: r.first, last: r.last, count: Number(r.count) };
    });
}

export function readSession(db: Db, sessionUid: string): ChatRow[] {
  return db.all<ChatRow>("SELECT session_uid, uid, role, blocks FROM chat_message WHERE session_uid = ? ORDER BY uid", [sessionUid]);
}

export function eraseSession(db: Db, sessionUid: string): void {
  if (!UUID7.test(sessionUid)) throw new HealthDbError("bad_uid", "chat");
  db.tx(() => {
    db.exec("INSERT OR IGNORE INTO chat_erased VALUES (?)", [sessionUid]);
    db.exec("DELETE FROM chat_message WHERE session_uid = ?", [sessionUid]);
  });
}

export function eraseAllSessions(db: Db): number {
  return db.tx(() => {
    const n = db.all<{ n: number }>("SELECT COUNT(DISTINCT session_uid) AS n FROM chat_message")[0]?.n ?? 0;
    db.exec("INSERT OR IGNORE INTO chat_erased SELECT DISTINCT session_uid FROM chat_message");
    db.exec("DELETE FROM chat_message");
    return Number(n);
  });
}

export function readKey(db: Db, vendor: string): { key: string; model: string } | null {
  const r = db.all<{ key: string | null; model: string }>("SELECT key, model FROM api_key WHERE vendor = ?", [vendor])[0];
  return r && typeof r.key === "string" ? { key: r.key, model: r.model } : null;
}

export function writeKey(db: Db, vendor: string, key: string | null, model: string, at: bigint): void {
  if (!/^[a-z0-9-]{1,32}$/.test(vendor) || (key !== null && (!key.trim() || key.length > 512)) || model.length > 200)
    throw new HealthDbError("bad_key", vendor);
  db.exec(
    `INSERT INTO api_key (vendor, at, key, model) VALUES (?, CAST(? AS INTEGER), ?, ?)
     ON CONFLICT (vendor) DO UPDATE SET at = excluded.at, key = excluded.key, model = excluded.model`,
    [vendor, at.toString(), key, model],
  );
}
