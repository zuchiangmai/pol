import { checkUnit, unwrapOutcome } from "@pol/app-kit";
import { type FakeService, failure, start } from "@pol/app-kit/testing";
import { bodyCid, type Header, recordCid, utf8, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as podcastApp from "../src/index.ts";
import { fromLegacy } from "../src/legacy.ts";
import type { AddedSound, PodcastModel } from "../src/model.ts";
import { podEpisodesUnit, podFormsUnit, podMaterialsUnit, podShowsUnit, podSpacesUnit, podTapeUnit } from "../src/units.ts";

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

  const id = (await unwrapOutcome(model.commands.create.run({}))).id;
  await unwrapOutcome(
    model.commands.importAudio.run({ id, sounds: [sound("host.wav", 60_000), sound("guest.wav", 59_700, -300)], as: "session" }),
  );
  let d = model.sources.studio.getSnapshot().drafts[0];
  if (!d) throw new Error("no draft");
  expect(d.sessions).toHaveLength(1);
  expect(d.assets.map((a) => [a.name, a.offsetMs])).toEqual([
    ["host.wav", 300],
    ["guest.wav", 0],
  ]);
  expect(d.clips.map((c) => [c.fromMs, c.toMs])).toEqual([[0, 60_300]]);
  expect(d.chapters.map((c) => [c.title, c.atMs])).toEqual([["开场", 5_300]]);
  expect([...dev.files.values()].every((f) => f.state === "pending")).toBe(true);
  expect(dev.kept.has(`pod/draft\u0000${id}`)).toBe(true);

  await unwrapOutcome(model.commands.edit.run({ id, op: "cut", fromMs: 10_000, toMs: 20_000 }));
  d = model.sources.studio.getSnapshot().drafts[0];
  expect(d?.clips.map((c) => [c.fromMs, c.toMs])).toEqual([
    [0, 10_000],
    [20_000, 60_300],
  ]);
  expect(model.sources.studio.getSnapshot().history[id]).toEqual({ undo: 2, redo: 0 });
  await unwrapOutcome(model.commands.undo.run({ id }));
  expect(model.sources.studio.getSnapshot().drafts[0]?.clips).toHaveLength(1);
  expect(model.sources.studio.getSnapshot().history[id]).toEqual({ undo: 1, redo: 1 });
  await unwrapOutcome(model.commands.redo.run({ id }));
  expect(model.sources.studio.getSnapshot().drafts[0]?.clips).toHaveLength(2);

  await unwrapOutcome(
    model.commands.update.run({
      id,
      title: "把录音室装进手机",
      episodeNumber: 12,
      exportFormat: "wav",
      exportStereo: false,
      exportLufs: -14,
      exportChapters: true,
      exportTags: true,
    }),
  );
  d = model.sources.studio.getSnapshot().drafts[0];
  expect([d?.title, d?.episodeNumber, d?.export.lufs]).toEqual(["把录音室装进手机", 12, -14]);
  await expect(
    unwrapOutcome(
      model.commands.update.run({
        id,
        exportFormat: "wav",
        exportStereo: false,
        exportLufs: -20,
        exportChapters: true,
        exportTags: true,
      }),
    ),
  ).rejects.toThrow();

  const made = { at: NOW, format: "wav", size: 4, durationMs: 50_300, lufsTenths: -161, peakTenths: -12, chapters: 1, from: NOW } as const;
  await unwrapOutcome(model.commands.recordExport.run({ id, ...made, bytes: new Uint8Array([1, 2, 3, 4]), mime: "audio/wav" }));
  const last = model.sources.studio.getSnapshot().drafts[0]?.lastExport;
  expect([last?.lufsTenths, last?.peakTenths, last?.cid !== ""]).toEqual([-161, -12, true]);

  await unwrapOutcome(model.commands.bin.run({ id }));
  expect(model.sources.studio.getSnapshot().drafts).toEqual([]);
  expect(model.sources.studio.getSnapshot().binned.map((x) => x.id)).toEqual([id]);
  await unwrapOutcome(model.commands.bin.run({ id, restore: true }));
  await unwrapOutcome(model.commands.remove.run({ id }));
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
  const id = (await unwrapOutcome(model.commands.create.run({}))).id;
  await unwrapOutcome(model.commands.importTape.run({ id, takeKey: "take-field" }));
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

  const picked = await unwrapOutcome(model.commands.pickArchiveCover.run({ cid: coverCid, mime: "image/png" }));
  expect(picked.cid).toBe(coverCid);
  expect(picked.size).toBe(coverBytes.byteLength);

  const quotes = (await unwrapOutcome(model.commands.loadTapeQuotes.run({ itemId: "arc:did:zu:ada~take-ws" }))).quotes;
  expect(quotes[0]).toMatchObject({
    timeLabel: "00:32",
    speaker: "Ada",
    marked: true,
  });
});

