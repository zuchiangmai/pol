import { alignmentOffset, type RecapSource, recapArticles, recordingBreaks } from "@pol/app-kit";
import { describe, expect, test } from "vitest";
import { HostAttachmentStore } from "../src/deck-audio.ts";
import { bindRecapEdition, prepareRecapRecording, recapCaptions, recapSession, recordingFile } from "../src/recap-delivery.ts";
import { translateCaptions } from "../src/recap-tracks.ts";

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
const receipt = (body: unknown) => ({
  id: "d1",
  kind: "post_article" as const,
  title: "Draft",
  summary: "Draft",
  createdAt: 1,
  body: JSON.stringify(body),
});
test("Press paragraphs separate emphasis from text without trusting supplied offsets", () => {
  const paragraph = (text: string) => submit(article([{ kind: "paragraph", text, marks: [[0, 1]] }])).blocks[0];
  expect(paragraph("💡**关键** & **条件**。")).toMatchObject({
    text: "💡关键 & 条件。",
    marks: [
      [2, 4],
      [7, 9],
    ],
  });
  expect(paragraph("2**3 = 8")).not.toHaveProperty("marks");
  expect(() => paragraph("x".repeat(4001))).toThrow(/Split this paragraph/);
});

test("a subtitle is optional, separate from the full lead, and survives a targeted correction", () => {
  const lead = "The library opens at ten. Visitors can join at the front desk.";
  const subtitle = "Membership starts at the door";
  const raw = { ...story, lang: "en", subtitle, lead };
  const events = [
    { seq: 3, kind: "tool_call" as const, data: JSON.stringify({ tool: "deliver_draft", input: { kind: "post_article", body: raw } }) },
  ];
  const url = "https://city.example.org/archive/e/readings";
  const deliver = (body: unknown) => bindRecapEdition(source, body, [], segs, () => events, url);
  const first = deliver(raw);
  expect(first).toMatchObject({ subtitle, lead });
  expect(first.blocks).toHaveLength(raw.blocks.length + 1);
  expect(submit(story)).not.toHaveProperty("subtitle");
  expect(deliver({ ...raw, lead: lead + " " + url }).blocks).toHaveLength(raw.blocks.length);
  const headline = "Who can join the library?";
  expect(deliver({ lang: "en", revise: 3, title: headline })).toEqual({ ...first, title: headline });
  expect(deliver({ lang: "en", revise: 3, speakers: ["Alice"] })).toEqual({ ...first, speakers: ["Alice"] });
  const revision = deliver({ lang: "en", revise: 3, subtitle: "A card on your first visit" });
  expect(revision).toEqual({ ...first, subtitle: "A card on your first visit" });
  const updated = deliver({ lang: "en", revise: 3, corrections: [{ block: 2, caption: "Doors open at ten." }] });
  expect(updated).toMatchObject({ subtitle, lead });
  expect(updated.blocks[1]?.caption).toBe("Doors open at ten.");
  expect(updated.blocks[0]).toEqual(first.blocks[0]);
  expect(deliver({ ...raw, subtitle: "短".repeat(160) }).subtitle).toHaveLength(160);
  for (const invalid of [story.title, lead, "短".repeat(161), 10, "Two\nlines"]) {
    expect(() => deliver({ ...raw, subtitle: invalid })).toThrow(/subtitle/i);
  }
});

test("recording drafts retain only named speakers, independent image descriptions and verified quotes", () => {
  const photo = { cid: "room", mime: "image/jpeg", size: 123, ref: "did:zu:city~photo" };
  const blocks = [
    intro,
    { kind: "image", asset: 2, caption: "Room caption", alt: "An open reading room." },
    { kind: "image", asset: 1, caption: "Hours changed.", alt: "A table of opening hours." },
  ];
  const draft = bindRecapEdition(
    { ...source, pictures: [...source.pictures, photo] },
    {
      ...story,
      speakers: [" Alice ", "Alice", "Bob"],
      creator: [{ name: "Operator", roleName: "Editor" }],
      blocks,
    },
    [],
    segs,
  );
  expect(draft.speakers).toEqual(["Alice", "Bob"]);
  expect(draft).not.toHaveProperty("creator");
  expect(draft.blocks[1]).toMatchObject({ alt: "An open reading room." });
  expect(draft.blocks[1]).not.toHaveProperty("caption");
  expect(draft.blocks[2]).toMatchObject({ caption: "Hours changed.", alt: "A table of opening hours." });
  expect(submit(story)).not.toHaveProperty("speakers");
  expect(() => submit({ ...story, blocks: [intro, { kind: "image", asset: 1, alt: "x".repeat(1001) }] })).toThrow(/alt/i);
});

