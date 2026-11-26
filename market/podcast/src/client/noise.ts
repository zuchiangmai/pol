// Noise reduction on this device, for `@pol-market/podcast`'s interface plugin. The model (DeepFilterNet3 in
// WebAssembly, about 34 MB, 11 to 13 MB over the wire) is fetched in the background as soon as 播客 is on this
// device, and the page's service worker keeps it there (`ON_DEMAND` in apps/web/public/sw.js): every later use
// loads it from the device, with or without a network. Each voice track is then cleaned in a worker, one at a time,
// when an episode asks for it, and kept on this device only (Cache Storage): it is made from the track, so it is
// never sent anywhere and can always be made again.

import wasmUrl from "@lofcz/deepfilternet-web/df_bg.wasm?url";
import { cell, type Source } from "@pol/app-kit";
import type { Denoise } from "../model.ts";
import { encodeWav, resampleMono } from "./audio.ts";
import { decodeSound } from "./media.ts";
import type { NoiseReply, NoiseRequest } from "./noise.worker.ts";

/** The rate DeepFilterNet3 works at; a cleaned track is kept at it. */
export const NOISE_RATE = 48_000;
/** How far each level pushes the noise down at most, in dB: 轻 leaves some room, 标准 takes it all. */
export const ATTENUATION: Readonly<Record<Exclude<Denoise, "off">, number>> = { light: 12, standard: 100 };
/**
 * DeepFilterNet3's output follows its input by this many samples at 48 kHz (30 ms: one 480-sample hop plus two
 * hops of look-ahead; measured on speech in the browser), so a cleaned track is moved back by it to stay in step
 * with the session's other tracks.
 */
export const NOISE_DELAY = 1440;

/** The cleaned sound moved back by the model's delay, the same length as what went in. */
export function aligned(out: Float32Array, delay: number = NOISE_DELAY): Float32Array {
  const moved = new Float32Array(out.length);
  moved.set(out.subarray(Math.min(delay, out.length)));
  return moved;
}

const STORE = "pol-podcast-noise-v1";

export type ModelState = "missing" | "loading" | "ready" | "failed";
export type TrackState = "waiting" | "working" | "done" | "failed";

export interface NoiseState {
  readonly model: { readonly state: ModelState; readonly share: number };
  /** By `noiseKey(cid, level)`. */
  readonly tracks: ReadonlyMap<string, { readonly state: TrackState; readonly share: number }>;
}

export const noiseKey = (cid: string, level: Denoise): string => `${cid}|${level}`;
const stored = (key: string): string => `/podcast-noise/${encodeURIComponent(key)}.wav`;

export function createNoise(read: (cid: string) => Promise<Uint8Array | undefined>) {
  const state = cell<NoiseState>({ model: { state: "missing", share: 0 }, tracks: new Map() });
  let modelFetch: Promise<boolean> | null = null;
  let queue: Promise<void> = Promise.resolve();
  let worker: Worker | null = null;
  let disposed = false;

  const setModel = (model: NoiseState["model"]): void => state.set({ ...state.getSnapshot(), model });
  const setTrack = (key: string, track: { state: TrackState; share: number }): void => {
    const tracks = new Map(state.getSnapshot().tracks).set(key, track);
    state.set({ ...state.getSnapshot(), tracks });
  };
  const store = (): Promise<Cache | undefined> =>
    typeof caches === "undefined" ? Promise.resolve(undefined) : caches.open(STORE).catch(() => undefined);

  /** Fetches the model once; the service worker keeps what was fetched. True once it is on this device. */
  const fetchModel = (): Promise<boolean> => {
    if (modelFetch) return modelFetch;
    modelFetch = (async () => {
      try {
        if (typeof caches !== "undefined" && (await caches.match(wasmUrl))) {
          setModel({ state: "ready", share: 1 });
          return true;
        }
        setModel({ state: "loading", share: 0 });
        const res = await fetch(wasmUrl);
        if (!res.ok || !res.body) throw new Error(String(res.status));
        const total = Number(res.headers.get("content-length")) || 0;
        const reader = res.body.getReader();
        let got = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          got += value.length;
          if (total > 0) setModel({ state: "loading", share: Math.min(0.99, got / total) });
        }
        setModel({ state: "ready", share: 1 });
        return true;
      } catch {
        setModel({ state: "failed", share: 0 });
        modelFetch = null;
        return false;
      }
    })();
    return modelFetch;
  };

  const clean = (samples: Float32Array, level: Exclude<Denoise, "off">, onShare: (s: number) => void): Promise<Float32Array> =>
    new Promise((resolve, reject) => {
      worker?.terminate();
      const w = new Worker(new URL("./noise.worker.ts", import.meta.url), { type: "module" });
      worker = w;
      w.addEventListener("message", (event: MessageEvent<NoiseReply>) => {
        const m = event.data;
        if (m.kind === "progress") onShare(m.share);
        else {
          w.terminate();
          if (worker === w) worker = null;
          if (m.kind === "done") resolve(m.samples);
          else reject(new Error(m.message));
        }
      });
      w.addEventListener("error", () => reject(new Error("降噪没能完成")));
      const request: NoiseRequest = { wasmUrl, samples, attenuationDb: ATTENUATION[level] };
      w.postMessage(request, [samples.buffer]);
    });

  const process = async (cid: string, level: Exclude<Denoise, "off">): Promise<void> => {
    const key = noiseKey(cid, level);
    if (disposed) return;
    try {
      if (!(await fetchModel())) throw new Error("降噪模型还没下载完");
      setTrack(key, { state: "working", share: 0 });
      const bytes = await read(cid);
      if (!bytes) throw new Error("这台设备上找不到这条音轨");
      const sound = await decodeSound(bytes);
      const input = new Float32Array(resampleMono(sound.samples, sound.sampleRate, NOISE_RATE));
      const out = await clean(input, level, (share) => setTrack(key, { state: "working", share }));
      const cache = await store();
      await cache?.put(stored(key), new Response(encodeWav(aligned(out), NOISE_RATE, false), { headers: { "content-type": "audio/wav" } }));
      setTrack(key, { state: "done", share: 1 });
    } catch {
      setTrack(key, { state: "failed", share: 0 });
    }
  };

  return {
    state: state as Source<NoiseState>,
    fetchModel,
    /** Marks what is already cleaned on this device, and queues the rest of these tracks at this level. */
    async prepare(cids: readonly string[], level: Denoise): Promise<void> {
      if (level === "off") return;
      const cache = await store();
      for (const cid of cids) {
        const key = noiseKey(cid, level);
        const known = state.getSnapshot().tracks.get(key)?.state;
        if (known === "done" || known === "waiting" || known === "working") continue;
        if (await cache?.match(stored(key))) {
          setTrack(key, { state: "done", share: 1 });
          continue;
        }
        setTrack(key, { state: "waiting", share: 0 });
        queue = queue.then(() => process(cid, level));
      }
    },
    /** A cleaned track at this level, if this device has made it. */
    async cleaned(cid: string, level: Exclude<Denoise, "off">): Promise<Uint8Array | undefined> {
      const res = await (await store())?.match(stored(noiseKey(cid, level)));
      return res ? new Uint8Array(await res.arrayBuffer()) : undefined;
    },
    /** True once a track is cleaned at this level on this device. */
    done: (cid: string, level: Denoise): boolean =>
      level !== "off" && state.getSnapshot().tracks.get(noiseKey(cid, level))?.state === "done",
    dispose(): void {
      disposed = true;
      worker?.terminate();
      worker = null;
    },
  };
}

export type Noise = ReturnType<typeof createNoise>;
