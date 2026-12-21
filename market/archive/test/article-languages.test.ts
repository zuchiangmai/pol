import { manuscriptTranslationFields } from "@pol/app-kit";
import { type FakeService, start } from "@pol/app-kit/testing";
import { expect, onTestFinished, test, vi } from "vitest";
import { articleBytes } from "../src/article.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";

const CITY = "did:zu:city";
const ME = "did:zu:reader";
const ref = `${ME}~deck`;
const id = idOf(ref);
const recapId = idOf(`deck:${ref}`);

test("subtitle and lead survive edition translation as separate fields", () => {
  const article = { title: "Title", subtitle: "Subtitle", lead: "Lead", sections: [] };
  const { lines, build } = manuscriptTranslationFields(article);
  expect(lines.map(({ text }) => text)).toEqual(["Title", "Subtitle", "Lead"]);
  expect(build(new Map(lines.map(({ t, text }) => [t, `${text} translated`])))).toEqual({
    title: "Title translated",
    subtitle: "Subtitle translated",
    lead: "Lead translated",
    sections: [],
  });
});

test("translation skips blank captions, translates image descriptions and quote citations, and keeps image references", () => {
  const photo = {
    kind: "figure",
    t: 500,
    text: "",
    alt: "Two clocks",
    photo: "room",
    cid: "bafyroom",
    mime: "image/jpeg",
    w: 900,
    h: 600,
  } as const;
  const slide = { kind: "figure", t: 700, text: " ", slide: 1 } as const;
  const quote = { kind: "quote", t: 900, text: "The time", marks: [[4, 8]], cite: "Opening remarks" } as const;
  const { lines, build } = manuscriptTranslationFields({ sections: [{ t: 0, slide: 1, paragraphs: [photo, slide, quote] }] });
  expect(lines).toEqual([
    { t: 0, text: "Two clocks", limit: 1000 },
    { t: 1, text: "The **time**", limit: 4000 },
    { t: 2, text: "Opening remarks", limit: 200 },
  ]);
  const translated = new Map([
    [0, "两只钟"],
    [1, "**时间**"],
    [2, "开场白"],
  ]);
  expect(build(translated).sections[0]?.paragraphs).toEqual([
    { ...photo, alt: "两只钟" },
    { ...slide, text: "" },
    { ...quote, text: "时间", marks: [[0, 2]], cite: "开场白" },
  ]);
  translated.set(2, " ");
  expect(() => build(translated)).toThrow();
  translated.set(2, "开场白");
  translated.delete(0);
  expect(() => build(translated)).toThrow();
});

function reader() {
  const requests: string[] = [];
  const translate: FakeService = async (_, input) => {
    const message = JSON.stringify(input);
    requests.push(message);
    const segs = [...message.matchAll(/\[(\d+)\] /g)].map((match) => ({ t: Number(match[1]), text: "Translation." }));
    return { text: JSON.stringify({ segs }), cut: false };
  };
  const device = start(archive, { me: ME, city: CITY, residents: [ME], services: { ai: translate } });
  device.seed(ME, { type: "arc/channel", key: "notes", to: CITY, body: { title: "Notes", about: "", status: "open" } });
  device.seed(ME, {
    type: "arc/deck",
    key: "deck",
    to: CITY,
    body: { title: "Talk", pages: 1, files: [{ cid: "slides", type: "application/pdf", size: 20 }] },
  });
  device.seed(ME, { type: "arc/connect", key: "filed", to: CITY, body: { chan: `${ME}~notes`, to: ref } });
  const files = new Map<string, Uint8Array>();
  const reads: string[] = [];
  const local = device.ctx.files.read;
  const remote = vi.spyOn(device.ctx.files, "read").mockImplementation(async (cid) => {
    if (!cid.startsWith("edition-")) return local(cid);
    reads.push(cid);
    return files.get(cid);
  });
  const publish = (lang: string, text: string, by = CITY, missing = false) => {
    const key = `${id.slice(0, 32)}-${lang || "orig"}`;
    const file = `edition-${lang || "orig"}`;
    const bytes = articleBytes(lang, {
      title: "Title",
      lead: "Lead",
      sections: [{ title: "Chapter", slide: 1, t: 0, paragraphs: [{ t: 0, text }] }],
    });
    if (!missing) files.set(file, bytes);
    device.seed(by, {
      type: "arc/article",
      key,
      to: CITY,
      body: {
        deck: ref,
        lang,
        file,
        size: bytes.length,
        creator: [{ name: lang ? "Editor" : "Speaker" }],
        contributor: [{ name: "Desk", roleName: "Editor" }],
      },
    });
  };
  const model = device.model<ArchiveModel>("archive");
  onTestFinished(() => {
    remote.mockRestore();
    device.dispose();
  });
  return { requests, reads, publish, commands: model.commands, device, model };
}

