// The clip model: cutting, restoring, splitting and moving keep every moment of
// a session at most once, and chapters and mutes follow the edits.

import { expect, test } from "vitest";
import {
  applyEdit,
  chapterTimes,
  cut,
  cutPoints,
  episodeLength,
  episodeTimeOf,
  locate,
  restore,
  sessionRanges,
  split,
} from "../src/edit.ts";
import type { Clip, EpisodeDraft } from "../src/model.ts";

const ids = (): (() => string) => {
  let n = 0;
  return () => `n${++n}`;
};
const one = (len: number, session = "s1"): Clip[] => [{ id: "c1", session, fromMs: 0, toMs: len }];
const ranges = (clips: readonly Clip[]): [string, number, number][] => clips.map((c) => [c.session, c.fromMs, c.toMs]);

function draft(clips: Clip[]): EpisodeDraft {
  return {
    v: 2,
    id: "d",
    title: "",
    about: "",
    episodeNumber: 0,
    assets: [
      {
        id: "a1",
        name: "host.wav",
        kind: "voice",
        speaker: "",
        session: "s1",
        offsetMs: 0,
        source: "file",
        cid: "c",
        mime: "audio/wav",
        size: 1,
        durationMs: 60_000,
        peaks: [],
        muted: false,
      },
      {
        id: "a2",
        name: "guest.wav",
        kind: "voice",
        speaker: "",
        session: "s1",
        offsetMs: 300,
        source: "file",
        cid: "d",
        mime: "audio/wav",
        size: 1,
        durationMs: 59_700,
        peaks: [],
        muted: false,
      },
    ],
    sessions: [{ id: "s1", at: 0, durationMs: 60_000 }],
    clips,
    music: [],
    mutes: [],
    chapters: [],
    export: { format: "wav", stereo: false, lufs: -16, chapters: true, tags: true },
    editedAt: 0,
    updatedAt: 0,
  };
}

test("cutting removes the stretch and the rest closes up", () => {
  const after = cut(one(60_000), 10_000, 25_000, ids());
  expect(ranges(after)).toEqual([
    ["s1", 0, 10_000],
    ["s1", 25_000, 60_000],
  ]);
  expect(episodeLength(after)).toBe(45_000);
  expect(cutPoints(after)).toEqual([{ atMs: 10_000, index: 1, removedMs: 15_000 }]);
});

test("cutting across several clips, from either end, takes only what was selected", () => {
  const twice = cut(cut(one(60_000), 10_000, 20_000, ids()), 15_000, 5_000, ids());
  // After the first cut, episode 5..15 s is session 5..10 s and 20..25 s.
  expect(ranges(twice)).toEqual([
    ["s1", 0, 5_000],
    ["s1", 25_000, 60_000],
  ]);
});

test("two tracks of one session are one clip: cutting never plays a moment twice", () => {
  // The bug of 0.1.x: two overlapping transcript units played the recording twice over.
  const after = cut(one(30_000), 0, 0, ids());
  expect(episodeLength(after)).toBe(30_000);
});

test("restoring a cut puts the stretch back; it refuses when that stretch plays elsewhere", () => {
  const after = cut(one(60_000), 10_000, 25_000, ids());
  expect(ranges(restore(after, 10_000))).toEqual([["s1", 0, 60_000]]);
  // Too far from the join: nothing happens.
  expect(ranges(restore(after, 30_000))).toEqual(ranges(after));
  // The removed stretch was placed elsewhere: restoring would play it twice.
  const placed: Clip[] = [...after, { id: "x", session: "s1", fromMs: 12_000, toMs: 14_000 }];
  expect(ranges(restore(placed, 10_000))).toEqual(ranges(placed));
});

test("splitting makes a join that is not a cut", () => {
  const after = split(one(60_000), 20_000, ids());
  expect(ranges(after)).toEqual([
    ["s1", 0, 20_000],
    ["s1", 20_000, 60_000],
  ]);
  expect(cutPoints(after)).toEqual([]);
});

test("episode time and session time map both ways", () => {
  const clips = cut(one(60_000), 10_000, 25_000, ids());
  expect(locate(clips, 12_000)).toMatchObject({ index: 1, sessionMs: 27_000 });
  expect(locate(clips, 45_000)).toMatchObject({ index: 1, sessionMs: 60_000 });
  expect(episodeTimeOf(clips, "s1", 27_000)).toBe(12_000);
  expect(episodeTimeOf(clips, "s1", 15_000)).toBeUndefined();
  // The very end of the episode is a place too (a chapter added there).
  expect(episodeTimeOf(clips, "s1", 60_000)).toBe(45_000);
  expect(episodeTimeOf(clips, "s1", 10_000)).toBe(10_000);
  expect(sessionRanges(clips, 5_000, 15_000)).toEqual([
    { session: "s1", fromMs: 5_000, toMs: 10_000 },
    { session: "s1", fromMs: 25_000, toMs: 30_000 },
  ]);
});

test("chapters keep their moment: they move with the cut and are marked when it is gone", () => {
  let d = draft(one(60_000));
  let n = 0;
  const id = () => `id${++n}`;
  d = applyEdit(d, { op: "chapter", atMs: 30_000, title: "第二部分" }, id, 1);
  d = applyEdit(d, { op: "chapter", atMs: 12_000, title: "" }, id, 2);
  d = applyEdit(d, { op: "cut", fromMs: 10_000, toMs: 20_000 }, id, 3);
  expect(chapterTimes(d).map((c) => [c.chapter.title, c.atMs])).toEqual([
    ["第二部分", 20_000],
    ["", undefined],
  ]);
  expect(d.editedAt).toBe(3);
});

test("muting a stretch of one track follows that track's session time across clips", () => {
  let d = draft(cut(one(60_000), 10_000, 20_000, ids()));
  d = applyEdit(d, { op: "mute", asset: "a2", fromMs: 5_000, toMs: 15_000 }, ids(), 1);
  expect(d.mutes.map((m) => [m.asset, m.fromMs, m.toMs])).toEqual([
    ["a2", 5_000, 10_000],
    ["a2", 20_000, 25_000],
  ]);
});

test("removing a session's last track takes its clips and chapters with it", () => {
  let d = draft(one(60_000));
  d = applyEdit(d, { op: "chapter", atMs: 1000, title: "开场" }, ids(), 1);
  d = applyEdit(d, { op: "removeAsset", asset: "a1" }, ids(), 2);
  expect(d.clips).toHaveLength(1);
  d = applyEdit(d, { op: "removeAsset", asset: "a2" }, ids(), 3);
  expect(d.clips).toEqual([]);
  expect(d.chapters).toEqual([]);
  expect(d.sessions).toEqual([]);
});
