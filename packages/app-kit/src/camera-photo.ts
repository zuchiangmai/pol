/** Lowercase file extensions recognized as camera RAW or HEIF photo containers. */
export const CAMERA_PHOTO_EXTENSIONS = ["cr3", "cr2", "crw", "hif", "heic", "heif", "dng", "nef", "arw"] as const;

/** HTML file input `accept` string covering standard images plus Canon RAW/HIF, HEIC, and TIFF-RAW extensions. */
export const CAMERA_IMAGE_ACCEPT = "image/*,.cr3,.cr2,.crw,.hif,.heic,.heif,.dng,.nef,.arw";

/** Container format detected from leading magic bytes. */
export type CameraContainerKind = "cr3" | "cr2" | "crw" | "tiff-raw" | "heif" | "jpeg" | "png" | "webp" | "gif";

const photoExtensions = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
  ["image/avif", "avif"],
  ["image/bmp", "bmp"],
]);

export function rasterPhotoType(head: Uint8Array): string | undefined {
  const kind = detectCameraContainer(head);
  if (kind === "jpeg" || kind === "png" || kind === "webp" || kind === "gif") return `image/${kind}`;
  if (head.length >= 18 && starts(head, 0, "BM") && u32le(head, 10) >= 26 && u32le(head, 14) >= 12) return "image/bmp";
  if (tag4(head, 4) === "ftyp") {
    const end = Math.min(head.length, u32be(head, 0));
    for (let i = 8; i + 4 <= end; i += 4) {
      if (i === 12) continue;
      const brand = tag4(head, i);
      if (brand === "avif" || brand === "avis") return "image/avif";
    }
  }
  return undefined;
}

export function photoFileName(title: string, cid: string, mime?: string): string {
  const ext = photoExtensions.get(mime ?? "");
  const stem = title
    .trim()
    .replace(/(?:\.(?:jpe?g|png|webp|gif|heic|heif|avif|bmp|cr[23]|dng))+$/i, "")
    .replace(/[^\p{L}\p{M}\p{N} _()-]+/gu, "-")
    .replace(/^[ _-]+|[ _-]+$/g, "");
  const name =
    stem && !/^(?:con|prn|aux|nul|(?:com|lpt)\d)$/i.test(stem) ? Array.from(stem).slice(0, 60).join("").trim() : `Photo-${cid.slice(-10)}`;
  return ext ? `${name}.${ext}` : name;
}

/** Minimal structural slice interface satisfied by `Blob`, `File`, and virtual slice readers without DOM globals. */
export interface ByteSliceable {
  /** Total byte length of the underlying binary source. */
  readonly size: number;
  /** Returns a lazy byte range view whose `arrayBuffer()` reads only `[start, end)`. */
  slice(start?: number, end?: number): ByteSliceable & { arrayBuffer(): Promise<ArrayBuffer> };
}

/** Intrinsic dimensions, MIME type, and EXIF orientation probed from a raster image header. */
export interface ProbedImageMeta {
  /** Normalized raster MIME type (`image/jpeg`, `image/png`, `image/webp`, or `image/gif`). */
  readonly type: string;
  /** Display width in pixels after applying EXIF orientation (`5..8` swapped). */
  readonly w: number;
  /** Display height in pixels after applying EXIF orientation (`5..8` swapped). */
  readonly h: number;
  /** EXIF orientation tag (`1..8`, defaulting to `1`). */
  readonly orientation: number;
}

/** Embedded preview JPEG extracted from a camera RAW or HEIF byte buffer. */
export interface ExtractedCameraJpeg {
  /** Complete `image/jpeg` bytes with canonical EXIF orientation applied. */
  readonly bytes: Uint8Array;
  /** Always `"image/jpeg"`. */
  readonly type: "image/jpeg";
  /** Display width in pixels after applying EXIF orientation. */
  readonly w: number;
  /** Display height in pixels after applying EXIF orientation. */
  readonly h: number;
  /** Effective EXIF orientation (`1..8`). */
  readonly orientation: number;
}

/** Streaming JPEG slice extracted from a `ByteSliceable` camera RAW source without reading the full file. */
export interface ExtractedCameraJpegSlice {
  /** Byte offset where the embedded JPEG begins in `source`. */
  readonly start: number;
  /** Byte offset where the embedded JPEG ends in `source`. */
  readonly end: number;
  /** Effective EXIF orientation (`1..8`) baked into `head`. */
  readonly orientation: number;
  /** Patched leading JPEG bytes (up to 64 KB) carrying the single authoritative EXIF orientation tag. */
  readonly head: Uint8Array;
  /** Number of original bytes from `start` replaced by `head`. */
  readonly headRawLength: number;
  /** Lazy remainder slice `source.slice(start + headRawLength, end)`. */
  readonly tail: ByteSliceable & { arrayBuffer(): Promise<ArrayBuffer> };
}

/** Single `hvc1` tile inside a HEIF / Canon `.HIF` image or `grid`. */
export interface HeifTileDescriptor {
  /** Item ID from `iinf` / `iloc`. */
  readonly itemId: number;
  /** Length-prefixed HEVC sample payload matching `hvcC.lengthSizeMinusOne`. */
  readonly data: Uint8Array;
  /** Coded tile width in pixels from `ispe`. */
  readonly width: number;
  /** Coded tile height in pixels from `ispe`. */
  readonly height: number;
  /** Raw `hvcC` (`HEVCDecoderConfigurationRecord`) box payload for WebCodecs `VideoDecoder` `description`. */
  readonly hvcC: Uint8Array;
  /** RFC 6381 `hvc1.*` codec string derived from `hvcC`. */
  readonly codec: string;
  /** NALU length prefix byte width (`1..4`). */
  readonly nalLengthSize: number;
}

/** Complete single-frame or `grid`-tiled HEVC decode descriptor extracted from a `.HIF` / `.HEIC` `meta` box. */
export interface HeifHevcDescriptor {
  /** Row count (`1` for single-item `hvc1`). */
  readonly rows: number;
  /** Column count (`1` for single-item `hvc1`). */
  readonly cols: number;
  /** Cropped grid output width before rotation (`ispe` width for single-item). */
  readonly outputWidth: number;
  /** Cropped grid output height before rotation (`ispe` height for single-item). */
  readonly outputHeight: number;
  /** Counter-clockwise rotation in degrees from `irot` (`0`, `90`, `180`, or `270`). */
  readonly irotAngleCcw: 0 | 90 | 180 | 270;
  /** Mirror axis from `imir` (`0` vertical-axis / top-bottom, `1` horizontal-axis / left-right), if present. */
  readonly imirAxis?: 0 | 1;
  /** EXIF orientation (`1..8`) from associated `Exif` metadata item, defaulting to `1`. */
  readonly exifOrientation: number;
  /** Row-major ordered `hvc1` tiles (`rows * cols`). */
  readonly tiles: readonly HeifTileDescriptor[];
}

/** Parsed `.HIF` / `.HEIC` / `.HEIF` container metadata with both HEVC tile descriptor and embedded JPEG fallback. */
export interface ParsedHeifContainer {
  /** Major brand 4CC from `ftyp`. */
  readonly majorBrand: string;
  /** Primary item ID from `pitm`. */
  readonly primaryItemId: number;
  /** Effective EXIF orientation (`1..8`) combining `irot`, `imir`, and `Exif` item metadata. */
  readonly orientation: number;
  /** Embedded preview or thumbnail JPEG bytes (with canonical EXIF orientation), when present. */
  readonly jpeg?: Uint8Array;
  /** Full HEVC single-item or `grid` tile descriptor for WebCodecs hardware decoding, when present. */
  readonly hevc?: HeifHevcDescriptor;
}

const CAMERA_EXT_SET: ReadonlySet<string> = new Set(CAMERA_PHOTO_EXTENSIONS);
const RASTER_EXT_SET: ReadonlySet<string> = new Set(["jpg", "jpeg", "png", "webp", "gif", "avif", "bmp", "svg"]);
const CAMERA_MIME_SET: ReadonlySet<string> = new Set([
  "image/heif",
  "image/heic",
  "image/heif-sequence",
  "image/heic-sequence",
  "image/x-canon-cr3",
  "image/x-canon-cr2",
  "image/x-canon-crw",
  "image/x-adobe-dng",
  "image/x-nikon-nef",
  "image/x-sony-arw",
  "image/dng",
]);
const HEIF_BRANDS: ReadonlySet<string> = new Set(["mif1", "msf1", "heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"]);

