// Long pauses: found where every heard track of a session is quiet long enough, shortened as one step, and
// listed as open, done or not at all from the cut alone.

import { expect, test } from "vitest";
import { applyEdit, cutPoints } from "../src/edit.ts";
import type { EpisodeDraft } from "../src/model.ts";
import { findPauses, PAUSE_RULE, QUIET_LEVEL, quietAt, suggestionsOf } from "../src/pauses.ts";

const FRAME = 20;
/** One level per 20 ms frame: `talk` where a range lists it, quiet elsewhere. */
function wave(lengthMs: number, talk: readonly [number, number][]): number[] {
  return Array.from({ length: lengthMs / FRAME }, (_, f) => (talk.some(([a, b]) => f * FRAME >= a && f * FRAME < b) ? 40 : 1));
}

const voice = (id: string, muted = false) =>
  ({
    id,
    name: `${id}.wav`,
    kind: "voice",
    speaker: id,
    session: "s1",
    offsetMs: 0,
    source: "file",
    cid: `c-${id}`,
    mime: "audio/wav",
    size: 1,
    durationMs: 10_000,
    peaks: [],
    muted,
  }) as const;

function draftOf(over: Partial<EpisodeDraft> = {}): EpisodeDraft {
  return {
    v: 2,
    id: "d",
    title: "",
    about: "",
    episodeNumber: 0,
    assets: [voice("host"), voice("guest")],
    sessions: [{ id: "s1", at: 0, durationMs: 10_000 }],
    clips: [{ id: "c1", session: "s1", fromMs: 0, toMs: 10_000 }],
    music: [],
    mutes: [],
    chapters: [],
    export: { format: "mp3", stereo: false, lufs: -16, chapters: true, tags: true },
    editedAt: 0,
    updatedAt: 0,
    ...over,
  };
}

// The host speaks, then nobody for 2.5 s, then the guest, then the host speaks over a 1.2 s gap the guest leaves.
const WAVES = new Map([
  [
    "c-host",
    wave(10_000, [
      [500, 2000],
      [6000, 10_000],
    ]),
  ],
  [
    "c-guest",
    wave(10_000, [
      [4500, 6000],
      [7200, 8400],
    ]),
  ],
]);

test("a moment is quiet when every track heard is under the threshold, and when none is heard", () => {
  expect(quietAt([1, QUIET_LEVEL - 1])).toBe(true);
  expect(quietAt([1, QUIET_LEVEL + 20])).toBe(false);
  expect(quietAt([])).toBe(true);
});

test("a long pause is where both tracks are quiet long enough; the lead-in and the tail are not pauses", () => {
  expect(findPauses(draftOf(), WAVES, FRAME)).toEqual([{ session: "s1", fromMs: 2000, toMs: 4500 }]);
  // Shorter pauses count once the rule asks for less.
  expect(findPauses(draftOf({ pauseRule: { minMs: 1000, keepMs: 600 } }), WAVES, FRAME)?.length).toBe(1);
  // Still reading a track: nothing yet.
  expect(findPauses(draftOf(), new Map([["c-host", WAVES.get("c-host") ?? []]]), FRAME)).toBeUndefined();
});

test("a muted track, or a muted stretch of one, does not keep a pause from counting", () => {
  const talky = new Map([
    ...WAVES,
    [
      "c-guest",
      wave(10_000, [
        [2000, 4500],
        [4500, 6000],
      ]),
    ],
  ]);
  expect(findPauses(draftOf(), talky, FRAME)).toEqual([]);
  expect(findPauses(draftOf({ assets: [voice("host"), voice("guest", true)] }), talky, FRAME)?.[0]).toMatchObject({ fromMs: 2000 });
  const muted = draftOf({ mutes: [{ id: "m", asset: "guest", fromMs: 2000, toMs: 4500 }] });
  expect(findPauses(muted, talky, FRAME)?.[0]).toMatchObject({ fromMs: 2000, toMs: 4500 });
});

test("accepting shortens a pause to what the rule keeps, in one step; restoring opens it again; skipping hides it", () => {
  const draft = draftOf();
  const pauses = findPauses(draft, WAVES, FRAME) ?? [];
  const [open] = suggestionsOf(draft, pauses);
  expect(open).toMatchObject({ state: "open", atMs: 2000, inner: { fromMs: 2300, toMs: 4200 } });
  if (!open) throw new Error("no suggestion");

  let n = 0;
  const shortened = applyEdit(draft, { op: "shorten", spans: [open.inner] }, () => `x${n++}`, 1);
  expect(cutPoints(shortened.clips).map((c) => [c.atMs, c.removedMs])).toEqual([[2300, 1900]]);
  expect(suggestionsOf(shortened, pauses).map((s) => s.state)).toEqual(["done"]);

  const restored = applyEdit(shortened, { op: "restore", atMs: 2300 }, () => "y", 2);
  expect(suggestionsOf(restored, pauses).map((s) => s.state)).toEqual(["open"]);

  const skipped = applyEdit(draft, { op: "skipPauses", keys: [open.key] }, () => "z", 3);
  expect(suggestionsOf(skipped, pauses)).toEqual([]);
  expect(skipped.editedAt).toBe(draft.editedAt);
  expect(PAUSE_RULE).toEqual({ minMs: 1500, keepMs: 600 });
});
