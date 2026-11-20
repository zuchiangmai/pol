/* 原图、自己传的视频公开之前去掉元数据：手机拍的照片、视频里常带着拍摄地点（GPS，多半就是家）、设备、时间，
   还可能藏着第二张图（多图 JPEG）、一段视频（动态照片）、一条 GPS 轨迹（运动相机、无人机）。
   页面上画的那张经过 canvas 重新编码，本来就没有；原样留着的原图、视频在这里洗一遍再存、再发（园地的 keepFile）。
   一律按白名单：只留画出画面、放出声音要的那几样，别的都去掉；画面、声音的字节不碰。
   - JPEG：只留画面的段（量化表、帧、哈夫曼表、扫描、重启间隔）、JFIF、ICC 色彩、Adobe 的颜色变换，到第一张图的结尾（EOI）截断，
     后面接着的第二张图、动态照片的视频都不要；照片的方向（EXIF 的 Orientation）另写一段只有这一项的 EXIF，不然竖拍的会躺着
   - PNG：只留画面和颜色的块（含动图），到 IEND 截断
   - WebP：只留画面、透明、动画、ICC 几块，VP8X 里 EXIF、XMP 的标记清掉，RIFF 的长度重算
   - GIF：只留画面、透明和延时（图形控制）、循环（NETSCAPE2.0），注释、别的扩展（XMP）都去掉
   - MP4：顶层、moov 下、每条画面声音的轨下只留认得的几种（ftyp、moov、mdat、moof……；mvhd、trak、mvex、iods；tkhd、edts、mdia、tref），
     别的（udta、meta、uuid、厂商自己的）改名成 free、里面清零，填充用的 free、skip、wide 里面也清零；
     不是画面、声音的轨（字幕、GPS、运动数据），照样本表把它在 mdat 里的样本清零，整条轨清零改成 free；分片的（样本表在 moof 里）
     有这种轨就不收。mvhd、tkhd、mdhd 里的创建、修改时间，画面样本描述里的编码器名清零。长度不变，别的偏移都不用动；
     末尾认不得的尾巴截掉；截断了的（样本指到文件外面、最后一个盒子不完整）、一条画面声音轨都没有的不收。画面数据里编码器自己写的信息（比如 x264 的设置）不动
   - WebM 原样（浏览器、录屏录出来的，不带地点）
   认不出来的（格式坏了、读不懂的样本表）回 null，由调用的人决定不留 */