const CANON_MOOV_UUID = [0x85, 0xc0, 0xb6, 0x87, 0x82, 0x0f, 0x11, 0xe0, 0x81, 0x11, 0xf4, 0xce, 0x46, 0x2b, 0x6a, 0x48] as const;
const CANON_PRVW_UUID = [0xea, 0xf4, 0x2b, 0x5e, 0x1c, 0x98, 0x4b, 0x88, 0xb9, 0xfb, 0xb7, 0xdc, 0x40, 0x6e, 0x4d, 0x16] as const;
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_HEAD_SLICE = 65_536;

const at = (b: Uint8Array, i: number): number => b[i] ?? 0;
const u16be = (b: Uint8Array, i: number): number => (at(b, i) << 8) | at(b, i + 1);
const u16le = (b: Uint8Array, i: number): number => at(b, i) | (at(b, i + 1) << 8);
const u32be = (b: Uint8Array, i: number): number => ((at(b, i) << 24) | (at(b, i + 1) << 16) | (at(b, i + 2) << 8) | at(b, i + 3)) >>> 0;
const u32le = (b: Uint8Array, i: number): number => (at(b, i) | (at(b, i + 1) << 8) | (at(b, i + 2) << 16) | (at(b, i + 3) << 24)) >>> 0;
const i32le = (b: Uint8Array, i: number): number => at(b, i) | (at(b, i + 1) << 8) | (at(b, i + 2) << 16) | (at(b, i + 3) << 24);
const i32be = (b: Uint8Array, i: number): number => (at(b, i) << 24) | (at(b, i + 1) << 16) | (at(b, i + 2) << 8) | at(b, i + 3);
const tag4 = (b: Uint8Array, i: number): string => String.fromCharCode(at(b, i), at(b, i + 1), at(b, i + 2), at(b, i + 3));
const starts = (b: Uint8Array, i: number, text: string): boolean => {
  if (i < 0 || i + text.length > b.length) return false;
  for (let k = 0; k < text.length; k++) {
    if (b[i + k] !== text.charCodeAt(k)) return false;
  }
  return true;
};
const uuidMatches = (b: Uint8Array, i: number, expected: readonly number[]): boolean => {
  if (i + 16 > b.length) return false;
  for (let k = 0; k < 16; k++) {
    if (b[i + k] !== expected[k]) return false;
  }
  return true;
};
const concatBytes = (parts: readonly Uint8Array[]): Uint8Array => {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
};

function readUintN(b: Uint8Array, pos: number, len: number): number {
  let v = 0;
  for (let k = 0; k < len; k++) v = v * 256 + at(b, pos + k);
  return v;
}

/** Extracts the lowercase extension (without leading dot) from a filename. */
export function fileExtensionOf(name?: string): string {
  if (!name) return "";
  const m = /\.([a-z0-9]+)$/i.exec(name.trim());
  return m?.[1]?.toLowerCase() ?? "";
}

/** Returns `true` when `file`'s MIME type or filename extension identifies a camera RAW or HEIF/HIF photo container. */
export function isCameraPhotoFileLike(file: { readonly type?: string; readonly name?: string }): boolean {
  const mime = (file.type?.split(";")[0] ?? "").trim().toLowerCase();
  if (CAMERA_MIME_SET.has(mime)) return true;
  return CAMERA_EXT_SET.has(fileExtensionOf(file.name));
}

/** Returns `true` for standard raster images and camera RAW/HEIF files even when the OS reports an empty `file.type`. */
export function isImageFileLike(file: { readonly type?: string; readonly name?: string }): boolean {
  const mime = (file.type?.split(";")[0] ?? "").trim().toLowerCase();
  if (mime.startsWith("image/")) return true;
  if (mime !== "" && mime !== "application/octet-stream") return isCameraPhotoFileLike(file);
  const ext = fileExtensionOf(file.name);
  return CAMERA_EXT_SET.has(ext) || RASTER_EXT_SET.has(ext);
}

/** Sniffs the container format from the first 16–64 bytes of a file or buffer. */
export function detectCameraContainer(head: Uint8Array): CameraContainerKind | undefined {
  if (head.byteLength >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  if (head.byteLength >= 8 && PNG_SIG.every((v, idx) => head[idx] === v)) return "png";
  if (head.byteLength >= 12 && tag4(head, 0) === "RIFF" && tag4(head, 8) === "WEBP") return "webp";
  if (head.byteLength >= 6 && (starts(head, 0, "GIF87a") || starts(head, 0, "GIF89a"))) return "gif";
  if (
    head.byteLength >= 14 &&
    ((head[0] === 0x49 && head[1] === 0x49) || (head[0] === 0x4d && head[1] === 0x4d)) &&
    starts(head, 6, "HEAPCCDR")
  ) {
    return "crw";
  }
  const leTiff = head.byteLength >= 8 && head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x2a && head[3] === 0x00;
  const beTiff = head.byteLength >= 8 && head[0] === 0x4d && head[1] === 0x4d && head[2] === 0x00 && head[3] === 0x2a;
  if (leTiff && head.byteLength >= 11 && head[8] === 0x43 && head[9] === 0x52 && head[10] === 0x02) return "cr2";
  if (leTiff || beTiff) return "tiff-raw";
  if (head.byteLength >= 12 && tag4(head, 4) === "ftyp") {
    const rawSize = u32be(head, 0);
    const end = Math.min(head.byteLength, rawSize >= 12 ? rawSize : head.byteLength);
    const major = tag4(head, 8);
    if (major === "crx ") return "cr3";
    if (HEIF_BRANDS.has(major)) return "heif";
    for (let pos = 16; pos + 4 <= end; pos += 4) {
      const brand = tag4(head, pos);
      if (brand === "crx ") return "cr3";
      if (HEIF_BRANDS.has(brand)) return "heif";
    }
  }
  return undefined;
}

/** Swaps `(w, h)` when EXIF `orientation` is in the 90°/270° transposed range (`5..8`). */
export function applyOrientationToDimensions(w: number, h: number, orientation: number): { readonly w: number; readonly h: number } {
  return orientation >= 5 && orientation <= 8 ? { w: h, h: w } : { w, h };
}

function orientationApp1Segment(orientation: number): Uint8Array {
  const v = orientation >= 1 && orientation <= 8 ? orientation : 1;
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, v, 0, 0, 0, 0, 0, 0];
  return Uint8Array.from([0xff, 0xe1, 0, body.length + 2, ...body]);
}

function locateTiffOrientationValue(
  tiff: Uint8Array,
): { readonly le: boolean; readonly valueOffset: number; readonly value: number } | undefined {
  if (tiff.byteLength < 8) return undefined;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49 && tiff[2] === 0x2a && tiff[3] === 0x00;
  const be = tiff[0] === 0x4d && tiff[1] === 0x4d && tiff[2] === 0x00 && tiff[3] === 0x2a;
  if (!le && !be) return undefined;
  const r16 = le ? u16le : u16be;
  const r32 = le ? u32le : u32be;
  const ifd = r32(tiff, 4);
  if (ifd + 2 > tiff.byteLength) return undefined;
  const count = r16(tiff, ifd);
  for (let k = 0; k < count && k < 512; k++) {
    const entry = ifd + 2 + k * 12;
    if (entry + 12 > tiff.byteLength) break;
    if (r16(tiff, entry) === 0x0112 && r16(tiff, entry + 2) === 3 && r32(tiff, entry + 4) === 1) {
      const v = r16(tiff, entry + 8);
      if (v >= 1 && v <= 8) return { le, valueOffset: entry + 8, value: v };
    }
  }
  return undefined;
}

function readTiffIfd1Thumbnail(tiff: Uint8Array): Uint8Array | undefined {
  if (tiff.byteLength < 8) return undefined;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49 && tiff[2] === 0x2a && tiff[3] === 0x00;
  const be = tiff[0] === 0x4d && tiff[1] === 0x4d && tiff[2] === 0x00 && tiff[3] === 0x2a;
  if (!le && !be) return undefined;
  const r16 = le ? u16le : u16be;
  const r32 = le ? u32le : u32be;
  const ifd0 = r32(tiff, 4);
  if (ifd0 + 2 > tiff.byteLength) return undefined;
  const n0 = r16(tiff, ifd0);
  const nextPos = ifd0 + 2 + n0 * 12;
  if (nextPos + 4 > tiff.byteLength) return undefined;
  const ifd1 = r32(tiff, nextPos);
  if (ifd1 === 0 || ifd1 + 2 > tiff.byteLength) return undefined;
  const n1 = r16(tiff, ifd1);
  let jpegOffset = 0;
  let jpegLen = 0;
  for (let k = 0; k < n1 && k < 512; k++) {
    const entry = ifd1 + 2 + k * 12;
    if (entry + 12 > tiff.byteLength) break;
    const tag = r16(tiff, entry);
    const ty = r16(tiff, entry + 2);
    const val = ty === 3 ? r16(tiff, entry + 8) : r32(tiff, entry + 8);
    if (tag === 0x0201) jpegOffset = val;
    else if (tag === 0x0202) jpegLen = val;
  }
  if (jpegOffset > 0 && jpegLen > 4 && jpegOffset + jpegLen <= tiff.byteLength) {
    const sub = tiff.subarray(jpegOffset, jpegOffset + jpegLen);
    if (isRenderableJpegHeader(sub)) return sub.slice();
  }
  return undefined;
}

