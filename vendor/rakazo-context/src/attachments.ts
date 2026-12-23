export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_MAX_COUNT = 4;
export const DEFAULT_SERVER_ATTACHMENT_COUNT = 10;
export const ATTACHMENT_COUNT_CEILING = 100;
export const ATTACHMENT_IMAGE_MAX_EDGE = 1_600;
export const ATTACHMENT_IMAGE_QUALITY = 0.7;
export const ATTACHMENT_MAX_BASE64_LENGTH = Math.ceil(ATTACHMENT_MAX_BYTES / 3) * 4;

export const ATTACHMENT_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
] as const;

export type AttachmentImageMimeType = (typeof ATTACHMENT_IMAGE_MIME_TYPES)[number];

export function isAttachmentImageMimeType(mimeType: string): mimeType is AttachmentImageMimeType {
  return (ATTACHMENT_IMAGE_MIME_TYPES as readonly string[]).includes(mimeType);
}

export function attachmentSizeLabel(maxBytes: number): string {
  return `${maxBytes / (1024 * 1024)} MiB`;
}

export interface ModelImageBlockCandidate {
  readonly kind: string;
  readonly skipModel?: boolean | undefined;
}

export function isModelImageBlock<T extends ModelImageBlockCandidate>(
  block: T,
): block is T & { readonly kind: "image"; readonly skipModel?: false | undefined } {
  return block.kind === "image" && block.skipModel !== true;
}

export function skippedImageMarker(name: string): string {
  return `[image: ${name} (skipped by the sender)]`;
}

export class AttachmentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttachmentValidationError";
  }
}

export function isWellFormedBase64(value: string): boolean {
  if (value.length % 4 !== 0) return false;
  const paddingMatch = /={1,2}$/.exec(value);
  const paddingLength = paddingMatch ? paddingMatch[0].length : 0;
  const body = paddingLength > 0 ? value.slice(0, value.length - paddingLength) : value;
  if (body.includes("=")) return false;
  return /^[A-Za-z0-9+/]*$/.test(body);
}

export function estimateDecodedBase64Bytes(contentBase64: string): number {
  const normalized = contentBase64.trim();
  if (!normalized) return 0;
  const padding = normalized.endsWith("==") ? 2 : normalized.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((normalized.length * 3) / 4) - padding);
}

export function decodeAttachmentBase64(
  contentBase64: string,
  maxBytes = ATTACHMENT_MAX_BYTES,
): Uint8Array {
  const normalized = contentBase64.trim();
  if (!normalized) throw new AttachmentValidationError("Attachment content is empty");
  if (normalized.length > Math.ceil(maxBytes / 3) * 4) {
    throw new AttachmentValidationError(`Attachment exceeds the ${attachmentSizeLabel(maxBytes)} limit`);
  }
  if (!isWellFormedBase64(normalized)) {
    throw new AttachmentValidationError("Attachment content is not valid base64");
  }
  let bytes: Buffer;
  try {
    bytes = Buffer.from(normalized, "base64");
  } catch {
    throw new AttachmentValidationError("Attachment content is not valid base64");
  }
  if (bytes.byteLength === 0) throw new AttachmentValidationError("Attachment content is empty");
  if (bytes.byteLength > maxBytes) {
    throw new AttachmentValidationError(`Attachment exceeds the ${attachmentSizeLabel(maxBytes)} limit`);
  }
  return new Uint8Array(bytes);
}