test("a cold English article request follows the legacy city key without reading other languages", async () => {
  const { publish, commands, reads, requests, model } = reader();
  publish("", "Old city English.");
  publish("zh-Hans", "中文。");
  expect(await commands.readRange.run({ ref, chapter: 1, lang: "en" })).toMatchObject({
    ok: true,
    data: { lang: "en", content: expect.stringContaining("Old city English.") },
  });
  expect(await commands.readRange.run({ ref, part: "article" })).toMatchObject({ ok: true, data: { lang: "en" } });
  const edition = model.sources.archive.getSnapshot().blocks.get(recapId)?.articleCredits?.get("");
  expect(edition).toMatchObject({ lang: "", language: "en", at: expect.any(Number) });
  expect(edition?.legacyPending).toBeUndefined();
  expect(reads).toEqual(["edition-orig"]);
  expect(requests).toEqual([]);
});

test("English generation recognizes an old city edition even when only the paired record headers have arrived", async () => {
  const { publish, commands, reads, requests, device } = reader();
  publish("", "Old city English.");
  publish("zh-Hans", "中文。");
  expect(await commands.translate.run({ takeId: id, part: "article", lang: "en" })).toMatchObject({
    ok: true,
    data: { lang: "en", done: 0, total: 0 },
  });
  expect(requests).toEqual([]);
  expect(reads).toEqual(["edition-orig"]);
  expect(device.records("arc/article")).toHaveLength(2);
});

test("the city pair is never read or billed as missing English while the legacy file is offline", async () => {
  const { publish, commands, requests } = reader();
  publish("", "Old city English.", CITY, true);
  publish("zh-Hans", "中文。");
  expect(await commands.translate.run({ takeId: id, part: "article", lang: "en" })).toMatchObject({ ok: false });
  expect(requests).toEqual([]);
  expect(await commands.readRange.run({ ref, part: "article", lang: "en" })).toMatchObject({ ok: false, error: { code: "unavailable" } });
});

test.each([
  [CITY, "Um, 我们 talk."],
  [ME, "An unlabelled edition."],
])("a mixed or unsigned edition is available by its own key only (%s)", async (by, text) => {
  const { publish, commands, requests } = reader();
  publish("", text, by);
  publish("zh-Hans", "中文。");
  expect(await commands.readRange.run({ ref, part: "article", lang: "en" })).toMatchObject({ ok: false, error: { code: "unavailable" } });
  expect(await commands.readRange.run({ ref, part: "article" })).toMatchObject({
    ok: true,
    data: { lang: "zh-Hans", content: expect.stringContaining("中文。") },
  });
  expect(await commands.readRange.run({ ref, part: "article", lang: "" })).toMatchObject({
    ok: true,
    data: { content: expect.stringContaining(text) },
  });
  expect(requests).toEqual([]);
});

test("the explicit English edition wins over a historical original when reading or translating a third language", async () => {
  const { publish, commands, reads, requests } = reader();
  publish("", "Old city English.");
  publish("zh-Hans", "中文。");
  publish("en", "Revised English.");
  expect(await commands.readRange.run({ ref, page: 1 })).toMatchObject({
    ok: true,
    data: { lang: "en", content: expect.stringContaining("Revised English.") },
  });
  expect(await commands.translate.run({ takeId: id, part: "article", lang: "fr" })).toMatchObject({ ok: true });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toContain("Revised English.");
  expect(reads).toEqual(["edition-en"]);
});

test("a selected source stays fixed when an earlier target becomes the preferred English edition", async () => {
  const { publish, commands, requests } = reader();
  publish("ja", "最初の原稿。");
  for (const lang of ["en", "fr"]) {
    expect(await commands.translate.run({ takeId: id, part: "article", lang, sourceLang: "ja" })).toMatchObject({ ok: true });
  }
  expect(requests).toHaveLength(2);
  for (const request of requests) expect(request).toContain("最初の原稿。");
});

