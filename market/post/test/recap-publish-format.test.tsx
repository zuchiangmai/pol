// @vitest-environment happy-dom

import { cell, readDeckArticle, recapBlockId, utf8 } from "@pol/app-kit";
import { failure, start } from "@pol/app-kit/testing";
import { applyLanguages, domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { ValueMap } from "@pol/zu";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { articleToXArticlePayload, manuscriptToArticle } from "../src/article.ts";
import { blocksToTiptapDoc, inlineMarks, tiptapDocToBlocks } from "../src/client/article-doc.ts";
import { hydrateMaterialArticleBlocks, pickArticleEntry as pickDeckSlideArticleEntry } from "../src/client/deck-slides.ts";
import { PostPage } from "../src/client/page.tsx";
import type { SignInReturn } from "../src/client/sign-in.ts";
import { buildZuPostCityPayload, mapDraftForZuPost, pickArticleEntry as pickBridgeArticleEntry } from "../src/client/zupost-bridge.ts";
import * as postApp from "../src/index.ts";
import type { MaterialItem, PostDraft, PostModel, PostSnapshot } from "../src/model.ts";
import { drivePost } from "./cmd-driver.ts";

const NOW = Date.UTC(2026, 11, 18, 9, 0, 0);
const CITY = "did:zu:city";
const ADA = "did:zu:ada";

afterEach(() => {
  applyLanguages(["zh-Hans"]);
});

test.each([false, true])("inserting an English edition keeps a missing lead blank (edited %s)", async (edited) => {
  const item: MaterialItem = {
    id: "arc:clock",
    ref: "clock",
    source: "archive",
    kind: "text",
    workKind: "recap",
    title: "Clocks",
    excerpt: "中文摘要",
    tags: [],
    at: NOW,
    article: {
      workKey: "clock",
      kind: "recap",
      pages: 1,
      articles: [
        { lang: "zh-Hans", cid: "zh", size: 180 },
        { lang: "en", cid: "en", size: 180 },
      ],
    },
  };
  const inserted = await hydrateMaterialArticleBlocks({
    item,
    allMaterials: [item],
    preferredLang: "en",
    now: NOW,
    readMaterialFile: async (cid) =>
      utf8(
        JSON.stringify({
          lang: cid,
          title: "Two clocks",
          sections: [{ slide: 1, t: 0, ...(edited ? { title: "Why" } : {}), paragraphs: [{ t: 0, text: "They drift apart." }] }],
        }),
      ),
    saveMedia: async () => {
      throw new Error("No images in this article");
    },
  });
  expect(inserted).toMatchObject({ lang: "en", title: "Two clocks", lead: "" });
  expect(inserted.blocks).toContainEqual(expect.objectContaining({ text: "They drift apart." }));
});

test("Recap materials lock strictly to article format and X Article payload without thread conversion or long-tweet fallback", async () => {
  const xCalls: Array<{ readonly call: string; readonly posts: unknown; readonly article: unknown }> = [];
  let rejectXArticle = false;

  const device = start(postApp, {
    me: ADA,
    city: CITY,
    now: NOW,
    residents: [ADA],
    roles: ["coordinator"],
    services: {
      x: async (call: string, input: ValueMap): Promise<ValueMap> => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "oauth",
            queued: 0,
            account: { id: "x-ada", handle: "ada_zu", name: "Ada" },
          };
        }
        if (call === "upload") return {};
        if (call === "publish" || call === "schedule" || call === "savedraft") {
          xCalls.push({ call, posts: input.posts, article: input.article });
          if (rejectXArticle) {
            throw failure("bad", "X 403: Premium subscription required for X Articles (280 characters max)");
          }
          return { items: [{ id: "991", url: "https://x.com/ada_zu/status/991" }] };
        }
        return {};
      },
      bsky: async (call: string): Promise<ValueMap> => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "password",
            queued: 0,
            account: { id: "bsky-ada", handle: "ada.bsky.social", name: "Ada" },
          };
        }
        return {};
      },
    },
  });

  try {
    const coverBlob = await device.ctx.files.put(new Uint8Array([0xff, 0xd8, 0xff, 0x10]), "image/jpeg");
    const slideBlob = await device.ctx.files.put(new Uint8Array([0xff, 0xd8, 0xff, 0x20]), "image/jpeg");
    const recapBytes = utf8(
      JSON.stringify({
        lang: "en",
        title: "Local-First Governance Recap",
        lead: "How verifiable community records replace ephemeral chat noise.",
        sections: [
          {
            slide: 1,
            t: 15_000,
            title: "Verifiable Decisions",
            paragraphs: [
              { t: 18_000, kind: "note", text: "Recorded at the winter assembly." },
              { t: 25_000, text: "Every signed proposal stays auditable offline.", marks: [[6, 12]] },
              { t: 40_000, kind: "figure", slide: 1, text: "Proposal lifecycle diagram" },
            ],
          },
        ],
      }),
    );
    const recapCid = "bafkreirecaplocktest01";
    device.files.set(recapCid, { bytes: recapBytes, type: "application/json", state: "sent" });

    device.seed(ADA, {
      type: "arc/deck",
      key: "gov-deck",
      to: CITY,
      at: NOW - 40_000,
      body: {
        title: "Governance Slides",
        pages: 2,
        files: [{ cid: "bafkreigovpdf", type: "application/pdf", size: 2048 }],
        cover: { cid: coverBlob.cid, type: "image/jpeg", size: 4, w: 1200, h: 675 },
      },
    });
    device.seed(ADA, {
      type: "arc/article",
      key: "gov-deck-en",
      to: CITY,
      at: NOW - 30_000,
      body: {
        deck: `${ADA}~gov-deck`,
        lang: "en",
        file: recapCid,
        size: recapBytes.byteLength,
        cover: { cid: coverBlob.cid, type: "image/jpeg", size: 4, w: 1200, h: 675 },
      },
    });

    await device.settle();
    const model = drivePost(device.model<PostModel>("post"));
    await model.refreshConnections();
    await device.settle();

    const recapMat = model.sources.studio.getSnapshot().archiveMaterials?.find((m) => m.workKind === "recap");
    if (!recapMat) throw new Error("Missing recap material");

    const fromRefsId = await model.createDraftFromRefs([recapMat.ref]);
    const fromRefsDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === fromRefsId);
    expect(fromRefsDraft?.workKind).toBe("recap");
    expect(fromRefsDraft?.format).toBe("article");
    expect(fromRefsDraft?.segments).toEqual([]);
    expect(fromRefsDraft?.targets.map((t) => t.platform)).toEqual(["x"]);

    const fromDeckShortAttemptId = await model.createDraftFromDeck({
      itemId: recapMat.id,
      format: "short",
      slides: [{ page: 1, media: { cid: slideBlob.cid, mime: "image/jpeg", alt: "Slide 1" } }],
    });
    const forcedArticleDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === fromDeckShortAttemptId);
    if (!forcedArticleDraft) throw new Error("Missing recap draft from createDraftFromDeck");
    expect(forcedArticleDraft.workKind).toBe("recap");
    expect(forcedArticleDraft.format).toBe("article");
    expect(forcedArticleDraft.segments).toEqual([]);
    expect(forcedArticleDraft.targets.map((t) => t.platform)).toEqual(["x"]);

    await expect(model.saveDraft({ ...forcedArticleDraft, format: "short" })).rejects.toThrow(
      "Recaps can only be published as an article.",
    );
    const updateShortRes = await model.commands.update.run({ id: forcedArticleDraft.id, format: "short" });
    expect(updateShortRes.ok).toBe(false);

    await model.saveDraft({
      ...forcedArticleDraft,
      targets: [{ platform: "bsky", owner: "me", account: "bsky-ada" }],
    });
    const bskyPub = await model.commands.publish.run({ id: forcedArticleDraft.id });
    expect(bskyPub).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "targets", messageKey: "Choose a platform that supports articles." },
    });
    const bskySched = await model.commands.schedule.run({ id: forcedArticleDraft.id, runAt: NOW + 120_000 });
    expect(bskySched).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "targets", messageKey: "Choose a platform that supports articles." },
    });

    await model.saveDraft({
      ...forcedArticleDraft,
      blocks: [
        {
          id: "hero-cover",
          kind: "image",
          cover: true,
          caption: "Hero cover",
          media: { cid: coverBlob.cid, mime: "image/jpeg", origin: "archive" },
        },
        ...(forcedArticleDraft.blocks ?? []),
      ],
      targets: [{ platform: "x", owner: "me", account: "x-ada" }],
    });

    rejectXArticle = true;
    const rejectedOutcome = await model.publishDraft({ draftId: forcedArticleDraft.id });
    expect(rejectedOutcome.sentCount).toBe(0);
    expect(rejectedOutcome.errors).toHaveLength(1);
    expect(xCalls).toHaveLength(1);
    expect(xCalls[0]?.article).toMatchObject({
      title: "Local-First Governance Recap",
      cover: { cid: coverBlob.cid, mime: "image/jpeg", alt: "Hero cover" },
    });

    rejectXArticle = false;
    const schedOutcome = await model.scheduleDraft({ draftId: forcedArticleDraft.id, runAt: NOW + 180_000 });
    expect(schedOutcome.sentCount).toBe(1);
    expect(schedOutcome.errors).toEqual([]);
    expect(xCalls).toHaveLength(2);
    expect(xCalls[1]?.call).toBe("schedule");
    expect(xCalls[1]?.article).toMatchObject({
      title: "Local-First Governance Recap",
      cover: { cid: coverBlob.cid, mime: "image/jpeg", alt: "Hero cover" },
    });
  } finally {
    device.dispose();
  }
});

