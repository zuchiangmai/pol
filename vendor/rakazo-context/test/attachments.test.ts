import { deflateSync } from "node:zlib";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_COUNT_CEILING,
  ATTACHMENT_IMAGE_MAX_EDGE,
  ATTACHMENT_IMAGE_QUALITY,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_COUNT,
  AttachmentValidationError,
  currentTurnFilesInstruction,
  DEFAULT_SERVER_ATTACHMENT_COUNT,
  decodeAttachmentBase64,
  detectImageMimeType,
  estimateDecodedBase64Bytes,
  isModelImageBlock,
  isWellFormedBase64,
  JPEG_FALLBACK_QUALITIES,
  MAX_INPUT_PIXELS,
  MODEL_IMAGE_MAX_BASE64_BYTES,
  MODEL_IMAGE_MAX_RAW_BYTES,
  missingTurnImagesInstruction,
  PNG_OUTPUT_MAX_BYTES,
  prepareImageForModel,
  RECENT_TURN_IMAGE_BYTES,
  readImageDimensions,
  recentThreadFilesInstruction,
  skippedImageMarker,
  TOOL_IMAGE_MAX_BYTES,
  TOOL_IMAGE_MAX_EDGE,
  TURN_ATTACHMENT_UNAVAILABLE,
  unavailableImageMarker,
} from "../src/attachments.ts";

function makePngHeader(width: number, height: number, totalBytes = 64): Uint8Array {
  const out = new Uint8Array(Math.max(totalBytes, 33));
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(out.buffer);
  view.setUint32(8, 13, false);
  out.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  out[24] = 8;
  out[25] = 2;
  return out;
}

const ONE_BY_ONE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

describe("Rakazo attachment limits, base64 validation, magic bytes, and Photon sizing", () => {
  it("exposes exact Rakazo attachment and vision constants", () => {
    expect(ATTACHMENT_MAX_BYTES).toBe(10 * 1024 * 1024);
    expect(ATTACHMENT_MAX_COUNT).toBe(4);
    expect(DEFAULT_SERVER_ATTACHMENT_COUNT).toBe(10);
    expect(ATTACHMENT_COUNT_CEILING).toBe(100);
    expect(ATTACHMENT_IMAGE_MAX_EDGE).toBe(1_600);
    expect(ATTACHMENT_IMAGE_QUALITY).toBe(0.7);
    expect(TOOL_IMAGE_MAX_BYTES).toBe(ATTACHMENT_MAX_BYTES);
    expect(TOOL_IMAGE_MAX_EDGE).toBe(1568);
    expect(MODEL_IMAGE_MAX_BASE64_BYTES).toBe(5 * 1024 * 1024);
    expect(MODEL_IMAGE_MAX_RAW_BYTES).toBe(3_932_160);
    expect(PNG_OUTPUT_MAX_BYTES).toBe(1_500_000);
    expect(JPEG_FALLBACK_QUALITIES).toEqual([85, 70, 55, 40]);
    expect(MAX_INPUT_PIXELS).toBe(50_000_000);
    expect(RECENT_TURN_IMAGE_BYTES).toBe(ATTACHMENT_MAX_BYTES);
  });

  it("filters model image blocks with skipModel", () => {
    expect(isModelImageBlock({ kind: "image" })).toBe(true);
    expect(isModelImageBlock({ kind: "image", skipModel: false })).toBe(true);
    expect(isModelImageBlock({ kind: "image", skipModel: true })).toBe(false);
    expect(isModelImageBlock({ kind: "text" })).toBe(false);
    expect(skippedImageMarker("slide.png")).toBe("[image: slide.png (skipped by the sender)]");
    expect(
      missingTurnImagesInstruction(
        [
          { kind: "image" },
          { kind: "image", skipModel: true },
        ],
        [],
      ),
    ).toBe(TURN_ATTACHMENT_UNAVAILABLE);
    expect(missingTurnImagesInstruction([{ kind: "image", skipModel: true }], [])).toBe("");
  });

  it("validates and decodes base64 attachments strictly", () => {
    expect(isWellFormedBase64(ONE_BY_ONE_PNG_BASE64)).toBe(true);
    expect(isWellFormedBase64("abc")).toBe(false);
    expect(isWellFormedBase64("ab=c")).toBe(false);
    expect(isWellFormedBase64("ab$=")).toBe(false);

    const decoded = decodeAttachmentBase64(ONE_BY_ONE_PNG_BASE64);
    expect(estimateDecodedBase64Bytes(ONE_BY_ONE_PNG_BASE64)).toBe(decoded.byteLength);
    expect(() => decodeAttachmentBase64("   ")).toThrow(AttachmentValidationError);
    expect(() => decodeAttachmentBase64("not-base64!")).toThrow(AttachmentValidationError);
    expect(() => decodeAttachmentBase64(ONE_BY_ONE_PNG_BASE64, 10)).toThrow(/limit/);
  });

  it("sniffs magic bytes for model-supported image formats and rejects SVG/PDF/HEIC", () => {
    const png = decodeAttachmentBase64(ONE_BY_ONE_PNG_BASE64);
    expect(detectImageMimeType(png)).toBe("image/png");
    expect(readImageDimensions(png)).toEqual({ width: 1, height: 1 });

    const jpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x01, 0x90, 0x03,
    ]);
    expect(detectImageMimeType(jpeg)).toBe("image/jpeg");
    expect(readImageDimensions(jpeg)).toEqual({ width: 400, height: 300 });

    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x20, 0x00, 0x10, 0x00]);
    expect(detectImageMimeType(gif)).toBe("image/gif");
    expect(readImageDimensions(gif)).toEqual({ width: 32, height: 16 });

    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
      0x56, 0x50, 0x38, 0x58, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0xef, 0x00, 0x00, 0x9f, 0x00, 0x00,
    ]);
    expect(detectImageMimeType(webp)).toBe("image/webp");
    expect(readImageDimensions(webp)).toEqual({ width: 240, height: 160 });

    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const pdf = new TextEncoder().encode("%PDF-1.7\n");
    const heic = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63,
    ]);
    expect(detectImageMimeType(svg)).toBeUndefined();
    expect(detectImageMimeType(pdf)).toBeUndefined();
    expect(detectImageMimeType(heic)).toBeUndefined();
  });

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    c ^= bytes[i] ?? 0;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.byteLength);
  out.writeUInt32BE(data.byteLength, 0);
  out.write(type, 4, 4, "ascii");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.byteLength)), 8 + data.byteLength);
  return out;
}

