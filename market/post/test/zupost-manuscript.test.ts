import { archiveMaterialsUnit, checkUnit, readDeckArticle, recapBlockId, utf8 } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { buildZuPostCityPayload, mapDraftForZuPost } from "../src/client/zupost-bridge.ts";
import * as postApp from "../src/index.ts";
import type { MaterialItem, PostDraft, PostModel } from "../src/model.ts";

const city = "did:zu:city";
const author = "did:zu:editor";
const visitor = "did:web:guest.example";
const now = 1_800_000_000_000;
const event = `${author}~lecture`;
const photo = (key: string) => recapBlockId(`${visitor}~${key}`);

function edition(lang: string) {
  const article = readDeckArticle(
    utf8(
      JSON.stringify({
        lang,
        title: `Title ${lang}`,
        lead: `Introduction ${lang}`,
        sections: [
          {
            slide: 2,
            t: 0,
            title: `Original heading ${lang}`,
            paragraphs: [
              { text: "Opening" },
              { kind: "figure", slide: 3, text: "Slide caption" },
              { kind: "figure", photo: photo("accepted"), text: "Photo caption" },
              { kind: "quote", text: "Quoted text", cite: "Speaker" },
              { kind: "figure", photo: photo("accepted"), text: "Another use" },
            ],
          },
          { slide: 4, t: 20, paragraphs: [{ kind: "figure", slide: 4, text: "Final figure" }] },
        ],
      }),
    ),
  );
  if (!article) throw new Error("Missing article");
  return article;
}

test("illustrated editions retain headings, captions, adjacent figures, repeated images and only approved event photos", () => {
  const dev = start(postApp, { me: author, city, residents: [author], now });
  dev.office("coordinator", [author]);
  dev.seed(author, {
    type: "ev/event",
    key: "lecture",
    to: city,
    at: now - 200,
    body: { title: "Lecture", start: now, end: now + 3_600_000, tz: "UTC", place: "Hall", about: "" },
  });
  dev.seed(author, { type: "ev/review", key: event, to: city, at: now - 190, body: { ok: true } });
  dev.seed(visitor, { type: "ev/join", key: event, to: city, at: now - 180, body: {} });
  dev.seed(visitor, {
    type: "arc/file",
    key: "accepted",
    to: city,
    at: now - 100,
    body: { kind: "image", title: "Photo", event, file: { cid: "picture", type: "image/jpeg", size: 300 } },
  });
  const item: MaterialItem = {
    id: "arc:lecture",
    ref: `${author}~deck`,
    source: "archive",
    kind: "file",
    workKind: "replay",
    sourceEvent: event,
    title: "Deck",
    excerpt: "",
    tags: [],
    at: now,
    deck: {
      key: "deck",
      pages: 5,
      files: [{ cid: "pdf", type: "application/pdf", size: 1200 }],
      articles: [
        { lang: "en", cid: "book-en", size: 512, at: now + 1 },
        { lang: "zh", cid: "book-zh", size: 1024 },
      ],
    },
  };
  const snapshot = dev.model<PostModel>("post").sources.studio.getSnapshot();
  const build = (deck: MaterialItem) => {
    const materials = checkUnit(archiveMaterialsUnit(city), dev.records()).resolve(dev.ctx.city.now());
    const payload = buildZuPostCityPayload(
      { ...snapshot, archiveMaterials: [deck, ...materials.archiveMaterials] },
      undefined,
      undefined,
      new Map([
        ["book-en", edition("en")],
        ["book-zh", edition("zh")],
      ]),
    );
    const mapped = payload.drafts.find((d) => d.id === item.ref);
    expect(mapped?.updatedAt).toBe(now + 1);
    return mapped?.deckManuscripts;
  };
  expect(build(item)?.en?.blocks[3]).toMatchObject({ kind: "image", assetCids: [] });
  dev.seed(author, { type: "arc/mark", key: `${visitor}~accepted`, to: city, at: now - 80, body: { to: "open" } });
  const result = build(item);
  expect(result?.en?.blocks).toMatchObject([
    { kind: "heading", text: "Original heading en" },
    { kind: "paragraph", text: "Opening" },
    { kind: "image", slide: 3, caption: "Slide caption" },
    { kind: "image", assetCids: ["picture"], caption: "Photo caption" },
    { kind: "quote", text: "Quoted text", cite: "Speaker" },
    { kind: "image", assetCids: ["picture"], caption: "Another use" },
    { kind: "image", slide: 4, caption: "Final figure" },
  ]);
  expect(result?.en?.assets.map((a) => a.cid)).toEqual(["picture"]);
  expect(result?.zh).toMatchObject({ title: "Title zh", lead: "Introduction zh" });
  expect(result?.zh?.blocks[0]?.text).toBe("Original heading zh");
  expect(build({ ...item, sourceEvent: "another" })?.en?.assets).toEqual([]);
  const withCover = build({ ...item, from: [`${visitor}~accepted`], posterCid: "picture" });
  expect(withCover?.en?.blocks[0]).toMatchObject({ kind: "image", cover: true, assetCids: ["picture"] });
  dev.dispose();
});

