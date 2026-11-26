// Drafts kept on this device by podcast 0.1.x (until 2026-11-26), converted
// to the clip model when the studio opens. The old draft kept the whole
// recording and marked transcript units `cut`; its kept stretches become clips.
// Removable once no device still holds a 0.1.x draft (the first load of 0.2
// rewrites every one of them).

import { s } from "@pol/app-kit";
import type { Asset, Chapter, Clip, EpisodeDraft, MuteSpan } from "./model.ts";

const Stored = s.object({ cid: s.string(200), hash: s.string(64), mime: s.string(80), size: s.int(), path: s.string(300) });

const OldTrack = s.object({
  id: s.string(64),
  label: s.string(80),
  speaker: s.string(60),
  source: s.oneOf("hardware", "mic", "file", "tape"),
  cid: s.string(200),
  mime: s.string(80),
  size: s.int(),
  durationMs: s.int(),
  offsetMs: s.int(),
  muted: s.boolean(),
  muteSpans: s.array(s.object({ id: s.string(64), startMs: s.int(), endMs: s.int() }), 100),
  peaks: s.array(s.int(), 240),
});

const OldUnit = s.object({ id: s.string(64), trackId: s.string(64), startMs: s.int(), endMs: s.int(), cut: s.boolean() });

export const OldDraftSchema = s.object({
  id: s.string(64),
  title: s.string(120),
  about: s.string(4000),
  episodeNumber: s.int(),
  cover: s.optional(Stored),
  tracks: s.array(OldTrack, 8),
  units: s.array(OldUnit, 2000),
  chapters: s.array(s.object({ id: s.string(64), startMs: s.int(), title: s.string(160) }), 200),
  updatedAt: s.int(),
});

type OldDraft = NonNullable<ReturnType<typeof parseOld>>;

function parseOld(value: unknown) {
  return OldDraftSchema.is(value) ? value : undefined;
}

/** The old seed drafts the studio made on its own: nothing the person did is in them. */
function isEmptySeed(old: OldDraft): boolean {
  return old.tracks.length === 0 && old.units.length === 0 && !old.cover && /^第 \d+ 期$/.test(old.title);
}

/** Session time [0, length) minus the stretches of units marked cut. */
function kept(length: number, cuts: readonly { startMs: number; endMs: number }[]): [number, number][] {
  const sorted = [...cuts].sort((a, b) => a.startMs - b.startMs);
  const out: [number, number][] = [];
  let at = 0;
  for (const c of sorted) {
    const from = Math.max(0, c.startMs);
    if (from > at) out.push([at, Math.min(from, length)]);
    at = Math.max(at, c.endMs);
  }
  if (at < length) out.push([at, length]);
  return out.filter(([a, b]) => b - a >= 20);
}

/** Converts an old draft, or undefined when the value is not one or holds nothing worth keeping. */
export function fromLegacy(value: unknown, now: number): EpisodeDraft | undefined {
  const old = parseOld(value);
  if (!old || isEmptySeed(old)) return undefined;
  const session = `s-${old.id}`.slice(0, 64);
  const shift = Math.min(0, ...old.tracks.map((t) => t.offsetMs));
  const assets: Asset[] = old.tracks.map((t) => ({
    id: t.id,
    name: t.label,
    kind: "voice",
    speaker: t.speaker,
    session,
    offsetMs: t.offsetMs - shift,
    source: t.source === "hardware" ? "file" : t.source,
    cid: t.cid,
    mime: t.mime,
    size: t.size,
    durationMs: t.durationMs,
    peaks: t.peaks,
    muted: t.muted,
  }));
  const length = Math.max(0, ...assets.map((a) => a.offsetMs + a.durationMs));
  // 0.1.x rendered the whole recording when every unit was cut; the conversion keeps what it played.
  const left =
    length > 0
      ? kept(
          length,
          old.units.filter((u) => u.cut),
        )
      : [];
  const spans: [number, number][] = length > 0 && left.length === 0 ? [[0, length]] : left;
  const clips: Clip[] = spans.map(([fromMs, toMs], i) => ({ id: `${session}-c${i}`.slice(0, 64), session, fromMs, toMs }));
  const mutes: MuteSpan[] = old.tracks.flatMap((t) =>
    t.muteSpans.map((m) => ({ id: m.id, asset: t.id, fromMs: m.startMs - shift, toMs: m.endMs - shift })),
  );
  const chapters: Chapter[] =
    length > 0 ? old.chapters.map((c) => ({ id: c.id, session, atMs: Math.min(length, Math.max(0, c.startMs)), title: c.title })) : [];
  return {
    v: 2,
    id: old.id,
    title: old.title,
    about: old.about.replaceAll("{{章节}}", "").trim(),
    episodeNumber: Math.max(0, old.episodeNumber),
    ...(old.cover ? { cover: old.cover } : {}),
    assets,
    sessions: length > 0 ? [{ id: session, at: old.updatedAt, durationMs: length }] : [],
    clips,
    music: [],
    mutes,
    chapters,
    export: { format: "wav", stereo: false, lufs: -16, chapters: true, tags: true },
    editedAt: now,
    updatedAt: old.updatedAt,
  };
}
