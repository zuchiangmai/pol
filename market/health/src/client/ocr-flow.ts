/* 化验单拍照的流程（需求 5.2）：文件 → 判断导入过没有 → 模型（要时下载、核对）→ 逐页识别 → 排成表 → 进待确认。
   识别的东西都先进待确认（一行都不可见），由用户逐项对上指标；这里不判断医学含义、不换算。
   只返回代码，不放界面文字。 */

import { reportDate } from "./lib/health/ocr/date.ts";
import { preselected, type Suggestion } from "./lib/health/ocr/match.ts";
import { groupRows, type Item, readTable } from "./lib/health/ocr/rows.ts";
import type { OcrLine } from "./lib/health/ocr/types.ts";
import type { OcrClient } from "./ocr-client.ts";
import { type Decoders, type Input, InputFail, readInput } from "./ocr-input.ts";
import type { HealthRuntime } from "./runtime.ts";

export type Stage = "reading" | "download" | "recognizing" | "matching" | "saving";
export type Failure =
  | "cancelled"
  | "too_big"
  | "unsupported"
  | "unreadable"
  | "password"
  | "load"
  | "dup"
  | "network"
  | "integrity"
  | "engine"
  | "empty"
  | "unconfigured"
  | "save";

export type Outcome = { ok: true; importId: number; items: number; matched: number } | { ok: false; code: Failure; detail?: string };

export interface FlowDeps {
  db: Pick<HealthRuntime["db"], "rpc" | "longOp">;
  ocr: OcrClient;
  /** 后端地址（模型从它取）；没配置是空串 */
  base: string;
  now(): number;
  decoders?: Decoders;
  /** 用户取消了、或页面已经离开：在每个阶段之间和入库之前查一遍，真的停下来，不再入库、不再跳转 */
  cancelled?: () => boolean;
}

/** 一页 OCR 行 → 全文：按行排，每行里的格子用空格隔开 */
export const pageText = (lines: readonly OcrLine[]): string =>
  groupRows(lines)
    .map((r) => r.cells.map((c) => c.text).join(" "))
    .join("\n");

export async function importReport(d: FlowDeps, file: File, onStage: (s: Stage, done?: number, total?: number) => void): Promise<Outcome> {
  if (!d.base) return { ok: false, code: "unconfigured" };
  const stop = () => d.cancelled?.() === true;
  const cancelled: Outcome = { ok: false, code: "cancelled" };
  let input: Input;
  onStage("reading");
  try {
    input = await readInput(file, d.decoders);
  } catch (e) {
    return stop() ? cancelled : { ok: false, code: e instanceof InputFail ? e.code : "unreadable" };
  }
  if (stop()) return cancelled;
  try {
    if (await d.db.rpc.blobSeen({ sha: input.sha })) return { ok: false, code: "dup" };
    if (stop()) return cancelled;
    onStage("download");
    await d.ocr.prepare(d.base, (done, total) => onStage("download", done, total));
    if (stop()) return cancelled;
    /* 匹配用的向量模型：下不下来、跑不起来都不要紧，只是没有候选，用户自己选 */
    let matchReady = false;
    try {
      await d.ocr.prepareMatch(d.base, (done, total) => onStage("download", done, total));
      matchReady = true;
    } catch {
      matchReady = false;
    }
    if (stop()) return cancelled;
    const items: Item[] = [];
    const texts: string[] = [];
    const all: OcrLine[] = [];
    for (const [i, img] of input.pages.entries()) {
      if (stop()) return cancelled;
      onStage("recognizing", i, input.pages.length);
      const lines = await d.ocr.recognize(img, (done, total) => onStage("recognizing", i + done / Math.max(total, 1), input.pages.length));
      all.push(...lines);
      texts.push(pageText(lines));
      items.push(...readTable(lines).items);
    }
    if (stop()) return cancelled;
    if (!items.length) return { ok: false, code: "empty" };
    let sug: Suggestion[][] = [];
    if (matchReady) {
      onStage("matching");
      try {
        const extra = await d.db.rpc.userMetrics();
        sug = await d.ocr.match(
          items.map((i) => ({
            name: i.name,
            unit: i.unit,
            v: i.v,
            ...(i.panel ? { panel: i.panel } : {}),
            ...(i.specimen ? { specimen: i.specimen } : {}),
          })),
          extra,
        );
      } catch {
        sug = [];
      }
    }
    if (stop()) return cancelled;
    onStage("saving");
    const day = reportDate(all);
    const at = day ? new Date(day.y, day.m - 1, day.d, 12).getTime() : d.now();
    const tz = -new Date(at).getTimezoneOffset();
    const r = await d.db.longOp(() =>
      d.db.rpc.ingestOcr({
        sha: input.sha,
        items: items.map(({ box: _box, ...it }, i) => {
          const s = sug[i] ?? [];
          const pre = preselected(s)?.code;
          return { ...it, ...(s.length ? { suggest: s } : {}), ...(pre ? { pre } : {}) };
        }),
        text: texts.join("\n").slice(0, 100_000),
        at,
        tz,
        dated: !!day,
      }),
    );
    return { ok: true, importId: r.importId, items: items.length, matched: r.matched };
  } catch (e) {
    if (stop()) return cancelled; /* 取消时 worker 被收掉，识别会以崩溃告终：不是错误 */
    const code = (e as { code?: unknown } | null)?.code;
    const detail = (e as { detail?: unknown } | null)?.detail;
    const d2 = typeof detail === "string" && detail ? { detail } : {};
    if (code === "blob_dup") return { ok: false, code: "dup" };
    if (code === "network" || code === "integrity" || code === "engine") return { ok: false, code, ...d2 };
    if (code === "crash") return { ok: false, code: "engine", ...d2 };
    /* 别的错误：把原因带上，界面显示在提示下面（以前只有一句「保存失败」，排查全靠猜） */
    const why = e instanceof Error ? `${typeof code === "string" ? `${code}: ` : ""}${e.message}` : String(e);
    return { ok: false, code: "save", detail: why.slice(0, 300) };
  } finally {
    d.ocr.close();
  }
}
