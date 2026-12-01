import { expect, test } from "vitest";
import { applyEdit, episodeLength } from "../src/edit.ts";
import type { Clip, EpisodeDraft, SttToken } from "../src/model.ts";
import {
  activeCuesOf,
  buildTranscriptSegs,
  distinctSpeakersOf,
  exportTranscriptSrt,
  exportTranscriptTxt,
  exportTranscriptVtt,
  segmentStatesOf,
  speakerNameOf,
} from "../src/transcript.ts";

const ids = (): (() => string) => {
  let n = 0;
  return () => `id${++n}`;
};

function draftOf(over: Partial<EpisodeDraft> = {}): EpisodeDraft {
  return {
    v: 2,
    id: "ep-1",
    title: "测试单集",
    about: "",
    episodeNumber: 1,
    assets: [
      {
        id: "a1",
        name: "host.mp3",
        kind: "voice",
        speaker: "阿泽",
        session: "s1",
        offsetMs: 0,
        source: "file",
        cid: "bafkreihost",
        mime: "audio/mpeg",
        size: 1000,
        durationMs: 20_000,
        peaks: [],
        muted: false,
      },
    ],
    sessions: [{ id: "s1", at: 0, durationMs: 20_000 }],
    clips: [{ id: "c1", session: "s1", fromMs: 0, toMs: 20_000 }],
    music: [],
    mutes: [],
    chapters: [],
    export: { format: "mp3", stereo: false, lufs: -16, chapters: true, tags: true },
    editedAt: 100,
    updatedAt: 100,
    ...over,
  };
}

test("buildTranscriptSegs groups Soniox tokens by speaker, sentence punctuation, and pauses without splitting words", () => {
  const tokens: SttToken[] = [
    { text: "大", start: 100, end: 300, speaker: "1" },
    { text: "家", start: 300, end: 500, speaker: "1" },
    { text: "好", start: 500, end: 700, speaker: "1" },
    { text: "，", start: 700, end: 750, speaker: "1" },
    { text: "欢", start: 1200, end: 1400, speaker: "1" },
    { text: "迎", start: 1400, end: 1600, speaker: "1" },
    { text: "收", start: 1600, end: 1800, speaker: "1" },
    { text: "听", start: 1800, end: 2000, speaker: "1" },
    { text: "。", start: 2000, end: 2100, speaker: "1" },
    { text: " Hello", start: 2200, end: 2600, speaker: "2" },
    { text: " world", start: 2600, end: 3000, speaker: "2" },
    { text: "!", start: 3000, end: 3100, speaker: "2" },
  ];
  const segs = buildTranscriptSegs("s1", 10_000, tokens, undefined, 4000, ids());
  expect(segs.map((s) => [s.speaker, s.fromMs, s.toMs, s.text])).toEqual([
    ["1", 10_100, 10_750, "大家好，"],
    ["1", 11_200, 12_100, "欢迎收听。"],
    ["2", 12_200, 13_100, "Hello world!"],
  ]);

  const fallback = buildTranscriptSegs("s1", 0, [], "整段转写文字", 5000, ids());
  expect(fallback.map((s) => [s.fromMs, s.toMs, s.text])).toEqual([[0, 5000, "整段转写文字"]]);
});

test("correctTranscript edits display text only without changing clips or editedAt", () => {
  const segs = [
    { id: "g1", session: "s1", fromMs: 1000, toMs: 4000, speaker: "1", text: "今天聊播克" },
    { id: "g2", session: "s1", fromMs: 4500, toMs: 8000, speaker: "2", text: "好的" },
  ];
  const d0 = draftOf({ transcript: { segs, speakers: { "1": "阿泽" } }, editedAt: 100, updatedAt: 100 });
  const d1 = applyEdit(d0, { op: "correctTranscript", segId: "g1", text: "今天聊播客" }, ids(), 500);
  expect(d1.transcript?.segs[0]?.text).toBe("今天聊播客");
  expect(d1.clips).toEqual(d0.clips);
  expect(d1.editedAt).toBe(100);
  expect(d1.updatedAt).toBe(500);
});

test("ignoreTranscript and deleteTranscript both cut clips non-destructively while staying visually distinct and recoverable", () => {
  const segs = [
    { id: "g1", session: "s1", fromMs: 1000, toMs: 4000, speaker: "1", text: "第一句" },
    { id: "g2", session: "s1", fromMs: 4000, toMs: 7000, speaker: "1", text: "口头语" },
    { id: "g3", session: "s1", fromMs: 7000, toMs: 12_000, speaker: "2", text: "第二句" },
  ];
  const d0 = draftOf({ transcript: { segs, speakers: {} } });

  const ignored = applyEdit(d0, { op: "ignoreTranscript", segIds: ["g2"] }, ids(), 200);
  expect(episodeLength(ignored.clips)).toBe(17_000);
  expect(ignored.editedAt).toBe(200);
  expect(ignored.ignoredSegs).toEqual(["g2"]);
  expect(segmentStatesOf(ignored).map((s) => [s.seg.id, s.state, s.episodeFromMs])).toEqual([
    ["g1", "active", 1000],
    ["g2", "ignored", undefined],
    ["g3", "active", 4000],
  ]);

  const deleted = applyEdit(ignored, { op: "deleteTranscript", segIds: ["g1"] }, ids(), 300);
  expect(episodeLength(deleted.clips)).toBe(14_000);
  expect(segmentStatesOf(deleted).map((s) => [s.seg.id, s.state, s.episodeFromMs])).toEqual([
    ["g1", "deleted", undefined],
    ["g2", "ignored", undefined],
    ["g3", "active", 1000],
  ]);

  const restoredOne = applyEdit(deleted, { op: "restoreTranscript", segIds: ["g2"] }, ids(), 400);
  expect(episodeLength(restoredOne.clips)).toBe(17_000);
  expect(restoredOne.ignoredSegs).toEqual([]);
  expect(segmentStatesOf(restoredOne).map((s) => [s.seg.id, s.state, s.episodeFromMs])).toEqual([
    ["g1", "deleted", undefined],
    ["g2", "active", 1000],
    ["g3", "active", 4000],
  ]);

  const restoredAll = applyEdit(restoredOne, { op: "restore", atMs: 1000 }, ids(), 500);
  expect(restoredAll.clips.map((c: Clip) => [c.fromMs, c.toMs])).toEqual([[0, 20_000]]);
  expect(segmentStatesOf(restoredAll).map((s) => [s.seg.id, s.state, s.episodeFromMs])).toEqual([
    ["g1", "active", 1000],
    ["g2", "active", 4000],
    ["g3", "active", 7000],
  ]);
});

