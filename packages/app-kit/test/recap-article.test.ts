import { expect, test } from "vitest";
import { type RecapSource, readRecapEdition, recapBoldHtml } from "../src/kinds/recap.ts";

const source: RecapSource = {
  id: "ab".repeat(16),
  event: "did:zu:city~session",
  from: ["did:zu:city~album"],
  pictures: ["banner", "opening"].map((cid) => ({ cid, mime: "image/jpeg", size: 430, ref: "did:zu:city~album" })),
};
const cover = { kind: "image", cid: "banner", cover: true };
const first = { kind: "image", cid: "opening" };
const paragraph = { kind: "paragraph", timeLabel: "1:05", text: "A question from the audience." };
function read(blocks: readonly object[], edition = "manuscript") {
  return readRecapEdition(JSON.stringify({ edition, blocks }), source);
}

test("a complete talk keeps its cover, opening image and closing discussion in one article", () => {
  const speech = Array.from({ length: 132 }, (_, i) => ({ ...paragraph, text: "Part " + (i + 1) }));
  const contents = [cover, first, ...speech, paragraph];
  expect(read(contents)?.blocks).toEqual(contents);
  expect(read([cover, first, ...speech, paragraph], "story")?.blocks).toEqual(contents);
  expect(read([first, paragraph], "story")?.blocks).toEqual([first, paragraph]);
  expect(read([paragraph])?.blocks).toEqual([paragraph]);
  expect(read(Array.from({ length: 361 }, () => paragraph))).toBeUndefined();
});

test("a cover cannot impersonate an inline illustration or refer to a missing asset", () => {
  expect(read([cover, paragraph], "story")).toBeUndefined();
  expect(read([cover, { ...first, cover: true }, paragraph])).toBeUndefined();
  expect(read([cover, { ...cover, cover: false }, paragraph])).toBeUndefined();
  expect(read([{ ...paragraph, cover: true }])).toBeUndefined();
  expect(read([{ ...cover, cid: "other" }, first, paragraph])).toBeUndefined();
});

test("article emphasis is bounded to whole characters of a plain paragraph", () => {
  const p = {
    kind: "paragraph",
    text: "💡看 <x> &\n值",
    marks: [
      [0, 3],
      [4, 7],
    ] as const,
  };
  expect(read([first, p], "story")?.blocks[1]).toEqual(p);
  expect(recapBoldHtml(p.text, p.marks)).toBe("<strong>💡看</strong> <strong>&lt;x&gt;</strong> &amp;<br />值");
  for (const marks of [
    [[0, 1]],
    [[1, 2]],
    [
      [0, 2],
      [0, 3],
    ],
    [
      [3, 4],
      [0, 2],
    ],
    [[-1, 2]],
    [[0, 99]],
    [[0, 0]],
    [[2.5, 3]],
    [[0, 3, 5]],
  ]) {
    expect(read([first, { ...p, marks }], "story")).toBeUndefined();
  }
  expect(recapBoldHtml(p.text, [[1, 2]])).toBeUndefined();
  expect(read([first, paragraph, { ...p, kind: "heading" }], "story")).toBeUndefined();
  expect(read([first, { ...paragraph, text: "2**3" }], "story")?.blocks[1]?.text).toBe("2**3");
});
