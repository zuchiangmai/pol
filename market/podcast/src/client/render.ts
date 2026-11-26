// Renders a draft into the finished episode on this device: every session's
// tracks mixed with their mutes, the clips laid end to end with a short fade at
// each cut, the music lane on top, then brought to the chosen loudness.

import { clipLength, cutPoints, episodeLength, episodeTimeOf } from "../edit.ts";
import type { EpisodeDraft } from "../model.ts";
import { integratedLufs, master, resampleMono, truePeakDb } from "./audio.ts";
import { decodeSound, encodeEpisode } from "./media.ts";

/**
 * The rate the episode is mixed and written at. 32 kHz keeps an hour of two
 * tracks within a phone's memory while the whole of each file is decoded at
 * once; it becomes 44.1 kHz when files are kept and decoded in parts.
 */
export const RATE = 32_000;

/** Each side of a cut fades over this long, so a join never clicks. */
const JOIN_FADE_MS = 4;
/** A muted stretch fades out and back in over this long. */
const MUTE_FADE_MS = 15;

export interface Rendered {
  readonly samples: Float32Array;
  readonly rate: number;
  readonly durationMs: number;
  readonly lufs: number;
  readonly peakDb: number;
  readonly chapters: readonly { readonly atMs: number; readonly title: string }[];
}

export type Progress = (step: "decode" | "mix" | "master", share: number) => void;

const ms = (n: number): number => Math.round((n / 1000) * RATE);

/** Multiplies a stretch by a cosine fade from 1 to 0 (`out`) or 0 to 1. */
function fade(x: Float32Array, from: number, len: number, out: boolean): void {
  for (let i = 0; i < len; i++) {
    const at = from + i;
    if (at < 0 || at >= x.length) continue;
    const t = (i + 0.5) / len;
    const g = 0.5 - 0.5 * Math.cos(Math.PI * (out ? 1 - t : t));
    x[at] = (x[at] ?? 0) * g;
  }
}

export async function renderEpisode(
  draft: EpisodeDraft,
  read: (cid: string) => Promise<Uint8Array | undefined>,
  progress: Progress = () => undefined,
): Promise<Rendered> {
  const used = new Set(draft.clips.map((c) => c.session));
  const voices = draft.assets.filter((a) => a.kind === "voice" && used.has(a.session) && !a.muted);
  const music = draft.music.filter((m) => draft.assets.some((a) => a.id === m.asset));
  const toDecode = [
    ...new Set([...voices.map((a) => a.cid), ...music.map((m) => draft.assets.find((a) => a.id === m.asset)?.cid ?? "")]),
  ].filter(Boolean);
  const decoded = new Map<string, Float32Array>();
  for (const [i, cid] of toDecode.entries()) {
    const bytes = await read(cid);
    if (!bytes) throw new Error("这台设备上找不到这一期的一部分声音");
    const d = await decodeSound(bytes);
    decoded.set(cid, resampleMono(d.samples, d.sampleRate, RATE));
    progress("decode", (i + 1) / toDecode.length);
  }

  // Each session as one sound in its own time: its tracks at their offsets, each with its mutes.
  const sessions = new Map<string, Float32Array>();
  for (const session of draft.sessions) {
    if (!used.has(session.id)) continue;
    const mix = new Float32Array(ms(session.durationMs));
    for (const asset of voices.filter((a) => a.session === session.id)) {
      const src = decoded.get(asset.cid);
      if (!src) continue;
      const track = new Float32Array(src);
      const off = ms(asset.offsetMs);
      for (const span of draft.mutes.filter((m) => m.asset === asset.id)) {
        const a = ms(span.fromMs) - off;
        const b = ms(span.toMs) - off;
        const f = ms(MUTE_FADE_MS);
        fade(track, a - f, f, true);
        for (let i = Math.max(0, a); i < Math.min(track.length, b); i++) track[i] = 0;
        fade(track, b, f, false);
      }
      for (let i = 0; i < track.length; i++) {
        const at = off + i;
        if (at >= 0 && at < mix.length) mix[at] = (mix[at] ?? 0) + (track[i] ?? 0);
      }
    }
    sessions.set(session.id, mix);
  }
  progress("mix", 0.3);

  // The clips end to end; a short fade on both sides of every cut.
  const voiceLen = ms(episodeLength(draft.clips));
  const musicEnd = Math.max(0, ...music.map((m) => ms(m.atMs + (m.toMs - m.fromMs))));
  const out = new Float32Array(Math.max(voiceLen, musicEnd));
  const cuts = new Set(cutPoints(draft.clips).map((p) => p.index));
  let at = 0;
  for (const [i, clip] of draft.clips.entries()) {
    const src = sessions.get(clip.session);
    const len = ms(clipLength(clip));
    if (src) out.set(src.subarray(ms(clip.fromMs), ms(clip.fromMs) + len), at);
    const prev = draft.clips[i - 1];
    const join = i > 0 && (cuts.has(i) || prev?.session !== clip.session);
    if (join) {
      const f = ms(JOIN_FADE_MS);
      fade(out, at - f, f, true);
      fade(out, at, f, false);
    }
    at += len;
  }
  progress("mix", 0.7);

  for (const m of music) {
    const asset = draft.assets.find((a) => a.id === m.asset);
    const src = asset ? decoded.get(asset.cid) : undefined;
    if (!src) continue;
    const piece = new Float32Array(src.subarray(ms(m.fromMs), ms(m.toMs)));
    if (m.fadeInMs > 0) fade(piece, 0, ms(m.fadeInMs), false);
    if (m.fadeOutMs > 0) fade(piece, piece.length - ms(m.fadeOutMs), ms(m.fadeOutMs), true);
    const start = ms(m.atMs);
    for (let i = 0; i < piece.length; i++) {
      const j = start + i;
      if (j < out.length) out[j] = (out[j] ?? 0) + (piece[i] ?? 0);
    }
  }
  progress("mix", 1);

  master(out, RATE, draft.export.lufs);
  progress("master", 1);
  const chapters = draft.export.chapters
    ? draft.chapters
        .map((c) => ({ atMs: episodeTimeOf(draft.clips, c.session, c.atMs), title: c.title }))
        .filter((c): c is { atMs: number; title: string } => c.atMs !== undefined)
        .sort((a, b) => a.atMs - b.atMs)
    : [];
  return {
    samples: out,
    rate: RATE,
    durationMs: Math.round((out.length / RATE) * 1000),
    lufs: Math.round(integratedLufs(out, RATE) * 10) / 10,
    peakDb: Math.round(truePeakDb(out) * 10) / 10,
    chapters,
  };
}

/**
 * The file for a rendered episode in the draft's format, with its title and cover when the draft asks for them and
 * its chapters when it asks and the format holds them (M4A's chapters are not written yet).
 */
export function fileOf(
  draft: EpisodeDraft,
  r: Rendered,
  title: string,
  cover: { readonly bytes: Uint8Array; readonly mime: string } | undefined,
  progress?: (share: number) => void,
): Promise<{ bytes: Uint8Array; mime: string; ext: string }> {
  const { format, stereo, tags, chapters } = draft.export;
  return encodeEpisode(
    r.samples,
    r.rate,
    format,
    stereo,
    {
      ...(tags && title ? { title } : {}),
      ...(tags && cover ? { cover } : {}),
      chapters: chapters && format !== "m4a" ? r.chapters : [],
      totalMs: r.durationMs,
    },
    progress,
  );
}
