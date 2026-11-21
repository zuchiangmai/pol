/* 文字识别（PP-OCRv5 mobile rec，CTC）：裁剪一行、缩放到高 48、归一化、贪心解码。 */
import type { Box, Img } from "./types.ts";

export const REC_H = 48;
/** 一行最宽（模型输入宽）；更长的整体压缩，识别会变差，但不至于崩 */
export const REC_MAX_W = 1600;

export interface RecInput {
  /** [1,3,48,w]，NCHW */
  tensor: Float32Array;
  w: number;
}

/** 从原图裁出 box（先四周补一点），缩放到高 REC_H，(v/255 − 0.5)/0.5 归一化。 */
export function recPrepare(img: Img, box: Box, channels: "bgr" | "rgb" = "bgr"): RecInput {
  const padX = Math.round(box.h * 0.1);
  const padY = Math.round(box.h * 0.05);
  const x0 = Math.max(0, Math.floor(box.x - padX));
  const y0 = Math.max(0, Math.floor(box.y - padY));
  const x1 = Math.min(img.width, Math.ceil(box.x + box.w + padX));
  const y1 = Math.min(img.height, Math.ceil(box.y + box.h + padY));
  const cw = Math.max(1, x1 - x0);
  const ch = Math.max(1, y1 - y0);
  const w = Math.min(REC_MAX_W, Math.max(REC_H / 2, Math.ceil((REC_H * cw) / ch)));
  const out = new Float32Array(3 * REC_H * w);
  const plane = REC_H * w;
  const order = channels === "bgr" ? [2, 1, 0] : [0, 1, 2];
  for (let y = 0; y < REC_H; y++) {
    const fy = Math.min(ch - 1, Math.max(0, ((y + 0.5) * ch) / REC_H - 0.5));
    const ya = Math.floor(fy);
    const yb = Math.min(ch - 1, ya + 1);
    const wy = fy - ya;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(cw - 1, Math.max(0, ((x + 0.5) * cw) / w - 0.5));
      const xa = Math.floor(fx);
      const xb = Math.min(cw - 1, xa + 1);
      const wx = fx - xa;
      for (let c = 0; c < 3; c++) {
        const k = order[c] as number;
        const at = (yy: number, xx: number) => img.data[((y0 + yy) * img.width + (x0 + xx)) * 4 + k] as number;
        const v = (at(ya, xa) * (1 - wx) + at(ya, xb) * wx) * (1 - wy) + (at(yb, xa) * (1 - wx) + at(yb, xb) * wx) * wy;
        out[c * plane + y * w + x] = (v / 255 - 0.5) / 0.5;
      }
    }
  }
  return { tensor: out, w };
}

/** 字典文件 → 字表：每行一个字；模型的第 0 类是 CTC 空白，第 1…n 类是字典的字，最后一类是空格。 */
export function parseDict(text: string): string[] {
  const chars = text.split("\n").map((l) => l.replace(/\r$/, ""));
  if (chars.at(-1) === "") chars.pop();
  return ["", ...chars, " "];
}

/** logits/概率 [T, C] → 文字和置信度（贪心：每步取最大，合并重复，去掉空白）。 */
export function ctcDecode(
  out: Float32Array | number[],
  steps: number,
  classes: number,
  table: readonly string[],
): { text: string; score: number } {
  let text = "";
  let sum = 0;
  let n = 0;
  let prev = -1;
  for (let t = 0; t < steps; t++) {
    let best = 0;
    let bv = Number.NEGATIVE_INFINITY;
    for (let c = 0; c < classes; c++) {
      const v = out[t * classes + c] as number;
      if (v > bv) {
        bv = v;
        best = c;
      }
    }
    if (best !== 0 && best !== prev) {
      text += table[best] ?? "";
      sum += bv;
      n++;
    }
    prev = best;
  }
  return { text, score: n ? sum / n : 0 };
}