export function detectImageMimeType(bytes: Uint8Array): AttachmentImageMimeType | undefined {
  const header = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes.byteLength >= 8 && header(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (bytes.byteLength >= 3 && header(0, 3) === "\xff\xd8\xff") return "image/jpeg";
  if (bytes.byteLength >= 6) {
    const gif = header(0, 6);
    if (gif === "GIF87a" || gif === "GIF89a") return "image/gif";
  }
  if (bytes.byteLength >= 12 && header(0, 4) === "RIFF" && header(8, 12) === "WEBP") return "image/webp";
  return undefined;
}

export const TOOL_IMAGE_MAX_BYTES = ATTACHMENT_MAX_BYTES;
export const TOOL_IMAGE_MAX_EDGE = 1568;
export const MODEL_IMAGE_MAX_BASE64_BYTES = 5 * 1024 * 1024;
export const MODEL_IMAGE_MAX_RAW_BYTES = Math.floor(MODEL_IMAGE_MAX_BASE64_BYTES / 4) * 3;
export const PNG_OUTPUT_MAX_BYTES = 1_500_000;
export const JPEG_FALLBACK_QUALITIES = [85, 70, 55, 40] as const;
export const MAX_INPUT_PIXELS = 50_000_000;

export function isToolImage(bytes: Uint8Array): boolean {
  return detectImageMimeType(bytes) !== undefined;
}

export function readImageDimensions(
  bytes: Uint8Array,
  detected?: AttachmentImageMimeType,
): { readonly width: number; readonly height: number } | undefined {
  const format = detected ?? detectImageMimeType(bytes);
  if (!format) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (format === "image/png") {
    if (bytes.byteLength < 24) return undefined;
    const chunkType = String.fromCharCode(...bytes.subarray(12, 16));
    if (chunkType !== "IHDR") return undefined;
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  if (format === "image/gif") {
    if (bytes.byteLength < 10) return undefined;
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    return width > 0 && height > 0 ? { width, height } : undefined;
  }
  if (format === "image/webp") {
    if (bytes.byteLength < 21) return undefined;
    const chunk = String.fromCharCode(...bytes.subarray(12, 16));
    if (chunk === "VP8 " && bytes.byteLength >= 30) {
      if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return undefined;
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    if (chunk === "VP8L" && bytes.byteLength >= 25) {
      if (bytes[20] !== 0x2f) return undefined;
      const bits = view.getUint32(21, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return { width, height };
    }
    if (chunk === "VP8X" && bytes.byteLength >= 30) {
      const width = 1 + ((bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16));
      const height = 1 + ((bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16));
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    return undefined;
  }
  if (format === "image/jpeg") {
    let offset = 2;
    while (offset + 4 <= bytes.byteLength) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.byteLength) break;
      const marker = bytes[offset] ?? 0;
      offset += 1;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        continue;
      }
      if (offset + 2 > bytes.byteLength) break;
      const segLen = view.getUint16(offset, false);
      if (segLen < 2) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof) {
        if (segLen < 7 || offset + 7 > bytes.byteLength) return undefined;
        const height = view.getUint16(offset + 3, false);
        const width = view.getUint16(offset + 5, false);
        return width > 0 && height > 0 ? { width, height } : undefined;
      }
      if (offset + segLen > bytes.byteLength) break;
      offset += segLen;
    }
  }
  return undefined;
}

export type ModelImageProcessor =
  | {
      prepare(
        bytes: Uint8Array,
        mimeType: string,
        limits: { readonly maxWidth: number; readonly maxHeight: number; readonly maxBytes: number },
      ): Promise<{ readonly data: Uint8Array | string; readonly mimeType: string } | null | undefined>;
    }
  | {
      fit(
        bytes: Uint8Array,
        mimeType: AttachmentImageMimeType,
        opts: {
          readonly maxEdge: number;
          readonly maxRawBytes: number;
          readonly maxBase64Bytes: number;
        },
      ): Promise<{ readonly data: Uint8Array | string; readonly mimeType: string } | null | undefined>;
    };

export interface PreparedModelImage {
  readonly data: Uint8Array;
  readonly base64: string;
  readonly mimeType: AttachmentImageMimeType;
}

export async function prepareImageForModel(
  bytes: Uint8Array,
  _declaredMimeType?: string,
  processor?: ModelImageProcessor,
): Promise<PreparedModelImage | undefined> {
  if (bytes.byteLength === 0 || bytes.byteLength > TOOL_IMAGE_MAX_BYTES) return undefined;
  const format = detectImageMimeType(bytes);
  if (!format) return undefined;
  const dims = readImageDimensions(bytes, format);
  if (!dims || dims.width < 1 || dims.height < 1 || dims.width * dims.height > MAX_INPUT_PIXELS) {
    return undefined;
  }
  if (!processor) {
    if (
      bytes.byteLength <= MODEL_IMAGE_MAX_RAW_BYTES &&
      dims.width <= TOOL_IMAGE_MAX_EDGE &&
      dims.height <= TOOL_IMAGE_MAX_EDGE
    ) {
      return {
        data: bytes,
        base64: Buffer.from(bytes).toString("base64"),
        mimeType: format,
      };
    }
    return undefined;
  }
  try {
    const fitted =
      "prepare" in processor
        ? await processor.prepare(bytes, format, {
            maxWidth: TOOL_IMAGE_MAX_EDGE,
            maxHeight: TOOL_IMAGE_MAX_EDGE,
            maxBytes: MODEL_IMAGE_MAX_BASE64_BYTES,
          })
        : await processor.fit(bytes, format, {
            maxEdge: TOOL_IMAGE_MAX_EDGE,
            maxRawBytes: MODEL_IMAGE_MAX_RAW_BYTES,
            maxBase64Bytes: MODEL_IMAGE_MAX_BASE64_BYTES,
          });
    if (!fitted) return undefined;
    const outData =
      typeof fitted.data === "string"
        ? decodeAttachmentBase64(fitted.data, MODEL_IMAGE_MAX_RAW_BYTES)
        : fitted.data;
    if (outData.byteLength === 0 || outData.byteLength > MODEL_IMAGE_MAX_RAW_BYTES) return undefined;
    const outBase64 =
      typeof fitted.data === "string" ? fitted.data.trim() : Buffer.from(outData).toString("base64");
    if (outBase64.length > MODEL_IMAGE_MAX_BASE64_BYTES) return undefined;
    const outMime = detectImageMimeType(outData) ?? (isAttachmentImageMimeType(fitted.mimeType) ? fitted.mimeType : undefined);
    if (!outMime) return undefined;
    return {
      data: outData,
      base64: outBase64,
      mimeType: outMime,
    };
  } catch {
    return undefined;
  }
}

export const RECENT_TURN_IMAGE_TURNS = 3;
export const RECENT_TURN_IMAGE_BYTES = ATTACHMENT_MAX_BYTES;

export const TURN_ATTACHMENT_UNAVAILABLE =
  "An attachment in this message could not be loaded. Tell the user the attachment was unavailable and do not guess its contents.";

export const STEERING_ATTACHMENT_UNAVAILABLE = TURN_ATTACHMENT_UNAVAILABLE;

export function missingTurnImagesInstruction(
  blocks: readonly ModelImageBlockCandidate[] | undefined,
  images: { readonly length: number } | undefined,
): string {
  const expected = blocks?.filter(isModelImageBlock).length ?? 0;
  const loaded = images?.length ?? 0;
  return expected > 0 && loaded < expected ? TURN_ATTACHMENT_UNAVAILABLE : "";
}

export function unavailableImageMarker(name: string): string {
  return `[image: ${name} (unavailable)]`;
}

export interface MaterializedThreadFile {
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
  readonly path: string;
}

function fileLine(file: MaterializedThreadFile): string {
  return `- ${JSON.stringify(file.name)} (${file.mimeType}, ${file.size} bytes): ${JSON.stringify(file.path)}`;
}

export function currentTurnFilesInstruction(files: readonly MaterializedThreadFile[]): string {
  if (!files.length) return "";
  return [
    "Attachments will be copied to these paths when a tool needs the computer. If an image is visible directly in your input, answer from that image without starting the computer. Inspect files not visible in your input with file tools before answering questions about their contents:",
    ...files.map(fileLine),
  ].join("\n");
}

export function recentThreadFilesInstruction(files: readonly MaterializedThreadFile[]): string {
  if (!files.length) return "";
  return [
    "Files attached earlier in this conversation are also on your computer:",
    ...files.map(fileLine),
  ].join("\n");
}