function mp3Sound(name = "talk.mp3", durationMs = 20_000): AddedSound {
  return {
    name,
    source: "file",
    bytes: utf8("MP3DATA"),
    mime: "audio/mpeg",
    durationMs,
    peaks: [10, 40, 20],
    offsetMs: 0,
    cues: [],
  };
}

test("startTranscript polls svc.stt >30 rounds without timing out, merges chunk offsets, and reacts to services/changed", async () => {
  let polls = 0;
  const stt: FakeService = async (call, input) => {
    if (call === "start") {
      const n = String((input.audio as Uint8Array).byteLength);
      return { job: `job-${n}` };
    }
    if (call === "get") {
      polls += 1;
      const id = String(input.job);
      if (id === "job-6" && polls <= 35) return { done: false };
      if (id === "job-6") {
        return {
          done: true,
          text: "大家好。",
          tokens: [
            { text: "大", start: 100, end: 400, speaker: "1" },
            { text: "家", start: 400, end: 700, speaker: "1" },
            { text: "好", start: 700, end: 1000, speaker: "1" },
            { text: "。", start: 1000, end: 1100, speaker: "1" },
          ],
        };
      }
      return {
        done: true,
        text: "第二段。",
        tokens: [
          { text: "第", start: 200, end: 500, speaker: "2" },
          { text: "二", start: 500, end: 800, speaker: "2" },
          { text: "段", start: 800, end: 1100, speaker: "2" },
          { text: "。", start: 1100, end: 1200, speaker: "2" },
        ],
      };
    }
    return {};
  };

  const dev = start(podcastApp, { city: CITY, me: "did:zu:ada", now: NOW });
  const model = dev.model<PodcastModel>("podcast");
  await dev.settle();
  expect(model.sources.studio.getSnapshot().sttAvailable).toBe(false);

  dev.serve("stt", stt);
  await dev.settle();
  expect(model.sources.studio.getSnapshot().sttAvailable).toBe(true);

  const id = (await unwrapOutcome(model.commands.create.run({}))).id;
  await unwrapOutcome(model.commands.importAudio.run({ id, sounds: [mp3Sound()], as: "session" }));
  const session = model.sources.studio.getSnapshot().drafts.find((d) => d.id === id)?.sessions[0]?.id ?? "";

  await unwrapOutcome(
    model.commands.startTranscript.run({
      id,
      chunks: [
        { session, startMs: 0, bytes: utf8("chunk1"), mime: "audio/mpeg" },
        { session, startMs: 600_000, bytes: utf8("chunk22"), mime: "audio/mpeg" },
      ],
      lang: "zh",
    }),
  );
  for (let i = 0; i < 45; i++) await dev.settle();

  const draft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === id);
  expect(polls).toBeGreaterThan(30);
  expect(draft?.transcriptJob).toBeUndefined();
  expect(draft?.transcript?.lang).toBe("zh");
  expect(draft?.transcript?.segs.map((s) => [s.speaker, s.fromMs, s.toMs, s.text])).toEqual([
    ["1", 100, 1100, "大家好。"],
    ["2", 600_200, 601_200, "第二段。"],
  ]);

  dev.dispose();
});

