// How the timeline is drawn from a draft: which tracks share a lane, and where
// each piece of sound, mute and join falls in episode time. Pure functions.

import { clipLength, clipStarts, cutPoints, episodeTimeOf } from "../edit.ts";
import type { Asset, EpisodeDraft } from "../model.ts";

export const LANE_COLORS = ["#2e6fa6", "#c8643c", "#7a5aa6", "#3e7b3b", "#946c08", "#1f5f8b"] as const;

export interface Lane {
  readonly key: string;
  /** The n-th voice track of each session plays on lane n. */
  readonly index: number;
  readonly color: string;
  /** The person's name for this lane's voice, when they named one of its tracks. */
  readonly speaker: string;
  readonly assets: readonly Asset[];
  readonly muted: boolean;
}

/** One lane per track position in a session: a two-person recording gives two lanes. */
export function lanesOf(draft: EpisodeDraft): Lane[] {
  const bySession = new Map<string, Asset[]>();
  for (const a of draft.assets) {
    if (a.kind !== "voice") continue;
    bySession.set(a.session, [...(bySession.get(a.session) ?? []), a]);
  }
  const lanes: Asset[][] = [];
  for (const tracks of bySession.values()) {
    tracks.forEach((a, i) => {
      lanes[i] = [...(lanes[i] ?? []), a];
    });
  }
  return lanes.map((assets, index) => ({
    key: `lane-${index}`,
    index,
    color: LANE_COLORS[index % LANE_COLORS.length] as string,
    speaker: assets.find((a) => a.speaker)?.speaker ?? "",
    assets,
    muted: assets.every((a) => a.muted),
  }));
}

export interface Piece {
  readonly asset: Asset;
  /** Episode time the piece starts and ends at. */
  readonly fromMs: number;
  readonly toMs: number;
  /** The asset's own time at the start of the piece. */
  readonly assetMs: number;
}

/** The stretches of sound a lane plays, in episode time. */
export function piecesOf(draft: EpisodeDraft, lane: Lane): Piece[] {
  const starts = clipStarts(draft.clips);
  const out: Piece[] = [];
  draft.clips.forEach((clip, i) => {
    const asset = lane.assets.find((a) => a.session === clip.session);
    if (!asset) return;
    const a = Math.max(clip.fromMs, asset.offsetMs);
    const b = Math.min(clip.toMs, asset.offsetMs + asset.durationMs);
    if (b <= a) return;
    const at = (starts[i] ?? 0) + (a - clip.fromMs);
    out.push({ asset, fromMs: at, toMs: at + (b - a), assetMs: a - asset.offsetMs });
  });
  return out;
}

/** A lane's muted stretches, in episode time. */
export function mutesOf(draft: EpisodeDraft, lane: Lane): { id: string; fromMs: number; toMs: number }[] {
  const starts = clipStarts(draft.clips);
  const ids = new Set(lane.assets.map((a) => a.id));
  const out: { id: string; fromMs: number; toMs: number }[] = [];
  for (const m of draft.mutes) {
    if (!ids.has(m.asset)) continue;
    const asset = lane.assets.find((a) => a.id === m.asset);
    draft.clips.forEach((clip, i) => {
      if (clip.session !== asset?.session) return;
      const a = Math.max(clip.fromMs, m.fromMs);
      const b = Math.min(clip.toMs, m.toMs);
      if (b <= a) return;
      const at = (starts[i] ?? 0) + (a - clip.fromMs);
      out.push({ id: m.id, fromMs: at, toMs: at + (b - a) });
    });
  }
  return out;
}

/** Where clips meet without a cut (a split, or two recordings one after another). */
export function seamsOf(draft: EpisodeDraft): number[] {
  const cuts = new Set(cutPoints(draft.clips).map((p) => p.index));
  const starts = clipStarts(draft.clips);
  return draft.clips.flatMap((_, i) => (i > 0 && !cuts.has(i) ? [starts[i] ?? 0] : []));
}

/** Total length the timeline shows: the voice, or the music when it runs longer. */
export function timelineLength(draft: EpisodeDraft): number {
  let voice = 0;
  for (const c of draft.clips) voice += clipLength(c);
  return Math.max(voice, ...draft.music.map((m) => m.atMs + m.toMs - m.fromMs));
}

/** A chapter's episode time, for chapters whose moment is still in the episode. */
export function chapterAt(draft: EpisodeDraft, chapterId: string): number | undefined {
  const c = draft.chapters.find((x) => x.id === chapterId);
  return c ? episodeTimeOf(draft.clips, c.session, c.atMs) : undefined;
}

/**
 * Bar heights (0..100) for a lane across `width` pixels showing episode time
 * [viewFrom, viewTo], one bar every `step` pixels, from fine waveforms where the
 * player decoded a file and the coarse envelope kept with the draft otherwise.
 */
export function barsOf(
  pieces: readonly Piece[],
  waves: ReadonlyMap<string, readonly number[]>,
  waveRate: number,
  viewFrom: number,
  viewTo: number,
  width: number,
  step = 3,
): { x: number; h: number }[] {
  const out: { x: number; h: number }[] = [];
  if (width <= 0 || viewTo <= viewFrom) return out;
  const msPerPx = (viewTo - viewFrom) / width;
  for (let x = 0; x < width; x += step) {
    const t = viewFrom + x * msPerPx;
    const p = pieces.find((q) => t >= q.fromMs && t < q.toMs);
    if (!p) continue;
    const assetMs = p.assetMs + (t - p.fromMs);
    const fine = waves.get(p.asset.cid);
    let h = 0;
    if (fine && fine.length > 0) {
      const a = Math.floor((assetMs / 1000) * waveRate);
      const b = Math.max(a + 1, Math.floor(((assetMs + msPerPx * step) / 1000) * waveRate));
      for (let i = a; i < b && i < fine.length; i++) h = Math.max(h, fine[i] ?? 0);
    } else if (p.asset.peaks.length > 0 && p.asset.durationMs > 0) {
      h = p.asset.peaks[Math.min(p.asset.peaks.length - 1, Math.floor((assetMs / p.asset.durationMs) * p.asset.peaks.length))] ?? 0;
    }
    out.push({ x, h });
  }
  return out;
}