test("event metadata belongs to the supplied source and recording", () => {
  const metadata = (fields: object) =>
    new TextEncoder().encode(
      JSON.stringify({
        archivePath: "/archive/e/library",
        agendaSpeakers: ["Alice"],
        ...fields,
      }),
    );
  const session = (fields: object) => recapSession("https://city.example.org", metadata(fields), source);
  expect(session({ event: source.event, recordingRef: source.from[0] }).archiveUrl).toBe("https://city.example.org/archive/e/library");
  expect(session({}).archiveUrl).toBe("https://city.example.org/archive/e/library");
  expect(() => session({ event: "another-event" })).toThrow(/session/);
  expect(() => session({ recordingRef: "another-recording" })).toThrow(/session/);
  expect(() => submit({ ...story, eventRef: "another-event" })).toThrow(/event/);
  expect(() => submit({ ...story, speakers: ["did:zu:operator"] })).toThrow(/speakers/);
});

test("all recorded Recap quotes require a verified timestamp, regardless of destination", () => {
  expect(() => submit(article([intro, { kind: "quote", text: "Unsupported quotation" }]))).toThrow(/recording time/);
});

test("a requested quotation cannot turn editorial paraphrase into a speaker quote", () => {
  const quotation = { ...final, text: "How do I join and get a free ticket?" };
  expect(() => submit(article([intro, middle, quotation]))).toThrow(/quote|quotation|verbatim|recording/i);
  expect(submit(article([intro, middle, final])).blocks[2]).toMatchObject({ kind: "quote", text: final.text });
});

test("recording gaps require unique matching speech on both sides before using another take", () => {
  const gaps = recordingBreaks([
    { t0: 0, dur: 10000 },
    { t0: 32000, dur: 50000 },
  ]);
  expect(gaps).toEqual([{ startMs: 10000, endMs: 32000 }]);
  const backup = segs.map((s) => ({ ...s, t: s.t + 3000 }));
  expect(alignmentOffset(segs, backup, gaps)).toBe(3000);
  expect(alignmentOffset(segs, backup.slice(2), gaps)).toBeUndefined();
  expect(
    alignmentOffset(
      segs,
      backup.map((s) => (s.t < 40000 ? s : { ...s, t: s.t + 5000 })),
      gaps,
    ),
  ).toBeUndefined();
});

