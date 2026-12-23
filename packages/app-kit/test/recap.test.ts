import { sha256, toHex, utf8 } from "@pol/zu";
import { expect, test } from "vitest";
import { cityArticle, type RecapSource, readRecapEdition, recapSlidesHref, resolveRecapCredits, resolveRecordSlug } from "../src/index.ts";

const ref = "did:zu:author~slides";
const pages = Array.from({ length: 32 }, (_, i) => ({ cid: `slide-${i + 1}`, slide: i + 1, size: 25, mime: "image/png", ref }));
const source: RecapSource = {
  id: "a1".repeat(16),
  from: [ref, "did:zu:author~photo"],
  event: "did:zu:city~event",
  pictures: [...pages, { cid: "photo", size: 20, mime: "image/jpeg", ref: "did:zu:author~photo" }],
};
const slides = pages.map(({ cid, slide }) => ({ kind: "image", cid, slide }));
const cue = { kind: "paragraph", text: "[0:07] Hello.", timeLabel: "0:07" };
const draft = { edition: "manuscript", verbatim: true, slideCount: pages.length };
const read = (blocks: object[], extra = {}) => readRecapEdition(JSON.stringify({ ...draft, blocks, ...extra }), source);

test("a source edition can retain a full deck beyond the article image limit", () => {
  expect(read([...slides, cue])).toMatchObject({ verbatim: true, slideCount: 32 });
  expect(read([...slides, cue], { edition: "story", verbatim: undefined })).toMatchObject({ edition: "story" });
  const tooMany = Array.from({ length: 81 }, (_, i) => ({
    kind: "image",
    cid: `slide-${(i % pages.length) + 1}`,
    slide: (i % pages.length) + 1,
  }));
  expect(read([...tooMany, cue], { edition: "story", verbatim: undefined })).toBeUndefined();
  expect(read([...slides.slice(0, 1), cue], { edition: "story" })).toBeUndefined();
  expect(read([cue])).toBeUndefined();
  expect(read([{ kind: "image", cid: "photo" }, cue])).toBeUndefined();
  expect(read([{ kind: "image", cid: "photo", slide: 1 }, cue])).toBeUndefined();
  expect(read([{ kind: "image", cid: "slide-1", slide: 2 }, cue])).toBeUndefined();
  expect(read([...slides, cue], { slideCount: 8 })).toBeUndefined();
});

test("a legacy edited talk remains readable without a verbatim label", () => {
  const prior = { edition: "manuscript", blocks: [{ kind: "paragraph", text: "An edited talk.", timeLabel: "0:07" }] };
  expect(readRecapEdition(JSON.stringify(prior), source)).toEqual(prior);
});

