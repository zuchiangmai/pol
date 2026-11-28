// The object layer of `@pol-market/podcast`: its projection units are order-invariant
// (`checkUnit`) and read V0.2's shows and episodes; drafts live on this device only,
// open while the host hangs, take edits with undo, and import 录音's recordings whole.

import { checkUnit } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { bodyCid, type Header, recordCid, utf8, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as podcastApp from "../src/index.ts";
import { fromLegacy } from "../src/legacy.ts";
import type { AddedSound, PodcastModel } from "../src/model.ts";
import { podEpisodesUnit, podMaterialsUnit, podShowsUnit, podTapeUnit } from "../src/units.ts";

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

  checkUnit(
    podMaterialsUnit(CITY),
    [
      makeRecord("did:zu:ada", "ev/event", "ev1", NOW - 40_000, {
        title: "山谷炉边夜谈",
        start: NOW - 35_000,
        end: NOW - 30_000,
        place: "院子",
        about: "访谈",
        tags: ["播客", "共居"],
      }),
      makeRecord("did:zu:ada", "arc/item", "n1", NOW - 20_000, {
        kind: "note",
        title: "对谈提纲",
        text: "主权设备与声音创作",
        event: "did:zu:ada~ev1",
      }),
    ],
    [makeRecord("did:zu:ada", "pod/show", "main", NOW, { title: "无关", about: "" })],
  );
});

const sound = (name: string, durationMs: number, offsetMs = 0): AddedSound => ({
  name,
  source: "file",
  bytes: utf8(`RIFF-${name}`),
  mime: "audio/wav",
  durationMs,
  peaks: [10, 40, 20],
  offsetMs,
  cues: name === "host.wav" ? [{ atMs: 5_000, label: "开场" }] : [],
});

test("opens from this device while the host hangs, and edits, undoes and redoes without it", async () => {
  const dev = start(podcastApp, { city: CITY, me: "did:zu:ada", now: NOW, offline: true, hangHost: true });
  const model = dev.model<PodcastModel>("podcast");
  await dev.settle();
  expect(model.sources.studio.getSnapshot().loaded).toBe(true);
  expect(model.sources.studio.getSnapshot().drafts).toEqual([]);

  const id = await model.createDraft();
  await model.addSounds(id, [sound("host.wav", 60_000), sound("guest.wav", 59_700, -300)], "session");
  let d = model.sources.studio.getSnapshot().drafts[0];
  if (!d) throw new Error("no draft");
  // One session: the guest started 300 ms early, so the host is shifted to keep both inside it.
  expect(d.sessions).toHaveLength(1);
  expect(d.assets.map((a) => [a.name, a.offsetMs])).toEqual([
    ["host.wav", 300],
    ["guest.wav", 0],
  ]);
  expect(d.clips.map((c) => [c.fromMs, c.toMs])).toEqual([[0, 60_300]]);
  // The recorder's marker became a chapter, in session time.
  expect(d.chapters.map((c) => [c.title, c.atMs])).toEqual([["开场", 5_300]]);
  // Kept on this device; nothing was sent while offline.
  expect([...dev.files.values()].every((f) => f.state === "pending")).toBe(true);
  expect(dev.kept.has(`pod/draft\u0000${id}`)).toBe(true);

  await model.edit(id, { op: "cut", fromMs: 10_000, toMs: 20_000 });
  d = model.sources.studio.getSnapshot().drafts[0];
  expect(d?.clips.map((c) => [c.fromMs, c.toMs])).toEqual([
    [0, 10_000],
    [20_000, 60_300],
  ]);
  expect(model.sources.studio.getSnapshot().history[id]).toEqual({ undo: 2, redo: 0 });
  await model.undo(id);
  expect(model.sources.studio.getSnapshot().drafts[0]?.clips).toHaveLength(1);
  expect(model.sources.studio.getSnapshot().history[id]).toEqual({ undo: 1, redo: 1 });
  await model.redo(id);
  expect(model.sources.studio.getSnapshot().drafts[0]?.clips).toHaveLength(2);

  await model.setFields(id, {
    title: "把录音室装进手机",
    episodeNumber: 12,
    export: { format: "wav", stereo: false, lufs: -14, chapters: true, tags: true },
  });
  d = model.sources.studio.getSnapshot().drafts[0];
  expect([d?.title, d?.episodeNumber, d?.export.lufs]).toEqual(["把录音室装进手机", 12, -14]);
  await expect(model.setFields(id, { export: { format: "wav", stereo: false, lufs: -20, chapters: true, tags: true } })).rejects.toThrow();

  // An export made offline is kept with its measurements in whole tenths.
  const made = { at: NOW, format: "wav", size: 4, durationMs: 50_300, lufsTenths: -161, peakTenths: -12, chapters: 1, from: NOW } as const;
  await model.recordExport(id, made, new Uint8Array([1, 2, 3, 4]), "audio/wav");
  const last = model.sources.studio.getSnapshot().drafts[0]?.lastExport;
  expect([last?.lufsTenths, last?.peakTenths, last?.cid !== ""]).toEqual([-161, -12, true]);

  await model.bin(id);
  expect(model.sources.studio.getSnapshot().drafts).toEqual([]);
  expect(model.sources.studio.getSnapshot().binned.map((x) => x.id)).toEqual([id]);
  await model.unbin(id);
  await model.deleteDraft(id);
  expect(model.sources.studio.getSnapshot().drafts).toEqual([]);
  expect(dev.kept.has(`pod/draft\u0000${id}`)).toBe(false);
});

