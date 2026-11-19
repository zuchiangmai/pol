/* 化验单拍照的流程：导入过的先拦下；模型下载、识别、排表、进待确认；各种失败给出代码；识别完收掉 worker。 */
import { describe, expect, it, vi } from "vitest";
import type { Img, OcrLine } from "../../../src/views/health/lib/health/ocr/types.ts";
import type { OcrClient } from "../../../src/views/health/ocr-client.ts";
import { OcrError } from "../../../src/views/health/ocr-client.ts";
import { importReport, pageText, type Stage } from "../../../src/views/health/ocr-flow.ts";

const line = (text: string, x: number, y: number): OcrLine => ({ text, box: { x, y, w: 90, h: 26 }, score: 1 });
const LINES: OcrLine[] = [
  line("检验日期", 40, 20),
  line("2021-11-07", 200, 20),
  line("项目", 40, 60),
  line("结果", 300, 60),
  line("单位", 480, 60),
  line("参考范围", 640, 60),
  line("葡萄糖", 40, 110),
  line("5.6", 300, 110),
  line("mmol/L", 480, 110),
  line("3.9-6.1", 640, 110),
];
const img: Img = { data: new Uint8ClampedArray(16), width: 2, height: 2 };
const dec = { image: async () => img, pdf: async () => [img, img] };
const file = (name = "a.png", type = "image/png") => new File([new Uint8Array([1, 2, 3])], name, { type });

function rig(
  over: {
    seen?: boolean;
    lines?: OcrLine[];
    prepare?: () => Promise<void>;
    ingest?: () => unknown;
    match?: () => Promise<unknown>;
    prepareMatch?: () => Promise<void>;
  } = {},
) {
  const stages: Stage[] = [];
  const ingestCalls: unknown[] = [];
  const closes = vi.fn();
  const ocr: OcrClient = {
    prepare: over.prepare ?? (async (_b, on) => on?.(5, 10)),
    recognize: async (_i, on) => {
      on?.(1, 1);
      return over.lines ?? LINES;
    },
    prepareMatch: over.prepareMatch ?? (async () => {}),
    match: (over.match as OcrClient["match"]) ?? (async (items) => items.map(() => [{ code: "loinc:2339-0", score: 0.93 }])),
    close: closes,
  };
  const db = {
    longOp: <T>(fn: () => Promise<T>) => fn(),
    rpc: {
      blobSeen: async () => over.seen ?? false,
      userMetrics: async () => [{ code: "x:ocr/mcv.fl", name: "MCV", unit: "fL" }],
      ingestOcr: async (a: unknown) => {
        ingestCalls.push(a);
        if (over.ingest) return over.ingest();
        return { importId: 7, matched: 0 };
      },
    },
  } as never;
  const d = { db, ocr, base: "https://api.example.com", now: () => Date.UTC(2026, 0, 1), decoders: dec };
  return { d, stages, ingestCalls, closes, run: (f = file()) => importReport(d, f, (s) => stages.push(s)) };
}