test("articleToXArticlePayload peels cover blocks, manuscriptToArticle strips timeLabel noise, and note italics survive Tiptap round-trip", () => {
  const roomRef = `${ADA}~room-photo`;
  const roomKey = recapBlockId(roomRef);
  const built = manuscriptToArticle({
    title: "Fallback Title",
    manuscript: {
      title: "Field Recap Title",
      lead: "Editorial lead paragraph.",
      sections: [
        {
          slide: 1,
          t: 12_000,
          title: "Opening Chapter",
          paragraphs: [
            { t: 14_000, kind: "note", text: "Session context for readers." },
            { t: 16_000, kind: "note", text: "Note with key term.", marks: [[10, 13]] },
            { t: 22_000, text: "Running prose paragraph.", marks: [[8, 13]] },
            { t: 28_000, kind: "point", text: "First bullet point" },
            { t: 30_000, kind: "figure", photo: roomKey, text: "" },
            { t: 45_000, kind: "figure", slide: 1, text: "Architecture slide" },
            { t: 52_000, kind: "quote", text: " build for decades.", cite: "Lin" },
          ],
        },
      ],
    },
    explicitCoverMedia: { cid: "cid-hero-cover", mime: "image/jpeg", alt: "Stage hero", origin: "archive", fromRef: `${ADA}~hero` },
    slidesByPage: new Map([[1, { cid: "cid-slide-1", mime: "image/png", origin: "archive", fromRef: `${ADA}~deck` }]]),
    photosByKey: new Map([[roomKey, { cid: "cid-room-1", mime: "image/jpeg", origin: "archive", fromRef: roomRef }]]),
    now: NOW,
  });

  const coverBlk = built.blocks[0];
  expect(coverBlk).toMatchObject({ kind: "image", cover: true, media: { cid: "cid-hero-cover" } });

  const plainNote = built.blocks[2];
  const boldInNote = built.blocks[3];
  const prosePara = built.blocks[4];
  const bulletPara = built.blocks[5];
  const roomPhotoBlk = built.blocks[6];
  const slideBlk = built.blocks[7];
  const quoteBlk = built.blocks[8];

  expect(plainNote).toMatchObject({
    kind: "paragraph",
    text: "Session context for readers.",
    html: "<em>Session context for readers.</em>",
  });
  expect(plainNote?.timeLabel).toBeUndefined();
  expect(boldInNote).toMatchObject({
    kind: "paragraph",
    text: "Note with key term.",
    html: "<em>Note with <strong>key</strong> term.</em>",
  });
  expect(boldInNote?.timeLabel).toBeUndefined();
  expect(prosePara?.timeLabel).toBeUndefined();
  expect(bulletPara?.timeLabel).toBeUndefined();
  expect(roomPhotoBlk?.timeLabel).toBeUndefined();
  expect(roomPhotoBlk?.caption).toBeUndefined();
  expect(slideBlk?.timeLabel).toBe("00:45");
  expect(quoteBlk?.timeLabel).toBeUndefined();

  const tiptapDoc = blocksToTiptapDoc(built.blocks);
  const roundTripped = tiptapDocToBlocks(tiptapDoc, NOW + 500, built.blocks);
  expect(roundTripped[2]).toMatchObject({
    kind: "paragraph",
    text: "Session context for readers.",
    html: "<em>Session context for readers.</em>",
  });
  expect(roundTripped[3]).toMatchObject({
    kind: "paragraph",
    text: "Note with key term.",
    html: "<em>Note with <strong>key</strong> term.</em>",
  });
  expect(inlineMarks(roundTripped[2]!)).toEqual([[0, "Session context for readers.".length, "italic"]]);
  expect(inlineMarks(roundTripped[3]!)).toEqual([
    [0, "Note with key term.".length, "italic"],
    [10, 13],
  ]);

  const xPayload = articleToXArticlePayload(
    {
      title: built.title,
      lead: built.lead,
      blocks: roundTripped,
      segments: [],
    },
    { draftOnly: true },
  );
  expect(xPayload.article.cover).toEqual({
    cid: "cid-hero-cover",
    mime: "image/jpeg",
    alt: "Stage hero",
  });
  expect(xPayload.article.blocks.some((b) => b.kind === "image" && b.media?.cid === "cid-hero-cover")).toBe(false);
  expect(xPayload.media.map((m) => m.cid)).toEqual(["cid-hero-cover", "cid-room-1", "cid-slide-1"]);

  const presetPayload = articleToXArticlePayload(
    {
      title: built.title,
      lead: built.lead,
      cover: { cid: "cid-preset-cover", mime: "image/png", alt: "Preset" },
      blocks: roundTripped,
      segments: [],
    },
    { draftOnly: true },
  );
  expect(presetPayload.article.cover).toEqual({ cid: "cid-preset-cover", mime: "image/png", alt: "Preset" });
  expect(presetPayload.article.blocks.some((b) => b.kind === "image" && b.media?.cid === "cid-hero-cover")).toBe(false);
});

