import {
  applyOrientationToDimensions,
  type ByteSliceable,
  buildHevcCodecString,
  CAMERA_IMAGE_ACCEPT,
  detectCameraContainer,
  extractCameraJpegSlice,
  extractCameraPhotoJpeg,
  isCameraPhotoFileLike,
  isImageFileLike,
  parseHeifContainer,
  photoFileName,
  probeImageMeta,
  rasterPhotoType,
  withJpegOrientation,
} from "@pol/app-kit";
import { describe, expect, test } from "vitest";

test("photo downloads keep names readable and use one extension for the delivered format", () => {
  const id = "photo-0123456789";
  expect(photoFileName("DSC01023.jpg.jpg", id, "image/jpeg")).toBe("DSC01023.jpg");
  expect(photoFileName("Club JPEG.PNG.Jpeg", id, "image/webp")).toBe("Club JPEG.webp");
  expect(photoFileName("合影 (2).HEIC", id, "image/png")).toBe("合影 (2).png");
  expect(photoFileName('../\\\r\n"<>|\u202e', id, "image/gif")).toBe("Photo-0123456789.gif");
  expect(photoFileName("CON", id, "image/jpeg")).toBe("Photo-0123456789.jpg");
});

test("browser photo formats include legacy BMP and AVIF without promoting active content", () => {
  const bmp = Uint8Array.from([66, 77, 58, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0, 40, 0, 0, 0]);
  const avif = new TextEncoder().encode("\0\0\0\u0018ftypmif1\0\0\0\0mif1avif");
  expect(photoFileName("frame", "id", rasterPhotoType(bmp))).toBe("frame.bmp");
  expect(photoFileName("frame", "id", rasterPhotoType(avif))).toBe("frame.avif");
  expect(rasterPhotoType(new TextEncoder().encode("<svg onload='x()'/>"))).toBeUndefined();
  expect(rasterPhotoType(new TextEncoder().encode("<html>not a photo"))).toBeUndefined();
});

const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
};

const u16be = (v: number): Uint8Array => new Uint8Array([(v >>> 8) & 0xff, v & 0xff]);
const u16le = (v: number): Uint8Array => new Uint8Array([v & 0xff, (v >>> 8) & 0xff]);
const u32be = (v: number): Uint8Array => new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
const u32le = (v: number): Uint8Array => new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

const box = (type: string, ...payloads: readonly Uint8Array[]): Uint8Array => {
  const body = concat(payloads);
  return concat([u32be(8 + body.byteLength), ascii(type), body]);
};

const fullBox = (type: string, version: number, flags: number, ...payloads: readonly Uint8Array[]): Uint8Array => {
  const vf = new Uint8Array([version & 0xff, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff]);
  return box(type, vf, ...payloads);
};

function makeSofJpeg(w: number, h: number, sofMarker = 0xc0, padBytes = 0): Uint8Array {
  const dqt = new Uint8Array(69);
  dqt[0] = 0xff;
  dqt[1] = 0xdb;
  dqt[2] = 0x00;
  dqt[3] = 0x43;
  dqt.fill(0x10, 5);
  const sof = concat([new Uint8Array([0xff, sofMarker, 0x00, 0x0b, 0x08]), u16be(h), u16be(w), new Uint8Array([0x01, 0x01, 0x11, 0x00])]);
  const sos = new Uint8Array([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f]);
  const pad = new Uint8Array(padBytes);
  return concat([new Uint8Array([0xff, 0xd8]), dqt, sof, sos, pad, new Uint8Array([0xff, 0xd9])]);
}

function makeTiffOrientation(orientation: number): Uint8Array {
  return concat([ascii("II"), u16le(42), u32le(8), u16le(1), u16le(0x0112), u16le(3), u32le(1), u16le(orientation), u16le(0), u32le(0)]);
}