test.each(["", "en"])("an explicit source %j can use the original city article", async (sourceLang) => {
  const { publish, commands, requests, reads } = reader();
  publish("", "Old city English.");
  publish("zh-Hans", "中文。");
  if (sourceLang === "") publish("en", "Revised English.");
  expect(await commands.translate.run({ takeId: id, part: "article", lang: "fr", sourceLang })).toMatchObject({ ok: true });
  expect(requests[0]).toContain("Old city English.");
  expect(reads).toEqual(["edition-orig"]);
});

test.each(["en", "ja"])("an unavailable selected source %s never falls back to a different edition", async (sourceLang) => {
  const { publish, commands, requests } = reader();
  publish("", "Um, 我们 talk.");
  publish("zh-Hans", "中文。");
  expect(await commands.translate.run({ takeId: id, part: "article", lang: "fr", sourceLang })).toMatchObject({
    ok: false,
    error: { code: "unavailable", field: "sourceLang" },
  });
  expect(requests).toEqual([]);
});

test("when all sources are loaded, translation uses the labelled manuscript and its credits", async () => {
  const { publish, commands, requests, model } = reader();
  publish("", "Um, 我们 talk.");
  publish("zh-Hans", "中文。");
  await model.loadTapes?.([id]);
  expect(await commands.translate.run({ takeId: id, part: "article", lang: "fr" })).toMatchObject({ ok: true });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toContain("中文。");
  expect(model.sources.archive.getSnapshot().blocks.get(recapId)?.articleCredits?.get("fr")).toMatchObject({
    creator: [{ name: "Editor" }],
    contributor: [{ name: "Desk", roleName: "Editor" }],
  });
});

test("a mixed old manuscript can still get one English edition from the existing Chinese text", async () => {
  const { publish, commands, requests } = reader();
  publish("", "Um, 我们 talk.");
  publish("zh-Hans", "中文。");
  const request = { takeId: id, part: "article", lang: "en" } as const;
  expect(await commands.translate.run(request)).toMatchObject({ ok: true });
  expect(await commands.translate.run(request)).toMatchObject({ ok: true, data: { done: 0, total: 0 } });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toContain("中文。");
});

test("an unlabelled manuscript without a paired city publication needs an explicit original selection", async () => {
  const { publish, commands, requests } = reader();
  publish("", "An old manuscript.");
  expect(await commands.readRange.run({ ref, part: "article" })).toMatchObject({ ok: false, error: { code: "unavailable" } });
  expect(await commands.readRange.run({ ref, part: "article", lang: "" })).toMatchObject({
    ok: true,
    data: { content: expect.stringContaining("An old manuscript.") },
  });
  expect(requests).toEqual([]);
});

test("legacy editions without a title keep the opening paragraph when read by language", async () => {
  const { device, commands } = reader();
  const bytes = articleBytes("en", {
    lead: "Old lead.",
    sections: [{ title: "Opening", slide: 1, t: 0, paragraphs: [{ t: 0, text: "Context." }] }],
  });
  const { cid, size, ref: blob } = await device.ctx.files.put(bytes, "application/json");
  device.seed(ME, { type: "arc/article", key: "legacy", to: CITY, body: { deck: ref, lang: "en", file: cid, size, blob } });
  expect(await commands.readRange.run({ ref, part: "article", lang: "en" })).toMatchObject({
    ok: true,
    data: { content: "Old lead.\n\n## Opening @0:00 #1\n\n[0:00] Context.\n" },
  });
});

test("saveArticle ignores empty subtitles, keeps chapter subheadings and rejects overlong subtitles", async () => {
  const { commands, device } = reader();
  const markdown = "# Title\n\n###   \n\nLead.\n\n## Opening @0:00 #1\n\n### Subheading\n\n[0:00] Context.\n";
  expect(await commands.saveArticle.run({ id, lang: "en", markdown: markdown.replace("###   ", "### " + "a".repeat(161)) })).toMatchObject({
    ok: false,
    error: { code: "invalid", field: "markdown" },
  });
  expect(device.records("arc/article")).toHaveLength(0);
  expect(await commands.saveArticle.run({ id, lang: "en", markdown })).toMatchObject({ ok: true });
  expect(await commands.readRange.run({ ref, part: "article", lang: "en" })).toMatchObject({
    ok: true,
    data: { content: markdown.replace("###   \n\n", "") },
  });
  expect(await commands.readRange.run({ ref, chapter: 1, lang: "en" })).toMatchObject({
    ok: true,
    data: { content: markdown.slice(markdown.indexOf("## Opening")) },
  });
});