test("ZuPost bridge preserves cover when photos Map misses or deckRef is set, strips timeLabel, emits italic note marks, keeps full leads, and follows UI lang in pickArticleEntry", () => {
  const eventRef = `${ADA}~summit`;
  const roomRef = `${ADA}~room-1`;
  const longEnglishLead = `${"Bilingual long-form English lead preserving full editorial context across sentences without mid-sentence truncation. ".repeat(4)}Closing sentence intact.`;
  expect(longEnglishLead.length).toBeGreaterThan(260);
  expect(longEnglishLead.length).toBeLessThan(600);
  const over600Lead = "L".repeat(680);

  const enContent = readDeckArticle(
    utf8(
      JSON.stringify({
        lang: "en",
        title: "English Summit Recap",
        lead: longEnglishLead,
        sections: [
          {
            slide: 1,
            t: 10_000,
            title: "Section EN",
            paragraphs: [
              { t: 12_000, kind: "note", text: "Recorded live in the main tent." },
              { t: 20_000, text: "Core architectural takeaway.", marks: [[5, 18]] },
              { t: 35_000, kind: "quote", text: "Keep keys on device.", cite: "Ada" },
            ],
          },
        ],
      }),
    ),
  );
  const zhContent = readDeckArticle(
    utf8(
      JSON.stringify({
        lang: "zh-Hans",
        title: "中文峰会整理稿",
        lead: over600Lead,
        sections: [
          {
            slide: 1,
            t: 10_000,
            title: "第一章",
            paragraphs: [{ t: 12_000, kind: "note", text: "主会场现场记录。" }],
          },
        ],
      }),
    ),
  );
  if (!enContent || !zhContent) throw new Error("Failed to parse fixture deck articles");

  const enWithTimedManuscript: NonNullable<typeof enContent> = {
    ...enContent,
    manuscript: {
      title: "English Summit Recap",
      lead: longEnglishLead,
      sections: [
        {
          slide: 1,
          t: 10_000,
          title: "Section EN",
          paragraphs: [
            { t: 12_000, kind: "note", text: "Recorded live in the main tent." },
            { t: 20_000, text: "Core architectural takeaway.", marks: [[5, 18]] },
            { t: 35_000, kind: "quote", text: "Keep keys on device.", cite: "Ada" },
          ],
        },
      ],
    },
  };
  const zhWithTimedManuscript: NonNullable<typeof zhContent> = {
    ...zhContent,
    manuscript: {
      title: "中文峰会整理稿",
      subtitle: "关于实验的一点新发现",
      lead: over600Lead,
      sections: [
        {
          slide: 1,
          t: 10_000,
          title: "第一章",
          paragraphs: [{ t: 12_000, kind: "note", text: "主会场现场记录。" }],
        },
      ],
    },
  };

  const unrelatedEventPhoto: MaterialItem = {
    id: `arc:${roomRef}`,
    ref: roomRef,
    source: "archive",
    kind: "image",
    workKind: "photo",
    sourceEvent: eventRef,
    manuscriptPhotoId: recapBlockId(roomRef),
    title: "Room Photo",
    excerpt: "",
    cid: "cid-other-room-photo",
    mime: "image/jpeg",
    size: 420,
    tags: [],
    at: NOW - 10_000,
  };

  const byline = {
    creator: [{ name: "Speaker" }],
    contributor: [{ did: ADA, roleName: "Editor" }],
    agent: [{ name: "Recap Agent", model: "example/writer-3", roleName: "Drafting", operator: { did: CITY }, with: [ADA] }],
  };
  const recapWithDeckAndCover: MaterialItem = {
    id: `arc:deck:${ADA}~summit-deck`,
    ref: `deck:${ADA}~summit-deck`,
    source: "archive",
    kind: "text",
    workKind: "recap",
    sourceEvent: eventRef,
    title: "Summit Recap",
    excerpt: "Short fallback",
    tags: [],
    at: NOW,
    from: [`${ADA}~summit-deck`],
    article: {
      workKey: `deck:${ADA}~summit-deck`,
      kind: "recap",
      deckRef: `${ADA}~summit-deck`,
      pages: 3,
      cover: { cid: "cid-explicit-recap-cover", type: "image/png", size: 980 },
      from: [`${ADA}~summit-deck`],
      articles: [
        { lang: "zh-Hans", cid: "cid-art-zh", size: 500, at: NOW },
        { lang: "en", cid: "cid-art-en", size: 600, at: NOW, ...byline },
      ],
    },
  };

  const baseSnap: PostSnapshot = {
    now: NOW,
    zoneMinutes: 0,
    cityDid: CITY,
    me: ADA,
    aiAvailable: true,
    platforms: [],
    slotTimes: [],
    drafts: [],
    posted: [],
    replies: [],
    loadingReplies: false,
    archiveMaterials: [unrelatedEventPhoto, recapWithDeckAndCover],
  };

  applyLanguages(["en"]);
  expect(pickBridgeArticleEntry(recapWithDeckAndCover.article!.articles)?.lang).toBe("en");
  expect(pickDeckSlideArticleEntry(recapWithDeckAndCover)?.lang).toBe("en");

  const enPayload = buildZuPostCityPayload(
    baseSnap,
    undefined,
    "Ada",
    new Map([
      ["cid-art-zh", zhWithTimedManuscript],
      ["cid-art-en", enWithTimedManuscript],
    ]),
  );
  const enDraft = enPayload.drafts.find((d) => d.id === recapWithDeckAndCover.ref);
  if (!enDraft) throw new Error("Missing bridged archive recap draft");
  expect(enDraft.title).toBe("English Summit Recap");
  expect(enDraft.lead).toBe(longEnglishLead);
  expect(enDraft).toMatchObject({ lang: "en", ...byline });
  expect(enDraft.deckManuscripts?.en).toMatchObject(byline);
  expect(enDraft.deckManuscripts?.["zh-Hans"]).not.toHaveProperty("agent");
  expect(enDraft.assets?.find((a) => a.cid === "cid-explicit-recap-cover")?.alt).toBe(recapWithDeckAndCover.title);
  expect(enDraft.assetCids).toContain("cid-explicit-recap-cover");
  expect(enDraft.articleBlocks?.[0]).toEqual({
    kind: "image",
    cover: true,
    assetCids: ["cid-explicit-recap-cover"],
  });
  expect(enDraft.articleBlocks?.[2]).toEqual({
    kind: "paragraph",
    text: "Recorded live in the main tent.",
    marks: [[0, "Recorded live in the main tent.".length, "italic"]],
  });
  for (const blk of enDraft.articleBlocks ?? []) {
    expect(blk).not.toHaveProperty("timeLabel");
  }
  for (const ms of Object.values(enDraft.deckManuscripts ?? {})) {
    expect(ms.blocks[0]).toEqual({
      kind: "image",
      cover: true,
      assetCids: ["cid-explicit-recap-cover"],
    });
    for (const blk of ms.blocks) {
      expect(blk).not.toHaveProperty("timeLabel");
    }
  }

  applyLanguages(["zh-Hans"]);
  expect(pickBridgeArticleEntry(recapWithDeckAndCover.article!.articles)?.lang).toBe("zh-Hans");
  expect(pickDeckSlideArticleEntry(recapWithDeckAndCover)?.lang).toBe("zh-Hans");

  const zhPayload = buildZuPostCityPayload(
    baseSnap,
    undefined,
    "Ada",
    new Map([
      ["cid-art-zh", zhWithTimedManuscript],
      ["cid-art-en", enWithTimedManuscript],
    ]),
  );
  const zhDraft = zhPayload.drafts.find((d) => d.id === recapWithDeckAndCover.ref);
  expect(zhDraft?.title).toBe("中文峰会整理稿");
  expect(zhDraft?.lang).toBe("zh-Hans");
  expect(zhDraft).not.toHaveProperty("agent");
  expect(zhDraft?.lead).toBe(over600Lead);
  expect(zhDraft?.subtitle).toBe("关于实验的一点新发现");
  expect(zhDraft?.deckManuscripts?.["zh-Hans"]).toMatchObject({ subtitle: zhDraft?.subtitle, lead: over600Lead });

  const localDraftWithNoteAndTime: PostDraft = {
    id: "draft-single-recap",
    workKind: "recap",
    format: "article",
    title: "Local Recap",
    lead: "Lead",
    blocks: [
      {
        id: "b-note",
        kind: "paragraph",
        text: "Italic editorial note.",
        html: "<em>Italic editorial note.</em>",
        timeLabel: "00:12",
      },
      {
        id: "b-quote",
        kind: "quote",
        text: "No clock noise.",
        cite: "Speaker",
        timeLabel: "01:45",
      },
    ],
    segments: [],
    targets: [],
    channel: "zuzalu",
    insDark: false,
    insTheme: "paper",
    insCover: true,
    insFrame: "matte",
    xNumbered: false,
    caption: "",
    tag: "",
    pinned: false,
    updatedAt: NOW,
  };
  const mappedLocal = mapDraftForZuPost(localDraftWithNoteAndTime);
  expect(mappedLocal.workKind).toBe("recap");
  expect(mappedLocal.format).toBe("article");
  expect(mappedLocal.articleBlocks).toEqual([
    {
      kind: "paragraph",
      text: "Italic editorial note.",
      marks: [[0, "Italic editorial note.".length, "italic"]],
    },
    {
      kind: "quote",
      text: "No clock noise.",
      cite: "Speaker",
    },
  ]);
});

