/* OCR 引擎：把检测和识别两个 ONNX 模型接起来。onnxruntime 由调用方给（worker 里才加载，测试里换成假的）。
   模型字节、字典由调用方取来并已核对过指纹（models.ts）。单线程 WASM：多线程要跨源隔离，城邦页面没有。 */
import { type DetOptions, detBoxes, detPrepare, detSkew, rotate } from "./det.ts";
import { ctcDecode, parseDict, REC_H, recPrepare } from "./rec.ts";
import type { Img, OcrLine } from "./types.ts";

/** 倾角超过这个（弧度，约 0.4°）才转正：再小的转了也没用，还要多跑一遍检测 */
const SKEW_MIN = 0.007;

/** 用到的 onnxruntime-web 的一小部分 */
export interface OrtLike {
  InferenceSession: {
    create(model: Uint8Array, opts?: Record<string, unknown>): Promise<SessionLike>;
  };
  Tensor: new (type: "float32" | "int64", data: Float32Array | BigInt64Array, dims: number[]) => unknown;
}
export interface SessionLike {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array | number[]; dims: readonly number[] }>>;
  release?(): Promise<void>;
}

export interface Ocr {
  recognize(img: Img, o?: { limit?: number; det?: DetOptions; onProgress?: (done: number, total: number) => void }): Promise<OcrLine[]>;
  close(): Promise<void>;
}

export async function createOcr(
  ort: OrtLike,
  models: { det: Uint8Array; rec: Uint8Array; dict: string },
  cfg: { channels?: "bgr" | "rgb" } = {},
): Promise<Ocr> {
  const channels = cfg.channels ?? "bgr";
  const opts = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
  const det = await ort.InferenceSession.create(models.det, opts);
  const rec = await ort.InferenceSession.create(models.rec, opts);
  const table = parseDict(models.dict);
  const detIn = det.inputNames[0] as string;
  const recIn = rec.inputNames[0] as string;

  return {
    async recognize(input, o = {}) {
      const detect = async (im: Img) => {
        const d = detPrepare(im, o.limit, channels);
        const out = await det.run({ [detIn]: new ort.Tensor("float32", d.tensor, [1, 3, d.h, d.w]) });
        const prob = out[det.outputNames[0] as string];
        return prob ? { d, prob: prob.data as Float32Array } : null;
      };
      let img = input;
      let found = await detect(img);
      if (!found) return [];
      /* 拍歪了（超过 0.4°）：整张图转正，再检测一遍（坐标从此是转正后的图上的） */
      const a = detSkew(found.prob, found.d.w, found.d.h, found.d.sx, found.d.sy);
      if (Math.abs(a) > SKEW_MIN) {
        img = rotate(img, a);
        found = await detect(img);
        if (!found) return [];
      }
      const { d, prob } = found;
      const boxes = detBoxes(prob, d.w, d.h, d.sx, d.sy, o.det);
      const lines: OcrLine[] = [];
      for (const [i, box] of boxes.entries()) {
        const r = recPrepare(img, box, channels);
        const res = await rec.run({ [recIn]: new ort.Tensor("float32", r.tensor, [1, 3, REC_H, r.w]) });
        const y = res[rec.outputNames[0] as string];
        o.onProgress?.(i + 1, boxes.length);
        if (!y) continue;
        const [, steps, classes] = y.dims as [number, number, number];
        const t = ctcDecode(y.data, steps, classes, table);
        if (t.text.trim()) lines.push({ text: t.text.trim(), box, score: t.score });
      }
      return lines;
    },
    async close() {
      await det.release?.();
      await rec.release?.();
    },
  };
}
