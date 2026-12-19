import { transcriptBytes } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { zipSync } from "fflate";
import { expect, test } from "vitest";
import { eventMaterialsOf, hasArticle } from "../src/event-materials.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const SPEAKER = "did:zu:speaker";
const EDITOR = "did:zu:editor";
const COORD = "did:zu:coord";
const NOW = 20_000_000;

test("Replay and Recap are independent across hide, drop, mine, collections, metadata, and cover clearing", async () => {
  const device = start(archive, {
    city: CITY,
    me: SPEAKER,
    residents: [HOST, SPEAKER, EDITOR, COORD],
    now: NOW,
  });
  device.office("coordinator", [COORD]);

  const eventRef = `${HOST}~talk-ev`;
  device.seed(HOST, {
    type: "ev/event",
    key: "talk-ev",
    to: CITY,
    at: 100,
    body: { title: "Longevity Mechanisms", about: "", start: 10_000, end: 200_000, place: "Hall", tz: "UTC" },
  });
  device.seed(COORD, { type: "ev/review", key: eventRef, to: CITY, at: 200, body: { ok: true } });

  const topicRef = `${SPEAKER}~replays-topic`;
  device.seed(SPEAKER, {
    type: "arc/channel",
    key: "replays-topic",
    to: CITY,
    at: 300,
    body: { title: "Replays Shelf", about: "", status: "open" },
  });

  const coverPut = await device.ctx.files.put(new Uint8Array([255, 216, 255, 217]), "image/jpeg");
  const coverPic = { cid: coverPut.cid, type: "image/jpeg", size: coverPut.size, w: 1200, h: 800, blob: coverPut.ref };
  const deckRef = `${SPEAKER}~replay-1`;
  const deckId = idOf(deckRef);
  device.seed(SPEAKER, {
    type: "arc/deck",
    key: "replay-1",
    to: CITY,
    at: 1_000,
    body: {
      event: eventRef,
      title: "Talk Replay",
      pages: 4,
      cover: coverPic,
      files: [{ cid: "bafy-deck-pdf", type: "application/pdf", size: 2048, name: "talk.pdf", blob: coverPut.ref }],
    },
  });
  device.seed(SPEAKER, {
    type: "arc/connect",
    key: "conn-topic",
    to: CITY,
    at: 1_100,
    body: { chan: topicRef, to: deckRef },
  });

  const model = device.model<ArchiveModel>("archive");
  device.online(true);
  await device.settle();

  device.as(HOST);
  await device.settle();
  const savedSplit = await model.commands.saveArticle.run({
    id: deckId,
    lang: "en",
    markdown: "# Split Recap Title\n\nStandfirst.\n\n## Mechanism #1\n\nDetailed prose.",
  });
  expect(savedSplit.ok).toBe(true);

  device.as(EDITOR);
  await device.settle();

  const workKey = "work:recap-standalone-1";
  const workId = idOf(workKey);
  const workFile = await device.ctx.files.put(
    new TextEncoder().encode(
      JSON.stringify({
        lang: "en",
        title: "Standalone Recap Title",
        lead: "Standalone lead.",
        sections: [{ title: "Section", t: 0, slide: 1, paragraphs: [{ t: 0, text: "Standalone prose." }] }],
      }),
    ),
    "application/json",
  );
  device.seed(EDITOR, {
    type: "arc/article",
    key: "recap-standalone-1:en",
    to: CITY,
    at: 2_000,
    body: {
      kind: "recap",
      work: "recap-standalone-1",
      title: "Standalone Recap Title",
      event: eventRef,
      slides: { cid: "bafy-deck-pdf", type: "application/pdf", size: 2048, name: "talk.pdf", blob: coverPut.ref },
      pages: 4,
      cover: coverPic,
      lang: "en",
      file: workFile.cid,
      size: workFile.size,
      blob: workFile.ref,
    },
  });
  await device.settle();

  const splitId = idOf(`deck:${deckRef}`);
  let snap = model.sources.archive.getSnapshot();
  const replayBlock = snap.blocks.get(deckId);
  const splitBlock = snap.blocks.get(splitId);
  const workBlock = snap.blocks.get(workId);
  expect(replayBlock && hasArticle(replayBlock)).toBe(false);
  expect(replayBlock?.articles).toBeUndefined();
  expect(splitBlock && hasArticle(splitBlock)).toBe(true);
  expect(splitBlock?.in.some((c) => c.chan === idOf(topicRef))).toBe(false);
  expect(workBlock?.may.name).toBe(true);

  const clearCover = await model.commands.edit.run({ kind: "b", id: workId, key: "cover", clearCover: true });
  expect(clearCover.ok).toBe(true);
  expect(model.sources.archive.getSnapshot().blocks.get(workId)?.pic).toBe("");

  const reSaveWork = await model.commands.saveArticle.run({
    id: workId,
    lang: "zh-Hans",
    markdown: "# 独立整理稿\n\n导语。\n\n## 机制 #1\n\n正文。",
  });
  expect(reSaveWork.ok).toBe(true);
  const zhRec = device.records("arc/article").find((r) => r.header.key.includes("zh-Hans"));
  expect(zhRec?.body).toMatchObject({
    kind: "recap",
    work: "recap-standalone-1",
    event: eventRef,
    pages: 4,
  });

  device.as(SPEAKER);
  await device.settle();
  expect((await model.commands.remove.run({ id: deckId, mode: "hide" })).ok).toBe(true);

  device.as(EDITOR);
  await device.settle();
  snap = model.sources.archive.getSnapshot();
  expect(snap.blocks.get(deckId)?.may.see).toBe(false);
  expect(snap.blocks.get(splitId)?.state).toBe("hide");
  expect(snap.blocks.get(splitId)?.may.see).toBe(false);
  expect(snap.blocks.get(workId)?.state).toBe("open");
  expect(snap.blocks.get(workId)?.may.see).toBe(true);

  device.as(HOST);
  await device.settle();
  expect((await model.commands.remove.run({ id: splitId, mode: "open" })).ok).toBe(true);

  device.as(EDITOR);
  await device.settle();
  snap = model.sources.archive.getSnapshot();
  expect(snap.blocks.get(deckId)?.may.see).toBe(false);
  expect(snap.blocks.get(splitId)?.state).toBe("open");
  expect(snap.blocks.get(splitId)?.may.see).toBe(true);

  device.as(SPEAKER);
  await device.settle();
  expect((await model.commands.remove.run({ id: deckId, mode: "open" })).ok).toBe(true);
  expect((await model.commands.remove.run({ id: splitId, mode: "hide" })).ok).toBe(true);
  snap = model.sources.archive.getSnapshot();
  expect(snap.blocks.get(deckId)?.state).toBe("open");
  expect(snap.blocks.get(deckId)?.pairedRecapId).toBe(workId);
  expect(snap.blocks.get(splitId)?.state).toBe("hide");

  device.dispose();
});

