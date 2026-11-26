// The editing model of `@pol-market/podcast`, as pure functions over a draft.
//
// The finished episode is the draft's `clips` in order. Episode time is the sum
// of the clip lengths before a point; session time is a recording's own clock.
// Every edit maps the person's episode-time gesture onto clips, and everything
// that must follow the edits (mutes, chapters) is kept in session time.
// Shared by the object layer (which applies edits) and the page (which draws).

import type { Chapter, Clip, Edit, EpisodeDraft, MuteSpan, Session } from "./model.ts";

/** Below this, a leftover piece of a clip is dropped rather than kept. */
export const MIN_CLIP_MS = 20;

export function clipLength(clip: Clip): number {
  return clip.toMs - clip.fromMs;
}

export function episodeLength(clips: readonly Clip[]): number {
  let total = 0;
  for (const clip of clips) total += clipLength(clip);
  return total;
}

/** Where each clip starts in episode time. */
export function clipStarts(clips: readonly Clip[]): number[] {
  const out: number[] = [];
  let at = 0;
  for (const clip of clips) {
    out.push(at);
    at += clipLength(clip);
  }
  return out;
}

export interface Place {
  readonly index: number;
  readonly clip: Clip;
  /** Session time at the place. */
  readonly sessionMs: number;
}

/** The clip under an episode time; the last clip's end belongs to the last clip. */
export function locate(clips: readonly Clip[], episodeMs: number): Place | undefined {
  let at = 0;
  for (const [index, clip] of clips.entries()) {
    const len = clipLength(clip);
    if (episodeMs < at + len || (index === clips.length - 1 && episodeMs <= at + len)) {
      const into = Math.max(0, episodeMs - at);
      return { index, clip, sessionMs: clip.fromMs + into };
    }
    at += len;
  }
  return undefined;
}

/**
 * Where a moment of a session plays in the episode, or undefined when that
 * moment was cut. When a session's moment appears in more than one clip (a
 * stretch placed twice), the first appearance counts.
 */
export function episodeTimeOf(clips: readonly Clip[], session: string, sessionMs: number): number | undefined {
  let at = 0;
  // A moment exactly at a clip's end (the end of the episode, say) still plays there, when nothing else starts with it.
  let atEnd: number | undefined;
  for (const clip of clips) {
    if (clip.session === session && sessionMs >= clip.fromMs && sessionMs < clip.toMs) return at + (sessionMs - clip.fromMs);
    at += clipLength(clip);
    if (clip.session === session && sessionMs === clip.toMs && atEnd === undefined) atEnd = at;
  }
  return atEnd;
}

/** A place where something was cut out between two clips of the same session. */
export interface CutPoint {
  /** Episode time of the join. */
  readonly atMs: number;
  /** Index of the clip after the join. */
  readonly index: number;
  /** How much session time is missing at the join. */
  readonly removedMs: number;
}

export function cutPoints(clips: readonly Clip[]): CutPoint[] {
  const out: CutPoint[] = [];
  let at = 0;
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i] as Clip;
    const prev = clips[i - 1];
    if (prev && prev.session === clip.session && clip.fromMs > prev.toMs) {
      out.push({ atMs: at, index: i, removedMs: clip.fromMs - prev.toMs });
    }
    at += clipLength(clip);
  }
  return out;
}

/** A chapter with the episode time it plays at now, or undefined when its moment was cut. */
export function chapterTimes(draft: Pick<EpisodeDraft, "clips" | "chapters">): { chapter: Chapter; atMs: number | undefined }[] {
  return draft.chapters
    .map((chapter) => ({ chapter, atMs: episodeTimeOf(draft.clips, chapter.session, chapter.atMs) }))
    .sort((a, b) => (a.atMs ?? Number.POSITIVE_INFINITY) - (b.atMs ?? Number.POSITIVE_INFINITY));
}

/** Splits the clips so that a join falls exactly at each of the given episode times. */
function splitAt(clips: readonly Clip[], times: readonly number[], newId: () => string): Clip[] {
  let out = [...clips];
  for (const t of times) {
    const place = locate(out, t);
    if (!place) continue;
    const { clip, index, sessionMs } = place;
    if (sessionMs - clip.fromMs < MIN_CLIP_MS || clip.toMs - sessionMs < MIN_CLIP_MS) continue;
    out = [
      ...out.slice(0, index),
      { ...clip, toMs: sessionMs },
      { id: newId(), session: clip.session, fromMs: sessionMs, toMs: clip.toMs },
      ...out.slice(index + 1),
    ];
  }
  return out;
}