test("pending svc.stt job resumes seamlessly across page reload without restarting", async () => {
  let polls = 0;
  const started: string[] = [];
  const makeStt =
    (finishAfter: number): FakeService =>
    async (call, _input) => {
      if (call === "start") {
        started.push(`chunk-${started.length + 1}`);
        return { job: "persisted-job-1" };
      }
      if (call === "get") {
        polls += 1;
        if (polls < finishAfter) return { done: false };
        return {
          done: true,
          text: "恢复成功。",
          tokens: [
            { text: "恢", start: 0, end: 300, speaker: "1" },
            { text: "复", start: 300, end: 600, speaker: "1" },
            { text: "。", start: 600, end: 700, speaker: "1" },
          ],
        };
      }
      return {};
    };

  const dev1 = start(podcastApp, { city: CITY, me: "did:zu:ada", now: NOW, services: { stt: makeStt(999) } });
  const m1 = dev1.model<PodcastModel>("podcast");
  await dev1.settle();
  const id = (await unwrapOutcome(m1.commands.create.run({}))).id;
  await unwrapOutcome(m1.commands.importAudio.run({ id, sounds: [mp3Sound()], as: "session" }));
  const session = m1.sources.studio.getSnapshot().drafts.find((d) => d.id === id)?.sessions[0]?.id ?? "";

  await unwrapOutcome(m1.commands.startTranscript.run({ id, chunks: [{ session, startMs: 0, bytes: utf8("audio"), mime: "audio/mpeg" }] }));
  await dev1.settle();
  expect(m1.sources.studio.getSnapshot().drafts.find((d) => d.id === id)?.transcriptJob?.jobId).toBe("persisted-job-1");
  dev1.dispose();

  let capturedCtx: Parameters<typeof podcastApp.apply>[0] | undefined;
  const dev2 = start(
    {
      inject: podcastApp.inject,
      grants: podcastApp.grants,
      apply(ctx: Parameters<typeof podcastApp.apply>[0]) {
        capturedCtx = ctx;
      },
    },
    { city: CITY, me: "did:zu:ada", now: NOW + 15_000, services: { stt: makeStt(polls + 2) } },
  );
  for (const [k, value] of dev1.kept.entries()) {
    const sep = k.indexOf("\u0000");
    await dev2.ctx.data.write(k.slice(0, sep), k.slice(sep + 1), value);
  }
  for (const [cid, file] of dev1.files.entries()) dev2.files.set(cid, { ...file });
  if (capturedCtx) podcastApp.apply(capturedCtx);
  const m2 = dev2.model<PodcastModel>("podcast");
  for (let i = 0; i < 12; i++) await dev2.settle();

  expect(started).toEqual(["chunk-1"]);
  const recovered = m2.sources.studio.getSnapshot().drafts.find((d) => d.id === id);
  expect(recovered?.transcriptJob).toBeUndefined();
  expect(recovered?.transcript?.segs.map((s) => s.text)).toEqual(["恢复。"]);
  dev2.dispose();
});