function isSofMarker(m: number): boolean {
  return m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
}

function isRenderableJpegHeader(head: Uint8Array): boolean {
  if (head.byteLength < 4 || head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) return false;
  let i = 2;
  while (i + 2 <= head.byteLength) {
    if (head[i] !== 0xff) return false;
    while (i < head.byteLength && head[i] === 0xff) i++;
    if (i >= head.byteLength) break;
    const m = at(head, i);
    i++;
    if (m === 0xd9 || m === 0xda) return false;
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue;
    if (m === 0xc3 || m === 0xc7 || m === 0xcb || m === 0xcf) return false;
    if (isSofMarker(m)) return true;
    if (i + 2 > head.byteLength) return true;
    const len = u16be(head, i);
    if (len < 2) return false;
    if (i + len > head.byteLength) return true;
    i += len;
  }
  return false;
}

function findJpegOrientationSlot(
  jpeg: Uint8Array,
): { readonly le: boolean; readonly absValueOffset: number; readonly value: number } | undefined {
  if (jpeg.byteLength < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return undefined;
  let i = 2;
  while (i + 4 <= jpeg.byteLength) {
    if (jpeg[i] !== 0xff) break;
    while (i < jpeg.byteLength && jpeg[i] === 0xff) i++;
    if (i >= jpeg.byteLength) break;
    const m = at(jpeg, i);
    i++;
    if (m === 0xd9 || m === 0xda || isSofMarker(m)) break;
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue;
    if (i + 2 > jpeg.byteLength) break;
    const len = u16be(jpeg, i);
    if (len < 2 || i + len > jpeg.byteLength) break;
    if (m === 0xe1 && len >= 16 && starts(jpeg, i + 2, "Exif\0\0")) {
      const tiffStart = i + 8;
      const found = locateTiffOrientationValue(jpeg.subarray(tiffStart, i + len));
      if (found) {
        return { le: found.le, absValueOffset: tiffStart + found.valueOffset, value: found.value };
      }
    }
    i += len;
  }
  return undefined;
}

/**
 * Ensures `jpeg` carries a single authoritative EXIF `Orientation` (`1..8`), patching an existing
 * APP1 `Exif\0\0` orientation tag in place or splicing a 36-byte APP1 segment after `SOI`/`APP0`.
 */
export function withJpegOrientation(jpeg: Uint8Array, orientation: number): Uint8Array {
  if (jpeg.byteLength < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  const target = orientation >= 1 && orientation <= 8 ? orientation : 1;
  const existing = findJpegOrientationSlot(jpeg);
  if (existing) {
    if (existing.value === target) return jpeg;
    const out = jpeg.slice();
    if (existing.le) {
      out[existing.absValueOffset] = target & 0xff;
      out[existing.absValueOffset + 1] = (target >> 8) & 0xff;
    } else {
      out[existing.absValueOffset] = (target >> 8) & 0xff;
      out[existing.absValueOffset + 1] = target & 0xff;
    }
    return out;
  }
  if (target === 1) return jpeg;
  let insertAt = 2;
  if (jpeg.byteLength >= 6 && jpeg[2] === 0xff && jpeg[3] === 0xe0) {
    const app0Len = u16be(jpeg, 4);
    if (app0Len >= 2 && 4 + app0Len <= jpeg.byteLength) insertAt = 4 + app0Len;
  }
  return concatBytes([jpeg.subarray(0, insertAt), orientationApp1Segment(target), jpeg.subarray(insertAt)]);
}

/** Probes MIME type, EXIF orientation, and display dimensions `(w, h)` from JPEG, PNG, WebP, or GIF bytes. */
export function probeImageMeta(bytes: Uint8Array): ProbedImageMeta | undefined {
  const kind = detectCameraContainer(bytes);
  if (kind === "jpeg") {
    let i = 2;
    let orientation = 1;
    let gotOrientation = false;
    let rawW = 0;
    let rawH = 0;
    while (i + 2 <= bytes.byteLength) {
      if (bytes[i] !== 0xff) break;
      while (i < bytes.byteLength && bytes[i] === 0xff) i++;
      if (i >= bytes.byteLength) break;
      const m = at(bytes, i);
      i++;
      if (m === 0xd9 || m === 0xda) break;
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue;
      if (i + 2 > bytes.byteLength) break;
      const len = u16be(bytes, i);
      if (len < 2 || i + len > bytes.byteLength) break;
      if (m === 0xe1 && !gotOrientation && len >= 16 && starts(bytes, i + 2, "Exif\0\0")) {
        const hit = locateTiffOrientationValue(bytes.subarray(i + 8, i + len));
        if (hit) {
          orientation = hit.value;
          gotOrientation = true;
        }
      } else if (isSofMarker(m) && len >= 7) {
        rawH = u16be(bytes, i + 3);
        rawW = u16be(bytes, i + 5);
        if (gotOrientation) break;
      }
      i += len;
    }
    if (rawW > 0 && rawH > 0) {
      const dims = applyOrientationToDimensions(rawW, rawH, orientation);
      return { type: "image/jpeg", w: dims.w, h: dims.h, orientation };
    }
    return undefined;
  }
  if (kind === "png") {
    if (bytes.byteLength >= 24 && tag4(bytes, 12) === "IHDR") {
      const w = u32be(bytes, 16);
      const h = u32be(bytes, 20);
      if (w > 0 && h > 0) return { type: "image/png", w, h, orientation: 1 };
    }
    return undefined;
  }
  if (kind === "webp") {
    if (bytes.byteLength < 30) return undefined;
    const chunk = tag4(bytes, 12);
    if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const w = u16le(bytes, 26) & 0x3fff;
      const h = u16le(bytes, 28) & 0x3fff;
      if (w > 0 && h > 0) return { type: "image/webp", w, h, orientation: 1 };
    } else if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const bits = u32le(bytes, 21);
      const w = (bits & 0x3fff) + 1;
      const h = ((bits >>> 14) & 0x3fff) + 1;
      return { type: "image/webp", w, h, orientation: 1 };
    } else if (chunk === "VP8X") {
      const w = (at(bytes, 24) | (at(bytes, 25) << 8) | (at(bytes, 26) << 16)) + 1;
      const h = (at(bytes, 27) | (at(bytes, 28) << 8) | (at(bytes, 29) << 16)) + 1;
      return { type: "image/webp", w, h, orientation: 1 };
    }
    return undefined;
  }
  if (kind === "gif") {
    if (bytes.byteLength >= 10) {
      const w = u16le(bytes, 6);
      const h = u16le(bytes, 8);
      if (w > 0 && h > 0) return { type: "image/gif", w, h, orientation: 1 };
    }
    return undefined;
  }
  return undefined;
}

interface IsoBox {
  readonly type: string;
  readonly start: number;
  readonly body: number;
  readonly end: number;
}

function parseBoxes(b: Uint8Array, from: number, to: number): IsoBox[] {
  const out: IsoBox[] = [];
  let i = from;
  while (i + 8 <= to) {
    let size = u32be(b, i);
    let head = 8;
    if (size === 1) {
      if (i + 16 > to) break;
      size = u32be(b, i + 8) * 2 ** 32 + u32be(b, i + 12);
      head = 16;
    } else if (size === 0) {
      size = to - i;
    }
    if (size < head || i + size > to) break;
    out.push({ type: tag4(b, i + 4), start: i, body: i + head, end: i + size });
    i += size;
  }
  return out;
}

function findChildBox(b: Uint8Array, parent: IsoBox | undefined, type: string): IsoBox | undefined {
  if (!parent) return undefined;
  return parseBoxes(b, parent.body, parent.end).find((x) => x.type === type);
}