test("renameSpeaker updates speaker display names without altering audio cuts, and exports TXT/SRT/VTT with shifted episode times", () => {
  const segs = [
    { id: "g1", session: "s1", fromMs: 1000, toMs: 4000, speaker: "1", text: "开场白" },
    { id: "g2", session: "s1", fromMs: 4000, toMs: 7000, speaker: "1", text: "要剪掉的一段" },
    { id: "g3", session: "s1", fromMs: 7000, toMs: 11_500, speaker: "2", text: "正文开始" },
  ];
  let d = draftOf({ transcript: { segs, speakers: {} } });
  d = applyEdit(d, { op: "renameSpeaker", speakerId: "1", name: "阿泽" }, ids(), 200);
  d = applyEdit(d, { op: "renameSpeaker", speakerId: "2", name: "林溪" }, ids(), 201);
  expect(d.editedAt).toBe(100);
  expect(distinctSpeakersOf(d)).toEqual(["1", "2"]);
  expect(speakerNameOf(d, "1", (n) => `说话人 ${n}`)).toBe("阿泽");

  d = applyEdit(d, { op: "deleteTranscript", segIds: ["g2"] }, ids(), 300);
  const cues = activeCuesOf(d);
  expect(cues.map((c) => [c.speaker, c.fromMs, c.toMs, c.text])).toEqual([
    ["阿泽", 1000, 4000, "开场白"],
    ["林溪", 4000, 8500, "正文开始"],
  ]);

  const txt = exportTranscriptTxt(d, (n) => `说话人 ${n}`);
  expect(txt).toContain("[00:01] 阿泽");
  expect(txt).toContain("开场白");
  expect(txt).not.toContain("要剪掉的一段");
  expect(txt).toContain("[00:04] 林溪");

  const srt = exportTranscriptSrt(d);
  expect(srt).toBe("1\n00:00:01,000 --> 00:00:04,000\n阿泽：开场白\n\n2\n00:00:04,000 --> 00:00:08,500\n林溪：正文开始\n");

  const vtt = exportTranscriptVtt(d);
  expect(vtt).toBe("WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v 阿泽>开场白\n\n00:00:04.000 --> 00:00:08.500\n<v 林溪>正文开始\n");
});

test("partial cuts, reordered clips, multi-session cues, and removeAsset cleanup stay synchronized", () => {
  const segs = [
    { id: "g1", session: "s1", fromMs: 1000, toMs: 4000, speaker: "1", text: "第一段前半与后半" },
    { id: "g2", session: "s1", fromMs: 5000, toMs: 9000, speaker: "1", text: "第一段结尾" },
    { id: "g3", session: "s2", fromMs: 500, toMs: 3500, speaker: "2", text: "第二段内容" },
  ];
  let d = draftOf({
    assets: [
      ...draftOf().assets,
      {
        id: "a2",
        name: "guest.mp3",
        kind: "voice",
        speaker: "林溪",
        session: "s2",
        offsetMs: 0,
        source: "file",
        cid: "bafkreiguest",
        mime: "audio/mpeg",
        size: 1000,
        durationMs: 5000,
        peaks: [],
        muted: false,
      },
    ],
    sessions: [
      { id: "s1", at: 0, durationMs: 10_000 },
      { id: "s2", at: 100, durationMs: 5000 },
    ],
    clips: [
      { id: "c1", session: "s1", fromMs: 0, toMs: 10_000 },
      { id: "c2", session: "s2", fromMs: 0, toMs: 5000 },
    ],
    transcript: { segs, speakers: {} },
    transcriptJob: {
      status: "pending",
      session: "s1",
      jobId: "j1",
      chunkIndex: 0,
      totalChunks: 1,
      chunkStartMs: 0,
      startedAt: 10,
    },
  });

  d = applyEdit(d, { op: "cut", fromMs: 2500, toMs: 4500 }, ids(), 200);
  d = applyEdit(d, { op: "move", clip: "c2", to: 0 }, ids(), 300);

  const states = segmentStatesOf(d);
  expect(states.find((s) => s.seg.id === "g1")?.state).toBe("active");

  const cues = activeCuesOf(d);
  expect(cues.map((c) => [c.segId, c.fromMs, c.toMs])).toEqual([
    ["g3", 500, 3500],
    ["g1", 6000, 7500],
    ["g2", 8000, 12_000],
  ]);

  const srtWithFallback = exportTranscriptSrt(d, (n) => `说话人 ${n}`);
  expect(srtWithFallback).toContain("1\n00:00:00,500 --> 00:00:03,500\n说话人 2：第二段内容");

  const cleaned = applyEdit(d, { op: "removeAsset", asset: "a1" }, ids(), 400);
  expect(cleaned.transcript?.segs.map((s) => s.id)).toEqual(["g3"]);
  expect(cleaned.transcriptJob).toBeUndefined();
});
