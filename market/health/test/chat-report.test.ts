// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from "vitest";
import { cardRows, reportPrompt } from "../src/client/chat/chat-report.ts";
import type { Extracted } from "../src/client/lib/ai/extract.ts";
import { readReport, saveReport } from "../src/client/ocr/ocr-flow.ts";

const GOT: Extracted = {
  items: [
    { name: "葡萄糖", v: 5.47, unit: "mmol/L", ref: "3.90~6.10", text: "" },
    { name: "尿酸", v: 512.54, unit: "umol/L", ref: "208~428", flag: "H", text: "" },
    { name: "CRP", v: 0.5, cmp: "<", unit: "mg/L", ref: "<5", text: "" },
    { name: "肌酐", v: 88, unit: "umol/L", ref: "57~111", text: "", unverified: true },
  ],
  text: "",
  day: { y: 2026, m: 3, d: 23 },
  turns: [],
};

describe("a report uploaded in the assistant", () => {
  it("asks for an explanation with every row as printed, as data, comparator and flag included", () => {
    const q = reportPrompt("报告.jpg", GOT, true);
    expect(q).toContain('<report name="报告.jpg" date="2026-03-23" read_from="photo or scan">');
    expect(q).toContain("| 尿酸 | 512.54 | umol/L | 208~428 | H | |");
    expect(q).toContain("| CRP | <0.5 | mg/L | <5 |  | |");
    expect(q).toContain("| 肌酐 | 88 | umol/L | 57~111 |  | not found in the report's text |");
    expect(q).not.toMatch(/save|explain/i);
    expect(cardRows(GOT).map((r) => r.name)).toEqual(["肌酐", "尿酸", "葡萄糖", "CRP"]);
  });

  it("reads without saving, and saves later from the card with no AI and no network", async () => {
    const ingest: unknown[] = [];
    const db = {
      longOp: <T>(fn: () => Promise<T>) => fn(),
      rpc: {
        blobSeen: async () => false,
        aliasCodes: async (a: { items: unknown[] }) => a.items.map(() => null),
        ingestOcr: async (a: unknown) => {
          ingest.push(a);
          return { importId: 9, matched: 2 };
        },
      },
    } as never;
    const img = { data: new Uint8ClampedArray(4), width: 1, height: 1 };
    const file = new File([new Uint8Array([1, 2, 3])], "r.png", { type: "image/png" });
    const read = async () => GOT;
    const r = await readReport(
      {
        db,
        now: () => 0,
        ai: { read, map: async () => [], check: async () => [] },
        decoders: { image: async () => img, pdf: async () => ({ pages: [], total: 0 }) },
      },
      file,
      () => {},
    );
    expect(r.ok).toBe(true);
    expect(ingest).toEqual([]);
    if (!r.ok) return;
    const offline = await readReport(
      {
        db,
        now: () => 0,
        ai: { read: () => Promise.reject(new TypeError("Failed to fetch")), map: async () => [], check: async () => [] },
        decoders: { image: async () => img, pdf: async () => ({ pages: [], total: 0 }) },
      },
      file,
      () => {},
    );
    expect(offline).toMatchObject({ ok: false, code: "ai_failed" });
    const saved = await saveReport({ db, now: () => 0 }, { sha: r.input.sha, scan: true }, r.got);
    expect(saved).toEqual({ ok: true, importId: 9, items: 4, matched: 2 });
    expect(ingest[0]).toMatchObject({ sha: r.input.sha, source: "ai", dated: true });
  });
});
