import * as ort from "onnxruntime-web/wasm";
import { allowedUnits } from "./lib/health/metrics/units.ts";
import { createEmbedder, EMBED_DIM, type Embedder } from "./lib/health/ocr/embed.ts";
import { createOcr, type Ocr, type OrtLike } from "./lib/health/ocr/engine.ts";
import { type Index, type MetricRef, queriesOf, type Suggestion, suggest, unpackVectors } from "./lib/health/ocr/match.ts";
import { OCR_METRICS } from "./lib/health/ocr/metrics.ts";
import { cacheStore, loadEmbedModels, loadModels, ModelError } from "./lib/health/ocr/models.ts";
import type { OcrEvent, OcrRequest } from "./ocr-protocol.ts";

const VECTORS = new URL("./lib/health/ocr/catalog-vectors.bin", import.meta.url).href;
const WASM = new URL("../../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm", import.meta.url).href;

const post = (m: OcrEvent) => (self as unknown as Worker).postMessage(m);
let ocr: Ocr | null = null;
let embedder: Embedder | null = null;
let index: Index | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function prepare(id: number, base: string) {
  if (ocr) return post({ id, evt: "ready" });
  try {
    const models = await loadModels({ base, store: cacheStore(), onProgress: (done, total) => post({ id, evt: "download", done, total }) });
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = { wasm: WASM };
    ocr = await createOcr(ort as unknown as OrtLike, models);
    post({ id, evt: "ready" });
  } catch (e) {
    post({
      id,
      evt: "error",
      code: e instanceof ModelError ? (e.code === "store" ? "network" : e.code) : "engine",
      detail: e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300),
    });
  }
}

const fail = (id: number, e: unknown) =>
  post({
    id,
    evt: "error",
    code: e instanceof ModelError ? (e.code === "store" ? "network" : e.code) : "engine",
    detail: e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300),
  });

async function prepareMatch(id: number, base: string) {
  if (embedder && index) return post({ id, evt: "ready" });
  try {
    const m = await loadEmbedModels({ base, store: cacheStore(), onProgress: (done, total) => post({ id, evt: "download", done, total }) });
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = { wasm: WASM };
    embedder = await createEmbedder(ort as unknown as OrtLike, m);
    const bytes = new Uint8Array(await (await fetch(VECTORS)).arrayBuffer());
    const vecs = unpackVectors(bytes, EMBED_DIM);
    if (vecs.length !== OCR_METRICS.length) throw new Error("catalog vectors out of date");
    const refs: MetricRef[] = OCR_METRICS.map((r) => ({
      code: r[0],
      name: r[1],
      units: allowedUnits({ code: r[0], unit: r[2] }),
      text: r[3] === "none",
    }));
    index = { refs, vecs };
    post({ id, evt: "ready" });
  } catch (e) {
    fail(id, e);
  }
}

async function match(id: number, req: Extract<OcrRequest, { op: "match" }>) {
  if (!embedder || !index) return post({ id, evt: "error", code: "engine" });
  try {
    let idx = index;
    if (req.extra.length) {
      const ev = await embedder.embed(
        req.extra.map((x) => x.name),
        "passage",
      );
      idx = {
        refs: [
          ...index.refs,
          ...req.extra.map((x) => ({ code: x.code, name: x.name, units: allowedUnits({ code: x.code, unit: x.unit }) })),
        ],
        vecs: [...index.vecs, ...ev],
      };
    }
    const qs = req.items.map((it) => queriesOf(it.name));
    const vecs = await embedder.embed(qs.flat(), "query");
    let pos = 0;
    const matches: Suggestion[][] = req.items.map((it, i) => {
      const k = (qs[i] as string[]).length;
      const mine = vecs.slice(pos, pos + k);
      pos += k;
      return suggest(idx, mine, it);
    });
    post({ id, evt: "matches", matches });
  } catch (e) {
    fail(id, e);
  }
}

async function recognize(id: number, req: Extract<OcrRequest, { op: "recognize" }>) {
  if (!ocr) return post({ id, evt: "error", code: "engine" });
  try {
    const lines = await ocr.recognize(req.img, { onProgress: (done, total) => post({ id, evt: "progress", done, total }) });
    post({ id, evt: "lines", lines });
  } catch (e) {
    post({ id, evt: "error", code: "engine", detail: e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300) });
  }
}

self.onmessage = (ev: MessageEvent<OcrRequest>) => {
  const m = ev.data;
  queue = queue.then(() => {
    switch (m.op) {
      case "prepare":
        return prepare(m.id, m.base);
      case "recognize":
        return recognize(m.id, m);
      case "prepareMatch":
        return prepareMatch(m.id, m.base);
      default:
        return match(m.id, m);
    }
  });
};