test("svc.stt handles offline retries preserving jobId, gone errors, cancelTranscript, and hangHost readiness", async () => {
  let online = false;
  const sttOfflineThenOk: FakeService = async (call) => {
    if (call === "start") return { job: "j-offline" };
    if (call === "get") {
      if (!online) throw failure("offline", "offline", "svc.stt", "get");
      return { done: true, text: "恢复连接。", tokens: [{ text: "在线。", start: 0, end: 500, speaker: "1" }] };
    }
    return {};
  };

  const dev = start(podcastApp, { city: CITY, me: "did:zu:ada", now: NOW, services: { stt: sttOfflineThenOk } });
  const m = dev.model<PodcastModel>("podcast");
  await dev.settle();
  const id = (await unwrapOutcome(m.commands.create.run({}))).id;
  await unwrapOutcome(m.commands.importAudio.run({ id, sounds: [mp3Sound()], as: "session" }));
  const session = m.sources.studio.getSnapshot().drafts.find((d) => d.id === id)?.sessions[0]?.id ?? "";

  await unwrapOutcome(m.commands.startTranscript.run({ id, chunks: [{ session, startMs: 0, bytes: utf8("audio"), mime: "audio/mpeg" }] }));
  for (let i = 0; i < 8; i++) await dev.settle();

  const failedDraft = m.sources.studio.getSnapshot().drafts.find((d) => d.id === id);
  expect(failedDraft?.transcriptJob?.status).toBe("failed");
  expect(failedDraft?.transcriptJob?.jobId).toBe("j-offline");

  online = true;
  await unwrapOutcome(m.commands.resumeTranscript.run({ id }));
  for (let i = 0; i < 6; i++) await dev.settle();
  expect(
    m.sources.studio
      .getSnapshot()
      .drafts.find((d) => d.id === id)
      ?.transcript?.segs.map((s) => s.text),
  ).toEqual(["在线。"]);

  dev.serve("stt", async (call) => {
    if (call === "start") return { job: "j-gone" };
    throw failure("gone", "gone", "svc.stt", "get");
  });
  await unwrapOutcome(m.commands.startTranscript.run({ id, chunks: [{ session, startMs: 0, bytes: utf8("audio"), mime: "audio/mpeg" }] }));
  for (let i = 0; i < 6; i++) await dev.settle();
  expect(m.sources.studio.getSnapshot().drafts.find((d) => d.id === id)?.transcriptJob?.status).toBe("failed");

  await unwrapOutcome(m.commands.cancelTranscript.run({ id }));
  expect(m.sources.studio.getSnapshot().drafts.find((d) => d.id === id)?.transcriptJob).toBeUndefined();
  dev.dispose();

  let hungCtx: Parameters<typeof podcastApp.apply>[0] | undefined;
  const hung = start(
    {
      inject: podcastApp.inject,
      grants: podcastApp.grants,
      apply(ctx: Parameters<typeof podcastApp.apply>[0]) {
        hungCtx = ctx;
      },
    },
    { city: CITY, me: "did:zu:ada", now: NOW, offline: true, hangHost: true },
  );
  const pendingDraft: ValueMap = {
    v: 2,
    id: "d-pending",
    title: "Pending",
    about: "",
    episodeNumber: 0,
    assets: [],
    sessions: [{ id: session, at: NOW, durationMs: 20_000 }],
    clips: [{ id: "c1", session, fromMs: 0, toMs: 20_000 }],
    music: [],
    mutes: [],
    chapters: [],
    export: { format: "mp3", stereo: false, lufs: -16, chapters: true, tags: true },
    transcriptJob: {
      status: "pending",
      session,
      jobId: "j-hung",
      chunkIndex: 0,
      totalChunks: 1,
      chunkStartMs: 0,
      startedAt: NOW,
    },
    editedAt: NOW,
    updatedAt: NOW,
  };
  await hung.ctx.data.write("pod/draft", "d-pending", pendingDraft);
  if (hungCtx) podcastApp.apply(hungCtx);
  await hung.settle();
  expect(hung.model<PodcastModel>("podcast").sources.studio.getSnapshot().loaded).toBe(true);
  hung.dispose();

  let lateCtx: Parameters<typeof podcastApp.apply>[0] | undefined;
  const late = start(
    {
      inject: podcastApp.inject,
      grants: podcastApp.grants,
      apply(ctx: Parameters<typeof podcastApp.apply>[0]) {
        lateCtx = ctx;
      },
    },
    { city: CITY, me: "did:zu:ada", now: NOW },
  );
  await late.ctx.data.write("pod/draft", "d-pending", pendingDraft);
  if (lateCtx) podcastApp.apply(lateCtx);
  await late.settle();
  expect(
    late
      .model<PodcastModel>("podcast")
      .sources.studio.getSnapshot()
      .drafts.find((d) => d.id === "d-pending")?.transcriptJob?.status,
  ).toBe("pending");

  late.serve("stt", async (call) => {
    if (call === "get") return { done: true, text: "服务上线恢复。", tokens: [{ text: "上线恢复。", start: 0, end: 500, speaker: "1" }] };
    return {};
  });
  for (let i = 0; i < 6; i++) await late.settle();
  expect(
    late
      .model<PodcastModel>("podcast")
      .sources.studio.getSnapshot()
      .drafts.find((d) => d.id === "d-pending")
      ?.transcript?.segs.map((s) => s.text),
  ).toEqual(["上线恢复。"]);
  late.dispose();
});