test("time-aligned private tracks reuse verified cues, including after a single correction", async () => {
  const attachments = new HostAttachmentStore();
  let count = 0;
  const ctx = {
    attachments,
    jobId: "example",
    signal: new AbortController().signal,
    callModel: async ({ messages }: import("../src/deck-audio.ts").HostModelCallInput) => {
      const cues = [...String(messages[1]?.content).matchAll(/\[(\d+)\] /gu)];
      count += cues.length;
      return {
        model: "fixture",
        tokens: 1,
        text: JSON.stringify({ segs: cues.map((c) => ({ t: Number(c[1]), text: "Translated " + c[1] })) }),
      };
    },
  };
  const tracks = await translateCaptions(ctx, segs, ["en", "th"]);
  expect(tracks.map((t) => t.lines.length)).toEqual([4, 4]);
  expect(count).toBe(8);
  await translateCaptions(ctx, segs, ["en", "th"]);
  expect(count).toBe(8);
  await translateCaptions(
    ctx,
    segs.map((s) => (s.t === 39000 ? { ...s, text: "Changed." } : s)),
    ["en", "th"],
  );
  expect(count).toBe(10);
  await expect(
    translateCaptions(
      { ...ctx, callModel: async () => ({ model: "fixture", tokens: 1, text: '{"segs":[{"t":0,"text":"Wrong time"}]}' }) },
      segs,
      ["fr"],
    ),
  ).rejects.toThrow();
});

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
    expect(draft.blocks[0]).toMatchObject({ cover: true, cid: "room" });
    expect(draft.blocks[0]).not.toHaveProperty("caption");
    expect(draft.blocks[2]).toMatchObject({ cid: "one", slide: 3 });
    expect(draft.blocks[2]).not.toHaveProperty("cover");
    expect(() => bindRecapEdition(material, { ...body, blocks: [cover, ...body.blocks] }, [], segs)).toThrow(/cover/i);
    expect(() => bindRecapEdition(material, { ...body, blocks: [cover, { ...cover, cover: false }, intro, final] }, [], segs)).toThrow(
      /cover/i,
    );
    expect(() => bindRecapEdition(material, { ...body, edition: "manuscript" }, [], segs)).toThrow(/manuscript/i);
    const zh = bindRecapEdition(
      material,
      {
        lang: "zh-Hans",
        lead: "社区图书馆正式开放。",
        blocks: [cover, { kind: "paragraph", text: "活动开场介绍了社区图书馆的开放时间。" }, illustration],
      },
      [receipt(draft)],
      segs,
    );
    expect(zh.lang).toBe("zh-Hans");
    expect(recapArticles([receipt(draft), receipt(zh)], material)).toHaveLength(2);
    expect(() => bindRecapEdition(material, body, [receipt(draft)], segs)).toThrow(/language en/i);
  });

  test("supports more than 20 inline images and promoted rendered slides from a pptx presentation", () => {
    const pptxSource: RecapSource = {
      ...source,
      pictures: [],
      slideCount: 40,
      presentationFile: {
        cid: "pptx-cid",
        mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        size: 5000,
        name: "slides.pptx",
      },
    };
    const promoted = Array.from({ length: 35 }, (_, i) => ({
      path: `work/deck/slide-${String(i + 1).padStart(3, "0")}.png`,
      cid: `slide-blob-${i + 1}`,
      mime: "image/png",
      size: 120,
    }));
    const blocks = [
      { kind: "paragraph", text: "Complete walkthrough of all thirty-five figures." },
      ...promoted.map((blob, i) => ({
        kind: "image",
        mediaPath: blob.path,
        slide: i + 1,
        caption: `Figure ${i + 1}`,
      })),
    ];
    const draft = bindRecapEdition(
      pptxSource,
      { lang: "en", lead: "Full deck walkthrough.", blocks },
      [],
      segs,
      undefined,
      undefined,
      promoted,
    );
    const submitSlide = (slide: number) =>
      bindRecapEdition(
        pptxSource,
        { lang: "en", blocks: [blocks[0], { ...blocks[1], slide }] },
        [],
        segs,
        undefined,
        undefined,
        promoted.slice(0, 1),
      );
    expect(() => submitSlide(2)).toThrow(/slide number/i);
    expect(() => submitSlide(41)).toThrow(/slide number/i);
    expect(draft.blocks.filter((b) => b.kind === "image")).toHaveLength(35);
    expect(draft.blocks[1]).toMatchObject({ kind: "image", cid: "slide-blob-1", slide: 1 });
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
    expect(recapArticles([receipt(good), receipt(good)], source)).toBeUndefined();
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
              cid === "tail" && read.length === 2
                ? []
                : [30_000, 80_000].map((startMs, index) => ({
                    startMs,
                    endMs: startMs + 5000,
                    index,
                    timeLabel: index ? "1:20" : "0:30",
                    text: cid,
                  })),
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
    expect(
      submit(article([intro, { kind: "quote", timeLabel: "0:01", text: "Welcome to the neighborhood." }, middle, final])).blocks[1],
    ).toMatchObject({ kind: "quote", text: "Welcome to the neighborhood." });
    const zh = bindRecapEdition(
      source,
      {
        lang: "zh-Hans",
        lead: "新阅读空间开放介绍。",
        blocks: [
          { kind: "paragraph", text: "新的社区阅读空间正式面向居民开放。" },
          { kind: "image", asset: 1, caption: "图书馆幻灯片" },
        ],
      },
      [receipt(a)],
      segs,
    );
    expect(recapArticles([receipt(a), receipt(zh)], source)).toHaveLength(2);
    expect(recapArticles([receipt(a)], source)).toHaveLength(1);
    expect(recapArticles([receipt(a), receipt(a)], source)).toBeUndefined();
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
  test("embeds verified timed captions for raw-audio sessions without requiring a separate manuscript draft", () => {
    const long = segs.map((s) => ({ ...s, t: s.t * 100 }));
    const result = bindRecapEdition(source, { ...story, lead: "Library opening details." }, [], long);
    expect(result.captions).toHaveLength(long.length);
    expect(result.captions?.[0]).toMatchObject({ t: 120_000, text: "Welcome to" });
    expect(result.captions?.at(-1)).toMatchObject({ t: 7_000_000, text: "How do I join?" });
  });
  test("a clean article does not require visible timestamps on headings or paragraphs, while still validating provided timestamps", () => {
    const bound = { ...source, recordingParts: [{ cid: "audio", offset: 0 }], presentation: "slides" };
    const deliver = (body: unknown) => bindRecapEdition(bound, body, [], segs, undefined, "https://example.org/archive/e/test");
    const heading = { kind: "heading", text: "Opening hours" };
    expect(deliver({ ...story, lead: "A short introduction." })).toMatchObject({ lead: "A short introduction." });
    expect(
      deliver({ ...article([heading, { kind: "paragraph", text: "The library opens at ten." }]), lead: "A short introduction." }),
    ).toMatchObject({
      lead: "A short introduction.",
    });
    expect(() =>
      deliver({ ...article([intro, { kind: "paragraph", text: "Bad stamp", timeLabel: "1:02" }]), lead: "A short introduction." }),
    ).toThrow(/timestamp|recording/i);
  });

  test("accepts uncaptioned event room photos and compact protocol tables while stripping empty captions and rejecting placeholders", () => {
    const withPhotos: RecapSource = {
      ...source,
      pictures: [
        ...source.pictures,
        { cid: "room-cover", mime: "image/jpeg", size: 120, ref: "did:zu:city~photo-1" },
        { cid: "room-inline", mime: "image/jpeg", size: 140, ref: "did:zu:city~photo-2" },
      ],
    };
    const draft = bindRecapEdition(
      withPhotos,
      {
        lang: "en",
        lead: "Practitioner dosing breakdown with protocol table.",
        blocks: [
          { kind: "image", asset: 2, cover: true },
          intro,
          { kind: "image", asset: 3, caption: "   " },
          { kind: "image", asset: 1, caption: "Dose-response curve across three cohorts" },
          middle,
          {
            kind: "paragraph",
            text: "| Route | Dose | Delta |\n| --- | :---: | ---: |\n| A | 10 mg | +12% |",
          },
          final,
        ],
      },
      [],
      segs,
    );
    expect(draft.blocks[0]).toMatchObject({ kind: "image", cid: "room-cover", cover: true });
    expect(draft.blocks[0]).not.toHaveProperty("caption");
    expect(draft.blocks[2]).toMatchObject({ kind: "image", cid: "room-inline" });
    expect(draft.blocks[2]).not.toHaveProperty("caption");
    expect(draft.blocks[3]).toMatchObject({
      kind: "image",
      cid: "one",
      slide: 3,
      caption: "Dose-response curve across three cohorts",
    });
    expect(draft.blocks[5]).toMatchObject({
      kind: "paragraph",
      text: "| Route | Dose | Delta |\n| --- | :---: | ---: |\n| A | 10 mg | +12% |",
    });

    expect(() =>
      bindRecapEdition(
        withPhotos,
        {
          lang: "en",
          lead: "Placeholder check.",
          blocks: [
            { kind: "image", asset: 1, caption: "Slide 3" },
            { kind: "paragraph", text: "[Image placeholder: dose chart]" },
          ],
        },
        [],
        segs,
      ),
    ).toThrow("Replace the placeholder with a supplied image block or finish the paragraph.");

    for (const heading of ["先看结论", "TL;DR", "Key Takeaways", "总结与展望"]) {
      expect(() =>
        bindRecapEdition(
          withPhotos,
          {
            lang: "zh-Hans",
            lead: "结构去 AI 校验。",
            blocks: [
              { kind: "heading", level: 2, text: heading },
              { kind: "paragraph", text: "2,321 名芬兰男性随访 20 年。" },
              { kind: "image", asset: 1, caption: "队列结果" },
            ],
          },
          [],
          segs,
        ),
      ).toThrow(/self-announcing summary headings/);
    }
  });
});

test("unverified ranges cannot become captions or join a quote across missing speech", () => {
  const draft = { ...source, transcript: "original", reviewOnly: true };
  const bind = (text: string) =>
    bindRecapEdition(
      draft,
      {
        ...story,
        lead: "A library for residents.",
        lang: "en",
        blocks: [intro, { kind: "quote", text, timeLabel: "0:01" }, ...story.blocks],
      },
      [],
      segs,
      undefined,
      undefined,
      [],
      [{ startMs: 3200, endMs: 3400 }],
    );
  expect(() => bind("Welcome to the neighborhood.")).toThrow(/exact quotation/);
  expect(bind("Welcome to").captions).toBeUndefined();
});
