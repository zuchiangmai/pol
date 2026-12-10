import { describe, expect, it } from "vitest";
import { createToolbox, type ToolDb } from "../src/client/lib/ai/tools.ts";
import { addDoc, initLibrary, readSection, searchLibrary } from "../src/client/lib/health/db/library.ts";
import { CORPUS } from "./library-corpus.ts";
import { nodeDb } from "./sqlite.ts";

const NOW = Date.UTC(2026, 11, 9, 4);

const CROSS: { keywords: string[]; relevant: [string, string][] }[] = [
  { keywords: ["urate", "\u5c3f\u9178"], relevant: [["Gout and hyperuricemia", "Serum urate"]] },
  { keywords: ["glycated hemoglobin", "\u7cd6\u5316\u8840\u7ea2\u86cb\u767d"], relevant: [["Diabetes diagnosis", "Glycated hemoglobin"]] },
  {
    keywords: ["ALT", "\u8c37\u4e19\u8f6c\u6c28\u9176"],
    relevant: [
      ["Liver function tests", "Alanine aminotransferase"],
      ["\u809d\u529f\u80fd\u68c0\u67e5\u89e3\u8bfb", "\u8c37\u4e19\u8f6c\u6c28\u9176"],
    ],
  },
  { keywords: ["statin", "\u4ed6\u6c40"], relevant: [["\u8840\u8102\u5f02\u5e38\u7ba1\u7406", "\u4ed6\u6c40\u6cbb\u7597"]] },
  {
    keywords: ["LDL", "\u4f4e\u5bc6\u5ea6\u8102\u86cb\u767d\u80c6\u56fa\u9187"],
    relevant: [["\u8840\u8102\u5f02\u5e38\u7ba1\u7406", "\u4f4e\u5bc6\u5ea6\u8102\u86cb\u767d\u80c6\u56fa\u9187"]],
  },
  {
    keywords: ["bilirubin", "\u80c6\u7ea2\u7d20"],
    relevant: [
      ["Liver function tests", "Bilirubin"],
      ["\u809d\u529f\u80fd\u68c0\u67e5\u89e3\u8bfb", "\u80c6\u7ea2\u7d20"],
    ],
  },
  {
    keywords: ["eGFR", "\u80be\u5c0f\u7403\u6ee4\u8fc7\u7387"],
    relevant: [
      ["Kidney function", "Estimated glomerular filtration rate"],
      ["Drug label: Metformin", "Contraindications"],
    ],
  },
  {
    keywords: ["\u7518\u6cb9\u4e09\u916f", "\u7a7a\u8179"],
    relevant: [["\u8840\u8102\u5f02\u5e38\u7ba1\u7406", "\u7518\u6cb9\u4e09\u916f"]],
  },
  { keywords: ["\u80f0\u5c9b\u7d20\u6cf5"], relevant: [] },
];

describe("cross-language library retrieval", () => {
  it("pairs English with Simplified Chinese keywords to find passages in either language, staying quiet when nothing fits", async () => {
    const db = nodeDb();
    initLibrary(db);
    let n = 0;
    for (const [name, text] of Object.entries(CORPUS))
      addDoc(db, { sha: String(++n).padStart(64, "0"), name, raw: new TextEncoder().encode(text), now: NOW });
    const tools: ToolDb = {
      searchMetrics: async () => [],
      aiFindMetrics: async () => [],
      aiObservations: async () => [],
      aiSearchReports: async () => [],
      aiReadReport: async () => null,
      aiListReports: async () => [],
      roomSeries: async () => [],
      libSearch: async (a) => searchLibrary(db, a.groups, a.limit).map((h) => ({ ...h, src: null })),
      libRead: async (a) => readSection(db, a),
      libUsable: async () => true,
    };
    const ranks: { q: string; rank: number; hits: number; negative: boolean }[] = [];
    for (const q of CROSS) {
      const box = createToolbox(tools, () => NOW);
      await box.run("search_library", JSON.stringify({ keywords: q.keywords }));
      const got = [...box.cites.values()].flatMap((c) => (c.kind === "lib" ? [c] : []));
      const rank = got.findIndex((c) => q.relevant.some(([doc, head]) => c.name === doc && c.text.includes(head))) + 1;
      ranks.push({ q: q.keywords.join(" + "), rank, hits: got.length, negative: !q.relevant.length });
    }
    const pos = ranks.filter((r) => !r.negative);
    if (process.env.LIB_EVAL) process.stdout.write(`\n${JSON.stringify(ranks, null, 1)}\n`);
    expect(ranks.filter((r) => (r.negative ? r.hits > 0 : r.rank < 1 || r.rank > 5)).map((r) => r.q)).toEqual([]);
    expect(pos.filter((r) => r.rank === 1).length / pos.length).toBeGreaterThanOrEqual(0.8);
  });
});