test("importTapeTake automatically populates draft transcript and speaker names from ZuTalk take", async () => {
  const dev = start(podcastApp, { city: CITY, me: "did:zu:ada", now: NOW });
  const trCid = "bafkreitapetext001";
  dev.files.set(trCid, {
    bytes: utf8(
      JSON.stringify({
        segs: [
          { t: 1000, d: 2000, sp: "S1", text: "今天录制第一期。" },
          { t: 4000, d: 2500, sp: "S2", text: "声音听起来很清楚。" },
        ],
      }),
    ),
    type: "application/json",
    state: "sent",
  });
  dev.seed("did:zu:ada", {
    type: "tape/take",
    key: "take-tr",
    to: CITY,
    at: NOW - 10_000,
    body: {
      event: "",
      title: "双人访谈",
      start: NOW - 30_000,
      parts: [{ n: 0, file: "bafkreitapeaud01", mime: "audio/webm", size: 2000, t0: 0, dur: 12_000, lv: "" }],
      marks: [],
      speakers: [
        { sp: "S1", name: "阿泽" },
        { sp: "S2", name: "林溪" },
      ],
      text: { file: trCid, size: 120 },
    },
  });

  const m = dev.model<PodcastModel>("podcast");
  await dev.settle();
  const id = (await unwrapOutcome(m.commands.create.run({}))).id;
  await unwrapOutcome(m.commands.importTape.run({ id, takeKey: "take-tr" }));

  const draft = m.sources.studio.getSnapshot().drafts.find((d) => d.id === id);
  expect(draft?.transcript?.speakers).toEqual({ S1: "阿泽", S2: "林溪" });
  expect(draft?.transcript?.segs.map((s) => [s.speaker, s.fromMs, s.toMs, s.text])).toEqual([
    ["S1", 1000, 3000, "今天录制第一期。"],
    ["S2", 4000, 6500, "声音听起来很清楚。"],
  ]);
  dev.dispose();
});

