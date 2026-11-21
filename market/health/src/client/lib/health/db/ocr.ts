/* 化验单拍照（OCR）的入库（需求 5.2、开发指导 M5）：
   文件的 SHA-256 已经导入过 → 拒绝（blob_dup）；否则建一个待审的导入，候选放 meta.candidates，observation 里一行都不写（不变式 6）。
   每一项先按别名表（名称 + 单位都对上才算，带套组的先试）找指标，找得到的记在候选上，用户确认时仍可改；
   别名表没有、向量匹配也没给（模型没下载下来、离线）的，再查一遍常见项目的对照（ocr/codes.ts），类型和单位都对得上才预选。
   只返回代码，不放界面文字。 */
import { allowedUnits } from "../metrics/units.ts";
import { codeFor } from "../ocr/codes.ts";
import type { Suggestion } from "../ocr/match.ts";
import { unitFits } from "../ocr/unit.ts";
import type { Db } from "./engine.ts";
import { addAlias, lookupAlias } from "./review.ts";
import { begin, HealthDbError } from "./write.ts";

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
  /** 预选的指标（别名表对上的，或向量匹配里分数够高的）：只是预选，用户确认时仍可改 */
  code?: string;
  /** 向量匹配排出的候选（已按单位过滤，最多 3 个），界面直接列出来给用户点 */
  suggest?: Suggestion[];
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

/** 解析器的名字（重新解析时据此判断）：模型 + 解析规则的版本 */
export const OCR_PARSER = "ocr-ppv5@2";

export interface OcrInput {
  /** 原始文件（图片或 PDF）的 SHA-256 十六进制 */
  sha: string;
  /** pre：向量匹配里够格预选的代码；别名表对上的优先 */
  items: (Omit<OcrItem, "code"> & { pre?: string })[];
  dated?: boolean;
  text: string;
  at: number;
  tz: number;
}

export function ingestOcr(db: Db, a: OcrInput): { importId: number; matched: number } {
  if (!/^[0-9a-f]{64}$/.test(a.sha)) throw new HealthDbError("bad_blob", "sha");
  return db.tx(() => {
    let matched = 0;
    const exists = (code: string) => db.all("SELECT 1 FROM metric WHERE code = ?", [code]).length > 0;
    /* 常见项目的对照：库里有这个指标、数字配数值型文字配文本型、单位换算得过来（比值不看单位）才算 */
    const known = (it: Omit<OcrItem, "code">): string | undefined => {
      const code = codeFor(it);
      const m = code
        ? db.all<{ code: string; unit: string; agg: string }>("SELECT code, unit, agg FROM metric WHERE code = ?", [code])[0]
        : undefined;
      if (!m) return undefined;
      const text = m.agg === "none";
      if (text !== (typeof it.v === "string")) return undefined;
      if (!text && m.unit !== "{ratio}" && !unitFits(it.unit, allowedUnits(m))) return undefined;
      return m.code;
    };
    const items: OcrItem[] = a.items.map(({ pre, ...it }) => {
      const alias = lookupAlias(db, it.name, it.unit, it.panel);
      if (alias) matched++;
      const code = alias ?? (pre && exists(pre) ? pre : undefined) ?? known(it);
      return code ? { ...it, code } : { ...it };
    });
    const cand: OcrCandidates = {
      kind: "ocr",
      at: a.at,
      tz: a.tz,
      ...(a.dated === undefined ? {} : { dated: a.dated }),
      items,
      text: a.text,
    };
    const { importId } = begin(db, { connector: "ocr", externalId: "photo", name: "OCR" }, OCR_PARSER, a.sha, {
      review: { candidates: cand },
    });
    return { importId, matched };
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

/* ---------- 从化验单新建的指标（目录里没有的项目，2026-11-15 用户同意） ----------
   代码 x:ocr/<名称>[.<单位>]，只在本机库里，随备份和合并带走（merge 按 code 对）；名称和单位取印刷的原样，规范单位就是印刷单位，不换算。 */

export interface NewMetric {
  code: string;
  name: string;
  unit: string;
  agg: "instant" | "none";
}

/** 代码里的写法：先把 µ（NFKC 会把它变没）、% 和 ‰ 换成字母，再把其余符号变成 -（单位 % 以前得到空的后缀，整个代码不合法，整张卡存不下，审核 E1） */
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