/** The byte at `i`; 0 past the end. */
const at = (b: Uint8Array, i: number): number => b[i] ?? 0;
const u16 = (b: Uint8Array, i: number): number => (at(b, i) << 8) | at(b, i + 1);
const u32 = (b: Uint8Array, i: number): number => ((at(b, i) << 24) | (at(b, i + 1) << 16) | (at(b, i + 2) << 8) | at(b, i + 3)) >>> 0;
const u32le = (b: Uint8Array, i: number): number => (at(b, i) | (at(b, i + 1) << 8) | (at(b, i + 2) << 16) | (at(b, i + 3) << 24)) >>> 0;
const tag = (b: Uint8Array, i: number): string => String.fromCharCode(at(b, i), at(b, i + 1), at(b, i + 2), at(b, i + 3));
const starts = (b: Uint8Array, i: number, text: string): boolean => [...text].every((c, k) => b[i + k] === c.charCodeAt(0));
const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/* ---------- JPEG ---------- */
/* EXIF（APP1 里 "Exif\0\0" 之后的 TIFF）里第 0 个 IFD 的 Orientation（0x0112），没有是 1 */
function orientation(seg: Uint8Array): number {
  const t = seg.subarray(6);
  if (t.length < 8) return 1;
  const le = at(t, 0) === 0x49 && at(t, 1) === 0x49;
  if (!le && !(at(t, 0) === 0x4d && at(t, 1) === 0x4d)) return 1;
  const r16 = (i: number): number => (le ? at(t, i) | (at(t, i + 1) << 8) : (at(t, i) << 8) | at(t, i + 1));
  const r32 = (i: number): number => (le ? u32le(t, i) : u32(t, i));
  const ifd = r32(4);
  if (ifd + 2 > t.length) return 1;
  const n = r16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > t.length) break;
    if (r16(e) === 0x0112 && r16(e + 2) === 3) {
      const v = r16(e + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/* 只有方向这一项的 EXIF 段（大端） */
function orientationSegment(v: number): Uint8Array {
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, v, 0, 0, 0, 0, 0, 0];
  return Uint8Array.from([0xff, 0xe1, 0, body.length + 2, ...body]);
}

/* 画面要的段：帧（SOF0–15，除了 C8 保留的那个）、哈夫曼表 C4、算术编码表 CC、量化表 DB、扫描 DA、行数 DC、重启间隔 DD；
   APP0 只要 JFIF、JFXX，APP2 只要 ICC_PROFILE（MPF 那种不要），APP14 只要 Adobe */
function keepJpeg(m: number, p: Uint8Array): boolean {
  if ((m >= 0xc0 && m <= 0xcf && m !== 0xc8) || m === 0xdb || m === 0xda || m === 0xdc || m === 0xdd) return true;
  if (m === 0xe0) return starts(p, 0, "JFIF\0") || starts(p, 0, "JFXX\0");
  if (m === 0xe2) return starts(p, 0, "ICC_PROFILE\0");
  if (m === 0xee) return starts(p, 0, "Adobe");
  return false;
}
export function stripJpeg(b: Uint8Array): Uint8Array | null {
  if (b.length < 4 || at(b, 0) !== 0xff || at(b, 1) !== 0xd8) return null;
  /* 第一次扫描（SOS）之前的段按「APP0、方向、其余」排；从第一次扫描起照原来的次序，到 EOI 为止 */
  const app0: Uint8Array[] = [],
    head: Uint8Array[] = [],
    tail: Uint8Array[] = [];
  let i = 2,
    turn = 1,
    scanning = false;
  while (i + 2 <= b.length) {
    if (at(b, i) !== 0xff) return null;
    const m = at(b, i + 1);
    if (m === 0xff) {
      i++;
      continue;
    } // 填充
    if (m === 0xd9) {
      tail.push(b.subarray(i, i + 2));
      return concat([b.subarray(0, 2), ...app0, ...(turn !== 1 ? [orientationSegment(turn)] : []), ...head, ...tail]);
    }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      (scanning ? tail : head).push(b.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 4 > b.length) return null;
    const len = u16(b, i + 2);
    if (m === 0xd8 || len < 2 || i + 2 + len > b.length) return null;
    const seg = b.subarray(i, i + 2 + len),
      p = b.subarray(i + 4, i + 2 + len);
    if (m === 0xe1 && starts(p, 0, "Exif\0") && turn === 1) turn = orientation(p);
    if (keepJpeg(m, p)) (scanning || m === 0xda ? tail : m === 0xe0 ? app0 : head).push(seg);
    i += 2 + len;
    if (m === 0xda) {
      /* 扫描的数据：一直到下一个真的标记（FF 后面不是 00、不是重启标记） */
      scanning = true;
      let j = i;
      while (j + 1 < b.length && !(at(b, j) === 0xff && at(b, j + 1) !== 0 && !(at(b, j + 1) >= 0xd0 && at(b, j + 1) <= 0xd7))) j++;
      if (j + 1 >= b.length) return null;
      tail.push(b.subarray(i, j));
      i = j;
    }
  }
  return null;
}

/* ---------- PNG ---------- */
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/* HDR 的两块：PNG 第三版（W3C 推荐标准，2025-06）定稿时改叫 mDCV、cLLI，草案里的 mDCv、cLLi 也留着（早先照草案写的文件） */
const PNG_KEEP = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "iCCP",
  "sBIT",
  "pHYs",
  "bKGD",
  "cICP",
  "mDCV",
  "cLLI",
  "mDCv",
  "cLLi",
  "acTL",
  "fcTL",
  "fdAT",
]);
export function stripPng(b: Uint8Array): Uint8Array | null {
  if (b.length < 8 || PNG_SIG.some((x, k) => b[k] !== x)) return null;
  const keep = [b.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= b.length) {
    const len = u32(b, i),
      type = tag(b, i + 4),
      end = i + 12 + len;
    if (end > b.length) return null;
    if (PNG_KEEP.has(type)) keep.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") return concat(keep);
  }
  return null;
}