test("imports every part of a recording made with 录音, with its marks", async () => {
  const dev = start(podcastApp, { city: CITY, me: "did:zu:ada", now: NOW });
  dev.seed("did:zu:ada", {
    type: "tape/take",
    key: "take-field",
    to: CITY,
    at: NOW - 30_000,
    body: {
      event: "",
      title: "播客室对谈",
      start: NOW - 120_000,
      parts: [
        { n: 0, file: "bafkreipart0", mime: "audio/webm", size: 96_000, t0: 0, dur: 180_000, lv: "" },
        { n: 1, file: "bafkreipart1", mime: "audio/webm", size: 96_000, t0: 180_000, dur: 60_000, lv: "" },
      ],
      marks: [{ at: 65_000, text: "第二个话题" }],
    },
  });
  // Someone else's recording is not offered.
  dev.seed("did:zu:bob", {
    type: "tape/take",
    key: "take-bob",
    to: CITY,
    at: NOW - 20_000,
    body: { event: "", title: "别人的", start: NOW - 60_000, parts: [], marks: [] },
  });
  const model = dev.model<PodcastModel>("podcast");
  await dev.settle();
  expect(model.sources.studio.getSnapshot().tapeTakes.map((t) => t.key)).toEqual(["take-field"]);
  const id = await model.createDraft();
  await model.importTapeTake(id, "take-field");
  const d = model.sources.studio.getSnapshot().drafts[0];
  expect(d?.title).toBe("播客室对谈");
  expect(d?.assets.map((a) => [a.cid, a.offsetMs])).toEqual([
    ["bafkreipart0", 0],
    ["bafkreipart1", 180_000],
  ]);
  expect(d?.clips.map((c) => [c.fromMs, c.toMs])).toEqual([[0, 240_000]]);
  expect(d?.chapters.map((c) => [c.title, c.atMs])).toEqual([["第二个话题", 65_000]]);
});

test("a 0.1.x draft becomes clips: what its transcript marked cut stays cut; the empty seeds go", () => {
  const old = {
    id: "ep-old",
    title: "旧的一期",
    about: "简介\n\n{{章节}}",
    season: 1,
    episodeNumber: 3,
    kind: "full",
    guests: [],
    tracks: [
      {
        id: "t1",
        label: "Host.wav",
        speaker: "阿泽",
        source: "hardware",
        cid: "c1",
        mime: "audio/wav",
        size: 1,
        durationMs: 30_000,
        offsetMs: 0,
        gainDb: 0,
        muted: false,
        solo: false,
        muteSpans: [],
        peaks: [],
      },
      {
        id: "t2",
        label: "Guest.wav",
        speaker: "林溪",
        source: "hardware",
        cid: "c2",
        mime: "audio/wav",
        size: 1,
        durationMs: 30_000,
        offsetMs: -200,
        gainDb: 0,
        muted: false,
        solo: false,
        muteSpans: [{ id: "m", startMs: 1000, endMs: 2000 }],
        peaks: [],
      },
    ],
    units: [
      { id: "u1", trackId: "t1", speaker: "阿泽", startMs: 0, endMs: 10_000, text: "a", cut: false, filler: false, jingleBefore: false },
      {
        id: "u2",
        trackId: "t1",
        speaker: "阿泽",
        startMs: 10_000,
        endMs: 12_000,
        text: "嗯",
        cut: true,
        filler: true,
        jingleBefore: false,
      },
    ],
    chapters: [{ id: "ch", startMs: 15_000, title: "后半" }],
    outline: [],
    polish: { denoise: true, bleedGate: true, autoLevel: true, maxPauseMs: 450, targetLufs: -16 },
    updatedAt: NOW,
  };
  const d = fromLegacy(old, NOW + 1);
  expect(d?.about).toBe("简介");
  expect(d?.assets.map((a) => [a.speaker, a.offsetMs])).toEqual([
    ["阿泽", 200],
    ["林溪", 0],
  ]);
  expect(d?.clips.map((c) => [c.fromMs, c.toMs])).toEqual([
    [0, 10_000],
    [12_000, 30_200],
  ]);
  expect(d?.mutes.map((m) => [m.asset, m.fromMs, m.toMs])).toEqual([["t2", 1200, 2200]]);
  // Every unit cut: 0.1.x played the whole recording, and so does the converted draft.
  const allCut = fromLegacy({ ...old, units: old.units.map((u) => ({ ...u, startMs: 0, endMs: 40_000, cut: true })) }, NOW);
  expect(allCut?.clips.map((c) => [c.fromMs, c.toMs])).toEqual([[0, 30_200]]);
  expect(fromLegacy({ ...old, title: "第 1 期", tracks: [], units: [] }, NOW)).toBeUndefined();
  expect(fromLegacy({ nothing: true }, NOW)).toBeUndefined();
});