function collectTrakSampleRanges(b: Uint8Array, trak: IsoBox, totalSize: number): [number, number][] {
  const mdia = findChildBox(b, trak, "mdia");
  const minf = findChildBox(b, mdia, "minf");
  const stbl = findChildBox(b, minf, "stbl");
  if (!stbl) return [];
  const stsz = findChildBox(b, stbl, "stsz");
  const stsc = findChildBox(b, stbl, "stsc");
  const stco = findChildBox(b, stbl, "stco");
  const co64 = findChildBox(b, stbl, "co64");
  const co = co64 ?? stco;
  if (!stsz || !stsc || !co) return [];
  const fixedSize = u32be(b, stsz.body + 4);
  const sampleCount = u32be(b, stsz.body + 8);
  if (stsz.body + 12 + (fixedSize ? 0 : sampleCount * 4) > stsz.end) return [];
  const wide = co === co64;
  const chunkCount = u32be(b, co.body + 4);
  if (co.body + 8 + chunkCount * (wide ? 8 : 4) > co.end) return [];
  const runCount = u32be(b, stsc.body + 4);
  if (stsc.body + 8 + runCount * 12 > stsc.end) return [];
  const out: [number, number][] = [];
  let sampleIdx = 0;
  for (let r = 0; r < runCount; r++) {
    const firstChunk = u32be(b, stsc.body + 8 + r * 12);
    const perChunk = u32be(b, stsc.body + 12 + r * 12);
    const nextChunk = r + 1 < runCount ? u32be(b, stsc.body + 8 + (r + 1) * 12) : chunkCount + 1;
    for (let c = firstChunk; c < nextChunk && c <= chunkCount && sampleIdx < sampleCount; c++) {
      let offset = wide
        ? u32be(b, co.body + 8 + (c - 1) * 8) * 2 ** 32 + u32be(b, co.body + 12 + (c - 1) * 8)
        : u32be(b, co.body + 8 + (c - 1) * 4);
      const take = Math.min(perChunk, sampleCount - sampleIdx);
      for (let s = 0; s < take; s++) {
        const sz = fixedSize || u32be(b, stsz.body + 12 + (sampleIdx + s) * 4);
        if (sz > 4 && offset >= 0 && offset + sz <= totalSize) {
          out.push([offset, offset + sz]);
        }
        offset += sz;
      }
      sampleIdx += take;
    }
  }
  return out;
}

function scanJpegStartInSmallWindow(b: Uint8Array, from: number, to: number): number {
  const limit = Math.min(to - 3, from + 64);
  for (let i = from; i <= limit; i++) {
    if (b[i] === 0xff && b[i + 1] === 0xd8 && b[i + 2] === 0xff) return i;
  }
  return -1;
}

function parseCr3Moov(
  moovBytes: Uint8Array,
  moovFileBodyOffset: number,
  totalFileSize: number,
): { readonly orientation: number; readonly ranges: readonly [number, number][] } {
  let orientation = 1;
  const ranges: [number, number][] = [];
  const kids = parseBoxes(moovBytes, 0, moovBytes.byteLength);
  for (const box of kids) {
    if (box.type === "uuid" && uuidMatches(moovBytes, box.body, CANON_MOOV_UUID)) {
      const inner = parseBoxes(moovBytes, box.body + 16, box.end);
      for (const sub of inner) {
        if (sub.type === "CMT1") {
          const hit = locateTiffOrientationValue(moovBytes.subarray(sub.body, sub.end));
          if (hit) orientation = hit.value;
        } else if (sub.type === "THMB") {
          const j = scanJpegStartInSmallWindow(moovBytes, sub.body, sub.end);
          if (j >= 0) ranges.push([moovFileBodyOffset + j, moovFileBodyOffset + sub.end]);
        }
      }
    } else if (box.type === "THMB") {
      const j = scanJpegStartInSmallWindow(moovBytes, box.body, box.end);
      if (j >= 0) ranges.push([moovFileBodyOffset + j, moovFileBodyOffset + box.end]);
    } else if (box.type === "trak") {
      for (const r of collectTrakSampleRanges(moovBytes, box, totalFileSize)) {
        ranges.push(r);
      }
    }
  }
  return { orientation, ranges };
}

/** Wraps an in-memory `Uint8Array` as a `ByteSliceable` reader without copying underlying slices until `.arrayBuffer()` is called. */
export function bufferAsSliceable(bytes: Uint8Array): ByteSliceable {
  const make = (sub: Uint8Array): ByteSliceable & { arrayBuffer(): Promise<ArrayBuffer> } => ({
    size: sub.byteLength,
    slice(start = 0, end = sub.byteLength) {
      const s = Math.max(0, Math.min(sub.byteLength, start));
      const e = Math.max(s, Math.min(sub.byteLength, end));
      return make(sub.subarray(s, e));
    },
    arrayBuffer() {
      const copy = new Uint8Array(sub.byteLength);
      copy.set(sub);
      return Promise.resolve(copy.buffer);
    },
  });
  return make(bytes);
}

async function readRange(source: ByteSliceable, start: number, end: number): Promise<Uint8Array> {
  const s = Math.max(0, Math.min(source.size, start));
  const e = Math.max(s, Math.min(source.size, end));
  if (e <= s) return new Uint8Array(0);
  return new Uint8Array(await source.slice(s, e).arrayBuffer());
}

async function resolveWinningJpegSlice(
  source: ByteSliceable,
  candidates: readonly [number, number][],
  outerOrientation: number,
  neutralizeExif = false,
): Promise<ExtractedCameraJpegSlice | undefined> {
  const sorted = [...candidates].filter(([s, e]) => s >= 0 && e - s > 4 && e <= source.size).sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
  for (const [start, end] of sorted) {
    const probe3 = await readRange(source, start, Math.min(end, start + 3));
    if (probe3.byteLength < 3 || probe3[0] !== 0xff || probe3[1] !== 0xd8 || probe3[2] !== 0xff) continue;
    const rawHead = await readRange(source, start, Math.min(end, start + JPEG_HEAD_SLICE));
    if (!isRenderableJpegHeader(rawHead)) continue;
    const embedded = findJpegOrientationSlot(rawHead)?.value ?? 1;
    const effective = outerOrientation !== 1 ? outerOrientation : embedded;
    const patched = withJpegOrientation(rawHead, neutralizeExif ? 1 : effective);
    return {
      start,
      end,
      orientation: effective,
      head: patched,
      headRawLength: rawHead.byteLength,
      tail: source.slice(start + rawHead.byteLength, end),
    };
  }
  return undefined;
}

async function extractCr3Slice(source: ByteSliceable, neutralizeExif = false): Promise<ExtractedCameraJpegSlice | undefined> {
  let pos = 0;
  let orientation = 1;
  const candidates: [number, number][] = [];
  let guard = 0;
  while (pos + 8 <= source.size && guard < 128) {
    guard++;
    const hdr = await readRange(source, pos, Math.min(source.size, pos + 32));
    if (hdr.byteLength < 8) break;
    let size = u32be(hdr, 0);
    let head = 8;
    if (size === 1) {
      if (hdr.byteLength < 16) break;
      size = u32be(hdr, 8) * 2 ** 32 + u32be(hdr, 12);
      head = 16;
    } else if (size === 0) {
      size = source.size - pos;
    }
    if (size < head || pos + size > source.size) break;
    const type = tag4(hdr, 4);
    const bodyStart = pos + head;
    const boxEnd = pos + size;
    if (type === "moov" && size - head <= 16 * 1024 * 1024) {
      const moovBytes = await readRange(source, bodyStart, boxEnd);
      const parsed = parseCr3Moov(moovBytes, bodyStart, source.size);
      if (parsed.orientation !== 1) orientation = parsed.orientation;
      for (const r of parsed.ranges) candidates.push(r);
    } else if (type === "uuid" && hdr.byteLength >= head + 16 && uuidMatches(hdr, head, CANON_PRVW_UUID)) {
      const prvwHead = await readRange(source, bodyStart + 16, Math.min(boxEnd, bodyStart + 112));
      const j = scanJpegStartInSmallWindow(prvwHead, 0, prvwHead.byteLength);
      if (j >= 0) {
        candidates.push([bodyStart + 16 + j, boxEnd]);
      }
    }
    pos = boxEnd;
  }
  return resolveWinningJpegSlice(source, candidates, orientation, neutralizeExif);
}

const TIFF_TYPE_WIDTH: Readonly<Record<number, number>> = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
  13: 4,
};

async function readTiffUintArray(
  source: ByteSliceable,
  le: boolean,
  ty: number,
  count: number,
  inlineBytes: Uint8Array,
): Promise<number[]> {
  const unit = TIFF_TYPE_WIDTH[ty] ?? 0;
  if ((ty !== 3 && ty !== 4 && ty !== 13) || count <= 0 || count > 4096 || unit === 0) return [];
  const totalBytes = count * unit;
  const r16 = le ? u16le : u16be;
  const r32 = le ? u32le : u32be;
  let buf = inlineBytes;
  if (totalBytes > 4) {
    const offset = r32(inlineBytes, 0);
    if (offset + totalBytes > source.size) return [];
    buf = await readRange(source, offset, offset + totalBytes);
  }
  const out: number[] = [];
  for (let k = 0; k < count; k++) {
    out.push(unit === 2 ? r16(buf, k * 2) : r32(buf, k * 4));
  }
  return out;
}