function makeSolidRgbPng(width: number, height: number): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height, 0x42);
  for (let y = 0; y < height; y++) raw[y * rowBytes] = 0;
  const idat = deflateSync(raw, { level: 1 });
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk("IHDR", ihdr),
      pngChunk("IDAT", idat),
      pngChunk("IEND", new Uint8Array(0)),
    ]),
  );
}

  it("prepares images via Photon, resizes >1568px images, rejects >50MP pixel bombs, and rejects >10 MiB inputs", async () => {
    const photon = await createNodePhotonImages({ worker: false });
    const png = decodeAttachmentBase64(ONE_BY_ONE_PNG_BASE64);
    const prepared = await prepareImageForModel(png, "application/octet-stream", photon);
    expect(prepared).toBeDefined();
    expect(prepared?.mimeType).toBe("image/png");
    expect(prepared?.data.byteLength).toBeLessThanOrEqual(MODEL_IMAGE_MAX_RAW_BYTES);

    const wide = makeSolidRgbPng(2000, 1000);
    const resized = await prepareImageForModel(wide, "image/png", photon);
    expect(resized).toBeDefined();
    const resizedDims = resized ? readImageDimensions(resized.data) : undefined;
    expect(resizedDims).toEqual({ width: 1568, height: 784 });

    const pixelBomb = makePngHeader(10_000, 6_000);
    expect(await prepareImageForModel(pixelBomb, "image/png", photon)).toBeUndefined();

    const overTenMib = makePngHeader(100, 100, TOOL_IMAGE_MAX_BYTES + 1);
    expect(await prepareImageForModel(overTenMib, "image/png", photon)).toBeUndefined();

    const customFit = await prepareImageForModel(png, "image/png", {
      async fit(bytes, mimeType, opts) {
        expect(opts.maxEdge).toBe(1568);
        expect(opts.maxRawBytes).toBe(3_932_160);
        expect(opts.maxBase64Bytes).toBe(5 * 1024 * 1024);
        return { data: bytes, mimeType };
      },
    });
    expect(customFit?.mimeType).toBe("image/png");
  });

  it("formats workspace file instructions and unavailable image markers", () => {
    expect(unavailableImageMarker("photo.jpg")).toBe("[image: photo.jpg (unavailable)]");
    expect(currentTurnFilesInstruction([])).toBe("");
    const prompt = currentTurnFilesInstruction([
      {
        name: "photo-11.jpg",
        mimeType: "image/jpeg",
        size: 2048,
        path: "attachments/photo-11.jpg",
      },
    ]);
    expect(prompt).toContain("Inspect files not visible in your input with file tools");
    expect(prompt).toContain('"photo-11.jpg" (image/jpeg, 2048 bytes): "attachments/photo-11.jpg"');
    expect(
      recentThreadFilesInstruction([
        { name: "deck.pdf", mimeType: "application/pdf", size: 4096, path: "attachments/deck.pdf" },
      ]),
    ).toContain("Files attached earlier in this conversation");
  });
});