describe("importReport", () => {
  it("reads the table, finds the report date and files everything for review", async () => {
    const r = rig();
    const out = await r.run();
    expect(out).toEqual({ ok: true, importId: 7, items: 1, matched: 0 });
    const a = r.ingestCalls[0] as { sha: string; items: { name: string; v: number; unit: string; ref: string }[]; text: string; at: number };
    expect(a.sha).toMatch(/^[0-9a-f]{64}$/);
    expect(a.items).toMatchObject([{ name: "葡萄糖", v: 5.6, unit: "mmol/L", ref: "3.9-6.1" }]);
    expect(a.items[0]).not.toHaveProperty("box");
    expect(new Date(a.at).getFullYear()).toBe(2021);
    expect(a.text).toContain("葡萄糖 5.6 mmol/L 3.9-6.1");
    expect([...new Set(r.stages)]).toEqual(["reading", "download", "recognizing", "matching", "saving"]);
    expect(r.closes).toHaveBeenCalled();
  });

  it("tells the review page whether the date was recognised", async () => {
    const withDate = rig();
    await withDate.run();
    expect((withDate.ingestCalls[0] as { dated: boolean }).dated).toBe(true);
    const noDate = rig({ lines: LINES.filter((l) => !/检验日期|2021/.test(l.text)) });
    await noDate.run();
    expect((noDate.ingestCalls[0] as { dated: boolean }).dated).toBe(false);
  });

  it("really stops when cancelled: nothing is saved, whichever stage it was in", async () => {
    for (const stage of ["prepare", "prepareMatch", "match", "recognize"] as const) {
      const r = rig();
      let cancelled = false;
      const orig = r.d.ocr[stage] as (...a: never[]) => Promise<unknown>;
      (r.d.ocr as unknown as Record<string, unknown>)[stage] = async (...a: never[]) => {
        const out = await orig(...a);
        cancelled = true;
        return out;
      };
      const out = await importReport({ ...r.d, cancelled: () => cancelled }, file(), () => {});
      expect(out, stage).toEqual({ ok: false, code: "cancelled" });
      expect(r.ingestCalls, stage).toEqual([]);
    }
  });

  it('passes the reason along, so the page can show more than "save failed"', async () => {
    const e = rig({ ingest: () => Promise.reject(Object.assign(new Error("disk full"), { code: "internal" })) });
    expect(await e.run()).toEqual({ ok: false, code: "save", detail: "internal: disk full" });
    const w = rig({ prepare: async () => Promise.reject(new OcrError("engine", "no available backend found")) });
    expect(await w.run()).toEqual({ ok: false, code: "engine", detail: "no available backend found" });
  });

  it("a cancel that makes the worker crash is a cancel, not an error", async () => {
    let cancelled = false;
    const r = rig({
      prepare: async () => {
        cancelled = true;
        throw new OcrError("crash");
      },
    });
    expect(await importReport({ ...r.d, cancelled: () => cancelled }, file(), () => {})).toEqual({ ok: false, code: "cancelled" });
  });

  it("stops before any OCR when the same file was imported before", async () => {
    const prepare = vi.fn();
    const r = rig({ seen: true, prepare });
    expect(await r.run()).toEqual({ ok: false, code: "dup" });
    expect(prepare).not.toHaveBeenCalled();
  });

  it("says empty when no result row was found, and writes nothing", async () => {
    const r = rig({ lines: [line("无关的文字", 40, 20)] });
    expect(await r.run()).toEqual({ ok: false, code: "empty" });
    expect(r.ingestCalls).toEqual([]);
  });

  it("maps model and engine failures to codes", async () => {
    expect(await rig({ prepare: async () => Promise.reject(new OcrError("network")) }).run()).toEqual({ ok: false, code: "network" });
    expect(await rig({ prepare: async () => Promise.reject(new OcrError("integrity")) }).run()).toEqual({ ok: false, code: "integrity" });
    expect(await rig({ prepare: async () => Promise.reject(new OcrError("crash")) }).run()).toEqual({ ok: false, code: "engine" });
  });

  it("refuses a file that is not an image or a PDF, and an unconfigured backend", async () => {
    expect(await rig().run(file("a.txt", "text/plain"))).toEqual({ ok: false, code: "unsupported" });
    const r = rig();
    expect(await importReport({ ...r.d, base: "" }, file(), () => {})).toEqual({ ok: false, code: "unconfigured" });
  });

  it("reads every page of a PDF", async () => {
    const r = rig();
    const out = await r.run(file("a.pdf", "application/pdf"));
    expect(out).toMatchObject({ ok: true, items: 2 });
  });

  it("a second import of the same photo that slipped past the check still ends as dup", async () => {
    const r = rig({
      ingest: () => {
        throw Object.assign(new Error("blob_dup"), { code: "blob_dup" });
      },
    });
    expect(await r.run()).toEqual({ ok: false, code: "dup" });
  });
});

describe("matching with the local model", () => {
  it("preselects a clear match and keeps the ranked suggestions for the review page", async () => {
    const r = rig();
    await r.run();
    const a = r.ingestCalls[0] as { items: { suggest?: unknown[]; pre?: string }[] };
    expect(a.items[0]?.pre).toBe("loinc:2339-0");
    expect(a.items[0]?.suggest).toEqual([{ code: "loinc:2339-0", score: 0.93 }]);
  });

  it("does not preselect when two candidates are too close", async () => {
    const r = rig({
      match: async () => [
        [
          { code: "a", score: 0.93 },
          { code: "b", score: 0.925 },
        ],
      ],
    });
    await r.run();
    const a = r.ingestCalls[0] as { items: { pre?: string; suggest?: unknown[] }[] };
    expect(a.items[0]).not.toHaveProperty("pre");
    expect(a.items[0]?.suggest).toHaveLength(2);
  });

  it("carries on without suggestions when the matching model cannot be had or fails", async () => {
    for (const over of [{ prepareMatch: async () => Promise.reject(new OcrError("network")) }, { match: async () => Promise.reject(new OcrError("engine")) }]) {
      const r = rig(over);
      expect(await r.run()).toMatchObject({ ok: true, items: 1 });
      const a = r.ingestCalls[0] as { items: Record<string, unknown>[] };
      expect(a.items[0]).not.toHaveProperty("suggest");
      expect(a.items[0]).not.toHaveProperty("pre");
    }
  });

  it("asks with the user's own metrics too", async () => {
    let seen: unknown;
    const r = rig({
      match: (async (...args: unknown[]) => {
        seen = args[1];
        return [[]];
      }) as never,
    });
    await r.run();
    expect(seen).toEqual([{ code: "x:ocr/mcv.fl", name: "MCV", unit: "fL" }]);
  });
});

describe("pageText", () => {
  it("joins the cells of a row and puts rows on lines", () => {
    expect(pageText(LINES).split("\n").slice(-1)[0]).toBe("葡萄糖 5.6 mmol/L 3.9-6.1");
  });
});
