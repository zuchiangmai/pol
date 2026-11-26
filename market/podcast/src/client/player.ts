// Plays a draft as it is edited, without rendering it first: the clips are
// scheduled on Web Audio from each track's decoded sound, so play starts at once
// from any point and resumes where it paused. Decoded sound is kept for the
// page's session (owned by the interface plugin), with fine waveforms for the
// timeline drawn from it.

import { cell, type Source } from "@pol/app-kit";
import { clipLength, cutPoints, episodeLength } from "../edit.ts";
import type { Asset, Denoise, EpisodeDraft } from "../model.ts";
import { decodeSound } from "./media.ts";

export interface PlayerState {
  readonly playing: boolean;
  /** Episode time of the play head. */
  readonly positionMs: number;
  /** Set while tracks are being decoded for the first play. */
  readonly loading: boolean;
}

/** Fine waveforms by file, 50 values a second from 0 to 100. */
export type Waves = ReadonlyMap<string, readonly number[]>;

export const WAVE_RATE = 50;

const JOIN_FADE = 0.004;

function waveOf(buf: AudioBuffer): number[] {
  const step = Math.max(1, Math.floor(buf.sampleRate / WAVE_RATE));
  const n = Math.ceil(buf.length / step);
  const out: number[] = new Array(n).fill(0);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const data = buf.getChannelData(c);
    for (let i = 0; i < n; i++) {
      let max = out[i] ?? 0;
      const end = Math.min(data.length, (i + 1) * step);
      for (let j = i * step; j < end; j += 4) {
        const a = Math.abs(data[j] ?? 0) * 100;
        if (a > max) max = a;
      }
      out[i] = Math.min(100, Math.round(max));
    }
  }
  return out;
}

/** Where a track's cleaned sound comes from (`noise.ts`): whether it is made, and its bytes. */
export interface Cleaned {
  readonly done: (cid: string, level: Denoise) => boolean;
  readonly cleaned: (cid: string, level: Exclude<Denoise, "off">) => Promise<Uint8Array | undefined>;
}