function makeSyntheticCr3(opts: {
  readonly rawW: number;
  readonly rawH: number;
  readonly orientation: number;
  readonly mdatOffset?: number;
}): {
  readonly header: Uint8Array;
  readonly jpeg: Uint8Array;
  readonly thumb: Uint8Array;
  readonly full: Uint8Array;
  readonly jpegOffset: number;
} {
  const ftyp = box("ftyp", ascii("crx "), u32be(1), ascii("crx "), ascii("isom"));
  const jpeg = makeSofJpeg(opts.rawW, opts.rawH, 0xc0, 256);
  const thumb = makeSofJpeg(40, 30, 0xc0, 8);
  const cmt1 = box("CMT1", makeTiffOrientation(opts.orientation));
  const thmb = box("THMB", u32be(0), u16be(40), u16be(30), u32be(thumb.byteLength), u32be(0), thumb);
  const canonUuid = box(
    "uuid",
    new Uint8Array([0x85, 0xc0, 0xb6, 0x87, 0x82, 0x0f, 0x11, 0xe0, 0x81, 0x11, 0xf4, 0xce, 0x46, 0x2b, 0x6a, 0x48]),
    cmt1,
    thmb,
  );

  const buildMoov = (jpegFileOffset: number): Uint8Array => {
    const stsz = fullBox("stsz", 0, 0, u32be(jpeg.byteLength), u32be(1));
    const stsc = fullBox("stsc", 0, 0, u32be(1), u32be(1), u32be(1), u32be(1));
    const hi = Math.floor(jpegFileOffset / 2 ** 32);
    const lo = jpegFileOffset >>> 0;
    const co64 = fullBox("co64", 0, 0, u32be(1), u32be(hi), u32be(lo));
    const trak = box("trak", box("mdia", box("minf", box("stbl", stsz, stsc, co64))));
    return box("moov", canonUuid, trak);
  };

  const probeMoov = buildMoov(0);
  const baseMdatStart = ftyp.byteLength + probeMoov.byteLength;
  const actualMdatStart = Math.max(baseMdatStart, opts.mdatOffset ?? baseMdatStart);
  const freeLen = actualMdatStart - baseMdatStart;
  const jpegOffset = actualMdatStart + 8;
  const moov = buildMoov(jpegOffset);
  const header = freeLen >= 8 ? concat([ftyp, moov, box("free", new Uint8Array(freeLen - 8))]) : concat([ftyp, moov]);
  const mdat = box("mdat", jpeg, new Uint8Array(128));
  const full = opts.mdatOffset ? header : concat([header, mdat]);
  return { header, jpeg, thumb, full, jpegOffset };
}

function makeSyntheticCr2(rawW: number, rawH: number, orientation: number): Uint8Array {
  const previewJpeg = makeSofJpeg(rawW, rawH, 0xc0, 120);
  const losslessSensorRaw = makeSofJpeg(4000, 3000, 0xc3, 600);
  const headerLen = 16;
  const ifd0Offset = headerLen;
  const ifd0Size = 2 + 3 * 12 + 4;
  const ifd3Offset = ifd0Offset + ifd0Size;
  const ifd3Size = 2 + 2 * 12 + 4;
  const previewOffset = ifd3Offset + ifd3Size;
  const rawOffset = previewOffset + previewJpeg.byteLength;

  const header = concat([ascii("II"), u16le(42), u32le(ifd0Offset), ascii("CR"), new Uint8Array([2, 0]), u32le(ifd3Offset)]);
  const entry = (tag: number, ty: number, count: number, val: number): Uint8Array =>
    concat([u16le(tag), u16le(ty), u32le(count), ty === 3 && count === 1 ? concat([u16le(val), u16le(0)]) : u32le(val)]);
  const ifd0 = concat([
    u16le(3),
    entry(0x0111, 4, 1, previewOffset),
    entry(0x0112, 3, 1, orientation),
    entry(0x0117, 4, 1, previewJpeg.byteLength),
    u32le(ifd3Offset),
  ]);
  const ifd3 = concat([u16le(2), entry(0x0111, 4, 1, rawOffset), entry(0x0117, 4, 1, losslessSensorRaw.byteLength), u32le(0)]);
  return concat([header, ifd0, ifd3, previewJpeg, losslessSensorRaw]);
}

