/* 文字检测（PP-OCRv5 mobile det，DB 算法）：缩放、归一化、概率图二值化、连通域取框。
   只出轴对齐的框。拍歪的照片（几度）框住的是斜着的字，识别会丢字：所以 detSkew 从概率图里量出文字行的倾角，
   engine.ts 把整张图转正再检测、识别一遍（rotate）。倾斜超过 ±10° 的不管（量不准，也不常见）。 */
import type { Box, Img } from "./types.ts";

export interface DetInput {
  /** [1,3,h,w]，NCHW */
  tensor: Float32Array;
  /** 送进模型的宽高（32 的倍数） */
  w: number;
  h: number;
  /** 模型坐标 → 原图坐标的比例 */
  sx: number;
  sy: number;
}

const MEAN = [0.485, 0.456, 0.406] as const;
const STD = [0.229, 0.224, 0.225] as const;

/** 把最长边调到 target（至少放大到原来的 2 倍为止），宽高取 32 的倍数（至少 32）。
    小图放大才看得清小字（1000 px 宽的化验单截图，不放大会把「%」认成别的字）；大图（手机拍的 3000+ px）缩小是为了速度。 */
export function detSize(width: number, height: number, target = 1920): { w: number; h: number } {
  const r = Math.min(target / Math.max(width, height), 2);
  const round32 = (v: number) => Math.max(32, Math.round((v * r) / 32) * 32);
  return { w: round32(width), h: round32(height) };
}

/** 把原图缩放（双线性）并归一化。channels 决定通道顺序："bgr" 是 PaddleOCR 原本的顺序。 */
export function detPrepare(img: Img, limit = 1920, channels: "bgr" | "rgb" = "bgr"): DetInput {
  const { w, h } = detSize(img.width, img.height, limit);
  const out = new Float32Array(3 * w * h);
  const plane = w * h;
  const order = channels === "bgr" ? [2, 1, 0] : [0, 1, 2];
  const xr = img.width / w;
  const yr = img.height / h;
  for (let y = 0; y < h; y++) {
    const fy = Math.min(img.height - 1, (y + 0.5) * yr - 0.5);
    const y0 = Math.max(0, Math.floor(fy));
    const y1 = Math.min(img.height - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(img.width - 1, (x + 0.5) * xr - 0.5);
      const x0 = Math.max(0, Math.floor(fx));
      const x1 = Math.min(img.width - 1, x0 + 1);
      const wx = fx - x0;
      for (let c = 0; c < 3; c++) {
        const ch = order[c] as number;
        const p00 = img.data[(y0 * img.width + x0) * 4 + ch] as number;
        const p01 = img.data[(y0 * img.width + x1) * 4 + ch] as number;
        const p10 = img.data[(y1 * img.width + x0) * 4 + ch] as number;
        const p11 = img.data[(y1 * img.width + x1) * 4 + ch] as number;
        const v = (p00 * (1 - wx) + p01 * wx) * (1 - wy) + (p10 * (1 - wx) + p11 * wx) * wy;
        out[c * plane + y * w + x] = (v / 255 - (MEAN[c] as number)) / (STD[c] as number);
      }
    }
  }
  return { tensor: out, w, h, sx: img.width / w, sy: img.height / h };
}

export interface DetOptions {
  /** 概率图二值化阈值 */
  thresh?: number;
  /** 框内平均概率低于它的丢掉 */
  boxThresh?: number;
  /** 框外扩比例（DB 的 unclip） */
  unclip?: number;
  /** 原图上框的最小边长 */
  minSize?: number;
}

/** 概率图（h×w，值 0–1）→ 原图坐标的框，按先上后左排序。 */
export function detBoxes(prob: Float32Array | number[], w: number, h: number, sx: number, sy: number, o: DetOptions = {}): Box[] {
  const thresh = o.thresh ?? 0.3;
  const boxThresh = o.boxThresh ?? 0.6;
  const unclip = o.unclip ?? 1.5;
  const minSize = o.minSize ?? 3;
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const boxes: Box[] = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || (prob[start] as number) <= thresh) continue;
    let sp = 0;
    stack[sp++] = start;
    seen[start] = 1;
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    let sum = 0;
    let n = 0;
    while (sp) {
      const i = stack[--sp] as number;
      const x = i % w;
      const y = (i - x) / w;
      sum += prob[i] as number;
      n++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      const visit = (j: number) => {
        if (seen[j] || (prob[j] as number) <= thresh) return;
        seen[j] = 1;
        stack[sp++] = j;
      };
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (y > 0) visit(i - w);
      if (y < h - 1) visit(i + w);
    }
    if (sum / n < boxThresh) continue;
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    if (Math.min(bw, bh) * Math.min(sx, sy) < minSize) continue;
    /* DB 的外扩：距离 = 面积 × 比例 / 周长，四边各外扩这么多 */
    const d = (bw * bh * unclip) / (2 * (bw + bh));
    const ex0 = Math.max(0, x0 - d);
    const ey0 = Math.max(0, y0 - d);
    const ex1 = Math.min(w, x1 + 1 + d);
    const ey1 = Math.min(h, y1 + 1 + d);
    boxes.push({ x: ex0 * sx, y: ey0 * sy, w: (ex1 - ex0) * sx, h: (ey1 - ey0) * sy });
  }
  return boxes.sort((a, b) => a.y - b.y || a.x - b.x);
}