test("podSpacesUnit and podFormsUnit are order-invariant and studio bookRoom / cancelRoomBooking work offline, under hangHost, and reject conflicts", async () => {
  const cityView = {
    did: CITY,
    label: "本城",
    me: "did:zu:ada",
    resident: true,
    roles: ["coordinator"] as const,
    residents: ["did:zu:ada", CITY],
    holders: { coordinator: [CITY], curator: [], inviter: [] },
    loaded: true,
  };
  const checkedSpaces = checkUnit(
    podSpacesUnit(CITY),
    [
      makeRecord(CITY, "space/item", "sp-pod", NOW - 10_000, {
        name: "101 播客间",
        kind: "room",
        rule: "direct",
        screenForm: "space-screen:podcast",
      }),
    ],
    [makeRecord("did:zu:ada", "other/kind", "x", NOW, { ok: true })],
  );
  expect(checkedSpaces.fold(cityView).spaces.map((s) => s.id)).toEqual(["sp-pod"]);

  const checkedForms = checkUnit(
    podFormsUnit(CITY),
    [
      makeRecord("did:zu:ada", "form/entry", "en1", NOW - 5_000, {
        form: "space-screen:podcast",
        target: "did:zu:ada~h1",
        at: NOW - 5_000,
        answers: { topic: "对谈" },
      }),
    ],
    [makeRecord("did:zu:ada", "other/kind", "x", NOW, { ok: true })],
  );
  expect(checkedForms.fold(cityView).entries).toHaveLength(1);

  const HOUR = 3_600_000;
  const dev = start(podcastApp, {
    city: CITY,
    me: "did:zu:ada",
    residents: ["did:zu:ada", "did:zu:coord"],
    now: NOW,
    hangHost: true,
    offline: true,
  });
  dev.office("coordinator", ["did:zu:coord"]);
  dev.seed("did:zu:coord", {
    type: "space/item",
    key: "sp-pod",
    to: CITY,
    at: NOW - 4 * HOUR,
    body: {
      name: "101 播客间",
      kind: "room",
      rule: "direct",
      screenForm: "space-screen:podcast",
      order: 0,
    },
  });
  dev.seed("did:zu:coord", {
    type: "space/item",
    key: "sp-hall",
    to: CITY,
    at: NOW - 4 * HOUR,
    body: {
      name: "大客厅",
      kind: "hall",
      rule: "direct",
      order: 1,
    },
  });
  dev.seed("did:zu:coord", {
    type: "space/hold",
    key: "h-busy",
    to: CITY,
    at: NOW - 3 * HOUR,
    body: {
      space: "sp-pod",
      start: NOW + HOUR,
      end: NOW + 2 * HOUR,
      title: "已有排期",
    },
  });
  dev.seed("did:zu:coord", {
    type: "space/review",
    key: "did:zu:coord~h-busy",
    to: CITY,
    at: NOW - 3 * HOUR + 10_000,
    body: { ok: true },
  });
  dev.seed("did:zu:bob", {
    type: "space/hold",
    key: "h-bob",
    to: CITY,
    at: NOW - 2 * HOUR,
    body: {
      space: "sp-pod",
      start: NOW + 5 * HOUR,
      end: NOW + 6 * HOUR,
      title: "他人预约",
      from: "podcast",
      screen: true,
    },
  });

  const m = dev.model<PodcastModel>("podcast");
  await dev.settle();
  const initialSnap = m.sources.studio.getSnapshot();
  expect(initialSnap.room?.spaces.map((s) => s.id)).toEqual(["sp-pod"]);

  await expect(
    unwrapOutcome(
      m.commands.bookRoom.run({
        spaceId: "sp-pod",
        start: NOW + HOUR,
        end: NOW + 2 * HOUR,
        title: "冲突时段",
        answers: { topic: "主题", background: "背景" },
      }),
    ),
  ).rejects.toThrow("Conflicts with");

  await expect(
    unwrapOutcome(
      m.commands.bookRoom.run({
        spaceId: "sp-pod",
        start: NOW + 3 * HOUR,
        end: NOW + 4 * HOUR,
        title: "缺项",
        answers: { topic: "主题", background: "" },
      }),
    ),
  ).rejects.toThrow();

  const booked = await unwrapOutcome(
    m.commands.bookRoom.run({
      spaceId: "sp-pod",
      start: NOW + 3 * HOUR,
      end: NOW + 4 * HOUR,
      title: "第 13 期现场录音",
      answers: {
        topic: "本地优先协议",
        background: "主播阿泽与嘉宾林溪",
        outline: "https://example.org/outline",
        equipment: "双动圈话筒",
        contact: { channel: "Telegram", value: "@ada_pod" },
      },
    }),
  );
  expect(booked.holdId).toContain("did:zu:ada~");

  await dev.settle();
  const snapAfterBook = m.sources.studio.getSnapshot();
  expect(snapAfterBook.room?.mine).toHaveLength(1);
  expect(snapAfterBook.room?.mine[0]?.hold).toMatchObject({
    id: booked.holdId,
    standing: "wait",
    screen: true,
    from: "podcast",
    pending: true,
  });
  expect(snapAfterBook.room?.mine[0]?.entry?.answers).toEqual({
    topic: "本地优先协议",
    background: "主播阿泽与嘉宾林溪",
    outline: "https://example.org/outline",
    equipment: "双动圈话筒",
    contact: { channel: "Telegram", value: "@ada_pod" },
  });

  await expect(unwrapOutcome(m.commands.cancelRoomBooking.run({ holdId: "did:zu:bob~h-bob" }))).rejects.toThrow(
    "You can only cancel your own bookings.",
  );

  await unwrapOutcome(m.commands.cancelRoomBooking.run({ holdId: booked.holdId }));
  await dev.settle();
  expect(m.sources.studio.getSnapshot().room?.mine).toHaveLength(0);
  dev.dispose();

  const anon = start(podcastApp, {
    city: CITY,
    me: "",
    residents: ["did:zu:coord"],
    now: NOW,
  });
  anon.office("coordinator", ["did:zu:coord"]);
  anon.seed("did:zu:coord", {
    type: "space/item",
    key: "sp-pod",
    to: CITY,
    at: NOW - 4 * HOUR,
    body: {
      name: "101 播客间",
      kind: "room",
      rule: "direct",
      screenForm: "space-screen:podcast",
    },
  });
  const anonModel = anon.model<PodcastModel>("podcast");
  await anon.settle();
  await expect(
    unwrapOutcome(
      anonModel.commands.bookRoom.run({
        spaceId: "sp-pod",
        start: NOW + HOUR,
        end: NOW + 2 * HOUR,
        title: "访客提交",
        answers: { topic: "主题", background: "背景" },
      }),
    ),
  ).rejects.toThrow();
  expect(anon.askedForIdentity).toBeGreaterThan(0);
  anon.dispose();
});

