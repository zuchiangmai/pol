import { type RecapSource, recapEditions } from "@pol/app-kit";
import { describe, expect, test } from "vitest";
import { bindRecapEdition } from "../src/recap-delivery.ts";

const source: RecapSource = {
  id: "b1".repeat(16),
  event: "did:zu:city~one",
  from: ["did:zu:city~recording", "did:zu:city~slides"],
  pictures: [{ cid: "one", mime: "image/jpeg", size: 27, ref: "did:zu:city~slides", slide: 3 }],
};
const segs = [
  { t: 1200, d: 2000, sp: "1", text: "Welcome to" },
  { t: 3400, d: 3000, sp: "1", text: "the neighborhood." },
  { t: 39000, d: 2000, sp: "1", text: "The doors open at ten." },
  { t: 70000, d: 4200, sp: "2", text: "How do I join?" },
];
const intro = { kind: "paragraph", text: "The talk opened with a welcome.", timeLabel: "0:01", slide: 3 };
const final = { kind: "quote", timeLabel: "1:10", text: "How do I join?" };
const middle = { kind: "paragraph", text: "It opens at ten.", timeLabel: "0:39" };
const story = {
  edition: "story",
  title: "Join the library",
  blocks: [
    { kind: "paragraph", text: "A new reading space opens." },
    { kind: "image", asset: 1, caption: "The library" },
  ],
};
const manuscript = (blocks: object[]) => ({ edition: "manuscript", title: "Full conversation", blocks });
const submit = (body: unknown) => bindRecapEdition(source, body, [], segs);
const receipt = (body: unknown) => ({ kind: "post_article", title: "Draft", body: JSON.stringify(body) });
describe("scheduled event draft evidence", () => {
  test("anchors a continuous verbatim quote to its first cue and keeps the public slide", () => {
    const a = submit(story);
    expect(a.blocks[1]).toMatchObject({ cid: "one", slide: 3, caption: "The library" });
    const b = submit(manuscript([intro, { kind: "quote", timeLabel: "0:01", text: "Welcome to the neighborhood." }, middle, final]));
    expect(recapEditions([receipt(a), receipt(b)], source)).toBeDefined();
    expect(recapEditions([receipt(a)], source)).toBeUndefined();
    expect(recapEditions([receipt(a), receipt(a)], source)).toBeUndefined();
  });
  test.each([
    { text: "How do I join?", timeLabel: "0:01" },
    { text: "How do I join?", timeLabel: "1:00" },
    { text: "The doors open at ten.How do I join?", timeLabel: "0:39" },
    { text: "The doors open at eleven.", timeLabel: "0:39" },
    { text: "the neighborhood.", timeLabel: "0:01" },
    { text: "how do i join?", timeLabel: "1:10" },
  ])("rejects ungrounded quote $text at $timeLabel", (block) => {
    expect(() => submit(manuscript([intro, { kind: "quote", ...block }, final]))).toThrow(/quote|quotation|verbatim|recording/i);
  });
  test("requires a real closing anchor and a real image, with no invented slide", () => {
    expect(() => submit(manuscript([intro, middle]))).toThrow(/closing/);
    expect(() => submit(manuscript([intro, { ...middle, timeLabel: "1:02" }]))).toThrow(/recording|timestamp/);
    expect(() => submit(manuscript([{ ...intro, slide: 9 }, final]))).toThrow(/slide/);
    expect(() => submit({ ...story, blocks: [intro, { kind: "image", asset: 2 }] })).toThrow(/picture|asset/);
    expect(() => submit({ ...story, blocks: [intro, { kind: "image", cid: "unknown" }] })).toThrow(/picture|asset/);
    expect(() => submit({ ...story, blocks: [intro] })).toThrow();
  });
  test("requires an opening, middle and closing for longer recordings", () => {
    const long = segs.map((s) => ({ ...s, t: s.t * 100 }));
    expect(() =>
      bindRecapEdition(
        source,
        manuscript([
          { ...intro, timeLabel: "2:00" },
          { ...final, timeLabel: "116:40" },
        ]),
        [],
        long,
      ),
    ).toThrow(/middle/);
    expect(() =>
      bindRecapEdition(
        source,
        manuscript([
          { ...intro, timeLabel: "2:00" },
          { ...middle, timeLabel: "65:00" },
          { ...final, timeLabel: "116:40" },
        ]),
        [],
        long,
      ),
    ).not.toThrow();
  });
});
