import { sha256, toHex, utf8 } from "@pol/zu";
import { expect, test } from "vitest";
import { type RecapSource, readRecapEdition, recapHeadline, recapSlidesHref, resolveRecordSlug } from "../src/index.ts";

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

test("Recap headlines drop a repeated speaker prefix only when the attribution matches", () => {
  const speaker = { name: "Alex (A.)", roleName: "Speaker" };
  const title = "Alex (A.) on Keeping Time";
  expect(recapHeadline(title, [speaker])).toBe("Keeping Time");
  expect(recapHeadline(title, [{ ...speaker, roleName: "Editor" }])).toBe(title);
  expect(recapHeadline(title, [{ name: "Alex", roleName: "Speaker" }])).toBe(title);
  expect(recapHeadline(title)).toBe(title);
  expect(recapHeadline("Alex (A.) on ", [speaker])).toBe("Alex (A.) on ");
  expect(recapHeadline("An essay by Alex (A.) on time", [speaker])).toBe("An essay by Alex (A.) on time");
});
