import { describe, expect, test } from "vitest";
import {
  buildDeckChapters,
  cleanManuscript,
  compileManuscript,
  isManuscript,
  manuscriptMarkdown,
  manuscriptProblems,
  publicationBlocks,
  publicationBody,
  readDeckArticle,
  utf8,
} from "../src/index.ts";

describe("Manuscript compilation, round-trip, validation, and deck chapter projection", () => {
  test("compiles rich editorial Markdown, round-trips losslessly, validates bounds, and feeds section headings into buildDeckChapters", () => {
    const md = [
      "# Markets That Aggregate Distributed Knowledge",
      "",
      "Prices condense dispersed private signals into public numbers when participants bear real risk.",
      "",
      "## Why Incentives Matter @04:10 #2",
      "",
      "[04:10] **Opinions are cheap until a forecast carries skin in the game.** The speaker contrasts polls with liquid markets.",
      "",
      "- [04:45] **Public signal.** Anyone can inspect the current odds.",
      "- [05:12] **Fast correction.** Wrong prices invite immediate arbitrage.",
      "",
      "![How price discovery compresses scattered evidence](slide:2)",
      "",
      "### Practical Steps",
      "",
      "1. [06:00] Define an unambiguous resolution criterion.",
      "2. [06:30] Seed initial liquidity.",
      "",
      "> [07:15] Information wants a clearing price.",
      "> — Opening Speaker",
      "",
      "*This summary is for educational discussion and is not financial advice.*",
      "",
    ].join("\n");

    const compiled = compileManuscript(md);
    expect(compiled).toBeDefined();
    if (!compiled) return;

    expect(isManuscript(compiled)).toBe(true);
    expect(compiled.title).toBe("Markets That Aggregate Distributed Knowledge");
    expect(compiled.lead).toContain("Prices condense dispersed private signals");
    expect(compiled.sections).toHaveLength(1);
    expect(compiled.sections[0]?.title).toBe("Why Incentives Matter");
    expect(compiled.sections[0]?.slide).toBe(2);
    expect(compiled.sections[0]?.t).toBe(250_000);

    expect(manuscriptProblems(compiled, { pages: 5, durMs: 600_000 })).toEqual([]);
    expect(manuscriptProblems(compiled, { pages: 1, durMs: 300_000 }).length).toBeGreaterThan(0);

    const roundTripped = compileManuscript(manuscriptMarkdown(compiled));
    expect(roundTripped).toEqual(compiled);

    const legacy = cleanManuscript({
      sections: [{ slide: 1, t: 0, paragraphs: [{ t: 0, text: "Verbatim legacy paragraph." }] }],
    });
    expect(legacy).toBeDefined();
    if (legacy) expect(isManuscript(legacy)).toBe(false);

    const encoded = utf8(JSON.stringify({ lang: "", ...compiled }));
    const parsedDeckArt = readDeckArticle(encoded);
    expect(parsedDeckArt?.title).toBe("Markets That Aggregate Distributed Knowledge");
    expect(parsedDeckArt?.lead).toContain("Prices condense dispersed private signals");
    expect(parsedDeckArt?.sections[0]?.title).toBe("Why Incentives Matter");
    expect(parsedDeckArt?.manuscript).toEqual(compiled);
    expect(parsedDeckArt?.sections[0]?.paragraphs.some((p) => p.text.includes("How price discovery compresses"))).toBe(false);

    const chapters = buildDeckChapters({
      title: "Markets That Aggregate Distributed Knowledge",
      pages: 5,
      ...(parsedDeckArt ? { article: parsedDeckArt } : {}),
    });
    expect(chapters).toHaveLength(1);
    expect(chapters[0]?.heading).toBe("Why Incentives Matter");
  });
});

test("publication strips editorial anchors without losing lists, notes, normal times or a figure before the first chapter", () => {
  const input = "# Talk\n\n[1:00] Opening\n\n![Preview](slide:2)\n\n## Next @1:01 #4\n\n- [1:02] **One**\n- [1:03] 12:30\n\n*[1:04] Note*";
  const article = compileManuscript(input, { forPublication: true });
  if (!article) throw new Error("No publication");
  const text = publicationBody(article);
  expect(text).toBe("![Preview](slide:2)\n\n## Next\n\n- **One**\n\n- 12:30\n\n*Note*");
  const copy = compileManuscript(text, { forPublication: true });
  if (!copy) throw new Error("Failed to reopen");
  expect(publicationBlocks(copy)).toEqual(publicationBlocks(article));
  expect(copy.title).toBeUndefined();
  expect(copy.lead).toBeUndefined();
  expect(article.lead).toBe("Opening");
  expect(compileManuscript("## Heading\n\n" + "a".repeat(4001), { forPublication: true })).toBeUndefined();
  expect(compileManuscript("## Heading\n\n![Broken](slide:oops)", { forPublication: true })).toBeUndefined();
});