export function createPlayer(read: (cid: string) => Promise<Uint8Array | undefined>, noise: Cleaned) {
  const state = cell<PlayerState>({ playing: false, positionMs: 0, loading: false });
  const waves = cell<Waves>(new Map());
  // By `bufferKey`: a voice track plays cleaned once it is, and as recorded until then.
  const buffers = new Map<string, AudioBuffer>();
  const levelOf = (draft: EpisodeDraft, asset: Asset): Denoise =>
    asset.kind === "voice" && noise.done(asset.cid, draft.sound?.denoise ?? "off") ? (draft.sound?.denoise ?? "off") : "off";
  const bufferKey = (cid: string, level: Denoise): string => `${cid}|${level}`;
  let audio: AudioContext | null = null;
  let nodes: AudioScheduledSourceNode[] = [];
  let startedAt = 0;
  let startedFrom = 0;
  let endMs = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  const context = (): AudioContext => {
    if (!audio) audio = new AudioContext();
    return audio;
  };

  const decode = async (cid: string, level: Denoise): Promise<AudioBuffer | undefined> => {
    const key = bufferKey(cid, level);
    const have = buffers.get(key);
    if (have) return have;
    const bytes = level === "off" ? await read(cid) : await noise.cleaned(cid, level);
    if (!bytes) return undefined;
    const sound = await decodeSound(bytes).catch(() => undefined);
    if (!sound || sound.samples.length === 0) return undefined;
    const buf = context().createBuffer(1, sound.samples.length, sound.sampleRate);
    buf.getChannelData(0).set(sound.samples);
    // One version of a track at a time: an hour of sound is too much to hold twice.
    for (const k of [...buffers.keys()]) if (k.startsWith(`${cid}|`)) buffers.delete(k);
    buffers.set(key, buf);
    waves.set(new Map(waves.getSnapshot()).set(cid, waveOf(buf)));
    return buf;
  };

  const silence = (): void => {
    for (const n of nodes) {
      try {
        n.stop();
      } catch {
        // already stopped
      }
      n.disconnect();
    }
    nodes = [];
    if (timer) clearInterval(timer);
    timer = null;
  };

  const now = (): number => {
    const s = state.getSnapshot();
    if (!s.playing || !audio) return s.positionMs;
    return Math.min(endMs, startedFrom + (audio.currentTime - startedAt) * 1000);
  };

  /** Schedules every piece of sound that plays from `fromMs` on. */
  const schedule = (draft: EpisodeDraft, fromMs: number): void => {
    const ctx = context();
    const t0 = ctx.currentTime + 0.05;
    const cuts = new Set(cutPoints(draft.clips).map((p) => p.index));
    let at = 0;
    for (const [i, clip] of draft.clips.entries()) {
      const len = clipLength(clip);
      const clipEnd = at + len;
      if (clipEnd > fromMs) {
        const joinIn = i > 0 && (cuts.has(i) || draft.clips[i - 1]?.session !== clip.session);
        const next = draft.clips[i + 1];
        const joinOut = next !== undefined && (cuts.has(i + 1) || next.session !== clip.session);
        for (const asset of draft.assets) {
          if (asset.kind !== "voice" || asset.session !== clip.session || asset.muted) continue;
          const buf = buffers.get(bufferKey(asset.cid, levelOf(draft, asset)));
          if (!buf) continue;
          // The part of this clip the track covers, in session time.
          const a = Math.max(clip.fromMs, asset.offsetMs, clip.fromMs + (fromMs - at));
          const b = Math.min(clip.toMs, asset.offsetMs + buf.duration * 1000);
          if (b <= a) continue;
          const when = t0 + (at + (a - clip.fromMs) - fromMs) / 1000;
          const src = ctx.createBufferSource();
          src.buffer = buf;
          const gain = ctx.createGain();
          src.connect(gain).connect(ctx.destination);
          const g = gain.gain;
          g.setValueAtTime(1, when);
          if (joinIn && a === clip.fromMs) {
            g.setValueAtTime(0, when);
            g.linearRampToValueAtTime(1, when + JOIN_FADE);
          }
          const stopAt = when + (b - a) / 1000;
          if (joinOut && b === clip.toMs) {
            g.setValueAtTime(1, Math.max(when, stopAt - JOIN_FADE));
            g.linearRampToValueAtTime(0, stopAt);
          }
          for (const m of draft.mutes) {
            if (m.asset !== asset.id || m.toMs <= a || m.fromMs >= b) continue;
            const ma = when + (Math.max(m.fromMs, a) - a) / 1000;
            const mb = when + (Math.min(m.toMs, b) - a) / 1000;
            g.setValueAtTime(1, Math.max(when, ma - 0.015));
            g.linearRampToValueAtTime(0, ma);
            g.setValueAtTime(0, mb);
            g.linearRampToValueAtTime(1, mb + 0.015);
          }
          src.start(when, (a - asset.offsetMs) / 1000, (b - a) / 1000);
          nodes.push(src);
        }
      }
      at = clipEnd;
    }
    for (const m of draft.music) {
      const asset = draft.assets.find((x) => x.id === m.asset);
      const buf = asset ? buffers.get(bufferKey(asset.cid, "off")) : undefined;
      if (!buf) continue;
      const length = m.toMs - m.fromMs;
      const startIn = Math.max(0, fromMs - m.atMs);
      if (startIn >= length) continue;
      const when = t0 + Math.max(0, m.atMs - fromMs) / 1000;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const gain = ctx.createGain();
      src.connect(gain).connect(ctx.destination);
      const g = gain.gain;
      const begin = when - startIn / 1000;
      const level = (ms: number): number => {
        if (m.fadeInMs > 0 && ms < m.fadeInMs) return ms / m.fadeInMs;
        if (m.fadeOutMs > 0 && ms > length - m.fadeOutMs) return Math.max(0, (length - ms) / m.fadeOutMs);
        return 1;
      };
      g.setValueAtTime(level(startIn), when);
      if (m.fadeInMs > startIn) g.linearRampToValueAtTime(1, begin + m.fadeInMs / 1000);
      if (m.fadeOutMs > 0) {
        g.setValueAtTime(level(Math.max(startIn, length - m.fadeOutMs)), Math.max(when, begin + (length - m.fadeOutMs) / 1000));
        g.linearRampToValueAtTime(0, begin + length / 1000);
      }
      src.start(when, (m.fromMs + startIn) / 1000, (length - startIn) / 1000);
      nodes.push(src);
    }
    startedAt = t0;
    startedFrom = fromMs;
    endMs = Math.max(episodeLength(draft.clips), ...draft.music.map((m) => m.atMs + m.toMs - m.fromMs));
  };

  const prepare = async (draft: EpisodeDraft): Promise<void> => {
    const missing = draft.assets.filter((a) => !buffers.has(bufferKey(a.cid, levelOf(draft, a))));
    if (missing.length === 0) return;
    state.set({ ...state.getSnapshot(), loading: true });
    try {
      for (const a of missing) await decode(a.cid, levelOf(draft, a));
    } finally {
      state.set({ ...state.getSnapshot(), loading: false });
    }
  };

  const play = async (draft: EpisodeDraft, fromMs?: number): Promise<void> => {
    const from = fromMs ?? state.getSnapshot().positionMs;
    silence();
    await prepare(draft);
    const ctx = context();
    if (ctx.state === "suspended") await ctx.resume();
    schedule(draft, from >= endMs && endMs > 0 ? 0 : from);
    state.set({ playing: true, positionMs: startedFrom, loading: false });
    timer = setInterval(() => {
      const pos = now();
      if (pos >= endMs) {
        silence();
        state.set({ playing: false, positionMs: endMs, loading: false });
        return;
      }
      state.set({ ...state.getSnapshot(), positionMs: pos });
    }, 50);
  };

  return {
    state: state as Source<PlayerState>,
    waves: waves as Source<Waves>,
    play,
    pause(): void {
      const pos = now();
      silence();
      state.set({ playing: false, positionMs: pos, loading: false });
    },
    /** Moves the play head; while playing, plays on from there with the draft as it is now. */
    async seek(draft: EpisodeDraft, ms: number): Promise<void> {
      const at = Math.max(0, ms);
      if (state.getSnapshot().playing) await play(draft, at);
      else state.set({ ...state.getSnapshot(), positionMs: at });
    },
    /** The draft changed while playing: play on from the same moment with the new cut. */
    async refresh(draft: EpisodeDraft): Promise<void> {
      if (state.getSnapshot().playing) await play(draft, now());
    },
    /** Decodes a draft's tracks ahead of time, so the timeline can draw fine waveforms. */
    prepare,
    dispose(): void {
      silence();
      void audio?.close().catch(() => undefined);
      audio = null;
      buffers.clear();
    },
  };
}

export type Player = ReturnType<typeof createPlayer>;