async function extractTiffRawSlice(source: ByteSliceable, neutralizeExif = false): Promise<ExtractedCameraJpegSlice | undefined> {
  const head = await readRange(source, 0, 16);
  if (head.byteLength < 8) return undefined;
  const le = head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x2a && head[3] === 0x00;
  const be = head[0] === 0x4d && head[1] === 0x4d && head[2] === 0x00 && head[3] === 0x2a;
  if (!le && !be) return undefined;
  const r16 = le ? u16le : u16be;
  const r32 = le ? u32le : u32be;
  const queue: number[] = [r32(head, 4)];
  const visited = new Set<number>();
  const candidates: [number, number][] = [];
  let orientation = 1;
  let gotOrientation = false;

  while (queue.length > 0 && visited.size < 16) {
    const ifd = queue.shift() ?? 0;
    if (ifd <= 0 || ifd + 2 > source.size || visited.has(ifd)) continue;
    visited.add(ifd);
    const cntBuf = await readRange(source, ifd, ifd + 2);
    if (cntBuf.byteLength < 2) continue;
    const entryCount = r16(cntBuf, 0);
    if (entryCount === 0 || entryCount > 512) continue;
    const tableLen = entryCount * 12 + 4;
    const table = await readRange(source, ifd + 2, Math.min(source.size, ifd + 2 + tableLen));
    if (table.byteLength < entryCount * 12) continue;

    let stripOffsets: number[] = [];
    let stripCounts: number[] = [];
    let jpegOffset = 0;
    let jpegLength = 0;

    for (let k = 0; k < entryCount; k++) {
      const base = k * 12;
      const tag = r16(table, base);
      const ty = r16(table, base + 2);
      const count = r32(table, base + 4);
      const inline = table.subarray(base + 8, base + 12);
      if (tag === 0x0112 && !gotOrientation) {
        const vals = await readTiffUintArray(source, le, ty, count, inline);
        const v = vals[0] ?? 1;
        if (v >= 1 && v <= 8) {
          orientation = v;
          gotOrientation = true;
        }
      } else if (tag === 0x014a || tag === 0x8769) {
        const subs = await readTiffUintArray(source, le, ty === 3 || ty === 4 || ty === 13 ? ty : 4, count, inline);
        for (const sub of subs) {
          if (sub > 0 && sub < source.size && !visited.has(sub)) queue.push(sub);
        }
      } else if (tag === 0x0111) {
        stripOffsets = await readTiffUintArray(source, le, ty, count, inline);
      } else if (tag === 0x0117) {
        stripCounts = await readTiffUintArray(source, le, ty, count, inline);
      } else if (tag === 0x0201) {
        const vals = await readTiffUintArray(source, le, ty, count, inline);
        jpegOffset = vals[0] ?? 0;
      } else if (tag === 0x0202) {
        const vals = await readTiffUintArray(source, le, ty, count, inline);
        jpegLength = vals[0] ?? 0;
      }
    }

    if (jpegOffset > 0 && jpegLength > 4) {
      candidates.push([jpegOffset, jpegOffset + jpegLength]);
    }
    if (stripOffsets.length > 0 && stripOffsets.length === stripCounts.length) {
      let contiguous = true;
      let total = 0;
      const first = stripOffsets[0] ?? 0;
      for (let s = 0; s < stripOffsets.length; s++) {
        const off = stripOffsets[s] ?? 0;
        const len = stripCounts[s] ?? 0;
        if (s > 0 && off !== first + total) {
          contiguous = false;
          break;
        }
        total += len;
      }
      if (contiguous && first > 0 && total > 4) {
        candidates.push([first, first + total]);
      }
    }

    if (table.byteLength >= entryCount * 12 + 4) {
      const nextIfd = r32(table, entryCount * 12);
      if (nextIfd > 0 && nextIfd < source.size && !visited.has(nextIfd)) queue.push(nextIfd);
    }
  }

  return resolveWinningJpegSlice(source, candidates, orientation, neutralizeExif);
}

function ciffAngleToOrientation(angle: number): number {
  const norm = ((angle % 360) + 360) % 360;
  if (norm === 90) return 6;
  if (norm === 180) return 3;
  if (norm === 270) return 8;
  return 1;
}

async function extractCrwSlice(source: ByteSliceable, neutralizeExif = false): Promise<ExtractedCameraJpegSlice | undefined> {
  const head = await readRange(source, 0, 26);
  if (head.byteLength < 14 || !starts(head, 6, "HEAPCCDR")) return undefined;
  const le = head[0] === 0x49 && head[1] === 0x49;
  const r16 = le ? u16le : u16be;
  const r32 = le ? u32le : u32be;
  const ri32 = le ? i32le : i32be;
  const heapStart = r32(head, 2);
  if (heapStart < 14 || heapStart + 16 > source.size) return undefined;

  const stack: [number, number][] = [[heapStart, source.size]];
  const candidates: [number, number][] = [];
  let orientation = 1;
  let guard = 0;

  while (stack.length > 0 && guard < 32) {
    guard++;
    const [bStart, bEnd] = stack.pop() as [number, number];
    if (bEnd - bStart < 10) continue;
    const tail4 = await readRange(source, bEnd - 4, bEnd);
    if (tail4.byteLength < 4) continue;
    const dirRel = r32(tail4, 0);
    const dirAbs = bStart + dirRel;
    if (dirAbs < bStart || dirAbs + 2 > bEnd - 4) continue;
    const cntBuf = await readRange(source, dirAbs, dirAbs + 2);
    const count = r16(cntBuf, 0);
    if (count === 0 || count > 256 || dirAbs + 2 + count * 10 > bEnd - 4) continue;
    const entries = await readRange(source, dirAbs + 2, dirAbs + 2 + count * 10);
    for (let k = 0; k < count; k++) {
      const e = k * 10;
      const rawTag = r16(entries, e);
      const storage = rawTag & 0xc000;
      const dataType = rawTag & 0x3800;
      const tagId = rawTag & 0x3fff;
      if (storage !== 0) continue;
      const len = r32(entries, e + 2);
      const relOff = r32(entries, e + 6);
      const absStart = bStart + relOff;
      const absEnd = absStart + len;
      if (len === 0 || absStart < bStart || absEnd > bEnd) continue;
      if (dataType === 0x2800 || dataType === 0x3000) {
        stack.push([absStart, absEnd]);
      } else if (tagId === 0x2007 || tagId === 0x2005) {
        candidates.push([absStart, absEnd]);
      } else if (tagId === 0x1810 && len >= 16) {
        const info = await readRange(source, absStart, absStart + 16);
        if (info.byteLength >= 16) {
          orientation = ciffAngleToOrientation(ri32(info, 12));
        }
      }
    }
  }

  return resolveWinningJpegSlice(source, candidates, orientation, neutralizeExif);
}

/** Options controlling EXIF orientation handling during streaming slice extraction. */
export interface ExtractCameraSliceOptions {
  /** When `true`, sets `head`'s EXIF orientation tag to `1` so `<canvas>` callers can apply `orientation` once explicitly. */
  readonly neutralizeExif?: boolean;
}

/**
 * Extracts the largest browser-renderable preview JPEG slice and EXIF orientation from a
 * Canon `.CR3`, `.CR2`, `.CRW`, or TIFF-RAW (`.DNG`, `.NEF`, `.ARW`) `Blob`/`ByteSliceable`
 * using minimal `slice()` header reads (never loading a 50+ MB RAW file into memory).
 */
export async function extractCameraJpegSlice(
  source: ByteSliceable,
  options?: ExtractCameraSliceOptions,
): Promise<ExtractedCameraJpegSlice | undefined> {
  if (source.size < 16) return undefined;
  const neutralize = options?.neutralizeExif === true;
  const head = await readRange(source, 0, Math.min(source.size, 64));
  const kind = detectCameraContainer(head);
  if (kind === "cr3") return extractCr3Slice(source, neutralize);
  if (kind === "cr2" || kind === "tiff-raw") return extractTiffRawSlice(source, neutralize);
  if (kind === "crw") return extractCrwSlice(source, neutralize);
  return undefined;
}

function reverseBits32(v: number): number {
  let x = v >>> 0;
  let out = 0;
  for (let i = 0; i < 32; i++) {
    out = ((out << 1) | (x & 1)) >>> 0;
    x >>>= 1;
  }
  return out >>> 0;
}

