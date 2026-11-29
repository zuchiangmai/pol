import { Inflate } from "fflate";

interface ZipEntry {
  name: string;
  method: number;
  csize: number;
  usize: number;
  local: number;
}

export class ZipError extends Error {
  code: "not_zip" | "method" | "broken";
  constructor(code: "not_zip" | "method" | "broken") {
    super(code);
    this.code = code;
    this.name = "ZipError";
  }
}

type Read = (pos: number, len: number) => Promise<Uint8Array>;
const u16 = (b: Uint8Array, p: number) => (b[p] as number) | ((b[p + 1] as number) << 8);
const u32 = (b: Uint8Array, p: number) =>
  ((b[p] as number) | ((b[p + 1] as number) << 8) | ((b[p + 2] as number) << 16) | ((b[p + 3] as number) << 24)) >>> 0;
const u64 = (b: Uint8Array, p: number) => {
  const v = u32(b, p) + u32(b, p + 4) * 2 ** 32;
  if (!Number.isSafeInteger(v)) throw new ZipError("broken");
  return v;
};

export async function listEntries(read: Read, size: number): Promise<ZipEntry[]> {
  const tailLen = Math.min(size, 22 + 65_535);
  const tail = await read(size - tailLen, tailLen);
  let e = -1;
  for (let p = tail.length - 22; p >= 0; p--)
    if (u32(tail, p) === 0x06054b50 && p + 22 + u16(tail, p + 20) === tail.length) {
      e = p;
      break;
    }
  if (e < 0) throw new ZipError("not_zip");
  let count = u16(tail, e + 10);
  let cdSize = u32(tail, e + 12);
  let cdOff = u32(tail, e + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
    const locPos = size - tailLen + e - 20;
    if (locPos < 0) throw new ZipError("broken");
    const loc = await read(locPos, 20);
    if (u32(loc, 0) !== 0x07064b50) throw new ZipError("broken");
    const z = await read(u64(loc, 8), 56);
    if (u32(z, 0) !== 0x06064b50) throw new ZipError("broken");
    count = u64(z, 32);
    cdSize = u64(z, 40);
    cdOff = u64(z, 48);
  }
  if (cdOff + cdSize > size) throw new ZipError("broken");
  const cd = await read(cdOff, cdSize);
  const dec = new TextDecoder();
  const out: ZipEntry[] = [];
  for (let p = 0, i = 0; i < count; i++) {
    if (p + 46 > cd.length || u32(cd, p) !== 0x02014b50) throw new ZipError("broken");
    const nlen = u16(cd, p + 28);
    const xlen = u16(cd, p + 30);
    const clen = u16(cd, p + 32);
    let csize = u32(cd, p + 20);
    let usize = u32(cd, p + 24);
    let local = u32(cd, p + 42);
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) {
      const x = cd.subarray(p + 46 + nlen, p + 46 + nlen + xlen);
      let found = false;
      for (let q = 0; q + 4 <= x.length; ) {
        const id = u16(x, q);
        const len = u16(x, q + 2);
        if (id === 0x0001) {
          let r = q + 4;
          const next = () => {
            if (r + 8 > q + 4 + len) throw new ZipError("broken");
            const v = u64(x, r);
            r += 8;
            return v;
          };
          if (usize === 0xffffffff) usize = next();
          if (csize === 0xffffffff) csize = next();
          if (local === 0xffffffff) local = next();
          found = true;
          break;
        }
        q += 4 + len;
      }
      if (!found) throw new ZipError("broken");
    }
    out.push({ name: dec.decode(cd.subarray(p + 46, p + 46 + nlen)), method: u16(cd, p + 10), csize, usize, local });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

/** 主数据文件：顶层目录下最大的 .xml（名字随系统语言变：export.xml、导出.xml……），不是 export_cda.xml */
export function mainXml(entries: readonly ZipEntry[]): ZipEntry | undefined {
  return entries.filter((e) => /^[^/]+\/[^/]+\.xml$/i.test(e.name) && !/_cda\.xml$/i.test(e.name)).sort((a, b) => b.usize - a.usize)[0];
}

/** 一个条目解压后的内容，一块一块给（step：每次读多少压缩字节；小一点，解压出来的一块就不会太大） */
export async function* entryChunks(read: Read, e: ZipEntry, step = 64 * 1024, onRead?: (done: number) => void): AsyncGenerator<Uint8Array> {
  const lh = await read(e.local, 30);
  if (u32(lh, 0) !== 0x04034b50) throw new ZipError("broken");
  const start = e.local + 30 + u16(lh, 26) + u16(lh, 28);
  if (e.method !== 0 && e.method !== 8) throw new ZipError("method");
  let out: Uint8Array[] = [];
  let total = 0;
  const inf = e.method === 8 ? new Inflate((chunk) => out.push(chunk)) : null;
  for (let p = 0; p < e.csize; p += step) {
    const n = Math.min(step, e.csize - p);
    const data = await read(start + p, n);
    if (data.length !== n) throw new ZipError("broken");
    const last = p + n >= e.csize;
    if (inf) inf.push(data, last);
    else out.push(data);
    onRead?.(p + n);
    for (const c of out) {
      total += c.length;
      yield c;
    }
    out = [];
  }
  if (total !== e.usize) throw new ZipError("broken");
}
