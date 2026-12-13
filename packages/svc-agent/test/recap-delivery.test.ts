import { type RecapSource, recapEditions } from "@pol/app-kit";
import { describe, expect, test } from "vitest";
import { HostAttachmentStore } from "../src/deck-audio.ts";
import { bindRecapEdition, prepareRecapRecording, recapCaptions } from "../src/recap-delivery.ts";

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
  test("empty recognition of a missing ending cannot re-label a partial transcript as complete", async () => {
    const store = new HostAttachmentStore();
    const original = [{ t: 0, d: 5000, text: "First section", sp: "" }];
    const take = {
      ...source,
      transcript: "old",
      audio: "tail",
      durationMs: 180000,
      parts: [
        { cid: "opening", offset: 0, mime: "audio/wav" },
        { cid: "tail", offset: 90000, mime: "audio/wav" },
      ],
    };
    const read: string[] = [];
    const fill = () =>
      prepareRecapRecording(
        take,
        store,
        "empty-end",
        async (cid) => {
          read.push(cid);
          return {
            segments:
              cid === "tail" && read.length === 2 ? [] : [{ startMs: 80_000, endMs: 85_000, index: 0, timeLabel: "1:20", text: cid }],
          };
        },
        original,
      );
    await expect(fill()).rejects.toThrow(/ending|incomplete/);
    expect(recapCaptions(store, "empty-end")).toBeUndefined();
    await fill();
    expect(read).toEqual(["opening", "tail", "tail"]);
    expect(recapCaptions(store, "empty-end")?.at(-1)?.text).toBe("tail");
  });
  test("repairs holes in an existing transcript at recording time and resumes without paying for completed parts", async () => {
    const store = new HostAttachmentStore();
    const read: string[] = [];
    const original = [
      { t: 0, d: 10_000, text: "Welcome", sp: "p" },
      { t: 93_000, d: 7000, text: "Summary", sp: "p" },
    ];
    const partial = {
      ...source,
      transcript: "old",
      audio: "opening",
      durationMs: 180_000,
      parts: ["opening", "break", "close"].map((cid, i) => ({ cid, offset: i * 60_000, mime: "audio/wav", durationMs: 60_000 })),
    };
    const fill = () =>
      prepareRecapRecording(
        partial,
        store,
        "lecture",
        async (cid) => {
          read.push(cid);
          if (cid === "close" && read.length === 3) throw new Error("Offline");
          return {
            segments: [0, 18_000].map((startMs, index) => ({ startMs, endMs: startMs + 1000, index, timeLabel: "0:00", text: cid })),
          };
        },
        original,
      );
    await expect(fill()).rejects.toThrow("Offline");
    expect(recapCaptions(store, "lecture")).toBeUndefined();
    await fill();
    await fill();
    expect(read).toEqual(["opening", "break", "close", "close"]);
    expect(recapCaptions(store, "lecture")?.map(({ t, text }) => [t, text])).toEqual([
      [0, "Welcome"],
      [18000, "opening"],
      [60000, "break"],
      [78000, "break"],
      [93000, "Summary"],
      [120000, "close"],
      [138000, "close"],
    ]);
  });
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
  test("accepts the transcript's bracketed labels without skipping time or quote checks", () => {
    const accepted = submit(
      manuscript([
        { ...intro, timeLabel: " [0:01] " },
        { ...final, timeLabel: "[1:10]" },
      ]),
    );
    expect(accepted.blocks).toMatchObject([{ timeLabel: "0:01" }, { timeLabel: "1:10" }]);
    for (const timeLabel of ["[1:10", "1:10]", "[1:02]", "[0:39]"]) {
      expect(() => submit(manuscript([intro, { ...final, timeLabel }]))).toThrow(/time|quot|recording/i);
    }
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
