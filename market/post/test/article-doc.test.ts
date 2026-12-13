import { expect, test } from "vitest";
import { articleToLongPostText, articleToRichHtml, articleToXArticlePayload } from "../src/article.ts";
import { blocksToTiptapDoc, measureArticleReading, tiptapDocToBlocks } from "../src/client/article-doc.ts";
import type { ArticleBlock } from "../src/model.ts";

const NOW = 1_760_000_000_000;

test("a long manuscript keeps its cover outside the editable body and every paragraph across an edit and export", () => {
  const cover = { id: "cover", kind: "image", media: { cid: "cover", mime: "image/jpeg" }, cover: true, caption: "Cover credit" } as const;
  const opening = { id: "opening", kind: "image", media: { cid: "opening", mime: "image/jpeg" }, caption: "Opening scene" } as const;
  const blocks: ArticleBlock[] = [
    cover,
    opening,
    ...Array.from({ length: 357 }, (_, i) => ({
      id: `p${i}`,
      kind: "paragraph" as const,
      text: `Paragraph ${i}. ${"A long manuscript. ".repeat(5)}`,
      timeLabel: `${i}:00`,
    })),
    { id: "last", kind: "quote", text: "See https://example.org/source", cite: "Speaker", timeLabel: "359:00" },
  ];
  const doc = blocksToTiptapDoc(blocks);
  const figures = doc.content?.filter((n) => n.type === "articleFigure");
  expect(figures?.map((node) => node.attrs?.blockId)).toEqual(["opening"]);
  const first = doc.content?.find((node) => node.type === "paragraph");
  if (!first) throw new Error("Missing body");
  first.content = [{ type: "text", text: "Revised first paragraph." }];
  const edited = tiptapDocToBlocks(doc, NOW, blocks);
  expect(edited).toHaveLength(360);
  expect(edited[0]).toEqual(cover);
  expect(edited[1]).toMatchObject(opening);
  expect(edited[2]).toMatchObject({ text: "Revised first paragraph.", timeLabel: "0:00" });
  expect(edited.at(-1)).toEqual(blocks.at(-1));
  const article = { title: "Field notes", blocks: edited, segments: [] };
  const rich = articleToRichHtml(article, (media) => `https://example.org/${media.cid}`);
  expect(rich.html).not.toContain("cover");
  expect(rich.html).toContain("https://example.org/opening");
  expect(rich.markdown).not.toContain("Cover credit");
  expect(rich.plainText).toContain("https://example.org/source");
  expect(articleToLongPostText(article).text).toContain("https://example.org/source");
  expect(articleToRichHtml(article, undefined, { mode: "x-articles" }).html).not.toContain("Cover credit");
  const x = articleToXArticlePayload(article);
  expect(x.article.blocks[0]).toEqual({ kind: "image", media: { cid: "cover", mime: "image/jpeg", alt: "Cover credit" } });
  expect(x.article.blocks[1]).toMatchObject({ kind: "image", media: { cid: "opening" }, caption: "Opening scene" });
  expect(x.article.blocks.at(-1)?.text).toContain("https://example.org/source");

  doc.content?.unshift({ type: "paragraph", content: [{ type: "text", text: "New introduction" }] });
  const overLimit = tiptapDocToBlocks(doc, NOW, blocks);
  expect(overLimit).toHaveLength(361);
  expect(overLimit.at(-1)?.text).toContain("https://example.org/source");
  expect(new Set(overLimit.map((block) => block.id)).size).toBe(overLimit.length);
});

