// Unit tests for `@pol-market/post` X 280-weight / 140-Hanzi counting,
// sentence-boundary thread splitting, `1/N` + Garden-link formatting, and
// Instagram caption & hashtag limits.

import { expect, test } from "vitest";
import {
  analyzeInsCaption,
  buildXSegmentTexts,
  formatXPosts,
  measureBlueskyPost,
  measureFarcasterCast,
  measureXPost,
  splitIntoXThread,
} from "../src/x-text.ts";

test("measureXPost follows X weighted character rules (ASCII=1, CJK/Emoji=2, URL=23)", () => {
  expect(measureXPost("Hello world")).toEqual({
    weighted: 11,
    remaining: 269,
    cjkUsed: 6,
    over: false,
    urls: [],
  });

  // 140 Hanzi = 280 weighted = exact limit; 141 Hanzi = 282 = over
  const exact140 = "中".repeat(140);
  expect(measureXPost(exact140).weighted).toBe(280);
  expect(measureXPost(exact140).over).toBe(false);
  expect(measureXPost(`${exact140}文`).over).toBe(true);

  // Any URL regardless of raw character length counts as 23 weighted units
  const longUrl = "https://zuchiangmai.com/very/long/path/with?query=1234567890&another=abcdefghij";
  const withUrl = measureXPost(`阅读全文 ${longUrl}`);
  // "阅读全文" = 4 * 2 = 8, " " = 1, URL = 23 => 32
  expect(withUrl.weighted).toBe(32);
  expect(withUrl.urls).toEqual([longUrl]);
});

test("splitIntoXThread splits long Chinese and English prose on sentence boundaries within weight budget", () => {
  const longText = [
    "第一句：为什么创作者工具应该把草稿与私钥留在浏览器本机，而不是锁死在单一 SaaS 后台里。",
    "第二句：当你想同时发往 X 与 Instagram 时，X 需要精准的 140 汉字拆段与首条无外链，而 Instagram 需要 4:5 的高质感轮播卡片。",
    "第三句：有了本城主机的社交代理与本地优先存储，断网也能随时写稿，合上电脑也能准点排期发出。",
  ].join("");

  const parts = splitIntoXThread(longText, 180);
  expect(parts.length).toBeGreaterThanOrEqual(2);
  for (const part of parts) {
    expect(measureXPost(part).weighted).toBeLessThanOrEqual(180);
  }
});

test("formatXPosts adds (1/N) numbering on multi-post threads and appends trailing link to final post", () => {
  expect(
    formatXPosts({
      texts: ["第一段观点", "第二段展开"],
      numbered: true,
      trailingLink: "https://zuchiangmai.com/@kant",
    }),
  ).toEqual(["第一段观点 (1/2)", "第二段展开 (2/2)\n\nhttps://zuchiangmai.com/@kant"]);

  // Single post omits (1/1) even when numbered is enabled
  expect(
    formatXPosts({
      texts: ["单条推文"],
      numbered: true,
    }),
  ).toEqual(["单条推文"]);

  expect(
    buildXSegmentTexts(
      [
        { text: "第一段", media: [] },
        { text: "   ", media: [] },
        { text: "第二段", media: [] },
      ],
      true,
    ),
  ).toEqual(["第一段 (1/2)", "", "第二段 (2/2)"]);
});

test("analyzeInsCaption merges segments when caption is blank and enforces 2200-char / 30-hashtag limits", () => {
  const merged = analyzeInsCaption("", ["封面标题", "第二张正文 #Zuzalu #ChiangMai"]);
  expect(merged.effective).toBe("封面标题\n\n第二张正文 #Zuzalu #ChiangMai");
  expect(merged.hashtagCount).toBe(2);
  expect(merged.overChars).toBe(false);
  expect(merged.overHashtags).toBe(false);

  const manyTags = Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(" ");
  expect(analyzeInsCaption(manyTags, []).overHashtags).toBe(true);
});

test("measureBlueskyPost and measureFarcasterCast enforce protocol-accurate limits", () => {
  const bsky = measureBlueskyPost("探索去中心化社交 https://zuchiangmai.com/post");
  expect(bsky.over).toBe(false);
  expect(bsky.firstHost).toBe("zuchiangmai.com");
  expect(measureBlueskyPost("字".repeat(301)).over).toBe(true);

  // 110 Chinese chars = 330 UTF-8 bytes => folded (>320B) but not over 1024B
  const fcFold = measureFarcasterCast("城".repeat(110));
  expect(fcFold.bytes).toBe(330);
  expect(fcFold.folded).toBe(true);
  expect(fcFold.over).toBe(false);
  expect(measureFarcasterCast("城".repeat(350)).over).toBe(true);
});