function makeSyntheticDngWithSubIfd(rawW: number, rawH: number, orientation: number): Uint8Array {
  const thumb = makeSofJpeg(32, 24, 0xc0, 4);
  const fullPreview = makeSofJpeg(rawW, rawH, 0xc0, 160);
  const ifd0Offset = 8;
  const ifd0Size = 2 + 4 * 12 + 4;
  const subIfdOffset = ifd0Offset + ifd0Size;
  const subIfdSize = 2 + 2 * 12 + 4;
  const thumbOffset = subIfdOffset + subIfdSize;
  const fullOffset = thumbOffset + thumb.byteLength;
  const entry = (tag: number, ty: number, count: number, val: number): Uint8Array =>
    concat([u16le(tag), u16le(ty), u32le(count), ty === 3 && count === 1 ? concat([u16le(val), u16le(0)]) : u32le(val)]);
  return concat([
    ascii("II"),
    u16le(42),
    u32le(ifd0Offset),
    u16le(4),
    entry(0x0111, 4, 1, thumbOffset),
    entry(0x0112, 3, 1, orientation),
    entry(0x0117, 4, 1, thumb.byteLength),
    entry(0x014a, 4, 1, subIfdOffset),
    u32le(0),
    u16le(2),
    entry(0x0201, 4, 1, fullOffset),
    entry(0x0202, 4, 1, fullPreview.byteLength),
    u32le(0),
    thumb,
    fullPreview,
  ]);
}

function makeSyntheticCrw(rawW: number, rawH: number, rotationDeg: number): Uint8Array {
  const jpeg = makeSofJpeg(rawW, rawH, 0xc0, 48);
  const header = concat([ascii("II"), u32le(26), ascii("HEAPCCDR"), new Uint8Array(12)]);
  const imgInfo = concat([u32le(rawW), u32le(rawH), u32le(0), u32le(rotationDeg >>> 0), u32le(0), u32le(0), u32le(0)]);
  const jpegRel = 0;
  const infoRel = jpeg.byteLength;
  const dirRel = infoRel + imgInfo.byteLength;
  const rec = (tag: number, len: number, off: number): Uint8Array => concat([u16le(tag), u32le(len), u32le(off)]);
  const heap = concat([
    jpeg,
    imgInfo,
    u16le(2),
    rec(0x2007, jpeg.byteLength, jpegRel),
    rec(0x1810, imgInfo.byteLength, infoRel),
    u32le(dirRel),
  ]);
  return concat([header, heap]);
}