/** Removes episode time [fromMs, toMs) from the voice timeline; later clips close up. */
export function cut(clips: readonly Clip[], fromMs: number, toMs: number, newId: () => string): Clip[] {
  const from = Math.max(0, Math.min(fromMs, toMs));
  const to = Math.min(episodeLength(clips), Math.max(fromMs, toMs));
  if (to - from < MIN_CLIP_MS) return [...clips];
  const split = splitAt(clips, [from, to], newId);
  const starts = clipStarts(split);
  return split.filter((clip, i) => {
    const start = starts[i] as number;
    const mid = start + clipLength(clip) / 2;
    return !(mid > from && mid < to);
  });
}

/** Ranges of session time that some clip already plays. */
function usedRanges(clips: readonly Clip[], session: string): [number, number][] {
  return clips.filter((c) => c.session === session).map((c) => [c.fromMs, c.toMs]);
}

/**
 * Puts back what was cut at the join nearest `atMs` (within `nearMs`), when the
 * missing stretch is not played anywhere else. Returns the clips unchanged otherwise.
 */
export function restore(clips: readonly Clip[], atMs: number, nearMs = 250): Clip[] {
  const point = cutPoints(clips)
    .filter((p) => Math.abs(p.atMs - atMs) <= nearMs)
    .sort((a, b) => Math.abs(a.atMs - atMs) - Math.abs(b.atMs - atMs))[0];
  if (!point) return [...clips];
  const before = clips[point.index - 1] as Clip;
  const after = clips[point.index] as Clip;
  const gapFrom = before.toMs;
  const gapTo = after.fromMs;
  const others = usedRanges(
    clips.filter((_, i) => i !== point.index && i !== point.index - 1),
    before.session,
  );
  if (others.some(([a, b]) => a < gapTo && b > gapFrom)) return [...clips];
  const merged: Clip = { ...before, toMs: after.toMs };
  return [...clips.slice(0, point.index - 1), merged, ...clips.slice(point.index + 1)];
}

/** Splits at an episode time without removing anything. */
export function split(clips: readonly Clip[], atMs: number, newId: () => string): Clip[] {
  return splitAt(clips, [atMs], newId);
}

/** Moves a clip to a new index. */
export function move(clips: readonly Clip[], clipId: string, to: number): Clip[] {
  const from = clips.findIndex((c) => c.id === clipId);
  if (from < 0) return [...clips];
  const out = [...clips];
  const [taken] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, to)), 0, taken as Clip);
  return out;
}

/** Session-time stretches covered by an episode-time range, one per clip it crosses. */
export function sessionRanges(clips: readonly Clip[], fromMs: number, toMs: number): { session: string; fromMs: number; toMs: number }[] {
  const from = Math.min(fromMs, toMs);
  const to = Math.max(fromMs, toMs);
  const out: { session: string; fromMs: number; toMs: number }[] = [];
  let at = 0;
  for (const clip of clips) {
    const len = clipLength(clip);
    const a = Math.max(from, at);
    const b = Math.min(to, at + len);
    if (b > a) out.push({ session: clip.session, fromMs: clip.fromMs + (a - at), toMs: clip.fromMs + (b - at) });
    at += len;
  }
  return out;
}