test("the original deck link resolves in Archive even after a title change", () => {
  const id = toHex(sha256(utf8(ref)));
  const href = recapSlidesHref(ref);
  expect(href).toMatch(/^\/archive\/b\//u);
  expect(
    resolveRecordSlug(
      href.slice("/archive/b/".length),
      [id],
      (id) => id,
      () => "Updated title",
    ),
  ).toBe(id);
});

test("story metadata keeps alt text separate from the visible caption and validates one-line subtitles", () => {
  const figure = { kind: "image", cid: "photo", alt: "A pair of clocks" };
  const edition = { edition: "story", verbatim: undefined, subtitle: "About time" };
  expect(read([figure, cue], edition)?.blocks[0]).toEqual(figure);
  expect(read([figure, cue], { ...edition, subtitle: "line one\nline two" })).toBeUndefined();
  expect(read([figure, cue], { ...edition, workKind: "article" })).toBeUndefined();
  expect(read([figure, cue], { ...edition, eventRef: "different-event" })).toBeUndefined();
  expect(read([{ ...figure, alt: "x".repeat(1001) }, cue], edition)).toBeUndefined();
});

test("resolveRecapCredits attaches all 2+ panel agenda/deck speaker DIDs, resolves claimed did:seat to did:zu, enriches unambiguous name-only speakers, and keeps city/org out of creator", () => {
  const alice = { did: "did:web:alice.example", name: "Alice" };
  const bob = { did: "did:web:bob.example", name: "Bob" };
  const seatDid = "did:seat:bafyreiaukcick4csgzcof2dkniykspgpkjct43bn2grkhwlxas7z5rguvq";
  const claimedDid = "did:web:claimed.example";
  const cityDid = "did:web:city.example";
  const cityScope = { did: cityDid, label: "Zuzalu", seatDids: { [seatDid]: claimedDid } };

  expect(resolveRecapCredits({}, undefined, [alice, bob], cityScope)).toEqual({
    creator: [
      { ...alice, roleName: "Speaker" },
      { ...bob, roleName: "Speaker" },
    ],
  });

  const translated = { agent: [{ name: "Archive", roleName: "Translation" }] };
  expect(
    resolveRecapCredits(translated, undefined, [alice, { did: seatDid, name: "Mei" }, { did: cityDid, name: "Zuzalu" }], cityScope),
  ).toEqual({
    creator: [
      { ...alice, roleName: "Speaker" },
      { did: claimedDid, name: "Mei", roleName: "Speaker" },
    ],
    ...translated,
  });

  const base = { creator: [{ name: "Alice", roleName: "Speaker" }], contributor: [{ name: "Desk", roleName: "Editor" }] };
  expect(resolveRecapCredits(base, undefined, [alice, bob], cityScope)).toEqual({
    creator: [
      { ...alice, roleName: "Speaker" },
      { ...bob, roleName: "Speaker" },
    ],
    contributor: base.contributor,
  });

  const namesakes = { creator: ["one", "two"].map((slug) => ({ name: "Alice", url: "https://example.org/" + slug, roleName: "Speaker" })) };
  expect(resolveRecapCredits(namesakes, undefined, [{ name: "Alice" }], cityScope)).toEqual(namesakes);

  const ambiguousAgenda = [alice, { ...bob, name: "Alice" }];
  const ambiguousResolved = resolveRecapCredits(base, undefined, ambiguousAgenda, cityScope);
  expect(ambiguousResolved.creator?.[0]).toEqual({ name: "Alice", roleName: "Speaker" });

  const explicitOverride = { creator: [{ ...alice, roleName: "Speaker" }] };
  expect(resolveRecapCredits(explicitOverride, undefined, [alice, bob], cityScope)).toEqual(explicitOverride);
});

test("a city draft requires an automatic, audio-backed review source and never passes as a personal rule", () => {
  const recap = { ...source, reviewOnly: true, recordingParts: [{ cid: "audio", offset: 0 }] };
  const base = { cityEditorial: true, manual: false, recap, article: { language: "zh-Hans", subtitleLanguages: [] } };
  expect(cityArticle(JSON.stringify(base))).toEqual({ language: "zh-Hans", event: source.event });
  expect(cityArticle(JSON.stringify({ ...base, article: { language: "zh-Hans" } }))).toEqual({
    language: "zh-Hans",
    event: source.event,
  });
  for (const change of [
    { manual: true },
    { cityEditorial: false },
    { draftRule: "other" },
    { recap: source },
    { recap: { ...recap, recordingParts: [] } },
    { article: {} },
  ]) {
    expect(cityArticle(JSON.stringify({ ...base, ...change }))).toBeUndefined();
  }
  expect(cityArticle("invalid")).toBeUndefined();
});

test("readRecapEdition still parses historical deliverables containing captions and captionTracks", () => {
  const figure = { kind: "image", cid: "photo" };
  const legacy = {
    edition: "story",
    lang: "zh-Hans",
    blocks: [figure, { kind: "paragraph", text: "发酵与盐度曲线。" }],
    captions: [{ t: 1000, d: 2000, text: "发酵与盐度曲线。" }],
    captionTracks: [{ lang: "en", lines: ["Fermentation and salinity curves."] }],
  };
  expect(readRecapEdition(JSON.stringify(legacy), source)).toMatchObject({
    edition: "story",
    lang: "zh-Hans",
    captions: legacy.captions,
    captionTracks: legacy.captionTracks,
  });
});