test("studio preserves workKind on picker materials, loads quotes for Replay decks, and hydrates arc/article manuscript text", async () => {
  const hourMs = 3_600_000;
  const dev = start(podcastApp, {
    city: CITY,
    me: "did:zu:ada",
    residents: ["did:zu:ada"],
    now: NOW,
  });
  const evRef = "did:zu:ada~ev-talk";
  dev.seed("did:zu:ada", {
    type: "ev/event",
    key: "ev-talk",
    to: CITY,
    at: NOW - 4 * hourMs,
    body: { title: "Night Talk", start: NOW - 3 * hourMs, end: NOW - 2 * hourMs, place: "Hall", about: "" },
  });
  const trBytes = utf8(JSON.stringify({ segs: [{ t: 2000, d: 1000, sp: "1", text: "Replay quote from transcript." }] }));
  dev.files.set("cid-take-tr", { bytes: trBytes, type: "application/json", state: "sent" });
  dev.seed("did:zu:ada", {
    type: "tape/take",
    key: "take-1",
    to: CITY,
    at: NOW - 3 * hourMs,
    body: {
      event: evRef,
      title: "Talk Audio",
      start: NOW - 3 * hourMs,
      parts: [{ n: 0, file: "cid-audio-part", size: 100, t0: 0, dur: 60_000, mime: "audio/webm", lv: "456" }],
      text: { file: "cid-take-tr", size: trBytes.length },
      marks: [{ at: 2000, text: "Key point" }],
    },
  });
  dev.seed("did:zu:ada", {
    type: "arc/deck",
    key: "replay-1",
    to: CITY,
    at: NOW - 2 * hourMs,
    body: {
      title: "Night Talk Slides",
      pages: 3,
      files: [{ cid: "cid-slides", type: "application/pdf", size: 200 }],
      take: "did:zu:ada~take-1",
      event: evRef,
    },
  });
  const recapJson = utf8(
    JSON.stringify({
      lang: "en",
      title: "Night Talk Recap",
      subtitle: "A smaller experiment",
      lead: "Concise synthesis lead from the talk.",
      sections: [{ slide: 0, t: 0, title: "Section One", paragraphs: [{ t: 0, text: "Detailed paragraph body." }] }],
    }),
  );
  dev.files.set("cid-recap-body", { bytes: recapJson, type: "application/json", state: "sent" });
  dev.seed("did:zu:ada", {
    type: "arc/article",
    key: "night-recap:en",
    to: CITY,
    at: NOW - hourMs,
    body: {
      kind: "recap",
      work: "night-recap",
      title: "Night Talk Recap",
      event: evRef,
      lang: "en",
      file: "cid-recap-body",
      size: recapJson.length,
    },
  });

  const m = dev.model<PodcastModel>("podcast");
  await dev.settle();
  m.sources.studio.getSnapshot();
  for (let i = 0; i < 6; i++) await dev.settle();

  const mats = m.sources.studio.getSnapshot().archiveMaterials ?? [];
  const replay = mats.find((x) => x.workKind === "replay");
  const recap = mats.find((x) => x.workKind === "recap");
  expect(replay).toMatchObject({ kind: "file", workKind: "replay", tapeKey: "take-1" });
  expect(recap).toMatchObject({
    kind: "text",
    workKind: "recap",
    excerpt: "Concise synthesis lead from the talk.",
  });
  expect(recap?.fullText).toContain("A smaller experiment\n\nConcise synthesis lead from the talk.");
  expect(recap?.fullText).toContain("Detailed paragraph body.");

  const quotesOut = await unwrapOutcome(m.commands.loadTapeQuotes.run({ itemId: replay?.id ?? "" }));
  expect(quotesOut.quotes.some((q) => q.text.includes("Replay quote from transcript."))).toBe(true);
  dev.dispose();
});