test("PostView locks single-language Recap drafts to X Articles + Substack proof tabs, auto-falls back from x to x-article, and hides To Thread switchers", async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  globalThis.localStorage?.setItem("pol.langs", JSON.stringify(["en"]));
  applyLanguages(["en"]);

  const box = document.createElement("div");
  document.body.appendChild(box);
  const root = createRoot(box);

  const singleLangRecapMaterial: MaterialItem = {
    id: "arc:deck:did:zu:ada~talk-1",
    ref: "deck:did:zu:ada~talk-1",
    source: "archive",
    kind: "text",
    workKind: "recap",
    title: "Single-Language Recap",
    excerpt: "Recap summary",
    tags: [],
    at: NOW - 2_000,
    article: {
      workKey: "deck:did:zu:ada~talk-1",
      kind: "recap",
      deckRef: "did:zu:ada~talk-1",
      pages: 4,
      articles: [{ lang: "en", cid: "bafy-single-recap", size: 256 }],
    },
  };

  const singleLangRecapDraft: PostDraft = {
    id: "draft-imported-recap-1",
    format: "article",
    from: [singleLangRecapMaterial.ref],
    title: "Single-Language Recap",
    lead: "No recap- prefix and no draft.lang set",
    blocks: [{ id: "bp-1", kind: "paragraph", text: "Full recap article body." }],
    segments: [],
    targets: [{ platform: "x", owner: "me", account: "x-ada" }],
    channel: "zuzalu",
    insDark: false,
    insTheme: "paper",
    insCover: true,
    insFrame: "matte",
    xNumbered: false,
    caption: "",
    tag: "",
    pinned: false,
    updatedAt: NOW,
  };

  const studioCell = cell<PostSnapshot>({
    now: NOW,
    zoneMinutes: 0,
    cityDid: CITY,
    me: ADA,
    aiAvailable: true,
    platforms: [
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        handle: "ada_zu",
        queued: 0,
        accounts: [{ platform: "x", id: "x-ada", handle: "ada_zu", name: "Ada", owner: "me", broken: false }],
      },
      {
        platform: "bsky",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "password",
        handle: "ada.bsky.social",
        queued: 0,
        accounts: [{ platform: "bsky", id: "bsky-ada", handle: "ada.bsky.social", name: "Ada", owner: "me", broken: false }],
      },
    ],
    slotTimes: ["12:00"],
    drafts: [singleLangRecapDraft],
    posted: [],
    replies: [],
    loadingReplies: false,
    archiveMaterials: [singleLangRecapMaterial],
  });

  const signIn = cell<SignInReturn | null>(null);
  const t = domain("post");
  const tSocial = domain("pol-services");

  try {
    await act(async () => {
      root.render(
        <PostPage
          {...standardKit({
            useApps: hookOf([{ id: "p", name: "post", title: "Post", publisher: "pol", enabled: true }]),
            useCity: hookOf({
              did: CITY,
              name: "zuchiangmai.com",
              loaded: true,
              resident: true,
              roles: [],
            }),
            useFile: (cid) => (cid ? `blob:${cid}` : undefined),
          })}
          usePanelInfo={hookOf({
            activePanelId: "post",
            app: "post",
            rest: "",
            missing: null,
            path: "/post",
            search: "?draft=draft-imported-recap-1",
            hash: "",
            from: undefined,
            move: 0,
            moved: false,
            y: 0,
          })}
          sub=""
          useStudio={hookOf(studioCell)}
          useArticlePreviews={hookOf(new Map())}
          useNames={hookOf(cell({ of: (did: string) => did.slice(-3) }))}
          useSignIn={hookOf(signIn)}
          clearSignIn={() => signIn.set(null)}
          createDraft={async () => "draft-new"}
          saveDraft={async () => {}}
          duplicateDraft={async () => "draft-copy"}
          deleteDraft={async () => {}}
          togglePinDraft={async () => {}}
          setSlotTimes={async () => {}}
          attachFile={async () => ({ cid: "bafy1", mime: "image/jpeg", origin: "local" })}
          saveCroppedMedia={async () => ({ cid: "bafy-crop", mime: "image/jpeg", origin: "local" })}
          makeWaveCard={async () => ({ cid: "bafy-wave", mime: "image/jpeg", origin: "archive" })}
          publishNow={async () => ({ sentCount: 1, errors: [], results: [] })}
          scheduleAt={async () => ({ sentCount: 1, errors: [] })}
          unscheduleDraft={async () => {}}
          takeDownNote={async () => {}}
          refreshConnections={async () => {}}
          startPlatformAuth={async () => ({ kind: "oauth", url: "https://example.com/oauth" })}
          connectPlatform={async () => {}}
          disconnectPlatform={async () => {}}
          setAccountGrant={async () => {}}
          revokeAccountGrant={async () => {}}
          openExternal={() => {}}
          openNewTab={() => {}}
          tSocial={(s, v) => tSocial(s, v)}
          refreshReplies={async () => {}}
          sendReply={async () => {}}
          markRepliesSeen={async () => {}}
          polishSegment={async (txt) => txt}
          copyLink={async () => true}
          loadTapeQuotes={async () => []}
          updateMaterialPrefs={async () => {}}
          createEventDraft={async () => "draft-ev"}
          backTo={(_fallback) => "/"}
          createDraftFromRefs={async () => "draft-imported-recap-1"}
          splitTextToSegments={async (_, txt) => [txt]}
          loadDeckChapters={async () => [
            {
              index: 0,
              slide: 1,
              heading: "Single-Language Recap",
              paragraphs: ["Full recap article body."],
              timeMs: 0,
              timeLabel: "00:00",
            },
          ]}
          createDraftFromDeck={async () => "draft-imported-recap-1"}
          stageDraftMedia={async () => ({})}
          recordManualPublish={async () => "manual-1"}
          pushXArticleDraft={async () => ({ id: "77", url: "https://x.com/compose/articles/edit/77", handle: "ada_zu" })}
          t={(s) => s}
        />,
      );
    });

    expect(box.querySelector(".ps-substack-bar .ps-mode-group")).toBeNull();
    expect(box.querySelector(".ps-ed-distribute")).toBeNull();
    const publishBtn = box.querySelector<HTMLButtonElement>(".ps-writing-head .ps-primary-cta");
    expect(publishBtn).not.toBeNull();
    await act(async () => {
      publishBtn?.click();
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).not.toContain("Bluesky");
    expect(dialog?.textContent).toContain("@ada_zu");
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] [aria-label="Close"]')?.click();
    });

    expect(box.querySelector(".ps-substack-bar-left")).toBeNull();
    const materialsBtn = box.querySelector<HTMLButtonElement>('.ps-ed-corner-dock button[aria-label="Materials"]');
    await act(async () => {
      materialsBtn?.click();
    });
    const moreBtn = box.querySelector<HTMLButtonElement>(".ps-inline-tray-nav .ps-tray-more");
    await act(async () => {
      moreBtn?.click();
    });
    const recapsOpt = [...document.querySelectorAll<HTMLButtonElement>(".ps-insert-options button")].find((btn) =>
      btn.textContent?.includes("Recaps"),
    );
    await act(async () => {
      recapsOpt?.click();
    });
    const sourceCardHit = box.querySelector<HTMLButtonElement>(".ps-inline-work-title");
    expect(sourceCardHit).not.toBeNull();
    await act(async () => {
      sourceCardHit?.click();
    });
    const loupeFootButtons = [...box.querySelectorAll<HTMLButtonElement>(".ps-loupe-foot button")];
    expect(loupeFootButtons.some((btn) => btn.textContent?.includes("To Thread"))).toBe(false);
    expect(loupeFootButtons.some((btn) => btn.textContent?.includes("Import Recap"))).toBe(true);
  } finally {
    await act(async () => {
      root.unmount();
    });
    document.body.replaceChildren();
  }
});
