import { describe, expect, it } from "vitest";
import { createToolbox, type ToolDb } from "../src/client/lib/ai/tools.ts";
import { addDoc, initLibrary, readSection, searchLibrary } from "../src/client/lib/health/db/library.ts";
import { CORPUS, QUERIES } from "./library-corpus.ts";
import { nodeDb } from "./sqlite.ts";

const utf8 = (s: string) => new TextEncoder().encode(s);
const NOW = Date.UTC(2026, 11, 8, 4);

const library = () => {
  const db = nodeDb();
  initLibrary(db);
  let n = 0;
  for (const [name, text] of Object.entries(CORPUS)) addDoc(db, { sha: String(++n).padStart(64, "0"), name, raw: utf8(text), now: NOW });
  return db;
};

const toolDb = (db: ReturnType<typeof library>): ToolDb => ({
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
});

async function evaluate() {
  const db = library();
  const rows: { q: string; rank: number; hits: number; negative: boolean }[] = [];
  for (const q of QUERIES) {
    const box = createToolbox(toolDb(db), () => NOW);
    await box.run("search_library", JSON.stringify({ keywords: q.keywords }));
    const got = [...box.cites.values()].flatMap((c) => (c.kind === "lib" ? [c] : []));
    const rank = got.findIndex((c) => q.relevant.some(([doc, head]) => c.name === doc && c.text.includes(head)));
    rows.push({ q: q.keywords.join(" + "), rank: rank + 1, hits: got.length, negative: !q.relevant.length });
  }
  const pos = rows.filter((r) => !r.negative);
  const neg = rows.filter((r) => r.negative);
  return {
    rows,
    recall1: pos.filter((r) => r.rank === 1).length / pos.length,
    recall5: pos.filter((r) => r.rank >= 1 && r.rank <= 5).length / pos.length,
    mrr: pos.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / pos.length,
    quiet: neg.filter((r) => r.hits === 0).length / neg.length,
  };
}

describe("reference library retrieval quality", () => {
  it("finds the right section for indicator names, abbreviations and cross-language queries, and nothing for unrelated ones", async () => {
    const m = await evaluate();
    if (process.env.LIB_EVAL) process.stdout.write(`\n${JSON.stringify(m, null, 1)}\n`);
    const missed = m.rows.filter((r) => (r.negative ? r.hits > 0 : r.rank < 1 || r.rank > 5)).map((r) => r.q);
    expect(missed).toEqual([]);
    expect(m.recall1).toBeGreaterThanOrEqual(0.9);
    expect(m.mrr).toBeGreaterThanOrEqual(0.9);
    expect(m.quiet).toBe(1);
  });

  it("still finds abbreviations and two-character terms when hundreds of passages contain them as substrings", () => {
    const db = library();
    const noise = Array.from(
      { length: 260 },
      (_, i) => `## Note ${i}\n\nThe \u8840\u7cd6 diary helps. ${"Although salt alters health and bitsh notes, it helps. ".repeat(12)}`,
    ).join("\n\n");
    addDoc(db, { sha: "f".repeat(64), name: "Noise", raw: utf8(`# Noise\n\n${noise}`), now: NOW });
    expect(searchLibrary(db, [["ALT"], ["fatty liver"]])[0]?.name).toBe("Liver function tests");
    expect(searchLibrary(db, [["tsh"]])[0]?.name).toBe("Thyroid tests");
    const late = nodeDb();
    initLibrary(late);
    addDoc(late, { sha: "e".repeat(64), name: "Noise", raw: utf8(`# Noise\n\n${noise}`), now: NOW });
    addDoc(late, {
      sha: "d".repeat(64),
      name: "Glucose",
      raw: utf8("# \u8840\u7cd6\n\n\u7a7a\u8179\u8840\u7cd6\u8d85\u8fc7 7.0 mmol/L \u63d0\u793a\u7cd6\u5c3f\u75c5\u3002"),
      now: NOW,
    });
    expect(searchLibrary(late, [["\u8840\u7cd6"]])[0]?.name).toBe("Glucose");
    expect(searchLibrary(late, [["ALT"]])).toEqual([]);
  });
});
