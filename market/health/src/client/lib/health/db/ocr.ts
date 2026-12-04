import { allowedUnits } from "../metrics/units.ts";
import { codeFor } from "../ocr/codes.ts";
import { unitFits } from "../ocr/unit.ts";
import type { Db } from "./engine.ts";
import { addAlias, lookupAlias } from "./review.ts";
import { begin, checkRow, HealthDbError, newUid, type ObsRow, parseMeta } from "./write.ts";

export interface OcrItem {
  /** 印刷的名称 */
  name: string;
  panel?: string;
  /** 标本：读表时认出是尿检（套组名或报告标题），给匹配用 */
  specimen?: "urine";
  v: number | string;
  cmp?: "<" | ">" | "<=" | ">=";
  unit: string;
  ref?: string;
  flag?: "H" | "L";
  /** 这一行印的原文，给用户核对 */
  text: string;
  /** 预选的指标（别名表对上的、名称直接对上的，或 AI 从目录里挑的）：只是预选，用户确认时仍可改 */
  code?: string;
  /** Set when the row's page was PDF text and its value was not found there: shown first, for the person to check */
  unverified?: true;
  /** Set when the code is only the LOINC lexicon's guess, not a learned alias or a listed name: the person confirms it first */
  guess?: true;
  /** 旧版本地匹配排出的候选；新的识别不再给 */
  suggest?: Suggestion[];
}

interface Suggestion {
  code: string;
  score: number;
}

export interface OcrCandidates {
  kind: "ocr";
  /** 检验日期（毫秒）：识别出的或导入的时刻，用户在确认时改 */
  at: number;
  /** 日期是识别出来的吗；false 就是没认出来（at 只是导入的时刻），确认时要用户自己填。以前存的待确认没有这个字段，按已识别算 */
  dated?: boolean;
  tz: number;
  items: OcrItem[];
  /** 全文，确认后存进 report_text 可检索 */
  text: string;
}

export type OcrSource = "ocr" | "text" | "mixed" | "ai" | "ai-text";
const PARSER: Record<OcrSource, string> = {
  ocr: "ocr-ppv5@2",
  text: "pdf-text@1",
  mixed: "pdf-text+ocr-ppv5@1",
  ai: "phala-ai-vision@1",
  "ai-text": "pdf-text+phala-ai@1",
};

export interface OcrInput {
  /** 原始文件（图片或 PDF）的 SHA-256 十六进制 */
  sha: string;
  /** Where the lines came from: recognized images, a PDF text layer, or both. Missing means images. */
  source?: OcrSource;
  /** pre：向量匹配里够格预选的代码；别名表对上的优先 */
  /** pre: the lexicon's guess, for the review to start from; named: the verified model's pick after it passed the checks */
  items: (Omit<OcrItem, "code"> & { pre?: string; named?: string })[];
  dated?: boolean;
  text: string;
  at: number;
  tz: number;
}

const fits = (db: Db, code: string | null | undefined, it: Omit<OcrItem, "code">): string | undefined => {
  const m = code
    ? db.all<{ code: string; unit: string; agg: string }>("SELECT code, unit, agg FROM metric WHERE code = ?", [code])[0]
    : undefined;
  if (!m) return undefined;
  const text = m.agg === "none";
  if (text !== (typeof it.v === "string")) return undefined;
  if (!text && m.unit !== "{ratio}" && !unitFits(it.unit, allowedUnits(m))) return undefined;
  return m.code;
};

const codeItem = (db: Db, it: Omit<OcrItem, "code" | "guess">, named?: string, pre?: string): OcrItem => {
  const sure = lookupAlias(db, it.name, it.unit, it.panel) ?? fits(db, named, it);
  const code = sure ?? fits(db, pre, it) ?? fits(db, codeFor(it), it);
  return code ? { ...it, code, ...(sure ? {} : { guess: true as const }) } : { ...it };
};

export function ingestOcr(db: Db, a: OcrInput): { importId: number; matched: number } {
  if (!/^[0-9a-f]{64}$/.test(a.sha)) throw new HealthDbError("bad_blob", "sha");
  const source = a.source ?? "ocr";
  if (!Object.hasOwn(PARSER, source)) throw new HealthDbError("bad_source", String(source));
  const parser = PARSER[source];
  return db.tx(() => {
    let matched = 0;
    const items: OcrItem[] = a.items.map(({ pre, named, ...it }) => {
      if (lookupAlias(db, it.name, it.unit, it.panel)) matched++;
      return codeItem(db, it, named, pre);
    });
    const cand: OcrCandidates = {
      kind: "ocr",
      at: a.at,
      tz: a.tz,
      ...(a.dated === undefined ? {} : { dated: a.dated }),
      items,
      text: a.text,
    };
    const { importId } = begin(db, { connector: "ocr", externalId: "photo", name: "OCR" }, parser, a.sha, {
      review: { candidates: cand },
    });
    return { importId, matched };
  });
}

