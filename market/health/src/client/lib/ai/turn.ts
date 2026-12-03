import type { Img } from "../health/ocr/types.ts";

/** The image turned clockwise by the given number of quarter turns. */
export function turnImg(img: Img, quarters: number): Img {
  const q = ((quarters % 4) + 4) % 4;
  if (!q) return img;
  const { width: w, height: h, data } = img;
  const W = q === 2 ? w : h;
  const H = q === 2 ? h : w;
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [nx, ny] = q === 1 ? [h - 1 - y, x] : q === 2 ? [w - 1 - x, h - 1 - y] : [y, w - 1 - x];
      const s = (y * w + x) * 4;
      out.set(data.subarray(s, s + 4), (ny * W + nx) * 4);
    }
  return { data: out, width: W, height: H };
}
