// Unit & compartment tests for `@pol-market/podcast`:
// - Order-invariance (`checkUnit`) of `podShowsUnit`, `podEpisodesUnit`, and `podTapeUnit`
// - Backwards compatibility with V0.2 `pod/show` and `pod/episode` record shapes
// - Encrypted local drafts (`pod/draft`), persistent sound kits (`pod/kit`), `tape/take` import,
//   offline `publishEpisode` / `takeDownEpisode`, and Podcasting 2.0 RSS / VTT / Shownotes compilers.

import { checkUnit } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { bodyCid, type Header, recordCid, utf8, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as podcastApp from "../src/index.ts";
import type { PodcastModel } from "../src/model.ts";
import { type PodcastCtx, podcastStudio } from "../src/studio.ts";
import { podEpisodesUnit, podShowsUnit, podTapeUnit } from "../src/units.ts";

const NOW = Date.UTC(2026, 10, 25, 8, 0, 0);
const CITY = "did:zu:city";

function makeRecord(by: string, type: string, key: string, at: number, body?: ValueMap) {
  const header: Header = {
    $type: "record",
    v: 1,
    by,
    to: CITY,
    type,
    key,
    at,
    prev: [],
    body: body === undefined ? null : bodyCid(body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body };
}

test("podShowsUnit, podEpisodesUnit, and podTapeUnit are order-invariant and backwards-compatible with V0.2 records", () => {
  const shows = checkUnit(
    podShowsUnit(CITY),
    [
      makeRecord("did:zu:ada", "pod/show", "main", NOW - 50_000, {
        title: "早期名称",
        about: "V0.2 播客",
      }),
      makeRecord("did:zu:ada", "pod/show", "main", NOW - 10_000, {
        title: "山谷来信",
        about: "清迈驻地深度访谈",
        author: "Ada",
        email: "ada@example.org",
        category: "Society & Culture",
        appleVerify: "apple-token-123",
      }),
    ],
    [makeRecord("did:zu:ada", "other/type", "k1", NOW, { x: 1 })],
  );
  expect(shows.map((s) => [s.title, s.author, s.appleVerify])).toEqual([["山谷来信", "Ada", "apple-token-123"]]);

  const episodes = checkUnit(
    podEpisodesUnit(CITY),
    [
      makeRecord("did:zu:ada", "pod/episode", "ep1", NOW - 40_000, {
        show: "did:zu:ada~main",
        title: "E01 漫游清迈",
        about: "第一期节目",
        at: NOW - 40_000,
        dur: 1820,
        n: 1,
        season: 1,
        type: "full",
      }),
      makeRecord("did:zu:ada", "pod/episode", "ep2", NOW - 20_000, {
        show: "did:zu:ada~main",
        title: "E02 本地优先",
        about: "第二期节目",
        at: NOW - 20_000,
        dur: 2400,
        n: 2,
        guests: ["Bob"],
        chapters: [
          { t: 0, title: "开场" },
          { t: 420_000, title: "分轨对齐" },
        ],
      }),
      // Tombstone ep1
      makeRecord("did:zu:ada", "pod/episode", "ep1", NOW - 5_000),
    ],
    [makeRecord("did:zu:ada", "pod/show", "main", NOW, { title: "无关", about: "" })],
  );
  expect(episodes.map((e) => [e.key, e.title, e.guests, e.chapters.length])).toEqual([["ep2", "E02 本地优先", ["Bob"], 2]]);

  const tapes = checkUnit(
    podTapeUnit(CITY),
    [
      makeRecord("did:zu:ada", "tape/take", "take1", NOW - 15_000, {
        event: "",
        title: "炉边夜话现场",
        start: NOW - 60_000,
        parts: [{ n: 0, file: "bafkreiaaa", mime: "audio/webm", size: 48_000, t0: 0, dur: 90_000, lv: "" }],
        marks: [{ at: 12_000, text: "嘉宾入场" }],
      }),
    ],
    [makeRecord("did:zu:ada", "pod/episode", "ep2", NOW, { show: "s", title: "t", about: "a", at: NOW })],
  );
  expect(tapes.map((t) => [t.key, t.title, t.durationMs, t.marks.length])).toEqual([["take1", "炉边夜话现场", 90_000, 1]]);
});

test("draft workflow, tape/take import, RSS/VTT/Shownotes compilation, and offline publish/takeDown", async () => {
  const dev = start(podcastApp, {
    me: "did:zu:ada",
    residents: ["did:zu:ada"],
    now: NOW,
  });
  dev.seed("did:zu:ada", {
    type: "tape/take",
    key: "take-field",
    to: CITY,
    at: NOW - 30_000,
    body: {
      event: "",
      title: "播客室对谈",
      start: NOW - 120_000,
      parts: [{ n: 0, file: "bafkreitestpart", mime: "audio/wav", size: 96_000, t0: 0, dur: 180_000, lv: "" }],
      marks: [
        { at: 0, text: "为什么做纯设备端剪辑" },
        { at: 65_000, text: "R2 自托管与母带加密" },
      ],
    },
  });

  const model = dev.model<PodcastModel>("podcast");
  await dev.settle();

  await model.saveShow({
    title: "四海电台",
    about: "关于数字游民与本地优先软件的播客",
    author: "Ada",
    email: "podcast@zuchiangmai.org",
    lang: "zh-CN",
    category: "Technology",
    explicit: false,
    appleVerify: "verify-xyz-999",
    feedUrl: "https://pod.zuchiangmai.org/feed.xml",
  });

  await model.saveSoundKit({
    duckDb: -14,
    intro: { label: "片头弦乐", cid: "bafkreiintro", mime: "audio/wav", size: 4096, durationMs: 4000 },
  });

  const importedId = await model.importTapeTake("take-field");
  await dev.settle();

  const snapAfterImport = model.sources.studio.getSnapshot();
  const draft = snapAfterImport.drafts.find((d) => d.id === importedId);
  expect(draft).toBeDefined();
  expect(draft?.title).toBe("播客室对谈");
  expect(draft?.chapters.map((c) => c.title)).toEqual(["为什么做纯设备端剪辑", "R2 自托管与母带加密"]);

  if (!draft) throw new Error("missing draft");

  // Edit transcript units (including a cut filler and external URL in notes)
  const editedDraft = {
    ...draft,
    about: "本期参考 [协议文档](https://zu.org/spec) 欢迎收听！\n\n{{章节}}",
    guests: ["Bob", "Cal"],
    units: [
      {
        id: "u1",
        trackId: draft.tracks[0]?.id ?? "t0",
        speaker: "Ada",
        startMs: 0,
        endMs: 4000,
        text: "欢迎来到四海电台。",
        cut: false,
        filler: false,
        jingleBefore: false,
      },
      {
        id: "u2",
        trackId: draft.tracks[0]?.id ?? "t0",
        speaker: "Ada",
        startMs: 4000,
        endMs: 5000,
        text: "呃",
        cut: true,
        filler: true,
        jingleBefore: false,
      },
      {
        id: "u3",
        trackId: draft.tracks[0]?.id ?? "t0",
        speaker: "Bob",
        startMs: 5000,
        endMs: 12_000,
        text: "手机和电脑在本地就能直接混音出片。",
        cut: false,
        filler: false,
        jingleBefore: true,
      },
    ],
    coldOpenUnitId: "u3",
  };
  await model.saveDraft(editedDraft);

  const compiled = model.compilePreview(editedDraft, "https://pod.zuchiangmai.org");
  expect(compiled.feedXml).toContain("<title>四海电台</title>");
  expect(compiled.feedXml).toContain('<podcast:txt purpose="applepodcastsverify">verify-xyz-999</podcast:txt>');
  expect(compiled.feedXml).toContain("<itunes:email>podcast@zuchiangmai.org</itunes:email>");
  expect(compiled.feedXml).toContain('<podcast:person role="guest">Bob</podcast:person>');
  expect(compiled.feedXml).toContain("application/json+chapters");
  expect(compiled.transcriptVtt).toContain("00:00:00.000 --> 00:00:04.000");
  expect(compiled.transcriptVtt).toContain("<v Ada>欢迎来到四海电台。");
  expect(compiled.transcriptVtt).not.toContain("呃");
  expect(compiled.xiaoyuzhouNotes).toContain("00:00 为什么做纯设备端剪辑");
  expect(compiled.xiaoyuzhouNotes).toContain("01:05 R2 自托管与母带加密");
  // Sanitized plain text strips external URLs for Ximalaya / NetEase portals
  expect(compiled.cleanPlainNotes).toContain("本期参考 协议文档 欢迎收听！");
  expect(compiled.cleanPlainNotes).not.toContain("https://zu.org/spec");

  // Publish episode locally first (pending: true before host ack)
  const fakeWav = utf8("RIFF....WAVE");
  const published = await model.publishEpisode({
    draftId: editedDraft.id,
    audioBytes: fakeWav,
    audioMime: "audio/wav",
    durationSec: 11,
  });
  expect(published.title).toBe("播客室对谈");
  expect(model.sources.studio.getSnapshot().episodes.map((e) => e.key)).toEqual([published.key]);

  // Take down removes episode cleanly
  await model.takeDownEpisode(published.key);
  expect(model.sources.studio.getSnapshot().episodes).toEqual([]);
});

test("initial empty seed draft is deterministic and collapses legacy untouched E1 duplicates on load", async () => {
  const dev = await start(podcastApp, { city: CITY, me: "did:zu:ada", now: NOW });
  const initial = dev.model<PodcastModel>("podcast");
  await dev.settle();
  expect(initial.sources.studio.getSnapshot().drafts.map((d) => d.id)).toEqual(["ep-seed-1"]);
  // Simulate legacy duplicate untouched E1 seed rows written by concurrent sessions
  for (const [idx, key] of ["ep-dup-1", "ep-dup-2", "ep-dup-3"].entries()) {
    await initial.saveDraft({
      id: key,
      title: "第 1 期",
      about: "{{章节}}",
      season: 1,
      episodeNumber: 1,
      kind: "full",
      guests: [],
      tracks: [],
      units: [],
      chapters: [{ id: "ch0", startMs: 0, title: "开场" }],
      outline: [],
      polish: { denoise: true, bleedGate: true, autoLevel: true, maxPauseMs: 450, targetLufs: -16 },
      updatedAt: NOW + idx,
    });
  }
  const reopened = podcastStudio(dev.ctx as PodcastCtx);
  await dev.settle();
  expect(reopened.sources.studio.getSnapshot().drafts).toHaveLength(1);
});