test("createReplay infers unset PPTX page counts, aligns arc/flip page turns, and eventMaterialsOf separates Replay from Recap", async () => {
  const device = start(archive, {
    city: CITY,
    me: SPEAKER,
    residents: [HOST, SPEAKER, COORD],
    now: NOW,
  });
  device.office("coordinator", [COORD]);

  const eventRef = `${HOST}~flip-ev`;
  device.seed(HOST, {
    type: "ev/event",
    key: "flip-ev",
    to: CITY,
    at: 100,
    body: { title: "Thermodynamics Talk", about: "", start: 10_000, end: 200_000, place: "Main Hall", tz: "UTC" },
  });
  device.seed(COORD, { type: "ev/review", key: eventRef, to: CITY, at: 200, body: { ok: true } });

  const enc = new TextEncoder();
  const pptxBytes = zipSync({
    "[Content_Types].xml": enc.encode("<Types/>"),
    "ppt/slides/slide1.xml": enc.encode("<p:sld><a:t>Entropy and Thermal Equilibrium</a:t></p:sld>"),
    "ppt/slides/slide2.xml": enc.encode("<p:sld><a:t>Mitochondrial Uncoupling Pathway</a:t></p:sld>"),
    "ppt/slides/slide3.xml": enc.encode("<p:sld><a:t>Human Cohort Dosages and Boundaries</a:t></p:sld>"),
  });
  const slideBlob = await device.ctx.files.put(pptxBytes, "application/vnd.openxmlformats-officedocument.presentationml.presentation");
  const slidesRef = `${SPEAKER}~raw-pptx`;
  device.seed(SPEAKER, {
    type: "arc/file",
    key: "raw-pptx",
    to: CITY,
    at: 1_000,
    body: {
      event: eventRef,
      kind: "file",
      title: "Thermodynamics Deck",
      file: {
        cid: slideBlob.cid,
        type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        size: slideBlob.size,
        name: "thermodynamics.pptx",
        blob: slideBlob.ref,
      },
    },
  });

  const audioBlob = await device.ctx.files.put(new Uint8Array([73, 68, 51, 3]), "audio/mpeg");
  const trBlob = await device.ctx.files.put(
    transcriptBytes({
      segs: [
        { t: 2_000, d: 8_000, sp: "1", text: "We begin with entropy and thermal equilibrium in closed systems." },
        { t: 45_000, d: 10_000, sp: "1", text: "Next look at the mitochondrial uncoupling pathway in brown adipose tissue." },
        { t: 98_000, d: 12_000, sp: "1", text: "Finally here are the human cohort dosages and boundaries from the trial." },
      ],
    }),
    "application/json",
  );
  const takeRef = `${SPEAKER}~talk-take`;
  device.seed(SPEAKER, {
    type: "tape/take",
    key: "talk-take",
    to: CITY,
    at: 1_200,
    body: {
      event: eventRef,
      title: "Thermodynamics Audio",
      start: 10_000,
      end: 140_000,
      text: { file: trBlob.cid, size: trBlob.size, blob: trBlob.ref },
      parts: [{ n: 0, file: audioBlob.cid, mime: "audio/mpeg", size: audioBlob.size, dur: 130_000, t0: 0, lv: "5", blob: audioBlob.ref }],
    },
  });

  const essayBlob = await device.ctx.files.put(
    enc.encode(
      JSON.stringify({
        lang: "en",
        title: "Background Essay",
        sections: [{ title: "Note", t: 0, slide: 0, paragraphs: [{ t: 0, text: "Context essay." }] }],
      }),
    ),
    "application/json",
  );
  device.seed(SPEAKER, {
    type: "arc/article",
    key: "essay-1:en",
    to: CITY,
    at: 1_300,
    body: {
      kind: "article",
      work: "article-essay-1",
      title: "Background Essay",
      event: eventRef,
      lang: "en",
      file: essayBlob.cid,
      size: essayBlob.size,
      blob: essayBlob.ref,
    },
  });

  const model = device.model<ArchiveModel>("archive");
  device.online(true);
  await device.settle();

  const beforeFlags = eventMaterialsOf(model.sources.archive.getSnapshot()).get(eventRef);
  expect(beforeFlags).toEqual({ sources: "pair", canUpload: true, canPairReplay: true });

  const created = await model.commands.createReplay.run({
    channel: eventRef,
    slides: slidesRef,
    recording: takeRef,
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error(JSON.stringify(created.error));

  const deckRec = device.records("arc/deck")[0];
  expect(deckRec?.body?.pages).toBe(3);

  const flipRecs = device.records("arc/flip");
  expect(flipRecs).toHaveLength(1);
  expect(flipRecs[0]?.body).toMatchObject({
    src: "auto",
    end: 130_000,
  });
  const rawFlips = flipRecs[0]?.body?.flips;
  const flips = Array.isArray(rawFlips)
    ? rawFlips.flatMap((entry) =>
        entry && typeof entry === "object" && "page" in entry && typeof entry.page === "number" ? [{ page: entry.page }] : [],
      )
    : [];
  expect(flips.length).toBeGreaterThanOrEqual(2);
  expect(flips.map((f) => f.page)).toContain(2);
  expect(flips.map((f) => f.page)).toContain(3);

  const afterReplayFlags = eventMaterialsOf(model.sources.archive.getSnapshot()).get(eventRef);
  expect(afterReplayFlags).toEqual({ sources: "pair", canUpload: true, hasReplay: true });

  device.dispose();
});