test("enriches own tapeTakes with event title and tags, and resolves Archive covers and transcript quotes while offline", async () => {
  const dev = start(podcastApp, {
    city: CITY,
    me: "did:zu:ada",
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
  });
  dev.office("coordinator", ["did:zu:bob"]);
  const coverBytes = utf8("PNG-COVER");
  const { cid: coverCid } = await dev.ctx.files.put(coverBytes, "image/png");
  const trCid = "bafkreipodtranscript01";
  dev.files.set(trCid, {
    bytes: utf8(JSON.stringify({ segs: [{ t: 32_000, d: 5_000, sp: "S1", text: "声音剪辑完全在浏览器本机完成。" }] })),
    type: "application/json",
    state: "sent",
  });

  dev.seed("did:zu:bob", {
    type: "ev/event",
    key: "ev-pod",
    to: CITY,
    at: NOW - 80_000,
    body: {
      title: "声音工作坊",
      start: NOW - 70_000,
      end: NOW - 60_000,
      place: "录音间",
      about: "现场对谈",
      tags: ["声音", "工作坊"],
    },
  });
  dev.seed("did:zu:ada", {
    type: "tape/take",
    key: "take-ws",
    to: CITY,
    at: NOW - 50_000,
    body: {
      event: "did:zu:bob~ev-pod",
      title: "工作坊主音轨",
      start: NOW - 68_000,
      parts: [{ n: 0, file: "bafkreiwspart0", mime: "audio/webm", size: 64_000, t0: 0, dur: 120_000, lv: "4685" }],
      marks: [{ at: 32_500, text: "核心观点" }],
      speakers: [{ sp: "S1", name: "Ada" }],
      text: { file: trCid, size: 128 },
    },
  });
  dev.seed("did:zu:bob", {
    type: "arc/file",
    key: "cover-pic",
    to: CITY,
    at: NOW - 45_000,
    body: {
      kind: "image",
      title: "录音间合照",
      file: { cid: coverCid, type: "image/png", size: coverBytes.byteLength },
      event: "did:zu:bob~ev-pod",
    },
  });
  dev.seed("did:zu:ada", {
    type: "arc/item",
    key: "priv-outline",
    to: CITY,
    at: NOW - 40_000,
    body: {
      kind: "note",
      title: "我的未公开采访提纲",
      text: "先留给自己做节目简介参考",
      event: "did:zu:bob~ev-pod",
      private: true,
    },
  });

  const model = dev.model<PodcastModel>("podcast");
  await dev.settle();
  dev.online(false);

  const snap = model.sources.studio.getSnapshot();
  expect(snap.tapeTakes).toHaveLength(1);
  expect(snap.tapeTakes[0]?.eventTitle).toBe("声音工作坊");
  expect(snap.tapeTakes[0]?.tags).toEqual(["声音", "工作坊"]);
  expect(snap.archiveMaterials?.some((m) => m.title === "录音间合照" && m.tags.includes("声音"))).toBe(true);
  expect(snap.privateMaterials?.map((m) => m.title)).toEqual(["我的未公开采访提纲"]);

  const picked = await model.pickArchiveCover?.(coverCid, "image/png");
  expect(picked?.cid).toBe(coverCid);
  expect(picked?.size).toBe(coverBytes.byteLength);

  const quotes = await model.loadTapeQuotes?.("arc:did:zu:ada~take-ws");
  expect(quotes?.[0]).toMatchObject({
    timeLabel: "00:32",
    speaker: "Ada",
    marked: true,
  });
});
