import { domain } from "@pol/locale/words";
import type { Deps } from "../deps.ts";
import type { AiFailCode } from "../lib/ai/protocol.ts";
import { renamePending, saveReport } from "../ocr/ocr-flow.ts";
import { failText, unnamedText } from "../ocr/ocr-import.tsx";
import { autoSave } from "../ocr/ocr-review-form.ts";
import { isOcr } from "../review-form.ts";
import type { Of } from "./chat-blocks.ts";

const t = domain("health");

type SaveDeps = Pick<Deps, "db" | "now" | "ai" | "shell">;

type Kept = { saved: number; left: number; id?: number };

async function keepMatched(deps: SaveDeps, importId: number): Promise<Kept> {
  const item = (await deps.db.rpc.reviews()).find((i) => i.importId === importId);
  const c = item?.candidates;
  if (!isOcr(c)) return { saved: 0, left: 0 };
  const codes = [...new Set(c.items.flatMap((x) => (x.code ? [x.code] : [])))];
  const known = new Map((codes.length ? await deps.db.rpc.metricsByCode({ codes }) : []).map((m) => [m.code, m]));
  const plan = autoSave(c, known);
  if (!plan) return { saved: 0, left: c.items.length };
  try {
    const res = await deps.db.rpc.confirmReview({
      importId,
      rows: plan.rows,
      text: c.text,
      strict: true,
      noOverwrite: true,
      keep: plan.keep,
    });
    return { saved: res.written, left: plan.left, id: res.importId };
  } catch {
    deps.shell.toast(t("Couldn't save the matched results right away; the whole report is waiting in review"), true);
    return { saved: 0, left: c.items.length };
  }
}

async function keepAll(deps: SaveDeps, ids: readonly number[]): Promise<Kept> {
  let id: number | undefined;
  let saved = 0;
  let left = 0;
  for (const from of ids) {
    const r: Kept = await keepMatched(deps, from).catch(() => ({ saved: 0, left: 1 }));
    id = r.id ?? id;
    saved += r.saved;
    left += r.left;
  }
  return { saved, left, ...(id === undefined ? {} : { id }) };
}

export async function saveCard(deps: SaveDeps, b: Of<"report">, of: string): Promise<Of<"report_done"> | null> {
  const flow = { db: deps.db, now: deps.now, ai: deps.ai };
  const r = await saveReport(flow, { sha: b.sha, scan: b.scan }, b.got);
  if (!r.ok && r.code !== "dup") {
    deps.shell.toast(failText(r.code, r.ai), true);
    return null;
  }
  const again = r.ok ? null : await renamePending(flow, b.sha, b.got).catch((): { ids: number[]; failed?: AiFailCode } => ({ ids: [] }));
  const failed = r.ok ? r.unnamed : again?.failed;
  if (failed) deps.shell.toast(unnamedText(failed), true);
  const { saved, left, id } = await keepAll(deps, r.ok ? [r.importId] : (again?.ids ?? []));
  const earlier =
    (r.ok && !saved && !left) || (!r.ok && !again?.ids.length && (await deps.db.rpc.blobKept({ sha: b.sha }).catch(() => false)));
  return {
    type: "report_done",
    sha: b.sha,
    of,
    saved: true,
    ...(r.ok ? { items: r.items, matched: r.matched, importId: id ?? r.importId } : {}),
    ...(saved ? { confirmed: saved } : {}),
    ...(saved && left ? { pending: left } : {}),
    ...(earlier ? { earlier: true as const } : {}),
  };
}