/** Builds an RFC 6381 / ISO 14496-15 E.3 `hvc1.*` WebCodecs codec string from a raw `hvcC` box payload. */
export function buildHevcCodecString(hvcC: Uint8Array): string {
  if (hvcC.byteLength < 13) return "hvc1.1.6.L120.B0";
  const byte1 = at(hvcC, 1);
  const spaceIdx = (byte1 >>> 6) & 0x03;
  const tier = (byte1 >>> 5) & 0x01;
  const profileIdc = byte1 & 0x1f;
  const spacePrefix = ["", "A", "B", "C"][spaceIdx] ?? "";
  const compat = reverseBits32(u32be(hvcC, 2)).toString(16).toUpperCase();
  const levelIdc = at(hvcC, 12);
  let lastConstraint = 5;
  while (lastConstraint >= 0 && at(hvcC, 6 + lastConstraint) === 0) lastConstraint--;
  const constraints: string[] = [];
  for (let k = 0; k <= lastConstraint; k++) {
    constraints.push(
      at(hvcC, 6 + k)
        .toString(16)
        .toUpperCase()
        .padStart(2, "0"),
    );
  }
  const base = `hvc1.${spacePrefix}${profileIdc}.${compat}.${tier ? "H" : "L"}${levelIdc}`;
  return constraints.length > 0 ? `${base}.${constraints.join(".")}` : base;
}

function readCString(b: Uint8Array, from: number, to: number): { readonly value: string; readonly next: number } {
  let end = from;
  while (end < to && b[end] !== 0) end++;
  let s = "";
  for (let i = from; i < end; i++) s += String.fromCharCode(at(b, i));
  return { value: s, next: Math.min(to, end + 1) };
}

function combineHeifOrientation(irotCcw: 0 | 90 | 180 | 270, imirAxis: 0 | 1 | undefined, exifOrientation: number): number {
  if (irotCcw === 0 && imirAxis === undefined) return exifOrientation;
  if (imirAxis === undefined) {
    if (irotCcw === 90) return 8;
    if (irotCcw === 180) return 3;
    if (irotCcw === 270) return 6;
    return 1;
  }
  if (imirAxis === 1) {
    if (irotCcw === 0) return 2;
    if (irotCcw === 90) return 5;
    if (irotCcw === 180) return 4;
    return 7;
  }
  if (irotCcw === 0) return 4;
  if (irotCcw === 90) return 7;
  if (irotCcw === 180) return 2;
  return 5;
}

/**
 * Parses a `.HIF` / `.HEIC` / `.HEIF` container's `meta` box, returning both any embedded
 * preview/thumbnail JPEG and the full single-item or `grid` HEVC descriptor for WebCodecs decoding.
 */
