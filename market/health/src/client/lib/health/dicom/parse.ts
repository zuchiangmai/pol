export type DicomErrorCode = "not_dicom" | "broken" | "short" | "syntax" | "no_image";

export class DicomError extends Error {
  code: DicomErrorCode;
  constructor(code: DicomErrorCode) {
    super(code);
    this.code = code;
    this.name = "DicomError";
  }
}

export const SYNTAX = {
  implicit: "1.2.840.10008.1.2",
  explicit: "1.2.840.10008.1.2.1",
  big: "1.2.840.10008.1.2.2",
  rle: "1.2.840.10008.1.2.5",
  jpeg: "1.2.840.10008.1.2.4.50",
  lossless: "1.2.840.10008.1.2.4.57",
  lossless1: "1.2.840.10008.1.2.4.70",
} as const;

const DEFLATED = "1.2.840.10008.1.2.1.99";
const LONG = new Set(["OB", "OD", "OF", "OL", "OV", "OW", "SQ", "SV", "UC", "UN", "UR", "UT", "UV"]);
const UNDEF = 0xffffffff;
const ITEM = 0xfffee000;
const ITEM_END = 0xfffee00d;
const SEQ_END = 0xfffee0dd;
const PIXELS = 0x7fe00010;
const MAX_DEPTH = 12;

const SEQS = new Set([0x52009229, 0x52009230, 0x00209113, 0x00209116, 0x00289110, 0x00289132, 0x00289145]);

interface Value {
  at: number;
  len: number;
  items?: DataSet[];
}
export type DataSet = Map<number, Value>;

interface Pixels {
  at: number;
  len: number;
  wrapped: boolean;
}

export interface Parsed {
  syntax: string;
  big: boolean;
  set: DataSet;
  pixels: Pixels | null;
}

const ascii = (b: Uint8Array, at: number, len: number): string => {
  let s = "";
  for (let i = at; i < at + len; i++) s += String.fromCharCode(b[i] ?? 0);
  return s;
};

const trimmed = (s: string): string => s.replace(/[\0\s]+$/g, "").trimStart();

export function isPart10(b: Uint8Array): boolean {
  return b.length >= 132 && ascii(b, 128, 4) === "DICM";
}

class Walker {
  bytes: Uint8Array;
  view: DataView;
  little: boolean;
  explicit: boolean;
  at: number;
  pixels: Pixels | null = null;

  constructor(bytes: Uint8Array, at: number, explicit: boolean, little: boolean) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.at = at;
    this.explicit = explicit;
    this.little = little;
  }

  need(n: number): void {
    if (this.at + n > this.bytes.length) throw new DicomError("short");
  }

  tag(): number {
    this.need(4);
    const t = this.view.getUint16(this.at, this.little) * 0x10000 + this.view.getUint16(this.at + 2, this.little);
    this.at += 4;
    return t;
  }

  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.at, this.little);
    this.at += 4;
    return v;
  }

  head(tag: number): { vr: string; len: number } {
    if (!this.explicit || tag === ITEM || tag === ITEM_END || tag === SEQ_END) return { vr: "", len: this.u32() };
    this.need(4);
    const vr = ascii(this.bytes, this.at, 2);
    if (!/^[A-Z]{2}$/.test(vr)) throw new DicomError("broken");
    if (LONG.has(vr)) {
      this.at += 4;
      return { vr, len: this.u32() };
    }
    const len = this.view.getUint16(this.at + 2, this.little);
    this.at += 4;
    return { vr, len };
  }

  skip(len: number): void {
    this.need(len);
    this.at += len;
  }

  items(len: number, depth: number): DataSet[] {
    if (depth > MAX_DEPTH) throw new DicomError("broken");
    const end = len === UNDEF ? Number.POSITIVE_INFINITY : this.at + len;
    const out: DataSet[] = [];
    while (this.at < end) {
      const tag = this.tag();
      const n = this.u32();
      if (tag === SEQ_END) return out;
      if (tag !== ITEM) throw new DicomError("broken");
      out.push(this.set(n === UNDEF ? Number.POSITIVE_INFINITY : this.at + n, depth + 1, false));
    }
    return out;
  }

  set(end: number, depth: number, top: boolean): DataSet {
    if (depth > MAX_DEPTH) throw new DicomError("broken");
    const out: DataSet = new Map();
    while (this.at < end) {
      if (top && this.at >= this.bytes.length) break;
      const tag = this.tag();
      const { vr, len } = this.head(tag);
      if (tag === ITEM_END) return out;
      if (tag === PIXELS && top) {
        this.pixels = { at: this.at, len: len === UNDEF ? this.bytes.length - this.at : len, wrapped: len === UNDEF };
        return out;
      }
      if (vr === "SQ" || len === UNDEF || (!vr && SEQS.has(tag))) {
        const was = this.explicit;
        if (vr === "UN") this.explicit = false;
        const at = this.at;
        const items = this.items(len, depth);
        this.explicit = was;
        out.set(tag, { at, len: 0, items });
        continue;
      }
      out.set(tag, { at: this.at, len });
      this.skip(len);
    }
    return out;
  }
}

