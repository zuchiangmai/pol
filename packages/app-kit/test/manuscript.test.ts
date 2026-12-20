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

test("preserves figure cid/alt/mime/w/h metadata and emits direct RASL image URLs in publicationBody", () => {
  const shortPhoto = "a".repeat(64);
  const directPhotoCid = "bafkreidirectphotocid00000000000000000000000000000000000000";
  const explicitCid = "bafkreiexplicitfigurecid0000000000000000000000000000000000";
  const resolvedCid = "bafkreiresolvedfromlookup000000000000000000000000000000000";

  const cleaned = cleanManuscript({
    title: "Illustrated Long-Form Recap",
    lead: "Visual evidence stays addressable across readers and crawlers.",
    sections: [
      {
        t: 0,
        slide: 0,
        title: "Opening Room",
        paragraphs: [
          { t: 0, text: "The room filled early." },
          {
            t: 5_000,
            kind: "figure",
            photo: shortPhoto,
            cid: explicitCid,
            mime: "image/jpeg",
            w: 1600,
            h: 1066,
            alt: "Packed room facing the whiteboard",
            text: "Morning roundtable.",
          },
          {
            t: 10_000,
            kind: "figure",
            photo: directPhotoCid,
            text: "",
          },
          {
            t: 15_000,
            kind: "figure",
            photo: shortPhoto,
            text: "Short photo without direct CID",
          },
        ],
      },
    ],
  });

  expect(cleaned).toBeDefined();
  if (!cleaned) return;

  const blocks = publicationBlocks(cleaned);
  expect(blocks.filter((b) => b.kind === "image")).toEqual([
    {
      kind: "image",
      caption: "Morning roundtable.",
      photo: shortPhoto,
      cid: explicitCid,
      mime: "image/jpeg",
      w: 1600,
      h: 1066,
      alt: "Packed room facing the whiteboard",
    },
    {
      kind: "image",
      caption: "",
      photo: directPhotoCid,
    },
    {
      kind: "image",
      caption: "Short photo without direct CID",
      photo: shortPhoto,
    },
  ]);

  const defaultMd = publicationBody(cleaned);
  expect(defaultMd).toContain(`![Packed room facing the whiteboard](/.well-known/rasl/${explicitCid})`);
  expect(defaultMd).toContain(`![](/.well-known/rasl/${directPhotoCid})`);
  expect(defaultMd).toContain(`![Short photo without direct CID](photo:${shortPhoto})`);

  const resolvedMd = publicationBody(cleaned, {
    baseUrl: "https://city.example",
    resolveImageSrc: (p) => (p.photo === shortPhoto && !p.cid ? `https://city.example/.well-known/rasl/${resolvedCid}` : undefined),
  });
  expect(resolvedMd).toContain(`![Packed room facing the whiteboard](https://city.example/.well-known/rasl/${explicitCid})`);
  expect(resolvedMd).toContain(`![](https://city.example/.well-known/rasl/${directPhotoCid})`);
  expect(resolvedMd).toContain(`![Short photo without direct CID](https://city.example/.well-known/rasl/${resolvedCid})`);
});

test("a publication subtitle is independent from its opening paragraph and survives editing", () => {
  const fields = { title: "Keeping Time", subtitle: "Two clocks disagree", lead: "A longer introduction." };
  const article = cleanManuscript({ ...fields, sections: [{ title: "Evidence", paragraphs: [{ text: "One finding." }] }] });
  expect(article).toMatchObject(fields);
  if (!article) throw new Error("Missing manuscript");
  expect(compileManuscript(manuscriptMarkdown(article))).toMatchObject(fields);
  expect(cleanManuscript({ ...article, subtitle: "  " })).not.toHaveProperty("subtitle");
});

test("the optional subtitle is bounded independently of the lead and section subheadings", () => {
  const draft = (subtitle: string) => `# Findings\n\n### ${subtitle}\n\nOpening.\n\n## Evidence\n\n### Limits\n\nEnd.`;
  const article = compileManuscript(draft(""));
  expect(article?.lead).toBe("Opening.");
  expect(article).not.toHaveProperty("subtitle");
  expect(article?.sections[0]?.paragraphs[0]).toMatchObject({ kind: "sub", text: "Limits" });
  expect(compileManuscript(draft("x".repeat(161)))).toBeUndefined();
  expect(compileManuscript(draft("x".repeat(160)))?.subtitle).toHaveLength(160);
  expect(cleanManuscript({ ...article, subtitle: "x".repeat(161) })).not.toHaveProperty("subtitle");
  expect(cleanManuscript({ ...article, subtitle: "Line\nbreak" })).not.toHaveProperty("subtitle");
});

test("a directly referenced figure keeps its CID when a Recap is edited", () => {
  const article = compileManuscript("# A talk\nOpening.\n## Results\n![Mean temperature](/.well-known/rasl/bafytestimage)");
  if (!article) throw new Error("Missing article");
  expect(compileManuscript(manuscriptMarkdown(article))?.sections[0]?.paragraphs[0]).toMatchObject({
    kind: "figure",
    cid: "bafytestimage",
    text: "Mean temperature",
  });
});