export function parseHeifContainer(bytes: Uint8Array): ParsedHeifContainer | undefined {
  if (detectCameraContainer(bytes) !== "heif") return undefined;
  const top = parseBoxes(bytes, 0, bytes.byteLength);
  const ftyp = top.find((x) => x.type === "ftyp");
  const meta = top.find((x) => x.type === "meta");
  if (!ftyp || !meta || meta.body + 4 > meta.end) return undefined;
  const majorBrand = tag4(bytes, ftyp.body);
  const metaKids = parseBoxes(bytes, meta.body + 4, meta.end);

  let primaryItemId = 0;
  const pitm = metaKids.find((x) => x.type === "pitm");
  if (pitm && pitm.body + 6 <= pitm.end) {
    const ver = at(bytes, pitm.body);
    primaryItemId = ver === 0 ? u16be(bytes, pitm.body + 4) : pitm.body + 8 <= pitm.end ? u32be(bytes, pitm.body + 4) : 0;
  }

  interface InfeInfo {
    readonly itemId: number;
    readonly itemType: string;
    readonly contentType: string;
  }
  const items = new Map<number, InfeInfo>();
  const iinf = metaKids.find((x) => x.type === "iinf");
  if (iinf && iinf.body + 6 <= iinf.end) {
    const ver = at(bytes, iinf.body);
    const startOff = ver === 0 ? iinf.body + 6 : iinf.body + 8;
    for (const infe of parseBoxes(bytes, startOff, iinf.end)) {
      if (infe.type !== "infe" || infe.body + 8 > infe.end) continue;
      const iv = at(bytes, infe.body);
      if (iv < 2) continue;
      let p = infe.body + 4;
      const itemId = iv === 2 ? u16be(bytes, p) : u32be(bytes, p);
      p += iv === 2 ? 2 : 4;
      p += 2;
      if (p + 4 > infe.end) continue;
      const itemType = tag4(bytes, p);
      p += 4;
      const nameStr = readCString(bytes, p, infe.end);
      const mimeStr = itemType === "mime" ? readCString(bytes, nameStr.next, infe.end).value : "";
      items.set(itemId, { itemId, itemType, contentType: mimeStr.toLowerCase() });
    }
  }

  const dimgRefs = new Map<number, number[]>();
  const cdscFrom = new Map<number, number[]>();
  const iref = metaKids.find((x) => x.type === "iref");
  if (iref && iref.body + 4 <= iref.end) {
    const ver = at(bytes, iref.body);
    const idWidth = ver === 0 ? 2 : 4;
    for (const refBox of parseBoxes(bytes, iref.body + 4, iref.end)) {
      let p = refBox.body;
      if (p + idWidth + 2 > refBox.end) continue;
      const fromId = idWidth === 2 ? u16be(bytes, p) : u32be(bytes, p);
      p += idWidth;
      const cnt = u16be(bytes, p);
      p += 2;
      const targets: number[] = [];
      for (let k = 0; k < cnt && p + idWidth <= refBox.end; k++) {
        targets.push(idWidth === 2 ? u16be(bytes, p) : u32be(bytes, p));
        p += idWidth;
      }
      if (refBox.type === "dimg") dimgRefs.set(fromId, targets);
      else if (refBox.type === "cdsc") cdscFrom.set(fromId, targets);
    }
  }

  const idat = metaKids.find((x) => x.type === "idat");
  const idatBytes = idat ? bytes.subarray(idat.body, idat.end) : new Uint8Array(0);

  interface IlocEntry {
    readonly constructionMethod: number;
    readonly baseOffset: number;
    readonly extents: readonly [number, number][];
  }
  const locations = new Map<number, IlocEntry>();
  const iloc = metaKids.find((x) => x.type === "iloc");
  if (iloc && iloc.body + 8 <= iloc.end) {
    const ver = at(bytes, iloc.body);
    let p = iloc.body + 4;
    const b0 = at(bytes, p++);
    const b1 = at(bytes, p++);
    const offsetSize = b0 >>> 4;
    const lengthSize = b0 & 0x0f;
    const baseOffsetSize = b1 >>> 4;
    const indexSize = ver === 1 || ver === 2 ? b1 & 0x0f : 0;
    const itemCount = ver < 2 ? u16be(bytes, p) : u32be(bytes, p);
    p += ver < 2 ? 2 : 4;
    for (let k = 0; k < itemCount && p < iloc.end; k++) {
      const idWidth = ver < 2 ? 2 : 4;
      if (p + idWidth > iloc.end) break;
      const itemId = idWidth === 2 ? u16be(bytes, p) : u32be(bytes, p);
      p += idWidth;
      let constructionMethod = 0;
      if (ver === 1 || ver === 2) {
        if (p + 2 > iloc.end) break;
        constructionMethod = u16be(bytes, p) & 0x0f;
        p += 2;
      }
      if (p + 2 + baseOffsetSize + 2 > iloc.end) break;
      const dataRefIndex = u16be(bytes, p);
      p += 2;
      const baseOffset = readUintN(bytes, p, baseOffsetSize);
      p += baseOffsetSize;
      const extentCount = u16be(bytes, p);
      p += 2;
      const extents: [number, number][] = [];
      const stride = indexSize + offsetSize + lengthSize;
      for (let e = 0; e < extentCount && p + stride <= iloc.end; e++) {
        p += indexSize;
        const extOff = readUintN(bytes, p, offsetSize);
        p += offsetSize;
        const extLen = readUintN(bytes, p, lengthSize);
        p += lengthSize;
        extents.push([extOff, extLen]);
      }
      if (dataRefIndex === 0 && (constructionMethod === 0 || constructionMethod === 1)) {
        locations.set(itemId, { constructionMethod, baseOffset, extents });
      }
    }
  }

  const readItemBytes = (itemId: number): Uint8Array | undefined => {
    const loc = locations.get(itemId);
    if (!loc || loc.extents.length === 0) return undefined;
    const backing = loc.constructionMethod === 1 ? idatBytes : bytes;
    const chunks: Uint8Array[] = [];
    for (const [extOff, extLen] of loc.extents) {
      const start = loc.baseOffset + extOff;
      const end = start + extLen;
      if (extLen <= 0 || start < 0 || end > backing.byteLength) return undefined;
      chunks.push(backing.subarray(start, end));
    }
    return chunks.length === 1 ? chunks[0] : concatBytes(chunks);
  };

  const iprp = metaKids.find((x) => x.type === "iprp");
  const ipco = findChildBox(bytes, iprp, "ipco");
  const propBoxes = ipco ? parseBoxes(bytes, ipco.body, ipco.end) : [];
  const itemProps = new Map<number, number[]>();
  for (const ipma of iprp ? parseBoxes(bytes, iprp.body, iprp.end).filter((x) => x.type === "ipma") : []) {
    if (ipma.body + 8 > ipma.end) continue;
    const ver = at(bytes, ipma.body);
    const flags = (at(bytes, ipma.body + 1) << 16) | (at(bytes, ipma.body + 2) << 8) | at(bytes, ipma.body + 3);
    let p = ipma.body + 4;
    const entryCount = u32be(bytes, p);
    p += 4;
    const idWidth = ver < 1 ? 2 : 4;
    const wideIdx = (flags & 1) !== 0;
    for (let k = 0; k < entryCount && p + idWidth + 1 <= ipma.end; k++) {
      const itemId = idWidth === 2 ? u16be(bytes, p) : u32be(bytes, p);
      p += idWidth;
      const assocCount = at(bytes, p++);
      const list = itemProps.get(itemId) ?? [];
      for (let a = 0; a < assocCount && p + (wideIdx ? 2 : 1) <= ipma.end; a++) {
        const idx = wideIdx ? u16be(bytes, p) & 0x7fff : at(bytes, p) & 0x7f;
        p += wideIdx ? 2 : 1;
        if (idx > 0) list.push(idx);
      }
      itemProps.set(itemId, list);
    }
  }

  const propsOf = (itemId: number): IsoBox[] =>
    (itemProps.get(itemId) ?? []).map((idx) => propBoxes[idx - 1]).filter((b): b is IsoBox => b !== undefined);

  if (primaryItemId === 0) {
    const firstImg = [...items.values()].find((i) => i.itemType === "grid" || i.itemType === "hvc1" || i.itemType === "jpeg");
    if (firstImg) primaryItemId = firstImg.itemId;
  }

  let irotAngleCcw: 0 | 90 | 180 | 270 = 0;
  let imirAxis: 0 | 1 | undefined;
  for (const prop of propsOf(primaryItemId)) {
    if (prop.type === "irot" && prop.body < prop.end) {
      const deg = ((at(bytes, prop.body) & 0x03) * 90) as 0 | 90 | 180 | 270;
      irotAngleCcw = deg;
    } else if (prop.type === "imir" && prop.body < prop.end) {
      imirAxis = (at(bytes, prop.body) & 0x01) as 0 | 1;
    }
  }

  let exifOrientation = 1;
  let exifThumbJpeg: Uint8Array | undefined;
  const exifItems = [...items.values()].filter((i) => i.itemType === "Exif");
  exifItems.sort(
    (a, b) =>
      Number((cdscFrom.get(b.itemId) ?? []).includes(primaryItemId)) - Number((cdscFrom.get(a.itemId) ?? []).includes(primaryItemId)),
  );
  for (const ex of exifItems) {
    const payload = readItemBytes(ex.itemId);
    if (!payload || payload.byteLength < 12) continue;
    const tiffRel = u32be(payload, 0);
    let tiffStart = 4 + tiffRel;
    if (starts(payload, tiffStart, "Exif\0\0")) tiffStart += 6;
    if (tiffStart + 8 > payload.byteLength) continue;
    const tiffSlice = payload.subarray(tiffStart);
    const hit = locateTiffOrientationValue(tiffSlice);
    if (hit) exifOrientation = hit.value;
    if (!exifThumbJpeg) exifThumbJpeg = readTiffIfd1Thumbnail(tiffSlice);
    if (hit) break;
  }

  const effectiveOrientation = combineHeifOrientation(irotAngleCcw, imirAxis, exifOrientation);

  let bestJpeg: Uint8Array | undefined;
  for (const info of items.values()) {
    if (info.itemType !== "jpeg" && !(info.itemType === "mime" && info.contentType === "image/jpeg")) continue;
    const data = readItemBytes(info.itemId);
    if (data && isRenderableJpegHeader(data)) {
      if (!bestJpeg || data.byteLength > bestJpeg.byteLength) bestJpeg = data;
    }
  }
  const chosenJpeg = bestJpeg ?? exifThumbJpeg;
  const orientedJpeg = chosenJpeg ? withJpegOrientation(chosenJpeg.slice(), effectiveOrientation) : undefined;

  const buildTile = (itemId: number): HeifTileDescriptor | undefined => {
    const info = items.get(itemId);
    if (info && info.itemType !== "hvc1") return undefined;
    const data = readItemBytes(itemId);
    if (!data || data.byteLength === 0) return undefined;
    let width = 0;
    let height = 0;
    let hvcC: Uint8Array | undefined;
    for (const prop of propsOf(itemId)) {
      if (prop.type === "ispe" && prop.body + 12 <= prop.end) {
        width = u32be(bytes, prop.body + 4);
        height = u32be(bytes, prop.body + 8);
      } else if (prop.type === "hvcC" && prop.body + 22 <= prop.end) {
        hvcC = bytes.subarray(prop.body, prop.end).slice();
      }
    }
    if (!hvcC || width <= 0 || height <= 0) return undefined;
    const nalLengthSize = (at(hvcC, 21) & 0x03) + 1;
    return {
      itemId,
      data: data.slice(),
      width,
      height,
      hvcC,
      codec: buildHevcCodecString(hvcC),
      nalLengthSize,
    };
  };

  let hevc: HeifHevcDescriptor | undefined;
  const primaryInfo = items.get(primaryItemId);
  if (primaryInfo?.itemType === "hvc1") {
    const tile = buildTile(primaryItemId);
    if (tile) {
      hevc = {
        rows: 1,
        cols: 1,
        outputWidth: tile.width,
        outputHeight: tile.height,
        irotAngleCcw,
        ...(imirAxis !== undefined ? { imirAxis } : {}),
        exifOrientation,
        tiles: [tile],
      };
    }
  } else if (primaryInfo?.itemType === "grid") {
    const gridData = readItemBytes(primaryItemId);
    const tileIds = dimgRefs.get(primaryItemId) ?? [];
    if (gridData && gridData.byteLength >= 8) {
      const flags = at(gridData, 1);
      const rows = at(gridData, 2) + 1;
      const cols = at(gridData, 3) + 1;
      const wide = (flags & 0x01) !== 0;
      if (!wide || gridData.byteLength >= 12) {
        const outputWidth = wide ? u32be(gridData, 4) : u16be(gridData, 4);
        const outputHeight = wide ? u32be(gridData, 8) : u16be(gridData, 6);
        const tiles: HeifTileDescriptor[] = [];
        for (let k = 0; k < rows * cols && k < tileIds.length; k++) {
          const tile = buildTile(tileIds[k] ?? 0);
          if (!tile) break;
          tiles.push(tile);
        }
        if (tiles.length === rows * cols && outputWidth > 0 && outputHeight > 0) {
          hevc = {
            rows,
            cols,
            outputWidth,
            outputHeight,
            irotAngleCcw,
            ...(imirAxis !== undefined ? { imirAxis } : {}),
            exifOrientation,
            tiles,
          };
        }
      }
    }
  }

  return {
    majorBrand,
    primaryItemId,
    orientation: effectiveOrientation,
    ...(orientedJpeg ? { jpeg: orientedJpeg } : {}),
    ...(hevc ? { hevc } : {}),
  };
}

function finalizeExtractedJpeg(jpegBytes: Uint8Array, fallbackOrientation: number): ExtractedCameraJpeg | undefined {
  const meta = probeImageMeta(jpegBytes);
  if (!meta || meta.type !== "image/jpeg") return undefined;
  return {
    bytes: jpegBytes,
    type: "image/jpeg",
    w: meta.w,
    h: meta.h,
    orientation: meta.orientation || fallbackOrientation,
  };
}

/**
 * Synchronously/headlessly extracts an oriented `image/jpeg` preview and display `(w, h)` from a
 * Canon `.CR3`, `.CR2`, `.CRW`, TIFF-RAW (`.DNG`, `.NEF`, `.ARW`), or `.HIF`/`.HEIC` byte buffer.
 */
