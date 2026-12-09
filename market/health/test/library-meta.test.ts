import { describe, expect, it } from "vitest";
import { addDoc, frontMatter, initLibrary, searchLibrary } from "../src/client/lib/health/db/library.ts";
import { nodeDb } from "./sqlite.ts";

const DOC = [
  "---",
  "title: Gout care",
  "author: Clinic team",
  "updated: 2026-11-30",
  "lang: en",
  "audience: adults with gout",
  "topics: [gout, urate, gout, diet]",
  "metrics: 14933-6, 2345-7",
  "icd11: FA25",
  "---",
  "# Gout",
  "",
  "Allopurinol lowers urate over months.",
].join("\n");

describe("library file frontmatter", () => {
  it("reads the single-line fields and lists, ignores icd11, and caps lists and values", () => {
    const f = frontMatter(DOC);
    expect(f.meta).toEqual({
      title: "Gout care",
      source: "Clinic team",
      date: "2026-11-30",
      extra: { lang: "en", audience: "adults with gout", topics: ["gout", "urate", "diet"], metrics: ["14933-6", "2345-7"] },
    });
    expect(DOC.slice(f.skip).startsWith("# Gout")).toBe(true);
    const many = frontMatter(
      `---\ntopics: ${Array.from({ length: 30 }, (_, i) => `t${i}`).join(", ")}\naudience: ${"a".repeat(300)}\n---\nx`,
    );
    expect(many.meta.extra?.topics).toHaveLength(16);
    expect(many.meta.extra?.audience).toHaveLength(120);
  });

  it("keeps the audience with the document and hands it to search hits, never sending the frontmatter as text", () => {
    const db = nodeDb();
    initLibrary(db);
    addDoc(db, { sha: "a".repeat(64), name: "gout.md", raw: new TextEncoder().encode(DOC), now: 1 });
    expect(db.all("SELECT meta FROM lib_doc")).toEqual([
      {
        meta: JSON.stringify({
          lang: "en",
          audience: "adults with gout",
          topics: ["gout", "urate", "diet"],
          metrics: ["14933-6", "2345-7"],
        }),
      },
    ]);
    const [hit] = searchLibrary(db, [["allopurinol"]]);
    expect(hit).toMatchObject({ name: "Gout care", audience: "adults with gout" });
    expect(hit?.text).not.toContain("FA25");
  });
});