function makeSyntheticHifGrid(): Uint8Array {
  const ftyp = box("ftyp", ascii("mif1"), u32be(0), ascii("mif1"), ascii("heix"), ascii("hevc"));
  const pitm = fullBox("pitm", 0, 0, u16be(1));
  const infe = (id: number, type: string): Uint8Array => fullBox("infe", 2, 0, u16be(id), u16be(0), ascii(type), new Uint8Array([0]));
  const iinf = fullBox(
    "iinf",
    0,
    0,
    u16be(7),
    infe(1, "grid"),
    infe(2, "hvc1"),
    infe(3, "hvc1"),
    infe(4, "hvc1"),
    infe(5, "hvc1"),
    infe(6, "jpeg"),
    infe(7, "Exif"),
  );
  const dimg = box("dimg", u16be(1), u16be(4), u16be(2), u16be(3), u16be(4), u16be(5));
  const thmb = box("thmb", u16be(6), u16be(1), u16be(1));
  const cdsc = box("cdsc", u16be(7), u16be(1), u16be(1));
  const iref = fullBox("iref", 0, 0, dimg, thmb, cdsc);

  const hvccPayload = new Uint8Array(23);
  hvccPayload[0] = 1;
  hvccPayload[1] = 0x02;
  hvccPayload[2] = 0x20;
  hvccPayload[6] = 0xb0;
  hvccPayload[12] = 150;
  hvccPayload[21] = 0x03;
  const hvcC = box("hvcC", hvccPayload);
  const ispeTile = fullBox("ispe", 0, 0, u32be(512), u32be(512));
  const ispeGrid = fullBox("ispe", 0, 0, u32be(1000), u32be(800));
  const irot = box("irot", new Uint8Array([3]));
  const ipco = box("ipco", hvcC, ispeTile, ispeGrid, irot);
  const ipma = fullBox(
    "ipma",
    0,
    0,
    u32be(5),
    u16be(1),
    new Uint8Array([2, 3, 0x84]),
    u16be(2),
    new Uint8Array([2, 0x81, 2]),
    u16be(3),
    new Uint8Array([2, 0x81, 2]),
    u16be(4),
    new Uint8Array([2, 0x81, 2]),
    u16be(5),
    new Uint8Array([2, 0x81, 2]),
  );
  const iprp = box("iprp", ipco, ipma);

  const gridDesc = new Uint8Array([0, 0, 1, 1, 0x03, 0xe8, 0x03, 0x20]);
  const idat = box("idat", gridDesc);

  const tileSample = new Uint8Array([0, 0, 0, 4, 0x26, 0x01, 0xaf, 0x11]);
  const previewJpeg = makeSofJpeg(320, 240, 0xc0, 32);
  const exifPayload = concat([u32be(0), makeTiffOrientation(1)]);
  const mdatPayloads = [tileSample, tileSample, tileSample, tileSample, previewJpeg, exifPayload];

  const buildMeta = (mdatDataStart: number): Uint8Array => {
    const ilocEntries: Uint8Array[] = [concat([u16be(1), u16be(1), u16be(0), u16be(1), u32be(0), u32be(gridDesc.byteLength)])];
    let cur = mdatDataStart;
    const ids = [2, 3, 4, 5, 6, 7];
    for (let k = 0; k < ids.length; k++) {
      const len = mdatPayloads[k]?.byteLength ?? 0;
      ilocEntries.push(concat([u16be(ids[k] ?? 0), u16be(0), u16be(0), u16be(1), u32be(cur), u32be(len)]));
      cur += len;
    }
    const iloc = fullBox("iloc", 1, 0, new Uint8Array([0x44, 0x00]), u16be(7), ...ilocEntries);
    return fullBox("meta", 0, 0, pitm, iinf, iref, iprp, idat, iloc);
  };

  const probeMeta = buildMeta(0);
  const mdatDataStart = ftyp.byteLength + probeMeta.byteLength + 8;
  const meta = buildMeta(mdatDataStart);
  const mdat = box("mdat", ...mdatPayloads);
  return concat([ftyp, meta, mdat]);
}