/**
 * Splits a report waiting for review so the rows at `keep` can be confirmed now: the other rows move to a new import that
 * waits for review on its own, naming the same file in meta.file. Returns that import's id, or null when every row is kept.
 */
export function splitOcrReview(db: Db, importId: number, keep: readonly number[]): number | null {
  return db.tx(() => {
    const imp = db.all<{ status: string; meta: string | null; source_id: number; parser: string; blob: string | null }>(
      "SELECT status, meta, source_id, parser, blob FROM import WHERE id = ?",
      [importId],
    )[0];
    if (!imp) throw new HealthDbError("no_import", String(importId));
    if (imp.status !== "review") throw new HealthDbError("import_state", imp.status);
    const meta = parseMeta(imp.meta);
    const cand = meta.candidates as OcrCandidates | undefined;
    if (cand?.kind !== "ocr") throw new HealthDbError("not_ocr", String(importId));
    const kept = new Set(keep.filter((i) => Number.isInteger(i) && i >= 0 && i < cand.items.length));
    if (kept.size === cand.items.length) return null;
    if (!kept.size) throw new HealthDbError("nothing_kept", String(importId));
    const rest: OcrCandidates = { ...cand, items: cand.items.filter((_, i) => !kept.has(i)), text: "" };
    const file = imp.blob ?? (typeof meta.file === "string" ? meta.file : null);
    const uid = newUid(db);
    db.exec("INSERT INTO import (uid, source_id, parser, blob, status, meta) VALUES (?, ?, ?, NULL, 'review', ?)", [
      uid,
      imp.source_id,
      imp.parser,
      JSON.stringify({ candidates: rest, ...(file ? { file } : {}) }),
    ]);
    meta.candidates = { ...cand, items: cand.items.filter((_, i) => kept.has(i)) };
    db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify(meta), importId]);
    return Number((db.all<{ id: number }>("SELECT id FROM import WHERE uid = ?", [uid])[0] as { id: number }).id);
  });
}

/** Reports waiting for review that came from this file: the one holding it, or a part split off it. */
export function pendingOf(db: Db, sha: string): number[] {
  return db
    .all<{ id: number }>(
      `SELECT id FROM import WHERE status = 'review' AND (blob = ? OR (CASE WHEN json_valid(meta) THEN json_extract(meta, '$.file') END) = ?)
       ORDER BY id`,
      [sha, sha],
    )
    .map((r) => Number(r.id));
}

/** Puts fresh picks on a report waiting for review: each row keeps the person's learned alias, then takes the model's checked pick. */
export function renameOcrReview(
  db: Db,
  importId: number,
  picks: readonly { name: string; panel?: string; named?: string; pre?: string }[],
): void {
  db.tx(() => {
    const imp = db.all<{ status: string; meta: string | null }>("SELECT status, meta FROM import WHERE id = ?", [importId])[0];
    if (imp?.status !== "review") return;
    const meta = parseMeta(imp.meta);
    const cand = meta.candidates as OcrCandidates | undefined;
    if (cand?.kind !== "ocr") return;
    const key = (x: { name: string; panel?: string }) => `${x.panel ?? ""}\u0000${x.name}`;
    const count = new Map<string, number>();
    for (const it of cand.items) count.set(key(it), (count.get(key(it)) ?? 0) + 1);
    for (const p of picks) count.set(`p${key(p)}`, (count.get(`p${key(p)}`) ?? 0) + 1);
    const once = (p: { name: string; panel?: string }) => count.get(key(p)) === 1 && count.get(`p${key(p)}`) === 1;
    const by = new Map(picks.filter((p) => once(p) && (p.named || p.pre)).map((p) => [key(p), p]));
    const items = cand.items.map((it) => {
      const p = by.get(key(it));
      if (!p) return it;
      const { code: _code, guess: _guess, ...bare } = it;
      return codeItem(db, bare, p.named, p.pre);
    });
    meta.candidates = { ...cand, items };
    db.exec("UPDATE import SET meta = ? WHERE id = ?", [JSON.stringify(meta), importId]);
  });
}

const MINUTE_MS = 60_000;
const SLOTS = 60;

/**
 * Keeps a report's rows beside what other reports from the same source already hold on that day: a row whose value is
 * already there (the same report photographed again) is dropped; one that differs moves to the next free minute after the
 * printed time, so both reports keep their value and the later one shows as the latest. A row whose metric another part of
 * the same file already holds is refused with `conflict`: one report gives a metric one value.
 */
