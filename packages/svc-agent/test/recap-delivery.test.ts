import { type RecapSource, recapEditions } from "@pol/app-kit";
import { describe, expect, test } from "vitest";
import { HostAttachmentStore } from "../src/deck-audio.ts";
import { bindRecapEdition, prepareRecapRecording, recapCaptions, recordingFile } from "../src/recap-delivery.ts";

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
const article = (blocks: object[]) => ({ ...story, blocks: [...blocks, { kind: "image", asset: 1 }] });
const submit = (body: unknown) => bindRecapEdition(source, body, [], segs);
const receipt = (body: unknown) => ({ kind: "post_article", title: "Draft", body: JSON.stringify(body) });
describe("scheduled event draft evidence", () => {
  test("the writer chooses a cover and the first inline visual independently while the host preserves the source transcript", () => {
    const material: RecapSource = {
      ...source,
      pictures: [...source.pictures, { cid: "room", mime: "image/jpeg", size: 123, ref: "did:zu:city~slides" }],
    };
    const cover = { kind: "image", asset: 2, caption: "The room before the talk", cover: true };
    const illustration = { kind: "image", asset: 1, caption: "The library" };
    const edition = "story";
    const body = { edition, title: "Studio", blocks: [cover, intro, illustration, middle, final] };
    const draft = bindRecapEdition(material, body, [], segs);
    expect(draft.blocks[0]).toMatchObject({ cover: true, cid: "room", caption: cover.caption });
    expect(draft.blocks[2]).toMatchObject({ cid: "one", slide: 3 });
    expect(draft.blocks[2]).not.toHaveProperty("cover");
    expect(() => bindRecapEdition(material, { ...body, blocks: [cover, ...body.blocks] }, [], segs)).toThrow(/cover/i);
    expect(() => bindRecapEdition(material, { ...body, blocks: [cover, { ...cover, cover: false }, intro, final] }, [], segs)).toThrow(
      /cover/i,
    );
    const proof = bindRecapEdition(material, { ...body, edition: "manuscript" }, [], segs);
    expect(proof.verbatim).toBe(true);
    expect(proof.blocks.some((b) => b.cover)).toBe(false);
  });

  test("a source link is neither original writing nor a difference between editions", () => {
    const url = "https://city.example.org/archive/e/readings";
    const link = { kind: "paragraph", text: url };
    const copy = { kind: "paragraph", text: segs.map((s) => s.text).join(" ") };
    const publish = (blocks: object[]) => bindRecapEdition(source, article(blocks), [], segs, undefined, url);
    expect(() => publish([])).toThrow(/prose/i);
    expect(() => publish([link])).toThrow(/prose/i);
    expect(() => publish([copy])).toThrow(/distinct/i);
    expect(() => publish([copy, link])).toThrow(/distinct/i);
    expect(() => publish(Array(360 - 1).fill(intro))).toThrow(/source/i);
    const good = publish([intro]);
    expect(good.blocks.at(-1)).toMatchObject(link);
    expect(recapEditions([receipt(good), receipt({ edition: "manuscript", blocks: [intro] })], source)).toBeUndefined();
  });

  test("the editor catches a mismatched slide caption and a placeholder before delivery", () => {
    expect(() => submit({ ...story, blocks: [intro, { kind: "image", asset: 1, slide: 8 }] })).toThrow(/slide/i);
    expect(() => submit(article([intro, { ...middle, text: "[插图占位：补课件]" }, final]))).toThrow(/placeholder/i);
    expect(() => submit(article([intro, { ...middle, text: "A changing routine can leave room for improvement." }, final]))).not.toThrow();
  });

  test("a rejected long draft can repair only its bad timestamps without retyping the other sections", () => {
    const raw = article([intro, { ...middle, timeLabel: "1:02" }, { ...final, text: "Never said" }]);
    const event = (seq: number, kind: "routine" | "tool_call", payload: object) => ({ seq, kind, data: JSON.stringify(payload), at: 1234 });
    const events = [
      event(2, "routine", { recap: source }),
      event(7, "tool_call", { tool: "deliver_draft", input: { kind: "post_article", body: raw } }),
    ];
    const attempt = (body: unknown) => bindRecapEdition(source, body, [], segs, () => events);
    expect(() => attempt(raw)).toThrow(/block 2.+block 3.+revise.+7/is);
    const correction = {
      edition: "story",
      revise: 7,
      corrections: [
        { block: 2, timeLabel: "0:39" },
        { block: 3, text: "How do I join?" },
      ],
    };
    expect(attempt(correction)).toEqual(submit(article([intro, middle, final])));
    expect(() => attempt({ ...correction, corrections: [{ block: 2, timeLabel: "0:39" }] })).toThrow(/quote|quotation/);
    expect(() => attempt({ ...correction, edition: "manuscript" })).toThrow(/edition|version/);
    expect(() => attempt({ ...correction, corrections: [{ block: 1000, timeLabel: "0:39" }] })).toThrow(/block/);
    expect(() => attempt({ ...correction, revise: 3 })).toThrow(/version/);
    events.push(event(8, "routine", { recap: { ...source, id: "cd".repeat(16) } }));
    expect(() => attempt(correction)).toThrow(/version/);
  });

  test("compact reading preserves full speech and separates speakers, long breaks and the last words", async () => {
    const captions = Array.from({ length: 3800 }, (_, index) => ({
      startMs: index * 450 + (index > 3199 ? 48000 : 0),
      endMs: index * 450 + (index > 3199 ? 48000 : 0) + 400,
      index,
      text: `word${index}`,
      speaker: index < 105 ? "a" : "b",
      timeLabel: "0:00",
    }));
    const files = new HostAttachmentStore();
    await prepareRecapRecording({ ...source, audio: "recording" }, files, "example", async () => ({ segments: captions }));
    const reading = recordingFile(files, "example");
    expect(reading?.receipt.segmentCount).toBe(3800);
    const contents = new TextDecoder().decode(reading?.file.bytes);
    expect(contents.split("\n").length).toBeLessThan(350);
    expect(reading?.receipt.readRanges?.[0]).toMatchObject({ offset: 1 });
    expect(reading?.receipt.readRanges?.flatMap(({ offset, limit }) => contents.split("\n").slice(offset - 1, offset - 1 + limit))).toEqual(
      contents.split("\n"),
    );
    expect(contents.match(/word\d+/g)).toEqual(captions.map((p) => p.text));
    expect(contents).toContain("[0:47] b · word105");
    expect(contents).toContain("[24:48] b · word3200");
    expect(contents.trim()).toMatch(/word3799$/);
    expect(recapCaptions(files, "example")?.length).toBe(3800);
  });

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
  test("the time shown for a new sentence is accepted as its verbatim quotation time", async () => {
    const files = new HostAttachmentStore();
    const captions = [
      { index: 1, startMs: 0, endMs: 1750, speaker: "a", text: "Welcome.", timeLabel: "0:00" },
      { index: 2, startMs: 2300, endMs: 5100, speaker: "a", text: "Today is our last day.", timeLabel: "0:02" },
    ];
    await prepareRecapRecording({ ...source, audio: "recording" }, files, "talk", async () => ({ segments: captions }));
    const lines = recordingFile(files, "talk")?.receipt.lines;
    expect(lines).toContain("[0:02] a · Today is our last day.");
    const quote = { kind: "quote", timeLabel: "0:02", text: "Today is our last day." };
    expect(() => bindRecapEdition(source, article([intro, quote]), [], recapCaptions(files, "talk"))).not.toThrow();
  });

  test("anchors a continuous verbatim quote to its first cue and keeps the public slide", () => {
    const a = submit(story);
    expect(a.blocks[1]).toMatchObject({ cid: "one", slide: 3, caption: "The library" });
    const b = submit({ edition: "manuscript" });
    expect(
      submit(article([intro, { kind: "quote", timeLabel: "0:01", text: "Welcome to the neighborhood." }, middle, final])).blocks[1],
    ).toMatchObject({ kind: "quote", text: "Welcome to the neighborhood." });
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
    expect(() => submit(article([intro, { kind: "quote", ...block }, final]))).toThrow(/quote|quotation|verbatim|recording/i);
  });
  test("accepts the transcript's bracketed labels without skipping time or quote checks", () => {
    const accepted = submit(
      article([
        { ...intro, timeLabel: " [0:01] " },
        { ...final, timeLabel: "[1:10]" },
      ]),
    );
    expect(accepted.blocks.slice(0, 2)).toMatchObject([{ timeLabel: "0:01" }, { timeLabel: "1:10" }]);
    for (const timeLabel of ["[1:10", "1:10]", "[1:02]", "[0:39]"]) {
      expect(() => submit(article([intro, { ...final, timeLabel }]))).toThrow(/time|quot|recording/i);
    }
  });
  test("requires a grounded article image and time anchors, with no invented slide", () => {
    expect(() => submit(article([intro, { ...middle, timeLabel: "1:02" }]))).toThrow(/recording|timestamp/);
    expect(() => submit(article([{ ...intro, slide: 9 }, final]))).toThrow(/slide/);
    expect(() => submit({ ...story, blocks: [intro, { kind: "image", asset: 2 }] })).toThrow(/picture|asset/);
    expect(() => submit({ ...story, blocks: [intro, { kind: "image", cid: "unknown" }] })).toThrow(/picture|asset/);
    expect(() => submit({ ...story, blocks: [intro] })).toThrow();
  });
  test("always includes the opening, middle and closing of longer recordings", () => {
    const long = segs.map((s) => ({ ...s, t: s.t * 100 }));
    const result = bindRecapEdition(source, { edition: "manuscript" }, [], long);
    const body = result.blocks.map((b) => b.text).join("\n");
    expect(body).toContain("[2:00] 1 · Welcome to");
    expect(body).toContain("[65:00] 1 · The doors open at ten.");
    expect(body).toContain("[116:40] 2 · How do I join?");
  });
  test("a publishable paired delivery needs an introduction and real recording times independent of the source link", () => {
    const bound = { ...source, recordingParts: [{ cid: "audio", offset: 0 }], presentation: "slides" };
    const deliver = (body: unknown) => bindRecapEdition(bound, body, [], segs, undefined, "https://example.org/archive/e/test");
    const heading = { kind: "heading", text: "Opening hours" };
    expect(() => deliver(article([intro]))).toThrow(/introduction/);
    expect(() => deliver({ ...story, lead: "A short introduction." })).toThrow(/timeLabel/);
    expect(() => deliver({ ...article([intro, heading, { kind: "paragraph", text: "Unknown" }]), lead: "A short introduction." })).toThrow(
      /timeLabel/,
    );
    expect(deliver({ ...article([heading, intro]), lead: "A short introduction." })).toMatchObject({ lead: "A short introduction." });
  });
});
