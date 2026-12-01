import type { Chapter, Clip, Edit, EpisodeDraft, MuteSpan, Session } from "./model.ts";

const MIN_CLIP_MS = 20;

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

interface Place {
  readonly index: number;
  readonly clip: Clip;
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
  let atEnd: number | undefined;
  for (const clip of clips) {
    if (clip.session === session && sessionMs >= clip.fromMs && sessionMs < clip.toMs) return at + (sessionMs - clip.fromMs);
    at += clipLength(clip);
    if (clip.session === session && sessionMs === clip.toMs && atEnd === undefined) atEnd = at;
  }
  return atEnd;
}

interface CutPoint {
  readonly atMs: number;
  readonly index: number;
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

function move(clips: readonly Clip[], clipId: string, to: number): Clip[] {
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

function cutSessionSpan(clips: readonly Clip[], session: string, fromMs: number, toMs: number, newId: () => string): Clip[] {
  const from = Math.max(0, Math.min(fromMs, toMs));
  const to = Math.max(fromMs, toMs);
  if (to - from < MIN_CLIP_MS) return [...clips];
  const out: Clip[] = [];
  for (const clip of clips) {
    if (clip.session !== session || clip.toMs <= from || clip.fromMs >= to) {
      out.push(clip);
      continue;
    }
    if (clip.fromMs < from && from - clip.fromMs >= MIN_CLIP_MS) {
      out.push({ ...clip, toMs: from });
    }
    if (clip.toMs > to && clip.toMs - to >= MIN_CLIP_MS) {
      out.push({ id: newId(), session, fromMs: to, toMs: clip.toMs });
    }
  }
  return out;
}

function restoreSessionSpan(clips: readonly Clip[], session: string, fromMs: number, toMs: number, newId: () => string): Clip[] {
  const from = Math.max(0, Math.min(fromMs, toMs));
  const to = Math.max(fromMs, toMs);
  if (to - from < MIN_CLIP_MS) return [...clips];
  const covered = clips
    .filter((c) => c.session === session && c.toMs > from && c.fromMs < to)
    .map((c) => [Math.max(from, c.fromMs), Math.min(to, c.toMs)] as const)
    .sort((a, b) => a[0] - b[0]);
  const gaps: [number, number][] = [];
  let cursor = from;
  for (const [a, b] of covered) {
    if (a - cursor >= MIN_CLIP_MS) gaps.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (to - cursor >= MIN_CLIP_MS) gaps.push([cursor, to]);
  if (gaps.length === 0) return [...clips];

  const out = [...clips];
  for (const [gFrom, gTo] of gaps) {
    const beforeIdx = out.findIndex((c) => c.session === session && c.toMs === gFrom);
    const afterIdx = out.findIndex((c) => c.session === session && c.fromMs === gTo);
    if (beforeIdx >= 0 && afterIdx === beforeIdx + 1) {
      const before = out[beforeIdx] as Clip;
      const after = out[afterIdx] as Clip;
      out.splice(beforeIdx, 2, { ...before, toMs: after.toMs });
    } else if (beforeIdx >= 0) {
      const before = out[beforeIdx] as Clip;
      out[beforeIdx] = { ...before, toMs: gTo };
    } else if (afterIdx >= 0) {
      const after = out[afterIdx] as Clip;
      out[afterIdx] = { ...after, fromMs: gFrom };
    } else {
      const clip: Clip = { id: newId(), session, fromMs: gFrom, toMs: gTo };
      const afterPos = out.findIndex((c) => c.session === session && c.fromMs >= gTo);
      if (afterPos >= 0) {
        out.splice(afterPos, 0, clip);
      } else {
        let lastSession = -1;
        for (let i = 0; i < out.length; i++) if (out[i]?.session === session) lastSession = i;
        out.splice(lastSession >= 0 ? lastSession + 1 : out.length, 0, clip);
      }
    }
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
      let clips: readonly Clip[] = draft.clips;
      for (const s of edit.spans) clips = cutSessionSpan(clips, s.session, s.fromMs, s.toMs, newId);
      return touched({ clips });
    }
    case "skipPauses":
      return { ...draft, skippedPauses: [...new Set([...(draft.skippedPauses ?? []), ...edit.keys])], updatedAt: now };
    case "split":
      return touched({ clips: split(draft.clips, edit.atMs, newId) });
    case "restore": {
      const clips = restore(draft.clips, edit.atMs);
      if (clips.length === draft.clips.length) return draft;
      const point = cutPoints(draft.clips)
        .filter((p) => Math.abs(p.atMs - edit.atMs) <= 250)
        .sort((a, b) => Math.abs(a.atMs - edit.atMs) - Math.abs(b.atMs - edit.atMs))[0];
      if (!point || !draft.ignoredSegs?.length || !draft.transcript) return touched({ clips });
      const before = draft.clips[point.index - 1] as Clip;
      const after = draft.clips[point.index] as Clip;
      const segs = new Map(draft.transcript.segs.map((s) => [s.id, s]));
      const ignoredSegs = draft.ignoredSegs.filter((id) => {
        const seg = segs.get(id);
        return !seg || seg.session !== before.session || seg.toMs <= before.toMs || seg.fromMs >= after.fromMs;
      });
      return touched({ clips, ignoredSegs });
    }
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
    case "removeAsset": {
      const { clearJob, ...rest } = removeAsset(draft, edit.asset);
      const next = touched(rest);
      if (!clearJob) return next;
      const { transcriptJob: _gone, ...withoutJob } = next;
      return withoutJob;
    }
    case "correctTranscript": {
      if (!draft.transcript) return draft;
      const clean = edit.text.trim();
      if (!clean) return draft;
      let changed = false;
      const segs = draft.transcript.segs.map((s) => {
        if (s.id !== edit.segId || s.text === clean) return s;
        changed = true;
        return { ...s, text: clean.slice(0, 500) };
      });
      if (!changed) return draft;
      return { ...draft, transcript: { ...draft.transcript, segs }, updatedAt: now };
    }
    case "ignoreTranscript": {
      if (!draft.transcript || edit.segIds.length === 0) return draft;
      const wanted = new Set(edit.segIds);
      let clips: readonly Clip[] = draft.clips;
      const nextIgnored = new Set(draft.ignoredSegs ?? []);
      for (const seg of draft.transcript.segs) {
        if (!wanted.has(seg.id)) continue;
        clips = cutSessionSpan(clips, seg.session, seg.fromMs, seg.toMs, newId);
        nextIgnored.add(seg.id);
      }
      return touched({ clips, ignoredSegs: [...nextIgnored] });
    }
    case "deleteTranscript": {
      if (!draft.transcript || edit.segIds.length === 0) return draft;
      const wanted = new Set(edit.segIds);
      let clips: readonly Clip[] = draft.clips;
      for (const seg of draft.transcript.segs) {
        if (!wanted.has(seg.id)) continue;
        clips = cutSessionSpan(clips, seg.session, seg.fromMs, seg.toMs, newId);
      }
      const ignoredSegs = (draft.ignoredSegs ?? []).filter((id) => !wanted.has(id));
      return touched({ clips, ignoredSegs });
    }
    case "restoreTranscript": {
      if (!draft.transcript || edit.segIds.length === 0) return draft;
      const wanted = new Set(edit.segIds);
      let clips: readonly Clip[] = draft.clips;
      for (const seg of draft.transcript.segs) {
        if (!wanted.has(seg.id)) continue;
        clips = restoreSessionSpan(clips, seg.session, seg.fromMs, seg.toMs, newId);
      }
      const ignoredSegs = (draft.ignoredSegs ?? []).filter((id) => !wanted.has(id));
      return touched({ clips, ignoredSegs });
    }
    case "renameSpeaker": {
      if (!draft.transcript) return draft;
      const id = edit.speakerId.trim();
      if (!id) return draft;
      const name = edit.name.trim().slice(0, 60);
      const speakers = { ...draft.transcript.speakers };
      if (name) speakers[id] = name;
      else delete speakers[id];
      return { ...draft, transcript: { ...draft.transcript, speakers }, updatedAt: now };
    }
  }
}

function removeAsset(draft: EpisodeDraft, assetId: string): Partial<EpisodeDraft> & { readonly clearJob?: boolean } {
  const asset = draft.assets.find((a) => a.id === assetId);
  if (!asset) return {};
  const assets = draft.assets.filter((a) => a.id !== assetId);
  const mutes = draft.mutes.filter((m) => m.asset !== assetId);
  const music = draft.music.filter((m) => m.asset !== assetId);
  if (asset.kind === "music" || assets.some((a) => a.session === asset.session && a.kind === "voice")) {
    return { assets, mutes, music };
  }
  const keptSegs = draft.transcript?.segs.filter((s) => s.session !== asset.session);
  const keptIds = new Set((keptSegs ?? []).map((s) => s.id));
  const ignoredSegs = draft.ignoredSegs?.filter((id) => keptIds.has(id));
  return {
    assets,
    mutes,
    music,
    sessions: draft.sessions.filter((s: Session) => s.id !== asset.session),
    clips: draft.clips.filter((c) => c.session !== asset.session),
    chapters: draft.chapters.filter((c) => c.session !== asset.session),
    ...(draft.transcript ? { transcript: { ...draft.transcript, segs: keptSegs ?? [] } } : {}),
    ...(ignoredSegs ? { ignoredSegs } : {}),
    clearJob: draft.transcriptJob?.session === asset.session,
  };
}

/** Where an asset is used: on the voice timeline (through its session) or on the music lane. */
export function isUsed(draft: EpisodeDraft, assetId: string): boolean {
  const asset = draft.assets.find((a) => a.id === assetId);
  if (!asset) return false;
  if (asset.kind === "music") return draft.music.some((m) => m.asset === assetId);
  return draft.clips.some((c) => c.session === asset.session);
}