/* ---------- WebP ---------- */
const WEBP_KEEP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);
export function stripWebp(b: Uint8Array): Uint8Array | null {
  if (b.length < 12 || tag(b, 0) !== "RIFF" || tag(b, 8) !== "WEBP") return null;
  const riff = Math.min(8 + u32le(b, 4), b.length);
  const keep: Uint8Array[] = [];
  let i = 12,
    vp8x: Uint8Array | null = null;
  while (i + 8 <= riff) {
    const type = tag(b, i),
      len = u32le(b, i + 4),
      end = i + 8 + len + (len & 1);
    if (i + 8 + len > riff) return null;
    if (WEBP_KEEP.has(type)) {
      const c = b.slice(i, Math.min(end, riff));
      if (type === "VP8X") vp8x = c;
      keep.push(c);
    }
    i = end;
  }
  if (vp8x && vp8x.length > 8) vp8x[8] = at(vp8x, 8) & ~(0x08 | 0x04);
  const body = concat(keep),
    out = new Uint8Array(12 + body.length);
  out.set(b.subarray(0, 12));
  out.set(body, 12);
  const size = out.length - 8;
  out[4] = size & 0xff;
  out[5] = (size >> 8) & 0xff;
  out[6] = (size >> 16) & 0xff;
  out[7] = (size >>> 24) & 0xff;
  return out;
}

/* ---------- GIF ---------- */
export function stripGif(b: Uint8Array): Uint8Array | null {
  if (b.length < 13 || !(starts(b, 0, "GIF87a") || starts(b, 0, "GIF89a"))) return null;
  const table = (flags: number): number => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let i = 13 + table(at(b, 10));
  const keep = [b.subarray(0, i)];
  /* 一串子块（长度、字节……，0 结尾），回结尾后面的位置 */
  const blocks = (from: number): number => {
    let j = from;
    while (j < b.length && at(b, j)) j += at(b, j) + 1;
    return j < b.length ? j + 1 : -1;
  };
  while (i < b.length) {
    const x = at(b, i);
    if (x === 0x3b) {
      keep.push(b.subarray(i, i + 1));
      return concat(keep);
    }
    if (x === 0x2c) {
      const lct = i + 10 > b.length ? -1 : table(at(b, i + 9)),
        end = lct < 0 ? -1 : blocks(i + 10 + lct + 1);
      if (end < 0) return null;
      keep.push(b.subarray(i, end));
      i = end;
      continue;
    }
    if (x === 0x21 && i + 2 < b.length) {
      const label = at(b, i + 1),
        end = blocks(i + 2);
      if (end < 0) return null;
      /* 图形控制（透明、延时），NETSCAPE2.0（循环）留着 */
      if (label === 0xf9 || (label === 0xff && at(b, i + 2) === 11 && starts(b, i + 3, "NETSCAPE2.0"))) keep.push(b.subarray(i, end));
      i = end;
      continue;
    }
    return null;
  }
  return null;
}

/* ---------- MP4 ---------- */
/* 一层盒子：[{ type, start, body, end }]；loose 的遇到坏的就停（末尾不成盒子的尾巴），不然坏了回 null */
interface Box {
  readonly type: string;
  readonly start: number;
  readonly body: number;
  readonly end: number;
}
function boxes(b: Uint8Array, from: number, to: number, loose = false): Box[] | null {
  const out: Box[] = [];
  let i = from;
  while (i + 8 <= to) {
    let size = u32(b, i),
      head = 8;
    if (size === 1) {
      if (i + 16 > to) break;
      size = u32(b, i + 8) * 2 ** 32 + u32(b, i + 12);
      head = 16;
    } else if (size === 0) size = to - i;
    if (size < head || i + size > to) break;
    out.push({ type: tag(b, i + 4), start: i, body: i + head, end: i + size });
    i += size;
  }
  return i === to || loose ? out : null;
}
const child = (b: Uint8Array, x: Box | null, type: string): Box | null =>
  x ? (boxes(b, x.body, x.end) || []).find((k) => k.type === type) || null : null;