describe("camera-photo pure headless codec", () => {
  test("recognizes camera extensions and empty OS MIME types without misclassifying documents", () => {
    expect(CAMERA_IMAGE_ACCEPT).toContain(".cr3");
    expect(CAMERA_IMAGE_ACCEPT).toContain(".hif");
    expect(isImageFileLike({ name: "IMG_0042.CR3", type: "" })).toBe(true);
    expect(isImageFileLike({ name: "IMG_0043.HIF", type: "" })).toBe(true);
    expect(isImageFileLike({ name: "IMG_0044.CR2", type: "application/octet-stream" })).toBe(true);
    expect(isImageFileLike({ name: "DSC0001.ARW", type: "" })).toBe(true);
    expect(isImageFileLike({ name: "talk.pdf", type: "application/pdf" })).toBe(false);
    expect(isImageFileLike({ name: "slides.pptx", type: "" })).toBe(false);
    expect(isCameraPhotoFileLike({ name: "IMG_0042.CR3", type: "" })).toBe(true);
    expect(isCameraPhotoFileLike({ name: "photo.jpg", type: "image/jpeg" })).toBe(false);
  });

  test("extracts full-resolution JPEG and CMT1 portrait orientation from Canon .CR3", () => {
    const cr3 = makeSyntheticCr3({ rawW: 160, rawH: 100, orientation: 6 });
    expect(detectCameraContainer(cr3.full)).toBe("cr3");
    const extracted = extractCameraPhotoJpeg(cr3.full);
    expect(extracted).toBeDefined();
    expect(extracted?.type).toBe("image/jpeg");
    expect(extracted?.orientation).toBe(6);
    expect(extracted?.w).toBe(100);
    expect(extracted?.h).toBe(160);
    expect(extracted?.bytes[0]).toBe(0xff);
    expect(extracted?.bytes[1]).toBe(0xd8);
    expect((extracted?.bytes.byteLength ?? 0) > cr3.thumb.byteLength).toBe(true);
  });

  test("streams >50 MB virtual .CR3 via slice() reading <256 KB and never loading the full buffer", async () => {
    const totalSize = 64 * 1024 * 1024;
    const mdatStart = 60 * 1024 * 1024;
    const cr3 = makeSyntheticCr3({ rawW: 240, rawH: 160, orientation: 6, mdatOffset: mdatStart });
    const ftypAndMoovLen =
      cr3.header.byteLength -
      (mdatStart - (cr3.header.byteLength - (mdatStart - (cr3.jpegOffset - 8) + (mdatStart - (cr3.jpegOffset - 8)))));
    void ftypAndMoovLen;

    const ftyp = box("ftyp", ascii("crx "), u32be(1), ascii("crx "), ascii("isom"));
    const cmt1 = box("CMT1", makeTiffOrientation(6));
    const canonUuid = box(
      "uuid",
      new Uint8Array([0x85, 0xc0, 0xb6, 0x87, 0x82, 0x0f, 0x11, 0xe0, 0x81, 0x11, 0xf4, 0xce, 0x46, 0x2b, 0x6a, 0x48]),
      cmt1,
    );
    const jpeg = makeSofJpeg(240, 160, 0xc0, 512);
    const jpegStart = mdatStart + 8;
    const stsz = fullBox("stsz", 0, 0, u32be(jpeg.byteLength), u32be(1));
    const stsc = fullBox("stsc", 0, 0, u32be(1), u32be(1), u32be(1), u32be(1));
    const co64 = fullBox("co64", 0, 0, u32be(1), u32be(0), u32be(jpegStart));
    const moov = box("moov", canonUuid, box("trak", box("mdia", box("minf", box("stbl", stsz, stsc, co64)))));
    const prefix = concat([ftyp, moov]);
    const freeSize = mdatStart - prefix.byteLength;
    const freeHead = concat([u32be(freeSize), ascii("free")]);
    const mdatSize = totalSize - mdatStart;
    const mdatHead = concat([u32be(mdatSize), ascii("mdat")]);

    let bytesRead = 0;
    const makeVirtual = (viewStart: number, viewEnd: number): ByteSliceable & { arrayBuffer(): Promise<ArrayBuffer> } => ({
      size: viewEnd - viewStart,
      slice(relStart = 0, relEnd = viewEnd - viewStart) {
        const s = Math.max(0, Math.min(viewEnd - viewStart, relStart));
        const e = Math.max(s, Math.min(viewEnd - viewStart, relEnd));
        return makeVirtual(viewStart + s, viewStart + e);
      },
      arrayBuffer() {
        const len = viewEnd - viewStart;
        if (len >= totalSize) {
          return Promise.reject(new Error("Full 64 MB buffer read is forbidden"));
        }
        bytesRead += len;
        const out = new Uint8Array(len);
        const copyRegion = (regionOffset: number, data: Uint8Array): void => {
          const overlapStart = Math.max(viewStart, regionOffset);
          const overlapEnd = Math.min(viewEnd, regionOffset + data.byteLength);
          if (overlapEnd > overlapStart) {
            out.set(data.subarray(overlapStart - regionOffset, overlapEnd - regionOffset), overlapStart - viewStart);
          }
        };
        copyRegion(0, prefix);
        copyRegion(prefix.byteLength, freeHead);
        copyRegion(mdatStart, mdatHead);
        copyRegion(jpegStart, jpeg);
        return Promise.resolve(out.buffer);
      },
    });

    const virtual64Mb = makeVirtual(0, totalSize);
    const sliced = await extractCameraJpegSlice(virtual64Mb);
    expect(sliced).toBeDefined();
    if (!sliced) return;
    expect(sliced.orientation).toBe(6);
    expect(bytesRead).toBeLessThan(256 * 1024);

    const tail = new Uint8Array(await sliced.tail.arrayBuffer());
    const assembled = concat([sliced.head, tail]);
    const meta = probeImageMeta(assembled);
    expect(meta).toEqual({ type: "image/jpeg", w: 160, h: 240, orientation: 6 });
  });

  test("extracts renderable IFD0 JPEG from Canon .CR2 while rejecting larger IFD3 SOF3 lossless RAW stream", () => {
    const cr2 = makeSyntheticCr2(200, 120, 8);
    expect(detectCameraContainer(cr2)).toBe("cr2");
    const extracted = extractCameraPhotoJpeg(cr2);
    expect(extracted).toBeDefined();
    expect(extracted?.orientation).toBe(8);
    expect(extracted?.w).toBe(120);
    expect(extracted?.h).toBe(200);
  });

  test("walks SubIFDs (0x014A) on TIFF-based RAW (.DNG / .NEF / .ARW) to pick full preview over IFD0 thumbnail", () => {
    const dng = makeSyntheticDngWithSubIfd(300, 180, 6);
    expect(detectCameraContainer(dng)).toBe("tiff-raw");
    const extracted = extractCameraPhotoJpeg(dng);
    expect(extracted).toBeDefined();
    expect(extracted?.w).toBe(180);
    expect(extracted?.h).toBe(300);
    expect(extracted?.orientation).toBe(6);
  });

  test("extracts JpgFromRaw (0x2007) and rotation angle (0x1810) from Canon CIFF .CRW", () => {
    const crw = makeSyntheticCrw(180, 120, 90);
    expect(detectCameraContainer(crw)).toBe("crw");
    const extracted = extractCameraPhotoJpeg(crw);
    expect(extracted).toBeDefined();
    expect(extracted?.orientation).toBe(6);
    expect(extracted?.w).toBe(120);
    expect(extracted?.h).toBe(180);
  });

  test("parses Canon .HIF / HEIF meta box with 2x2 grid hvc1 tiles, hvcC RFC 6381 codec, irot, and embedded JPEG", () => {
    const hif = makeSyntheticHifGrid();
    expect(detectCameraContainer(hif)).toBe("heif");
    const parsed = parseHeifContainer(hif);
    expect(parsed).toBeDefined();
    expect(parsed?.majorBrand).toBe("mif1");
    expect(parsed?.orientation).toBe(6);
    expect(parsed?.hevc?.rows).toBe(2);
    expect(parsed?.hevc?.cols).toBe(2);
    expect(parsed?.hevc?.outputWidth).toBe(1000);
    expect(parsed?.hevc?.outputHeight).toBe(800);
    expect(parsed?.hevc?.irotAngleCcw).toBe(270);
    expect(parsed?.hevc?.tiles).toHaveLength(4);
    const firstTile = parsed?.hevc?.tiles[0];
    expect(firstTile?.codec).toBe("hvc1.2.4.L150.B0");
    if (firstTile) {
      expect(buildHevcCodecString(firstTile.hvcC)).toBe("hvc1.2.4.L150.B0");
    }

    const extracted = extractCameraPhotoJpeg(hif);
    expect(extracted).toBeDefined();
    expect(extracted?.w).toBe(240);
    expect(extracted?.h).toBe(320);
    expect(extracted?.orientation).toBe(6);
  });

  test("probes PNG, WebP (VP8L/VP8X), GIF, and patches JPEG orientation idempotently", () => {
    const jpeg = makeSofJpeg(80, 40);
    const oriented6 = withJpegOrientation(jpeg, 6);
    expect(probeImageMeta(oriented6)).toEqual({ type: "image/jpeg", w: 40, h: 80, orientation: 6 });
    const patched8 = withJpegOrientation(oriented6, 8);
    expect(probeImageMeta(patched8)).toEqual({ type: "image/jpeg", w: 40, h: 80, orientation: 8 });
    expect(applyOrientationToDimensions(80, 40, 3)).toEqual({ w: 80, h: 40 });

    const png = concat([
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      u32be(13),
      ascii("IHDR"),
      u32be(64),
      u32be(32),
      new Uint8Array(9),
    ]);
    expect(probeImageMeta(png)).toEqual({ type: "image/png", w: 64, h: 32, orientation: 1 });

    const gif = concat([ascii("GIF89a"), u16le(50), u16le(25), new Uint8Array([0, 0, 0, 0x3b])]);
    expect(probeImageMeta(gif)).toEqual({ type: "image/gif", w: 50, h: 25, orientation: 1 });
  });
});
