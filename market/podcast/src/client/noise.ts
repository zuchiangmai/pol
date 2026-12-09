import { cell, type Source } from "@pol/app-kit";
import type { Denoise } from "../model.ts";
import { encodeWav, resampleMono } from "./audio.ts";
import { decodeSound } from "./media.ts";
import type { NoiseReply, NoiseRequest } from "./noise.worker.ts";

const NOISE_RATE = 48_000;
export const ATTENUATION: Readonly<Record<Exclude<Denoise, "off">, number>> = { light: 12, standard: 100 };
export const NOISE_DELAY = 1440;
export const NOISE_MODEL_SHA256 = "596034b83a03b546f33daa14b791bcdb59655cb3a07053ac39ddb0ba42c52fa4";
export const NOISE_MODEL_CACHE_KEY = "/podcast-noise/model/df_bg-0.1.0.wasm";
export const NOISE_MODEL_URLS: readonly string[] = [
  "https://cdn.jsdelivr.net/npm/@lofcz/deepfilternet-web@0.1.0/dist/df_bg.wasm",
  "https://unpkg.com/@lofcz/deepfilternet-web@0.1.0/dist/df_bg.wasm",
];

export function aligned(out: Float32Array, delay: number = NOISE_DELAY): Float32Array {
  const moved = new Float32Array(out.length);
  moved.set(out.subarray(Math.min(delay, out.length)));
  return moved;
}

const STORE = "pol-podcast-noise-v1";

type ModelState = "missing" | "loading" | "ready" | "failed";
type TrackState = "waiting" | "working" | "done" | "failed";

export interface NoiseState {
  readonly model: { readonly state: ModelState; readonly share: number };
  readonly tracks: ReadonlyMap<string, { readonly state: TrackState; readonly share: number }>;
}

interface NoiseOptions {
  readonly modelUrls?: readonly string[];
  readonly modelSha256?: string;
}

export const noiseKey = (cid: string, level: Denoise): string => `${cid}|${level}`;
const stored = (key: string): string => `/podcast-noise/${encodeURIComponent(key)}.wav`;

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function readResponseBytes(res: Response, onProgress: (share: number) => void): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (total > 0) onProgress(Math.min(0.99, got / total));
  }
  const out = new Uint8Array(got);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function createNoise(read: (cid: string) => Promise<Uint8Array | undefined>, options: NoiseOptions = {}) {
  const modelUrls = options.modelUrls ?? NOISE_MODEL_URLS;
  const expectedSha256 = options.modelSha256 ?? NOISE_MODEL_SHA256;
  const state = cell<NoiseState>({ model: { state: "missing", share: 0 }, tracks: new Map() });
  let modelFetch: Promise<boolean> | null = null;
  let memoryModel: Uint8Array | null = null;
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

  const loadCachedModel = async (): Promise<Uint8Array | undefined> => {
    if (memoryModel) return memoryModel.slice();
    const cache = await store();
    const hit = await cache?.match(NOISE_MODEL_CACHE_KEY);
    if (!hit) return undefined;
    return new Uint8Array(await hit.arrayBuffer());
  };

  const fetchModel = (): Promise<boolean> => {
    if (modelFetch) return modelFetch;
    modelFetch = (async () => {
      try {
        const cache = await store();
        if (memoryModel || (await cache?.match(NOISE_MODEL_CACHE_KEY))) {
          setModel({ state: "ready", share: 1 });
          return true;
        }
        setModel({ state: "loading", share: 0 });
        let verified: Uint8Array | null = null;
        for (const url of modelUrls) {
          try {
            const res = await fetch(url);
            if (!res.ok) continue;
            const bytes = await readResponseBytes(res, (share) => setModel({ state: "loading", share }));
            if ((await sha256Hex(bytes)) !== expectedSha256) continue;
            verified = bytes;
            break;
          } catch {}
        }
        if (!verified) {
          setModel({ state: "failed", share: 0 });
          modelFetch = null;
          return false;
        }
        if (cache) {
          await cache.put(
            NOISE_MODEL_CACHE_KEY,
            new Response(verified.slice().buffer, { headers: { "content-type": "application/wasm" } }),
          );
        } else {
          memoryModel = verified;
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

  const clean = (
    wasmBytes: Uint8Array,
    samples: Float32Array,
    level: Exclude<Denoise, "off">,
    onShare: (s: number) => void,
  ): Promise<Float32Array> =>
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
      w.addEventListener("error", () => reject(new Error("Couldn’t finish noise reduction.")));
      const request: NoiseRequest = { wasmBytes, samples, attenuationDb: ATTENUATION[level] };
      w.postMessage(request, [wasmBytes.buffer, samples.buffer]);
    });

  const process = async (cid: string, level: Exclude<Denoise, "off">): Promise<void> => {
    const key = noiseKey(cid, level);
    if (disposed) return;
    try {
      if (!(await fetchModel())) throw new Error("The noise reduction model hasn’t finished downloading.");
      const wasmBytes = await loadCachedModel();
      if (!wasmBytes) throw new Error("The noise reduction model hasn’t finished downloading.");
      setTrack(key, { state: "working", share: 0 });
      const bytes = await read(cid);
      if (!bytes) throw new Error("This track isn’t on this device.");
      const sound = await decodeSound(bytes);
      const input = new Float32Array(resampleMono(sound.samples, sound.sampleRate, NOISE_RATE));
      const out = await clean(wasmBytes, input, level, (share) => setTrack(key, { state: "working", share }));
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
    async cleaned(cid: string, level: Exclude<Denoise, "off">): Promise<Uint8Array | undefined> {
      const res = await (await store())?.match(stored(noiseKey(cid, level)));
      return res ? new Uint8Array(await res.arrayBuffer()) : undefined;
    },
    done: (cid: string, level: Denoise): boolean =>
      level !== "off" && state.getSnapshot().tracks.get(noiseKey(cid, level))?.state === "done",
    dispose(): void {
      disposed = true;
      worker?.terminate();
      worker = null;
    },
  };
}
