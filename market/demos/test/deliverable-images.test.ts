import { expect, test } from "vitest";
import { previewDeliverable } from "../src/model.ts";

test("previewDeliverable resolves image:<name> and normalized workspace mediaPath, omits unresolved ghost image blocks, and avoids dumping unreferenced blobs after authored blocks", () => {
  const preview = previewDeliverable({
    id: "d-rakazo-1",
    kind: "post_article",
    title: "个性化长寿干预的分层方案",
    summary: "回顾稿摘要",
    createdAt: 1_000,
    blobs: [
      { path: "image:hero", cid: "bafkreihero", mime: "image/jpeg", size: 1200, alt: "封面照片" },
      { path: "work/deck/slide-004.png", cid: "bafkreislide4", mime: "image/png", size: 2400 },
      { path: "work/unused.png", cid: "bafkreiunused", mime: "image/png", size: 800 },
    ],
    body: JSON.stringify({
      title: "个性化长寿干预的分层方案",
      lead: "多肽并非人人需要，任何干预都必须先修好基础地基。",
      blocks: [
        { kind: "image", src: "image:hero", cover: true, alt: "Kit Mah 现场封面" },
        { kind: "paragraph", text: "第一段正文。" },
        { kind: "image", mediaPath: "/workspace/work/deck/slide-004.png", slide: 4, caption: "第四页分层图" },
        { kind: "image", mediaPath: "work/missing.png", caption: "缺失图片不应渲染成空块" },
      ],
    }),
  });

  expect(preview.kind).toBe("post_article");
  if (preview.kind !== "post_article") return;

  expect(preview.blocks.map((b) => ({ kind: b.kind, cid: b.blob?.cid }))).toEqual([
    { kind: "image", cid: "bafkreihero" },
    { kind: "paragraph", cid: undefined },
    { kind: "image", cid: "bafkreislide4" },
  ]);
});

test("previewDeliverable still appends attached image blobs when a plain-text post_article has no structured blocks array", () => {
  const preview = previewDeliverable({
    id: "d-plain-1",
    kind: "post_article",
    title: "简短图文草稿",
    summary: "简短图文草稿",
    createdAt: 1_000,
    blobs: [{ path: "photo.jpg", cid: "bafkreiphoto", mime: "image/jpeg", size: 512, alt: "配图" }],
    body: JSON.stringify({
      title: "简短图文草稿",
      text: "一段纯文字配一张附加图片。",
    }),
  });

  expect(preview.kind).toBe("post_article");
  if (preview.kind !== "post_article") return;

  expect(preview.blocks.map((b) => ({ kind: b.kind, cid: b.blob?.cid }))).toEqual([
    { kind: "paragraph", cid: undefined },
    { kind: "image", cid: "bafkreiphoto" },
  ]);
});