test("standalone Article translations stay in the exact same work group key and preserve source figure metadata across zh-Hans, zh-Hant, and th", async () => {
  const device = start(archive, { me: ME, city: CITY, residents: [ME], offline: true, hangHost: true });
  onTestFinished(() => device.dispose());
  const model = device.model<ArchiveModel>("archive");
  const { commands } = model;
  const png = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 2, 0, 0, 0, 1, 0, 8, 2, 0, 0, 0,
  ]);
  const publishArticle = (
    commands as unknown as {
      publishArticle?: { run: (args: Record<string, unknown>) => Promise<{ ok: boolean; data?: Record<string, unknown> }> };
    }
  ).publishArticle;
  expect(publishArticle).toBeDefined();
  if (!publishArticle) return;

  const enManuscript = {
    title: "Shared Commons",
    lead: "English summary.",
    sections: [
      {
        t: 0,
        slide: 0,
        title: "Architecture",
        paragraphs: [
          { t: 0, text: "First English paragraph." },
          {
            t: 0,
            kind: "figure",
            photo: "fig-commons",
            text: "English caption",
            links: [{ start: 0, end: 7, href: "https://example.org" }],
            alt: "Diagram of commons",
          },
        ],
      },
    ],
  };

  const enOut = await publishArticle.run({
    work: "article-multilang",
    lang: "en",
    manuscript: JSON.stringify(enManuscript),
    figures: [{ photo: "fig-commons", bytes: png, type: "image/png", title: "Commons" }],
  });
  expect(enOut).toEqual(expect.objectContaining({ ok: true }));
  const workBlockId = idOf("work:article-multilang");

  for (const [lang, title, lead, heading, body] of [
    ["zh-Hans", "共享公地", "简体摘要。", "架构", "第一段简体正文。"],
    ["zh-Hant", "共享公地", "繁體摘要。", "架構", "第一段繁體正文。"],
  ] as const) {
    const out = await publishArticle.run({
      work: "article-multilang",
      lang,
      manuscript: JSON.stringify({
        title,
        lead,
        sections: [{ t: 0, slide: 0, title: heading, paragraphs: [{ t: 0, text: body }] }],
      }),
    });
    expect(out).toMatchObject({ ok: true, data: { id: workBlockId, work: "article-multilang", lang } });
  }

  await model.loadTapes?.([workBlockId]);
  await device.settle();
  const enPhotoKey =
    model.sources.archive
      .getSnapshot()
      .blocks.get(workBlockId)
      ?.articles?.get("en")
      ?.sections[0]?.paragraphs.find((p) => p.kind === "figure")?.photo ?? "1";
  const thMarkdown = `# พื้นที่ส่วนรวม\n\nสรุปภาษาไทย\n\n## สถาปัตยกรรม\n\nเนื้อหาภาษาไทย\n\n![คำอธิบายภาพภาษาไทย](photo:${enPhotoKey})\n`;
  const thSaved = await commands.saveArticle.run({ id: workBlockId, lang: "th", markdown: thMarkdown });
  expect(thSaved).toMatchObject({ ok: true, data: { id: workBlockId, lang: "th" } });

  const articleRecords = device.records("arc/article");
  expect(articleRecords.map((r) => r.header.key).sort()).toEqual([
    "article-multilang:en",
    "article-multilang:th",
    "article-multilang:zh-Hans",
    "article-multilang:zh-Hant",
  ]);
  for (const rec of articleRecords) {
    expect((rec.body as { readonly work?: string }).work).toBe("article-multilang");
  }
  const blocks = [...model.sources.archive.getSnapshot().blocks.values()].filter((b) => b.kind === "article");
  expect(blocks).toHaveLength(1);
  expect(blocks[0]?.id).toBe(workBlockId);

  await model.loadTapes?.([workBlockId]);
  await device.settle();
  const thManuscript = model.sources.archive.getSnapshot().blocks.get(workBlockId)?.articles?.get("th");
  const thFigure = thManuscript?.sections[0]?.paragraphs.find((p) => p.kind === "figure");
  expect(thFigure).toMatchObject({
    kind: "figure",
    text: "คำอธิบายภาพภาษาไทย",
    alt: "Diagram of commons",
    mime: "image/png",
    w: 512,
    h: 256,
  });
  expect(thFigure?.links).toBeUndefined();
});