function metaSyntax(b: Uint8Array): { syntax: string; at: number } {
  const w = new Walker(b, 132, true, true);
  let syntax = "";
  while (w.at + 8 <= b.length) {
    const from = w.at;
    if (w.view.getUint16(from, true) !== 2) return { syntax, at: from };
    const tag = w.tag();
    const { len } = w.head(tag);
    w.need(len);
    if (tag === 0x00020010) syntax = trimmed(ascii(b, w.at, len));
    w.at += len;
  }
  throw new DicomError("short");
}

export function parseDicom(b: Uint8Array): Parsed {
  if (!isPart10(b)) throw new DicomError("not_dicom");
  const { syntax, at } = metaSyntax(b);
  if (!syntax) throw new DicomError("broken");
  if (syntax === DEFLATED) throw new DicomError("syntax");
  const big = syntax === SYNTAX.big;
  const w = new Walker(b, at, syntax !== SYNTAX.implicit, !big);
  const set = w.set(Number.POSITIVE_INFINITY, 0, true);
  return { syntax, big, set, pixels: w.pixels };
}

const CHARSETS: Record<string, string> = {
  "ISO_IR 192": "utf-8",
  GB18030: "gb18030",
  GBK: "gbk",
  "ISO 2022 IR 58": "gb18030",
  "ISO_IR 100": "iso-8859-1",
  "ISO_IR 101": "iso-8859-2",
  "ISO_IR 144": "iso-8859-5",
  "ISO_IR 166": "windows-874",
  "ISO_IR 13": "shift_jis",
  "ISO 2022 IR 13": "shift_jis",
  "ISO 2022 IR 87": "iso-2022-jp",
  "ISO 2022 IR 149": "euc-kr",
};

export function reader(b: Uint8Array, p: Pick<Parsed, "big">) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const text = (s: DataSet, tag: number): string => {
    const v = s.get(tag);
    return v && !v.items ? trimmed(ascii(b, v.at, v.len)) : "";
  };
  return {
    text,
    words(s: DataSet, tag: number, charset: string): string {
      const v = s.get(tag);
      if (!v || v.items) return "";
      const label = charset
        .split("\\")
        .map((c) => CHARSETS[c.trim()])
        .find(Boolean);
      const raw = b.subarray(v.at, v.at + v.len);
      const [first = "", ...rest] = new TextDecoder(label ?? "utf-8").decode(raw).split(String.fromCharCode(27));
      return trimmed(first + rest.map((x) => x.replace(/^[$(),\-.]*[A-Z0-9]/, "")).join(""));
    },
    nums(s: DataSet, tag: number): number[] {
      const t = text(s, tag);
      return t ? t.split("\\").map((x) => Number.parseFloat(x)) : [];
    },
    u16(s: DataSet, tag: number): number | undefined {
      const v = s.get(tag);
      return v && !v.items && v.len >= 2 ? view.getUint16(v.at, !p.big) : undefined;
    },
  };
}

export function itemOf(s: DataSet | undefined, tag: number, i = 0): DataSet | undefined {
  return s?.get(tag)?.items?.[i];
}
