import { archiveMaterialsUnit, checkUnit, readDeckArticle, recapBlockId, utf8 } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { buildZuPostCityPayload } from "../src/client/zupost-bridge.ts";
import * as postApp from "../src/index.ts";
import type { MaterialItem, PostModel } from "../src/model.ts";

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