test("ZuPost bridge deduplicates paired Replay + Recap materials, preserves wire enums, and emits additive workKind, slide assetCids, marks, and normalized Editor creator", () => {
  const dev = start(postApp, { me: author, city, residents: [author], now });
  const snapshot = dev.model<PostModel>("post").sources.studio.getSnapshot();
  const replayItem: MaterialItem = {
    id: `arc:${author}~talk-deck`,
    ref: `${author}~talk-deck`,
    source: "archive",
    kind: "file",
    workKind: "replay",
    sourceEvent: event,
    title: "Talk Replay",
    excerpt: "Slides and audio",
    tags: [],
    at: now,
    deck: {
      key: "talk-deck",
      pages: 2,
      files: [
        { cid: "cid-slide-1", type: "image/jpeg", size: 400 },
        { cid: "cid-slide-2", type: "image/jpeg", size: 420 },
      ],
      articles: [{ lang: "en", cid: "cid-recap-en", size: 512 }],
      pairedRecapId: `arc:deck:${author}~talk-deck`,
    },
  };
  const recapItem: MaterialItem = {
    id: `arc:deck:${author}~talk-deck`,
    ref: `deck:${author}~talk-deck`,
    source: "archive",
    kind: "text",
    workKind: "recap",
    sourceEvent: event,
    title: "Talk Recap",
    excerpt: "Illustrated recap",
    tags: [],
    at: now + 10,
    creator: [
      { name: "Alice", roleName: "Speaker" },
      { name: "Bob", roleName: "Compiler" },
    ],
    article: {
      workKey: `${author}~talk-recap`,
      kind: "recap",
      deckRef: `${author}~talk-deck`,
      pages: 2,
      photos: [{ key: "helper", ref: `${author}~talk-img-1`, cid: "cid-embedded", type: "image/png", size: 35 }],
      articles: [{ lang: "en", cid: "cid-recap-en", size: 512, at: now + 10 }],
    },
  };
  const standaloneArticleItem: MaterialItem = {
    id: `arc:${author}~essay-1`,
    ref: `${author}~essay-1`,
    source: "archive",
    kind: "text",
    workKind: "article",
    title: "Standalone Essay",
    excerpt: "Original long-form article",
    tags: [],
    at: now + 20,
    creator: [{ name: "Clara", roleName: "Author" }],
    article: {
      workKey: `${author}~essay-1`,
      kind: "article",
      pages: 0,
      articles: [{ lang: "en", cid: "cid-essay-en", size: 600, at: now + 20 }],
    },
  };

  const recapContent = readDeckArticle(
    utf8(
      JSON.stringify({
        lang: "en",
        title: "Talk Recap",
        lead: "Illustrated recap lead",
        sections: [
          {
            slide: 1,
            t: 0,
            title: "Section One",
            paragraphs: [
              { text: "Key insight from the session.", marks: [[4, 11]] },
              { kind: "figure", slide: 2, text: "Slide two diagram" },
            ],
          },
        ],
      }),
    ),
  );
  if (!recapContent) throw new Error("Missing recapContent");
  const recapWithEmptyPhotoCaption: NonNullable<typeof recapContent> = {
    ...recapContent,
    manuscript: {
      title: "Talk Recap",
      lead: "Illustrated recap lead",
      sections: [
        {
          slide: 1,
          t: 0,
          title: "Section One",
          paragraphs: [
            { t: 0, text: "Key insight from the session.", marks: [[4, 11]] },
            { t: 0, kind: "figure", slide: 2, text: "Slide two diagram" },
            { t: 0, kind: "figure", photo: photo("room"), text: "" },
            { t: 0, kind: "figure", photo: "helper", cid: "cid-embedded", alt: "Screen", text: "Diagram" },
          ],
        },
      ],
    },
  };
  const approvedRoomPhoto: MaterialItem = {
    id: `arc:${visitor}~room`,
    ref: `${visitor}~room`,
    source: "archive",
    kind: "image",
    workKind: "photo",
    sourceEvent: event,
    manuscriptPhotoId: photo("room"),
    title: "IMG_9012",
    excerpt: "",
    cid: "cid-room-photo",
    mime: "image/jpeg",
    size: 512,
    tags: [],
    at: now + 5,
  };
  const pureReplayNoRecap: MaterialItem = {
    id: `arc:${author}~pure-replay`,
    ref: `${author}~pure-replay`,
    source: "archive",
    kind: "file",
    workKind: "replay",
    sourceEvent: event,
    title: "Pure Slides Replay",
    excerpt: "Slides only",
    tags: [],
    at: now + 2,
    deck: {
      key: "pure-replay",
      pages: 4,
      files: [{ cid: "cid-pure-pdf", type: "application/pdf", size: 900 }],
      articles: [],
    },
  };
  const essayContent = readDeckArticle(
    utf8(
      JSON.stringify({
        lang: "en",
        title: "Standalone Essay",
        lead: "Essay lead",
        sections: [{ slide: 0, t: 0, title: "Part I", paragraphs: [{ text: "Pure article prose.", marks: [[5, 12]] }] }],
      }),
    ),
  );
  if (!recapContent || !essayContent) throw new Error("Missing fixture article");

  const recapLangDraftId = "recap-0123456789abcdef0123456789abcdef-en";
  const localRecapDraft: PostDraft = {
    id: recapLangDraftId,
    workKind: "recap",
    lang: "en",
    format: "article",
    title: "Talk Recap",
    lead: "Illustrated recap lead",
    blocks: [
      {
        id: "b1",
        kind: "paragraph",
        text: "Key insight here.",
        html: "Key <strong>insight</strong> here.",
      },
      {
        id: "b2",
        kind: "image",
        slide: 2,
        caption: "Slide two diagram",
        media: { cid: "cid-slide-2", mime: "image/jpeg", origin: "archive" },
      },
    ],
    segments: [],
    targets: [],
    channel: "zuzalu",
    insDark: false,
    insTheme: "paper",
    insCover: true,
    insFrame: "matte",
    xNumbered: true,
    caption: "",
    tag: "",
    pinned: false,
    updatedAt: now + 30,
    creator: [{ name: "Bob", roleName: "Compiler" }],
  };
  const legacyStoryDraft: PostDraft = {
    ...localRecapDraft,
    id: "recap-0123456789abcdef0123456789abcdef-story",
  };

  const mappedLocal = mapDraftForZuPost(localRecapDraft);
  expect(mappedLocal.id).toMatch(/^recap-[0-9a-f]{32}-en$/);
  expect(mappedLocal.format).toBe("article");
  expect(mappedLocal.workKind).toBe("recap");
  expect(mappedLocal.creator).toEqual([{ name: "Bob", roleName: "Editor" }]);
  expect(mappedLocal.articleBlocks?.[0]).toMatchObject({ kind: "paragraph", marks: [[4, 11]] });
  expect(mappedLocal.articleBlocks?.[1]).toMatchObject({ kind: "image", slide: 2, assetCids: ["cid-slide-2"] });

  const mappedLegacy = mapDraftForZuPost(legacyStoryDraft);
  expect(mappedLegacy.edition).toBe("story");
  expect(mappedLegacy.format).toBe("article");
  expect(mappedLegacy.workKind).toBe("recap");

  const payload = buildZuPostCityPayload(
    {
      ...snapshot,
      drafts: [],
      archiveMaterials: [pureReplayNoRecap, replayItem, recapItem, approvedRoomPhoto, standaloneArticleItem],
    },
    undefined,
    "Editor",
    new Map([
      ["cid-recap-en", recapWithEmptyPhotoCaption],
      ["cid-essay-en", essayContent],
    ]),
  );

  expect(payload.materials.find((m) => m.id === pureReplayNoRecap.id)).toMatchObject({ kind: "deck", workKind: "replay" });
  expect(payload.materials.find((m) => m.id === replayItem.id)).toMatchObject({ kind: "deck", workKind: "replay" });
  expect(payload.materials.find((m) => m.id === recapItem.id)).toMatchObject({ kind: "text", workKind: "recap" });
  expect(payload.materials.find((m) => m.id === standaloneArticleItem.id)).toMatchObject({ kind: "text", workKind: "article" });

  expect(payload.drafts.some((d) => d.id === pureReplayNoRecap.ref)).toBe(false);
  expect(payload.drafts.some((d) => d.id === replayItem.ref)).toBe(false);
  expect(payload.drafts.some((d) => d.workKind === "replay")).toBe(false);

  const recapDrafts = payload.drafts.filter((d) => d.id === recapItem.ref);
  expect(recapDrafts).toHaveLength(1);
  expect(recapDrafts[0]).toMatchObject({
    id: `deck:${author}~talk-deck`,
    format: "article",
    workKind: "recap",
    fromRefs: expect.arrayContaining([recapItem.ref, replayItem.ref]),
    creator: [
      { name: "Alice", roleName: "Speaker" },
      { name: "Bob", roleName: "Editor" },
    ],
  });
  expect(recapDrafts[0]?.deckManuscripts?.en?.blocks).toEqual([
    { kind: "heading", level: 2, text: "Section One" },
    { kind: "paragraph", text: "Key insight from the session.", marks: [[4, 11]] },
    { kind: "image", slide: 2, caption: "Slide two diagram", assetCids: ["cid-slide-2"] },
    { kind: "image", assetCids: ["cid-room-photo"] },
    { kind: "image", assetCids: ["cid-embedded"], caption: "Diagram" },
  ]);
  expect(recapDrafts[0]?.deckManuscripts?.en?.blocks[3]).not.toHaveProperty("caption");

  const essayDraft = payload.drafts.find((d) => d.id === `${author}~essay-1`);
  expect(essayDraft).toMatchObject({
    format: "article",
    workKind: "article",
    creator: [{ name: "Clara", roleName: "Author" }],
  });
  expect(essayDraft?.deckManuscripts?.en?.blocks[1]).toMatchObject({
    kind: "paragraph",
    text: "Pure article prose.",
    marks: [[5, 12]],
  });

  const pdfReplayItem: MaterialItem = {
    id: `arc:${author}~pdf-deck`,
    ref: `${author}~pdf-deck`,
    source: "archive",
    kind: "file",
    workKind: "replay",
    sourceEvent: event,
    title: "PDF Slides Replay",
    excerpt: "",
    tags: [],
    at: now,
    deck: {
      key: "pdf-deck",
      pages: 4,
      files: [{ cid: "cid-talk-pdf", type: "application/pdf", size: 2400, name: "talk.pdf" }],
      articles: [{ lang: "en", cid: "cid-pdf-recap-en", size: 512 }],
      pairedRecapId: `arc:deck:${author}~pdf-deck`,
    },
  };
  const pdfRecapItem: MaterialItem = {
    id: `arc:deck:${author}~pdf-deck`,
    ref: `deck:${author}~pdf-deck`,
    source: "archive",
    kind: "text",
    workKind: "recap",
    sourceEvent: event,
    title: "PDF Talk Recap",
    excerpt: "",
    tags: [],
    at: now + 15,
    from: [`${author}~pdf-deck`, `${author}~rendered-slide-3`],
    article: {
      workKey: `deck:${author}~pdf-deck`,
      kind: "recap",
      deckRef: `${author}~pdf-deck`,
      pages: 4,
      slides: { cid: "cid-talk-pdf", type: "application/pdf", size: 2400, name: "talk.pdf" },
      articles: [{ lang: "en", cid: "cid-pdf-recap-en", size: 512, at: now + 15 }],
      from: [`${author}~pdf-deck`, `${author}~rendered-slide-3`],
    },
  };
  const renderedSlide3File: MaterialItem = {
    id: `arc:${author}~rendered-slide-3`,
    ref: `${author}~rendered-slide-3`,
    source: "archive",
    kind: "image",
    workKind: "photo",
    sourceEvent: event,
    title: "Slide 3",
    excerpt: "",
    cid: "cid-rendered-slide-3",
    mime: "image/png",
    size: 800,
    tags: [],
    at: now + 12,
  };
  const pdfRecapContent: NonNullable<typeof recapContent> = {
    lang: "en",
    title: "PDF Talk Recap",
    lead: "Lead",
    sections: [{ slide: 3, t: 0, title: "Slide Three", paragraphs: [{ t: 0, text: "Body." }] }],
    manuscript: {
      title: "PDF Talk Recap",
      lead: "Lead",
      sections: [
        {
          slide: 3,
          t: 0,
          title: "Slide Three",
          paragraphs: [
            { t: 0, text: "Body." },
            { t: 0, kind: "figure", slide: 3, text: "Diagram on slide 3" },
          ],
        },
      ],
    },
  };

  const pdfPayload = buildZuPostCityPayload(
    {
      ...snapshot,
      drafts: [],
      archiveMaterials: [pdfReplayItem, pdfRecapItem, renderedSlide3File],
    },
    undefined,
    "Editor",
    new Map([["cid-pdf-recap-en", pdfRecapContent]]),
  );
  expect(pdfPayload.drafts.some((d) => d.id === pdfReplayItem.ref)).toBe(false);
  const pdfRecapDraft = pdfPayload.drafts.find((d) => d.id === pdfRecapItem.ref);
  expect(pdfRecapDraft).toBeTruthy();
  expect(pdfRecapDraft?.docAsset).toMatchObject({ cid: "cid-talk-pdf", mime: "application/pdf" });
  expect(pdfRecapDraft?.articleBlocks).toContainEqual({
    kind: "image",
    slide: 3,
    caption: "Diagram on slide 3",
    assetCids: ["cid-rendered-slide-3"],
  });
  expect(pdfRecapDraft?.assetCids).toContain("cid-rendered-slide-3");

  dev.dispose();
});
