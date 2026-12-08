import { expect, test } from "vitest";
import { articleToRichHtml, articleToXArticlePayload } from "../src/article.ts";
import { blocksToTiptapDoc, measureArticleReading, tiptapDocToBlocks } from "../src/client/article-doc.ts";
import type { ArticleBlock } from "../src/model.ts";

const NOW = 1_760_000_000_000;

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
