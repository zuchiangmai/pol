/* OCR 引擎的纯函数部分：检测的缩放与取框、识别的裁剪与 CTC 解码、两个模型接起来。真模型在浏览器里验过（见 PR），这里用假的 onnxruntime。 */
import { describe, expect, it } from "vitest";
import { detBoxes, detPrepare, detSize } from "../src/client/lib/health/ocr/det.ts";
import { createOcr, type OrtLike } from "../src/client/lib/health/ocr/engine.ts";
import { ctcDecode, parseDict, REC_H, recPrepare } from "../src/client/lib/health/ocr/rec.ts";
import type { Img } from "../src/client/lib/health/ocr/types.ts";

const blank = (w: number, h: number, v = 255): Img => ({ data: new Uint8ClampedArray(w * h * 4).fill(v), width: w, height: h });

describe("detection", () => {
  it("scales the long side to the target in multiples of 32, enlarging small images at most twice", () => {
    expect(detSize(4000, 3000)).toEqual({ w: 1920, h: 1440 });
    expect(detSize(1000, 600)).toEqual({ w: 1920, h: 1152 });
    expect(detSize(300, 100)).toEqual({ w: 608, h: 192 });
    expect(detSize(10, 10)).toEqual({ w: 32, h: 32 });
  });

  it("normalises with the ImageNet mean and std, as NCHW", () => {
    const d = detPrepare(blank(64, 64, 255), 128);
    expect([d.w, d.h]).toEqual([128, 128]);
    expect(d.tensor).toHaveLength(3 * 128 * 128);
    expect(d.tensor[0]).toBeCloseTo((1 - 0.485) / 0.229, 4); // PaddleOCR 的做法：均值和方差按位置对通道（bgr 的第一个是蓝）
    expect(d.tensor[128 * 128]).toBeCloseTo((1 - 0.456) / 0.224, 4);
    expect(d.sx).toBeCloseTo(0.5);
  });

  it("finds text boxes in a probability map, grown outwards, in reading order, ignoring weak blobs", () => {
    const w = 100;
    const h = 60;
    const prob = new Float32Array(w * h);
    const fill = (x0: number, y0: number, x1: number, y1: number, p: number) => {
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) prob[y * w + x] = p;
    };
    fill(50, 10, 90, 20, 0.9); // 右上
    fill(5, 10, 30, 20, 0.9); // 左上
    fill(5, 40, 30, 50, 0.9); // 下
    fill(60, 40, 70, 50, 0.4); // 平均概率太低
    const boxes = detBoxes(prob, w, h, 2, 2);
    expect(boxes).toHaveLength(3);
    const left = boxes.find((b) => b.x < 20 && b.y < 40) as { x: number; y: number; w: number; h: number };
    expect(left.x).toBeLessThan(10); // 5 × 2 再往外扩
    expect(left.w).toBeGreaterThan(26 * 2);
    expect(boxes.some((b) => b.y > 60)).toBe(true);
  });
});

describe("recognition", () => {
  it("crops a line and scales it to height 48", () => {
    const r = recPrepare(blank(400, 200, 0), { x: 100, y: 80, w: 200, h: 40 });
    expect(r.tensor).toHaveLength(3 * REC_H * r.w);
    expect(r.w).toBeGreaterThan(200);
    expect(r.tensor[0]).toBeCloseTo(-1, 4);
  });

  it("builds the character table: blank first, the dictionary, a space last", () => {
    expect(parseDict("a\nb\n")).toEqual(["", "a", "b", " "]);
    expect(parseDict("a\r\nb")).toEqual(["", "a", "b", " "]);
  });

  it("decodes CTC greedily: collapses repeats, drops blanks, averages the confidence", () => {
    const table = ["", "a", "b", " "];
    const step = (c: number, p = 0.9) => [0, 1, 2, 3].map((k) => (k === c ? p : 0.01));
    const out = [step(1), step(1), step(0), step(1), step(2), step(2)].flat();
    const r = ctcDecode(out, 6, 4, table);
    expect(r.text).toBe("aab");
    expect(r.score).toBeCloseTo(0.9);
    expect(ctcDecode([...step(0), ...step(0)], 2, 4, table)).toEqual({ text: "", score: 0 });
  });
});

describe("the two models together (fake onnxruntime)", () => {
  it("detects, recognises each box and reports progress", async () => {
    const w = 64;
    const h = 64;
    const prob = new Float32Array(w * h);
    for (const [y0, y1] of [
      [5, 15],
      [30, 40],
    ] as const)
      for (let y = y0; y <= y1; y++) for (let x = 5; x < 50; x++) prob[y * w + x] = 0.95;
    const table = ["", "x", "y", " "];
    let call = 0;
    const ort: OrtLike = {
      Tensor: class {
        type: string;
        data: Float32Array;
        dims: number[];
        constructor(type: string, data: Float32Array, dims: number[]) {
          this.type = type;
          this.data = data;
          this.dims = dims;
        }
      } as unknown as OrtLike["Tensor"],
      InferenceSession: {
        async create(model) {
          const isDet = model[0] === 1;
          return {
            inputNames: ["in"],
            outputNames: ["out"],
            async run() {
              if (isDet) return { out: { data: prob, dims: [1, 1, h, w] } };
              const c = call++ % 2 ? 2 : 1;
              return { out: { data: [0, ...Array(3).fill(0)].map((_, k) => (k === c ? 0.99 : 0.001)), dims: [1, 1, 4] } };
            },
          };
        },
      },
    };
    const ocr = await createOcr(ort, { det: new Uint8Array([1]), rec: new Uint8Array([2]), dict: "x\ny" });
    const seen: number[] = [];
    const lines = await ocr.recognize(blank(64, 64), { limit: 64, onProgress: (d, t) => seen.push(d * 10 + t) });
    expect(lines.map((l) => l.text)).toEqual(["x", "y"]);
    expect(seen).toEqual([12, 22]);
    expect(table).toHaveLength(4);
  });
});