export function extractCameraPhotoJpeg(bytes: Uint8Array): ExtractedCameraJpeg | undefined {
  const kind = detectCameraContainer(bytes);
  if (kind === "heif") {
    const parsed = parseHeifContainer(bytes);
    return parsed?.jpeg ? finalizeExtractedJpeg(parsed.jpeg, parsed.orientation) : undefined;
  }
  if (kind === "cr3") {
    const top = parseBoxes(bytes, 0, bytes.byteLength);
    let orientation = 1;
    const candidates: [number, number][] = [];
    for (const box of top) {
      if (box.type === "moov") {
        const parsed = parseCr3Moov(bytes.subarray(box.body, box.end), box.body, bytes.byteLength);
        if (parsed.orientation !== 1) orientation = parsed.orientation;
        for (const r of parsed.ranges) candidates.push(r);
      } else if (box.type === "uuid" && uuidMatches(bytes, box.body, CANON_PRVW_UUID)) {
        const j = scanJpegStartInSmallWindow(bytes, box.body + 16, Math.min(box.end, box.body + 112));
        if (j >= 0) candidates.push([j, box.end]);
      }
    }
    candidates.sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
    for (const [start, end] of candidates) {
      if (start < 0 || end - start <= 4 || end > bytes.byteLength) continue;
      const sub = bytes.subarray(start, end);
      if (!isRenderableJpegHeader(sub)) continue;
      const embedded = findJpegOrientationSlot(sub)?.value ?? 1;
      const effective = orientation !== 1 ? orientation : embedded;
      const oriented = withJpegOrientation(sub.slice(), effective);
      return finalizeExtractedJpeg(oriented, effective);
    }
    return undefined;
  }
  if (kind === "cr2" || kind === "tiff-raw" || kind === "crw") {
    return extractCameraJpegSyncFromSliceable(bytes, kind);
  }
  return undefined;
}

function extractCameraJpegSyncFromSliceable(bytes: Uint8Array, kind: "cr2" | "tiff-raw" | "crw"): ExtractedCameraJpeg | undefined {
  if (kind === "crw") {
    if (bytes.byteLength < 18 || !starts(bytes, 6, "HEAPCCDR")) return undefined;
    const le = bytes[0] === 0x49 && bytes[1] === 0x49;
    const r16 = le ? u16le : u16be;
    const r32 = le ? u32le : u32be;
    const ri32 = le ? i32le : i32be;
    const heapStart = r32(bytes, 2);
    if (heapStart < 14 || heapStart + 16 > bytes.byteLength) return undefined;
    const stack: [number, number][] = [[heapStart, bytes.byteLength]];
    const candidates: [number, number][] = [];
    let orientation = 1;
    let guard = 0;
    while (stack.length > 0 && guard < 32) {
      guard++;
      const [bStart, bEnd] = stack.pop() as [number, number];
      if (bEnd - bStart < 10) continue;
      const dirAbs = bStart + r32(bytes, bEnd - 4);
      if (dirAbs < bStart || dirAbs + 2 > bEnd - 4) continue;
      const count = r16(bytes, dirAbs);
      if (count === 0 || count > 256 || dirAbs + 2 + count * 10 > bEnd - 4) continue;
      for (let k = 0; k < count; k++) {
        const e = dirAbs + 2 + k * 10;
        const rawTag = r16(bytes, e);
        if ((rawTag & 0xc000) !== 0) continue;
        const dataType = rawTag & 0x3800;
        const tagId = rawTag & 0x3fff;
        const len = r32(bytes, e + 2);
        const absStart = bStart + r32(bytes, e + 6);
        const absEnd = absStart + len;
        if (len === 0 || absStart < bStart || absEnd > bEnd) continue;
        if (dataType === 0x2800 || dataType === 0x3000) stack.push([absStart, absEnd]);
        else if (tagId === 0x2007 || tagId === 0x2005) candidates.push([absStart, absEnd]);
        else if (tagId === 0x1810 && len >= 16) orientation = ciffAngleToOrientation(ri32(bytes, absStart + 12));
      }
    }
    candidates.sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
    for (const [s, e] of candidates) {
      const sub = bytes.subarray(s, e);
      if (!isRenderableJpegHeader(sub)) continue;
      const embedded = findJpegOrientationSlot(sub)?.value ?? 1;
      const effective = orientation !== 1 ? orientation : embedded;
      return finalizeExtractedJpeg(withJpegOrientation(sub.slice(), effective), effective);
    }
    return undefined;
  }

  const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  if (!le && !be) return undefined;
  const r16 = le ? u16le : u16be;
  const r32 = le ? u32le : u32be;
  const readVals = (ty: number, count: number, inlinePos: number): number[] => {
    const unit = TIFF_TYPE_WIDTH[ty] ?? 0;
    if ((ty !== 3 && ty !== 4 && ty !== 13) || count <= 0 || count > 4096 || unit === 0) return [];
    const total = count * unit;
    const pos = total <= 4 ? inlinePos : r32(bytes, inlinePos);
    if (pos < 0 || pos + total > bytes.byteLength) return [];
    const out: number[] = [];
    for (let k = 0; k < count; k++) out.push(unit === 2 ? r16(bytes, pos + k * 2) : r32(bytes, pos + k * 4));
    return out;
  };
  const queue: number[] = [r32(bytes, 4)];
  const visited = new Set<number>();
  const candidates: [number, number][] = [];
  let orientation = 1;
  let gotOrientation = false;
  while (queue.length > 0 && visited.size < 16) {
    const ifd = queue.shift() ?? 0;
    if (ifd <= 0 || ifd + 2 > bytes.byteLength || visited.has(ifd)) continue;
    visited.add(ifd);
    const entryCount = r16(bytes, ifd);
    if (entryCount === 0 || entryCount > 512 || ifd + 2 + entryCount * 12 > bytes.byteLength) continue;
    let stripOffsets: number[] = [];
    let stripCounts: number[] = [];
    let jpegOffset = 0;
    let jpegLength = 0;
    for (let k = 0; k < entryCount; k++) {
      const base = ifd + 2 + k * 12;
      const tag = r16(bytes, base);
      const ty = r16(bytes, base + 2);
      const count = r32(bytes, base + 4);
      const inlinePos = base + 8;
      if (tag === 0x0112 && !gotOrientation) {
        const v = readVals(ty, count, inlinePos)[0] ?? 1;
        if (v >= 1 && v <= 8) {
          orientation = v;
          gotOrientation = true;
        }
      } else if (tag === 0x014a || tag === 0x8769) {
        for (const sub of readVals(ty === 3 || ty === 4 || ty === 13 ? ty : 4, count, inlinePos)) {
          if (sub > 0 && sub < bytes.byteLength && !visited.has(sub)) queue.push(sub);
        }
      } else if (tag === 0x0111) {
        stripOffsets = readVals(ty, count, inlinePos);
      } else if (tag === 0x0117) {
        stripCounts = readVals(ty, count, inlinePos);
      } else if (tag === 0x0201) {
        jpegOffset = readVals(ty, count, inlinePos)[0] ?? 0;
      } else if (tag === 0x0202) {
        jpegLength = readVals(ty, count, inlinePos)[0] ?? 0;
      }
    }
    if (jpegOffset > 0 && jpegLength > 4) candidates.push([jpegOffset, jpegOffset + jpegLength]);
    if (stripOffsets.length > 0 && stripOffsets.length === stripCounts.length) {
      let contiguous = true;
      let total = 0;
      const first = stripOffsets[0] ?? 0;
      for (let s = 0; s < stripOffsets.length; s++) {
        const off = stripOffsets[s] ?? 0;
        const len = stripCounts[s] ?? 0;
        if (s > 0 && off !== first + total) {
          contiguous = false;
          break;
        }
        total += len;
      }
      if (contiguous && first > 0 && total > 4) candidates.push([first, first + total]);
    }
    const nextPos = ifd + 2 + entryCount * 12;
    if (nextPos + 4 <= bytes.byteLength) {
      const nextIfd = r32(bytes, nextPos);
      if (nextIfd > 0 && nextIfd < bytes.byteLength && !visited.has(nextIfd)) queue.push(nextIfd);
    }
  }
  candidates.sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
  for (const [s, e] of candidates) {
    if (s < 0 || e - s <= 4 || e > bytes.byteLength) continue;
    const sub = bytes.subarray(s, e);
    if (!isRenderableJpegHeader(sub)) continue;
    const embedded = findJpegOrientationSlot(sub)?.value ?? 1;
    const effective = orientation !== 1 ? orientation : embedded;
    return finalizeExtractedJpeg(withJpegOrientation(sub.slice(), effective), effective);
  }
  return undefined;
}

/** Alias for `extractCameraPhotoJpeg` extracting embedded `image/jpeg` bytes synchronously. */
export const extractCameraJpegBytes: (bytes: Uint8Array) => ExtractedCameraJpeg | undefined = extractCameraPhotoJpeg;
