import { DicomError } from "./parse.ts";

interface Huff {
  look: Uint16Array;
}

const broken: () => never = () => {
  throw new DicomError("broken");
};

function table(counts: Uint8Array, values: Uint8Array): Huff {
  const look = new Uint16Array(65_536);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < (counts[len - 1] as number); i++) {
      const from = code << (16 - len);
      const to = from + (1 << (16 - len));
      if (to > 65_536) broken();
      look.fill((len << 8) | (values[k++] as number), from, to);
      code++;
    }
    code <<= 1;
  }
  return { look };
}

interface Lossless {
  data: Uint16Array;
  rows: number;
  cols: number;
  parts: number;
}

export function decodeLossless(b: Uint8Array, expect: { rows: number; cols: number; samples: number }): Lossless {
  const u16 = (p: number): number => ((b[p] ?? 0) << 8) | (b[p + 1] ?? 0);
  const tables: (Huff | undefined)[] = [];
  let precision = 0;
  let rows = 0;
  let cols = 0;
  let ids: number[] = [];
  let restart = 0;
  let p = 2;
  if (u16(0) !== 0xffd8) broken();
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) broken();
    const mark = b[p + 1] as number;
    if (mark === 0xff) {
      p++;
      continue;
    }
    const len = u16(p + 2);
    const at = p + 4;
    const end = p + 2 + len;
    if (len < 2 || end > b.length) broken();
    if (mark === 0xc3) {
      precision = b[at] as number;
      rows = u16(at + 1);
      cols = u16(at + 3);
      const n = b[at + 5] as number;
      ids = [];
      for (let i = 0; i < n; i++) {
        ids.push(b[at + 6 + i * 3] as number);
        if (b[at + 7 + i * 3] !== 0x11) throw new DicomError("syntax");
      }
      if (precision < 2 || precision > 16) broken();
      if (rows !== expect.rows || cols !== expect.cols || n !== expect.samples) broken();
    } else if (mark >= 0xc0 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xc8 && mark !== 0xcc) throw new DicomError("syntax");
    else if (mark === 0xc4) {
      let q = at;
      while (q + 17 <= end) {
        const id = (b[q] as number) & 15;
        const counts = b.subarray(q + 1, q + 17);
        const n = counts.reduce((a, x) => a + x, 0);
        if (q + 17 + n > end) broken();
        tables[id] = table(counts, b.subarray(q + 17, q + 17 + n));
        q += 17 + n;
      }
    } else if (mark === 0xdd) restart = u16(at);
    else if (mark === 0xda) {
      const n = b[at] as number;
      if (!rows || n !== ids.length) broken();
      const use = ids.map((id) => {
        for (let i = 0; i < n; i++) if (b[at + 1 + i * 2] === id) return tables[(b[at + 2 + i * 2] as number) >> 4] ?? broken();
        return broken();
      });
      const predictor = b[at + 1 + n * 2] as number;
      const shift = (b[at + 3 + n * 2] as number) & 15;
      if (predictor < 1 || predictor > 7) broken();
      return { data: scan(b, end, use, { rows, cols, precision, predictor, shift, restart }), rows, cols, parts: n };
    }
    p = end;
  }
  return broken();
}

function scan(
  b: Uint8Array,
  from: number,
  use: Huff[],
  o: { rows: number; cols: number; precision: number; predictor: number; shift: number; restart: number },
): Uint16Array {
  const { rows, cols, predictor, shift, restart } = o;
  const n = use.length;
  const stride = cols * n;
  const out = new Uint16Array(rows * stride);
  const first = 1 << (o.precision - shift - 1);
  let p = from;
  let acc = 0;
  let have = 0;
  let padded = 0;

  const fill = (want: number): void => {
    while (have < want) {
      let x = b[p];
      if (x === undefined || (x === 0xff && b[p + 1] !== 0)) {
        if (++padded > 4) broken();
        x = 0;
      } else p += x === 0xff ? 2 : 1;
      acc = ((acc << 8) | x) & 0xffffff;
      have += 8;
    }
  };
  const peek16 = (): number => {
    fill(16);
    return (acc >>> (have - 16)) & 0xffff;
  };
  const diff = (h: Huff): number => {
    const hit = h.look[peek16()] as number;
    const len = hit >> 8;
    if (!len) broken();
    have -= len;
    const size = hit & 255;
    if (size === 0) return 0;
    if (size === 16) return 32_768;
    if (size > 16) broken();
    const v = peek16() >>> (16 - size);
    have -= size;
    return v < 1 << (size - 1) ? v - (1 << size) + 1 : v;
  };

  let left = restart;
  let fresh = 0;
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      if (restart && left === 0) {
        while (p + 1 < b.length && !(b[p] === 0xff && (b[p + 1] as number) >= 0xd0 && (b[p + 1] as number) <= 0xd7)) p++;
        if (p + 1 >= b.length) broken();
        p += 2;
        acc = 0;
        have = 0;
        padded = 0;
        left = restart;
        fresh = y * cols + x;
      }
      left--;
      const start = y * cols + x === fresh;
      const top = y * cols <= fresh && fresh < (y + 1) * cols;
      for (let c = 0; c < n; c++) {
        const i = y * stride + x * n + c;
        let guess: number;
        if (start) guess = first;
        else if (top) guess = out[i - n] as number;
        else if (x === 0) guess = out[i - stride] as number;
        else {
          const ra = out[i - n] as number;
          const rb = out[i - stride] as number;
          const rc = out[i - stride - n] as number;
          guess =
            predictor === 1
              ? ra
              : predictor === 2
                ? rb
                : predictor === 3
                  ? rc
                  : predictor === 4
                    ? ra + rb - rc
                    : predictor === 5
                      ? ra + ((rb - rc) >> 1)
                      : predictor === 6
                        ? rb + ((ra - rc) >> 1)
                        : (ra + rb) >> 1;
        }
        out[i] = (guess + diff(use[c] as Huff)) & 0xffff;
      }
    }
  if (shift) for (let i = 0; i < out.length; i++) out[i] = (out[i] as number) << shift;
  return out;
}