export function besideOthers(db: Db, importId: number, rows: readonly ObsRow[]): ObsRow[] {
  const imp = db.all<{ source_id: number; blob: string | null; meta: string | null }>(
    "SELECT source_id, blob, meta FROM import WHERE id = ?",
    [importId],
  )[0];
  if (!imp) return [...rows];
  const meta = parseMeta(imp.meta);
  const file = imp.blob ?? (typeof meta.file === "string" ? meta.file : null);
  const taken = new Set<string>();
  return rows.flatMap((r) => {
    const m = db.all<{ id: number; code: string; unit: string; agg: string }>("SELECT id, code, unit, agg FROM metric WHERE code = ?", [
      r.metric,
    ])[0];
    if (!m) return [r];
    const held = db.all<{ start_ms: number; value: unknown; cmp: unknown; file: unknown }>(
      `SELECT o.start_ms, o.value, CASE WHEN json_valid(o.detail) THEN json_extract(o.detail, '$.comparator') END AS cmp,
              coalesce(i.blob, CASE WHEN json_valid(i.meta) THEN json_extract(i.meta, '$.file') END) AS file
         FROM observation o JOIN import i ON i.id = o.import_id
        WHERE o.metric_id = ? AND o.source_id = ? AND o.start_ms BETWEEN ? AND ? AND o.import_id <> ?`,
      [m.id, imp.source_id, r.start_ms, r.start_ms + (SLOTS - 1) * MINUTE_MS, importId],
    );
    if (!held.length) return [r];
    const mine = checkRow(m, r);
    const cmp = r.detail?.comparator ?? null;
    const same = (v: number | string | null, h: { value: unknown; cmp: unknown }) =>
      (h.cmp ?? null) === cmp && (h.value === v || (typeof v === "number" && Number(h.value) === v));
    if ("value" in mine && held.some((h) => same(mine.value, h))) return [];
    if (file && held.some((h) => h.file === file)) throw new HealthDbError("conflict", JSON.stringify([r.metric]));
    const busy = new Set(held.map((h) => Number(h.start_ms)));
    for (let k = 1; k < SLOTS; k++) {
      const at = r.start_ms + k * MINUTE_MS;
      const key = `${m.id}:${at}`;
      if (busy.has(at) || taken.has(key)) continue;
      taken.add(key);
      return [{ ...r, start_ms: at }];
    }
    return [r];
  });
}

/** 用户确认的对应关系，记进别名表（印刷名 + 单位 → 指标），下次同样的字样就自动对上 */
export function learnAliases(db: Db, list: readonly { name: string; unit: string; panel?: string; code: string }[]): number {
  let n = 0;
  for (const x of list) {
    try {
      addAlias(db, x.name, x.unit, x.code, x.panel);
      n++;
    } catch (e) {
      if (!(e instanceof HealthDbError && e.code === "no_metric")) throw e;
    }
  }
  return n;
}

export interface NewMetric {
  code: string;
  name: string;
  unit: string;
  agg: "instant" | "none";
}

const slug = (s: string): string =>
  s
    .replace(/[µμ]/g, "u")
    .replace(/%/g, "pct")
    .replace(/‰/g, "permille")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

/** 一项对应的新指标：数字型是 instant，带印刷单位；文字型（阴性、+）是 none，没有单位 */
export function newMetricOf(it: Pick<OcrItem, "name" | "unit" | "v">): NewMetric {
  const text = typeof it.v === "string";
  const unit = text ? "" : it.unit.normalize("NFKC").replace(/\s+/g, "").replace(/μ/g, "µ").slice(0, 24);
  const us = unit ? slug(unit) : "";
  const u = us ? `.${us}` : "";
  return {
    code: `x:ocr/${slug(it.name) || "item"}${u}`,
    name: it.name.normalize("NFKC").trim().slice(0, 80),
    unit,
    agg: text ? "none" : "instant",
  };
}

const CODE = /^x:ocr\/[a-z0-9\u3400-\u9fff-]{1,60}(\.[a-z0-9\u3400-\u9fff-]{1,60})?$/;

/** 建指标（已有的不动）。返回新建了几个；代码、名称、单位不合格抛 bad_metric */
export function createMetrics(db: Db, list: readonly NewMetric[]): number {
  let n = 0;
  for (const m of list) {
    if (!CODE.test(m.code) || !m.name || m.name.length > 80 || m.unit.length > 24 || (m.agg !== "instant" && m.agg !== "none"))
      throw new HealthDbError("bad_metric", m.code);
    if (db.all("SELECT 1 FROM metric WHERE code = ?", [m.code]).length) continue;
    db.exec("INSERT INTO metric (code, name, unit, agg) VALUES (?, ?, ?, ?)", [m.code, m.name, m.unit, m.agg]);
    n++;
  }
  return n;
}

/** 本机库里用户自建的指标（匹配时和目录一起排） */
export const userMetrics = (db: Db): { code: string; name: string; unit: string }[] =>
  db.all<{ code: string; name: string; unit: string }>("SELECT code, name, unit FROM metric WHERE code LIKE 'x:ocr/%' ORDER BY code");