test("blocksToTiptapDoc and tiptapDocToBlocks round-trip headings, rich marks, lists, cited quotes, dividers, and wide paired figures", () => {
  const initial: ArticleBlock[] = [
    {
      id: "h-1",
      kind: "heading",
      level: 3,
      text: "Signing Before Syncing",
    },
    {
      id: "p-1",
      kind: "paragraph",
      text: "Every record is signed locally on this device.",
      html: 'Every record is <strong>signed</strong> <em>locally</em> on <a href="https://zuchiangmai.com">this device</a>.',
    },
    {
      id: "fig-1",
      kind: "image",
      width: "wide",
      caption: "Morning pavilion table",
      media: { cid: "bafy-photo-1", mime: "image/jpeg", origin: "archive", fromRef: "did:zu:bob~p1" },
      gallery: [{ cid: "bafy-photo-2", mime: "image/jpeg", origin: "archive", fromRef: "did:zu:bob~p2" }],
    },
    {
      id: "q-1",
      kind: "quote",
      text: "Offline resilience is the primary data model.",
      cite: "Maya · 14:22",
    },
    {
      id: "div-1",
      kind: "divider",
    },
    {
      id: "list-1",
      kind: "paragraph",
      text: "• Device key\n• Set diff sync",
      html: "<ul><li>Device key</li><li>Set diff sync</li></ul>",
    },
  ];

  const doc = blocksToTiptapDoc(initial);
  const roundTripped = tiptapDocToBlocks(doc, NOW, initial);

  expect(roundTripped).toHaveLength(6);
  expect(roundTripped[0]).toMatchObject({ kind: "heading", level: 3, text: "Signing Before Syncing" });
  expect(roundTripped[1]).toMatchObject({
    kind: "paragraph",
    text: "Every record is signed locally on this device.",
    html: 'Every record is <strong>signed</strong> <em>locally</em> on <a href="https://zuchiangmai.com">this device</a>.',
  });
  expect(roundTripped[2]).toMatchObject({
    id: "fig-1",
    kind: "image",
    width: "wide",
    caption: "Morning pavilion table",
  });
  expect(roundTripped[2]?.gallery).toHaveLength(1);
  expect(roundTripped[2]?.gallery?.[0]?.cid).toBe("bafy-photo-2");
  expect(roundTripped[3]).toMatchObject({
    kind: "quote",
    text: "Offline resilience is the primary data model.",
    cite: "Maya · 14:22",
  });
  expect(roundTripped[4]).toMatchObject({ kind: "divider" });
  expect(roundTripped[5]).toMatchObject({
    kind: "paragraph",
    html: "<ul><li>Device key</li><li>Set diff sync</li></ul>",
  });

  const rich = articleToRichHtml(
    {
      title: "Local-First Winter",
      lead: "Notes from ZuChiangMai",
      blocks: roundTripped,
      segments: [],
    },
    (m) => `https://zuchiangmai.com/media/${m.cid}.jpg`,
  );
  expect(rich.html).toContain("<h3>Signing Before Syncing</h3>");
  expect(rich.html).toContain("<strong>signed</strong>");
  expect(rich.html).toContain("<cite>Maya · 14:22</cite>");
  expect(rich.html).toContain("<hr />");
  expect(rich.html).toContain("<ul><li>Device key</li><li>Set diff sync</li></ul>");
  expect(rich.html).toContain("bafy-photo-1.jpg");
  expect(rich.html).toContain("bafy-photo-2.jpg");

  const xPayload = articleToXArticlePayload({
    title: "Local-First Winter",
    lead: "Notes from ZuChiangMai",
    blocks: roundTripped,
    segments: [],
  });
  expect(xPayload.media.map((m) => m.cid)).toEqual(["bafy-photo-1", "bafy-photo-2"]);
  expect(xPayload.article.blocks.some((b) => b.kind === "quote" && b.text?.includes("Maya · 14:22"))).toBe(true);

  const stats = measureArticleReading("Local-First Winter", "Notes from ZuChiangMai", roundTripped);
  expect(stats.units).toBeGreaterThan(15);
  expect(stats.minutes).toBeGreaterThanOrEqual(1);
});

test("recap anchors follow the original paragraph and quotation when the editor inserts a new paragraph", () => {
  const source: ArticleBlock[] = [
    { id: "intro", kind: "heading", text: "The opening", timeLabel: "0:01", slide: 1 },
    { id: "a", kind: "paragraph", text: "First paragraph", timeLabel: "1:03", slide: 3 },
    { id: "b", kind: "quote", text: "Last words", timeLabel: "79:53", cite: "Speaker" },
  ];
  const doc = blocksToTiptapDoc(source);
  doc.content?.unshift({ type: "paragraph", content: [{ type: "text", text: "Editor introduction" }] });
  const out = tiptapDocToBlocks(doc, NOW, source);
  expect(out[0]?.timeLabel).toBeUndefined();
  expect(out[1]).toMatchObject({ timeLabel: "0:01", slide: 1 });
  expect(out[2]).toMatchObject({ timeLabel: "1:03", slide: 3 });
  expect(out[3]).toMatchObject({ timeLabel: "79:53", cite: "Speaker" });
});