/* 一条轨的样本在文件里占的地方，按块（chunk）给：[起, 止)。同一块里的样本在文件里是连着的，不用一个个列
   （PCM 声音一秒就有几万个样本）：固定大小的一块一次算完，大小不一的只累加、不建数组。样本表读不懂、指到文件外面回 null */
function chunks(b: Uint8Array, trak: Box): [number, number][] | null {
  const mdia = child(b, trak, "mdia"),
    minf = mdia && child(b, mdia, "minf"),
    stbl = minf && child(b, minf, "stbl");
  if (!stbl) return null;
  const stsz = child(b, stbl, "stsz"),
    stsc = child(b, stbl, "stsc"),
    stco = child(b, stbl, "stco"),
    co64 = child(b, stbl, "co64");
  if (!stsz || !stsc || !(stco || co64)) return child(b, stbl, "stz2") ? null : [];
  const fixed = u32(b, stsz.body + 4),
    count = u32(b, stsz.body + 8);
  if (stsz.body + 12 + (fixed ? 0 : count * 4) > stsz.end) return null;
  const co = (stco || co64) as Box,
    total = u32(b, co.body + 4),
    wide = !!co64;
  if (co.body + 8 + total * (wide ? 8 : 4) > co.end) return null;
  const runs = u32(b, stsc.body + 4);
  if (stsc.body + 8 + runs * 12 > stsc.end) return null;
  const out: [number, number][] = [];
  let k = 0;
  for (let r = 0; r < runs; r++) {
    const first = u32(b, stsc.body + 8 + r * 12),
      per = u32(b, stsc.body + 12 + r * 12);
    const next = r + 1 < runs ? u32(b, stsc.body + 8 + (r + 1) * 12) : total + 1;
    for (let c = first; c < next && c <= total && k < count; c++) {
      const at = wide
        ? u32(b, co.body + 8 + (c - 1) * 8) * 2 ** 32 + u32(b, co.body + 12 + (c - 1) * 8)
        : u32(b, co.body + 8 + (c - 1) * 4);
      const n = Math.min(per, count - k);
      let size = fixed * n;
      if (!fixed) for (let s = 0; s < n; s++) size += u32(b, stsz.body + 12 + (k + s) * 4);
      k += n;
      if (at + size > b.length) return null;
      if (size) out.push([at, at + size]);
    }
  }
  return out;
}
const handler = (b: Uint8Array, trak: Box): string => {
  const mdia = child(b, trak, "mdia"),
    hdlr = mdia && child(b, mdia, "hdlr");
  return hdlr && hdlr.body + 12 <= hdlr.end ? tag(b, hdlr.body + 8) : "";
};

/* 认得的盒子：顶层、moov 下、画面声音的轨下，别的（厂商的尾巴、XMP 的 uuid、udta、meta、不认得的）一律清零改名；
   填充用的 free、skip、wide 留着，里面清零（编辑软件把旧的盒子改名成 free，里面的字节还在） */
const MP4_TOP = new Set(["ftyp", "moov", "mdat", "free", "skip", "wide", "moof", "mfra", "sidx", "styp", "pdin"]);
const MP4_PAD = new Set(["free", "skip", "wide"]);
const MOOV_KEEP = new Set(["mvhd", "trak", "mvex", "iods"]);
const TRAK_KEEP = new Set(["tkhd", "edts", "mdia", "tref"]);
/* mvhd、tkhd、mdhd 里紧跟版本和标记的创建、修改时间：版本 0 各 4 字节，版本 1 各 8 字节 */
const clearTimes = (b: Uint8Array, x: Box | null): void => {
  if (!x || x.body + 4 > x.end) return;
  const n = at(b, x.body) === 1 ? 16 : 8;
  if (x.body + 4 + n <= x.end) b.fill(0, x.body + 4, x.body + 4 + n);
};
/* 画面的样本描述（stsd 里的 avc1、hvc1……）里 32 字节的编码器名（第 42 字节起） */
function clearCompressor(b: Uint8Array, trak: Box): void {
  const mdia = child(b, trak, "mdia"),
    minf = mdia && child(b, mdia, "minf"),
    stbl = minf && child(b, minf, "stbl"),
    stsd = stbl && child(b, stbl, "stsd");
  if (!stsd) return;
  for (const e of boxes(b, stsd.body + 8, stsd.end) || []) if (e.body + 74 <= e.end) b.fill(0, e.body + 42, e.body + 74);
}
/* 画面、声音的样本都在文件里（截断了的边下边播文件，样本表指到文件外面）；用 stz2 的查不了，算在里面 */
function inside(b: Uint8Array, trak: Box): boolean {
  if (chunks(b, trak)) return true;
  const mdia = child(b, trak, "mdia"),
    minf = mdia && child(b, mdia, "minf"),
    stbl = minf && child(b, minf, "stbl");
  return !!(stbl && child(b, stbl, "stz2"));
}