/** 文字行的倾角（弧度，正值是往右下斜）：每个细长的连通域（文字行）按二阶矩算主轴方向，按面积取加权中位数。
    细长的不到 5 个返回 0。 */
export function detSkew(prob: Float32Array | number[], w: number, h: number, sx = 1, sy = 1, thresh = 0.3): number {
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const found: { a: number; n: number }[] = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || (prob[start] as number) <= thresh) continue;
    let sp = 0;
    stack[sp++] = start;
    seen[start] = 1;
    let n = 0;
    let mx = 0;
    let my = 0;
    let mxx = 0;
    let myy = 0;
    let mxy = 0;
    while (sp) {
      const i = stack[--sp] as number;
      const x = (i % w) * sx;
      const y = Math.floor(i / w) * sy;
      n++;
      mx += x;
      my += y;
      mxx += x * x;
      myy += y * y;
      mxy += x * y;
      const px = i % w;
      const visit = (j: number) => {
        if (seen[j] || (prob[j] as number) <= thresh) return;
        seen[j] = 1;
        stack[sp++] = j;
      };
      if (px > 0) visit(i - 1);
      if (px < w - 1) visit(i + 1);
      if (i >= w) visit(i - w);
      if (i < w * (h - 1)) visit(i + w);
    }
    if (n < 30) continue;
    mx /= n;
    my /= n;
    const cxx = mxx / n - mx * mx;
    const cyy = myy / n - my * my;
    const cxy = mxy / n - mx * my;
    /* 主轴方向和长短轴之比：细长（长轴是短轴的 4 倍以上）、接近水平的才是文字行 */
    const a = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const tr = cxx + cyy;
    const disc = Math.sqrt(Math.max(0, ((cxx - cyy) / 2) ** 2 + cxy * cxy));
    const l1 = tr / 2 + disc;
    const l2 = Math.max(1e-6, tr / 2 - disc);
    if (l1 / l2 < 16 || Math.abs(a) > Math.PI / 18) continue;
    found.push({ a, n });
  }
  if (found.length < 5) return 0;
  found.sort((p, q) => p.a - q.a);
  const half = found.reduce((t, f) => t + f.n, 0) / 2;
  let acc = 0;
  for (const f of found) {
    acc += f.n;
    if (acc >= half) return f.a;
  }
  return 0;
}

/** 把图绕中心转 -a（把倾角 a 的文字转平），尺寸不变，转出画面的地方填白。双线性采样。 */
export function rotate(img: Img, a: number): Img {
  const { width: W, height: H } = img;
  const out = new Uint8ClampedArray(W * H * 4);
  const c = Math.cos(a);
  const s = Math.sin(a);
  const cx = W / 2;
  const cy = H / 2;
  for (let y = 0; y < H; y++) {
    const dy = y - cy;
    for (let x = 0; x < W; x++) {
      const dx = x - cx;
      const fx = cx + dx * c - dy * s;
      const fy = cy + dx * s + dy * c;
      const t = (y * W + x) * 4;
      if (fx < 0 || fy < 0 || fx > W - 1 || fy > H - 1) {
        out[t] = 255;
        out[t + 1] = 255;
        out[t + 2] = 255;
        out[t + 3] = 255;
        continue;
      }
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const x1 = Math.min(W - 1, x0 + 1);
      const y1 = Math.min(H - 1, y0 + 1);
      const wx = fx - x0;
      const wy = fy - y0;
      for (let k = 0; k < 4; k++) {
        const p00 = img.data[(y0 * W + x0) * 4 + k] as number;
        const p01 = img.data[(y0 * W + x1) * 4 + k] as number;
        const p10 = img.data[(y1 * W + x0) * 4 + k] as number;
        const p11 = img.data[(y1 * W + x1) * 4 + k] as number;
        out[t + k] = (p00 * (1 - wx) + p01 * wx) * (1 - wy) + (p10 * (1 - wx) + p11 * wx) * wy;
      }
    }
  }
  return { data: out, width: W, height: H };
}