/** Applies one edit. `newId` makes ids for new pieces; `now` is the edit's time. */
export function applyEdit(draft: EpisodeDraft, edit: Edit, newId: () => string, now: number): EpisodeDraft {
  const touched = (next: Partial<EpisodeDraft>): EpisodeDraft => ({ ...draft, ...next, editedAt: now, updatedAt: now });
  switch (edit.op) {
    case "cut":
      return touched({ clips: cut(draft.clips, edit.fromMs, edit.toMs, newId) });
    case "shorten": {
      // From the last to the first in the episode, so each cut leaves the places of the ones before it as they were.
      const placed = edit.spans
        .map((s) => ({ from: episodeTimeOf(draft.clips, s.session, s.fromMs), to: episodeTimeOf(draft.clips, s.session, s.toMs) }))
        .filter((p): p is { from: number; to: number } => p.from !== undefined && p.to !== undefined && p.to > p.from)
        .sort((a, b) => b.from - a.from);
      let clips: readonly Clip[] = draft.clips;
      for (const p of placed) clips = cut(clips, p.from, p.to, newId);
      return touched({ clips });
    }
    case "skipPauses":
      return { ...draft, skippedPauses: [...new Set([...(draft.skippedPauses ?? []), ...edit.keys])], updatedAt: now };
    case "split":
      return touched({ clips: split(draft.clips, edit.atMs, newId) });
    case "restore":
      return touched({ clips: restore(draft.clips, edit.atMs) });
    case "move":
      return touched({ clips: move(draft.clips, edit.clip, edit.to) });
    case "mute": {
      const asset = draft.assets.find((a) => a.id === edit.asset);
      if (!asset) return draft;
      const spans: MuteSpan[] = sessionRanges(draft.clips, edit.fromMs, edit.toMs)
        .filter((r) => r.session === asset.session)
        .map((r) => ({ id: newId(), asset: asset.id, fromMs: r.fromMs, toMs: r.toMs }));
      return touched({ mutes: [...draft.mutes, ...spans] });
    }
    case "unmute":
      return touched({ mutes: draft.mutes.filter((m) => m.id !== edit.mute) });
    case "muteTrack":
      return touched({ assets: draft.assets.map((a) => (a.id === edit.asset ? { ...a, muted: edit.muted } : a)) });
    case "chapter": {
      const place = locate(draft.clips, edit.atMs);
      if (!place) return draft;
      const chapter: Chapter = { id: newId(), session: place.clip.session, atMs: place.sessionMs, title: edit.title.trim() };
      return touched({ chapters: [...draft.chapters, chapter] });
    }
    case "renameChapter":
      return touched({ chapters: draft.chapters.map((c) => (c.id === edit.chapter ? { ...c, title: edit.title } : c)) });
    case "removeChapter":
      return touched({ chapters: draft.chapters.filter((c) => c.id !== edit.chapter) });
    case "placeMusic": {
      const asset = draft.assets.find((a) => a.id === edit.asset && a.kind === "music");
      if (!asset) return draft;
      const clip = {
        id: newId(),
        asset: asset.id,
        atMs: Math.max(0, edit.atMs),
        fromMs: 0,
        toMs: asset.durationMs,
        fadeInMs: 0,
        fadeOutMs: 0,
      };
      return touched({ music: [...draft.music, clip] });
    }
    case "fadeMusic":
      return touched({
        music: draft.music.map((m) =>
          m.id === edit.music
            ? {
                ...m,
                fadeInMs: Math.max(0, Math.min(edit.fadeInMs, m.toMs - m.fromMs)),
                fadeOutMs: Math.max(0, Math.min(edit.fadeOutMs, m.toMs - m.fromMs)),
              }
            : m,
        ),
      });
    case "removeMusic":
      return touched({ music: draft.music.filter((m) => m.id !== edit.music) });
    case "renameAsset":
      return {
        ...draft,
        assets: draft.assets.map((a) => (a.id === edit.asset ? { ...a, speaker: edit.speaker.trim() } : a)),
        updatedAt: now,
      };
    case "removeAsset":
      return touched(removeAsset(draft, edit.asset));
  }
}

function removeAsset(draft: EpisodeDraft, assetId: string): Partial<EpisodeDraft> {
  const asset = draft.assets.find((a) => a.id === assetId);
  if (!asset) return {};
  const assets = draft.assets.filter((a) => a.id !== assetId);
  const mutes = draft.mutes.filter((m) => m.asset !== assetId);
  const music = draft.music.filter((m) => m.asset !== assetId);
  if (asset.kind === "music" || assets.some((a) => a.session === asset.session && a.kind === "voice")) {
    return { assets, mutes, music };
  }
  // The session's last track went: its clips and chapters go with it.
  return {
    assets,
    mutes,
    music,
    sessions: draft.sessions.filter((s: Session) => s.id !== asset.session),
    clips: draft.clips.filter((c) => c.session !== asset.session),
    chapters: draft.chapters.filter((c) => c.session !== asset.session),
  };
}

/** Where an asset is used: on the voice timeline (through its session) or on the music lane. */
export function isUsed(draft: EpisodeDraft, assetId: string): boolean {
  const asset = draft.assets.find((a) => a.id === assetId);
  if (!asset) return false;
  if (asset.kind === "music") return draft.music.some((m) => m.asset === assetId);
  return draft.clips.some((c) => c.session === asset.session);
}