export function stripMp4(src: Uint8Array): Uint8Array | null {
  const top = boxes(src, 0, src.length, true) ?? [];
  if (!top.length || !top.some((x) => x.type === "moov")) return null;
  /* 停在一个认得的盒子上（它说的长度超出了文件）：文件被截断了，不收；停在认不得的字节上：厂商的尾巴，截掉 */
  const stop = (top[top.length - 1] as Box).end;
  if (stop + 8 <= src.length && MP4_TOP.has(tag(src, stop + 4))) return null;
  const b = src.slice(0, stop);
  /* 改名成 free、里面清零：长度不变，偏移都不用动，字节里也读不出来了 */
  const free = (x: Box): void => {
    b[x.start + 4] = 0x66;
    b[x.start + 5] = 0x72;
    b[x.start + 6] = 0x65;
    b[x.start + 7] = 0x65;
    b.fill(0, x.body, x.end);
  };
  const moovs = top.filter((x) => x.type === "moov"),
    kidsOf = new Map<Box, Box[]>();
  for (const m of moovs) {
    const k = boxes(b, m.body, m.end);
    if (!k) return null;
    kidsOf.set(m, k);
  }
  /* 分片的（样本表在 moof 里，moov 里是空的）：不是画面、声音的轨清不了样本，有这样的轨就不收 */
  const fragmented = top.some((x) => x.type === "moof") || [...kidsOf.values()].some((k) => k.some((x) => x.type === "mvex"));
  const later = top.filter((x) => !MP4_TOP.has(x.type));
  for (const x of top) if (MP4_PAD.has(x.type)) b.fill(0, x.body, x.end);
  let av = 0;
  for (const m of moovs) {
    for (const k of kidsOf.get(m) ?? []) {
      if (k.type === "mvhd") clearTimes(b, k);
      if (!MOOV_KEEP.has(k.type)) {
        later.push(k);
        continue;
      }
      if (k.type !== "trak") continue;
      const h = handler(b, k);
      if (h === "vide" || h === "soun") {
        const t = boxes(b, k.body, k.end),
          mdia = child(b, k, "mdia");
        if (!t || (!fragmented && !inside(b, k))) return null;
        for (const y of t) {
          if (!TRAK_KEEP.has(y.type)) later.push(y);
          if (y.type === "tkhd") clearTimes(b, y);
        }
        clearTimes(b, mdia && child(b, mdia, "mdhd"));
        if (h === "vide") clearCompressor(b, k);
        av++;
        continue;
      }
      /* 不是画面、声音的轨：先把它的样本在 mdat 里清零，再整条清掉 */
      if (fragmented) return null;
      const list = chunks(b, k);
      if (!list) return null;
      for (const [s, e] of list) b.fill(0, s, e);
      later.push(k);
    }
  }
  /* 一条画面、声音轨都没留下（只有字幕的、老 QuickTime 把轨都压在 cmov 里的）：洗出来是个放不了的空壳，不收 */
  if (!av) return null;
  for (const x of later) free(x);
  return b;
}

/** 按类型洗；不用洗的原样回；认不出来的回 null */
export function strip(bytes: Uint8Array, mime: string): Uint8Array | null {
  switch (mime) {
    case "image/jpeg":
      return stripJpeg(bytes);
    case "image/png":
      return stripPng(bytes);
    case "image/webp":
      return stripWebp(bytes);
    case "image/gif":
      return stripGif(bytes);
    case "video/mp4":
      return stripMp4(bytes);
    case "video/webm":
      return bytes;
    default:
      return null;
  }
}
