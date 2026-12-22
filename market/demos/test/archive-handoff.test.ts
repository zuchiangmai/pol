import { expect, test } from "vitest";
import { buildArchiveHandoffPrompt, parseArchiveHandoffParams } from "../src/archive-handoff.ts";
import { previewDeliverable } from "../src/model.ts";

test("parseArchiveHandoffParams validates Archive record refs and builds a direct get_record prompt", () => {
  expect(parseArchiveHandoffParams("")).toBeUndefined();
  expect(parseArchiveHandoffParams("?archive=not-a-did~k1")).toBeUndefined();
  expect(parseArchiveHandoffParams("?archive=did:zu:alice")).toBeUndefined();

  const parsed = parseArchiveHandoffParams("?archive=did%3Azu%3Aalice~arc-zt-1&title=Cloth+Bag+Workshop");
  expect(parsed).toEqual({
    id: "did:zu:alice~arc-zt-1",
    by: "did:zu:alice",
    key: "arc-zt-1",
    title: "Cloth Bag Workshop",
  });

  const prompt = buildArchiveHandoffPrompt(parsed!);
  expect(prompt).toContain("get_record");
  expect(prompt).toContain('by: "did:zu:alice"');
  expect(prompt).toContain('type: "arc/item"');
  expect(prompt).toContain('key: "arc-zt-1"');
  expect(prompt).toContain("do not publish");
});

test("previewDeliverable deduplicates identical lead and single body paragraph in short post articles", () => {
  const shortText = "周三有 18 人参加旧布做袋子活动，下次时间待定。";
  const singlePara = previewDeliverable({
    id: "d1",
    kind: "post_article",
    title: "旧布做袋子回顾",
    summary: shortText,
    body: JSON.stringify({
      title: "旧布做袋子回顾",
      lead: shortText,
      blocks: [{ kind: "paragraph", text: shortText }],
    }),
    blobs: [],
    createdAt: 1000,
  });
  expect(singlePara.kind).toBe("post_article");
  if (singlePara.kind === "post_article") {
    expect(singlePara.lead).toBe("");
    expect(singlePara.blocks).toHaveLength(1);
    expect(singlePara.blocks[0]?.text).toBe(shortText);
  }

  const multiPara = previewDeliverable({
    id: "d2",
    kind: "post_article",
    title: "旧布做袋子回顾",
    summary: shortText,
    body: JSON.stringify({
      title: "旧布做袋子回顾",
      lead: shortText,
      blocks: [
        { kind: "paragraph", text: shortText },
        { kind: "paragraph", text: "现场大家尝试了三种不同缝法。" },
      ],
    }),
    blobs: [],
    createdAt: 1000,
  });
  expect(multiPara.kind).toBe("post_article");
  if (multiPara.kind === "post_article") {
    expect(multiPara.lead).toBe(shortText);
    expect(multiPara.blocks).toHaveLength(1);
    expect(multiPara.blocks[0]?.text).toBe("现场大家尝试了三种不同缝法。");
  }
});
