import { googleSlidesShortcut, PRESENTATION_ACCEPT, presentationBinary, presentationFile, presentationMime } from "@pol/app-kit";
import {
  AGENT_ATTACHMENT_IMAGE_MAX_EDGE,
  AGENT_ATTACHMENT_IMAGE_QUALITY,
  AGENT_ATTACHMENT_MAX_TOTAL_BYTES,
  AGENT_ATTACHMENT_RECOMPRESS_BYTES,
  agentAttachmentMaxBytes,
  agentAttachmentMaxCount,
} from "@pol/contract/svc/agent";
import { containsTelegramToken } from "@pol/contract/svc/telegram";
import { createObjectUrlPool, type ObjectUrlLease, type ObjectUrlPool } from "@pol/ui/helpers";
import { type ClipboardEvent, type DragEvent, useRef, useState } from "react";
import type { DemosAttachment, DemosSnapshot } from "../model.ts";
import type { DemosTranslator } from "./shared.ts";
import { type ChatUiState, type DemosUiActions, draftOwner } from "./store.ts";

const MAX_TEXT_FILE_BYTES = 180_000;
const MAX_STAGED_BLOB_ITEMS = 64;
const TEXT_EXT = /\.(?:txt|md|markdown|srt|vtt|json|csv|tsv|yaml|yml|html|xml|log)$/i;
const PREVIEWABLE_IMAGE_MIME = /^image\/(png|jpe?g|webp|gif|bmp|avif|apng)$/i;
export const FILE_INPUT_ACCEPT = `audio/*,.mp3,.m4a,.wav,.ogg,.webm,.aac,.flac,${PRESENTATION_ACCEPT},image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt,.md,.markdown,.srt,.vtt,.json,.csv,.tsv,.yaml,.yml,.html`;

interface StagedDemosAttachment extends DemosAttachment {
  readonly size?: number;
}

interface StagedBlobEntry {
  readonly blob: Blob;
  readonly mime: string;
  readonly size: number;
  refs: number;
  preview?: ObjectUrlLease | undefined;
}

const fallbackUrlPool = createObjectUrlPool();
let boundUrlPool: ObjectUrlPool | undefined;
const stagedBlobs = new Map<string, StagedBlobEntry>();
let nextLocalId = 0;

function createLocalAttachmentId(): string {
  nextLocalId += 1;
  return `att_${nextLocalId}_${Math.random().toString(36).slice(2, 10)}`;
}

function attachmentBlobKey(target: DemosAttachment | string | undefined): string | undefined {
  if (typeof target === "string") return target;
  return target?.localId ?? target?.cid;
}

function activeUrlPool(): ObjectUrlPool {
  return boundUrlPool ?? fallbackUrlPool;
}

export function bindAttachmentUrlPool(pool: ObjectUrlPool): () => void {
  boundUrlPool = pool;
  return () => {
    if (boundUrlPool === pool) boundUrlPool = undefined;
  };
}

function isPreviewableImageMime(mime: string): boolean {
  return PREVIEWABLE_IMAGE_MIME.test(mime.trim());
}

function registerStagedBlob(key: string, blob: Blob, mime: string, size: number): void {
  const existing = stagedBlobs.get(key);
  if (existing) {
    existing.refs += 1;
    if (!existing.preview && isPreviewableImageMime(mime)) {
      existing.preview = activeUrlPool().acquire(key, blob, mime);
    }
    return;
  }
  while (stagedBlobs.size >= MAX_STAGED_BLOB_ITEMS) {
    const oldestKey = stagedBlobs.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = stagedBlobs.get(oldestKey);
    stagedBlobs.delete(oldestKey);
    evicted?.preview?.release();
  }
  const preview = isPreviewableImageMime(mime) ? activeUrlPool().acquire(key, blob, mime) : undefined;
  stagedBlobs.set(key, {
    blob,
    mime,
    size,
    refs: 1,
    ...(preview ? { preview } : {}),
  });
}

export function stageBytesAttachment({
  name,
  mime,
  bytes,
}: {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}): StagedDemosAttachment {
  const cleanMime = mime.slice(0, 120) || "application/octet-stream";
  const localId = createLocalAttachmentId();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  registerStagedBlob(localId, new Blob([copy], { type: cleanMime }), cleanMime, bytes.byteLength);
  return { name, mime: cleanMime, localId, size: bytes.byteLength };
}

export function getStagedAttachmentBlob(
  localId: string | undefined,
): { readonly blob: Blob; readonly mime: string; readonly size: number } | undefined {
  if (!localId) return undefined;
  const entry = stagedBlobs.get(localId);
  if (!entry) return undefined;
  return { blob: entry.blob, mime: entry.mime, size: entry.size };
}

export async function readStagedAttachmentBytes(
  localId: string | undefined,
): Promise<{ readonly bytes: Uint8Array; readonly mime: string } | undefined> {
  if (!localId) return undefined;
  const entry = stagedBlobs.get(localId);
  if (!entry) return undefined;
  const bytes = new Uint8Array(await entry.blob.arrayBuffer());
  return { bytes, mime: entry.mime };
}

export function releaseStagedAttachment(target: DemosAttachment | string | undefined): void {
  const key = attachmentBlobKey(target);
  if (!key) return;
  const entry = stagedBlobs.get(key);
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs > 0) return;
  stagedBlobs.delete(key);
  entry.preview?.release();
}

export function releaseStagedAttachments(items: readonly DemosAttachment[]): void {
  for (const item of items) releaseStagedAttachment(item);
}

export function clearStagedAttachments(): void {
  for (const entry of stagedBlobs.values()) {
    entry.preview?.release();
  }
  stagedBlobs.clear();
  fallbackUrlPool.dispose();
}

export function stagedPreviewUrl(key: string | undefined): string | undefined {
  if (!key) return undefined;
  return stagedBlobs.get(key)?.preview?.url ?? activeUrlPool().get(key);
}

export function hasStagedAttachmentBlob(target: DemosAttachment | string | undefined): boolean {
  const key = attachmentBlobKey(target);
  return Boolean(key && stagedBlobs.has(key));
}

function inferAttachmentMime(fileName: string, rawType: string): string {
  const trimmed = rawType.trim();
  if (trimmed) return trimmed;
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith(".m4a")) return "audio/mp4";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".aac")) return "audio/aac";
  if (lower.endsWith(".flac")) return "audio/flac";
  if (lower.endsWith(".webm")) return "audio/webm";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (TEXT_EXT.test(lower)) return "text/plain";
  return "application/octet-stream";
}

function isTextFile(file: File): boolean {
  if (file.type.startsWith("text/")) return true;
  if (file.type === "application/json" || file.type === "application/xml") return true;
  return TEXT_EXT.test(file.name);
}

function bytesToBase64(bytes: Uint8Array): string {
  const nativeToBase64 = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (typeof nativeToBase64 === "function") return nativeToBase64.call(bytes);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) | ((bytes[offset + 1] ?? 0) << 16) | ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0)) >>> 0
  );
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)) >>> 0;
}

function inspectStaticPng(bytes: Uint8Array): { readonly staticPng: boolean; readonly width?: number; readonly height?: number } {
  if (
    bytes.byteLength < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return { staticPng: false };
  }
  let width: number | undefined;
  let height: number | undefined;
  let offset = 8;
  while (offset + 12 <= bytes.byteLength) {
    const length = readUint32BE(bytes, offset);
    const type = String.fromCharCode(bytes[offset + 4] ?? 0, bytes[offset + 5] ?? 0, bytes[offset + 6] ?? 0, bytes[offset + 7] ?? 0);
    if (type === "IHDR" && length >= 8 && offset + 16 <= bytes.byteLength) {
      const w = readUint32BE(bytes, offset + 8);
      const h = readUint32BE(bytes, offset + 12);
      if (w > 0 && h > 0) {
        width = w;
        height = h;
      }
    }
    if (type === "acTL") {
      return { staticPng: false };
    }
    if (type === "IDAT" || type === "IEND") {
      return {
        staticPng: true,
        ...(width !== undefined && height !== undefined ? { width, height } : {}),
      };
    }
    const next = offset + 12 + length;
    if (next <= offset || next > bytes.byteLength) break;
    offset = next;
  }
  return {
    staticPng: true,
    ...(width !== undefined && height !== undefined ? { width, height } : {}),
  };
}

function inspectJpeg(bytes: Uint8Array): { readonly isJpeg: boolean; readonly width?: number; readonly height?: number } {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return { isJpeg: false };
  }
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
    const segLen = readUint16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.byteLength) break;
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc &&
      segLen >= 7 &&
      offset + 7 <= bytes.byteLength
    ) {
      const h = readUint16BE(bytes, offset + 3);
      const w = readUint16BE(bytes, offset + 5);
      if (w > 0 && h > 0) {
        return { isJpeg: true, width: w, height: h };
      }
    }
    offset += segLen;
  }
  return { isJpeg: true };
}

function dataUrlToBlob(src: string): Blob | null {
  const match = /^data:([^;,]+)(;base64)?,(.*)$/.exec(src);
  if (!match) return null;
  const raw = match[2] ? atob(match[3] ?? "") : decodeURIComponent(match[3] ?? "");
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out.byteLength > 0 ? new Blob([out], { type: match[1] || "image/jpeg" }) : null;
}

async function exportCanvasJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  if (typeof canvas.toBlob === "function") {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), "image/jpeg", quality));
    if (blob && blob.size > 0) return blob;
  }
  if (typeof canvas.toDataURL === "function") {
    const url = canvas.toDataURL("image/jpeg", quality);
    if (url.startsWith("data:image/jpeg")) return dataUrlToBlob(url);
  }
  return null;
}

async function decodeDrawableImage(
  blob: Blob,
): Promise<{ readonly source: CanvasImageSource; readonly width: number; readonly height: number; readonly close: () => void } | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(blob);
      if (bmp.width > 0 && bmp.height > 0) {
        return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
      }
      bmp.close();
    } catch {}
  }
  if (typeof Image === "function" && typeof URL?.createObjectURL === "function") {
    const tempUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement | null>((resolve) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => resolve(null);
        el.src = tempUrl;
      });
      const w = img?.naturalWidth || img?.width || 0;
      const h = img?.naturalHeight || img?.height || 0;
      if (img && w > 0 && h > 0) {
        return {
          source: img,
          width: w,
          height: h,
          close: () => URL.revokeObjectURL(tempUrl),
        };
      }
    } catch {}
    URL.revokeObjectURL(tempUrl);
  }
  return null;
}

export async function prepareImageFile(
  file: Blob,
  rawBytes: Uint8Array,
  mime: string,
  maxBytes: number,
): Promise<{ readonly blob: Blob; readonly bytes: Uint8Array; readonly mime: string }> {
  const lowerMime = mime.trim().toLowerCase();
  const pngInfo = inspectStaticPng(rawBytes);
  const jpegInfo = pngInfo.staticPng ? { isJpeg: false } : inspectJpeg(rawBytes);
  const isEligiblePng = pngInfo.staticPng && (lowerMime === "image/png" || lowerMime === "application/octet-stream");
  const isEligibleJpeg =
    jpegInfo.isJpeg && (lowerMime === "image/jpeg" || lowerMime === "image/jpg" || lowerMime === "application/octet-stream");
  if (!isEligiblePng && !isEligibleJpeg) {
    return { blob: file, bytes: rawBytes, mime };
  }

  const knownW = pngInfo.width ?? jpegInfo.width;
  const knownH = pngInfo.height ?? jpegInfo.height;
  const oversizeBytes = rawBytes.byteLength >= AGENT_ATTACHMENT_RECOMPRESS_BYTES || rawBytes.byteLength > maxBytes;
  const oversizeDims =
    knownW !== undefined && knownH !== undefined
      ? knownW > AGENT_ATTACHMENT_IMAGE_MAX_EDGE || knownH > AGENT_ATTACHMENT_IMAGE_MAX_EDGE
      : true;
  if (!oversizeBytes && !oversizeDims) {
    return { blob: file, bytes: rawBytes, mime: isEligiblePng ? "image/png" : "image/jpeg" };
  }
  if (typeof document === "undefined") {
    return { blob: file, bytes: rawBytes, mime: isEligiblePng ? "image/png" : "image/jpeg" };
  }

  const decoded = await decodeDrawableImage(file);
  if (!decoded) {
    return { blob: file, bytes: rawBytes, mime: isEligiblePng ? "image/png" : "image/jpeg" };
  }
  try {
    const maxDim = Math.max(decoded.width, decoded.height);
    const scale = maxDim > AGENT_ATTACHMENT_IMAGE_MAX_EDGE ? AGENT_ATTACHMENT_IMAGE_MAX_EDGE / maxDim : 1;
    if (scale >= 1 && !oversizeBytes) {
      return { blob: file, bytes: rawBytes, mime: isEligiblePng ? "image/png" : "image/jpeg" };
    }
    const targetW = Math.max(1, Math.round(decoded.width * scale));
    const targetH = Math.max(1, Math.round(decoded.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof ctx.drawImage !== "function") {
      return { blob: file, bytes: rawBytes, mime: isEligiblePng ? "image/png" : "image/jpeg" };
    }
    if (isEligiblePng && typeof ctx.fillRect === "function") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.drawImage(decoded.source, 0, 0, targetW, targetH);
    const compressed = await exportCanvasJpeg(canvas, AGENT_ATTACHMENT_IMAGE_QUALITY);
    if (!compressed || compressed.size <= 0) {
      return { blob: file, bytes: rawBytes, mime: isEligiblePng ? "image/png" : "image/jpeg" };
    }
    if (compressed.size >= rawBytes.byteLength && scale >= 1) {
      return { blob: file, bytes: rawBytes, mime: isEligiblePng ? "image/png" : "image/jpeg" };
    }
    const outBytes = new Uint8Array(await compressed.arrayBuffer());
    return { blob: compressed, bytes: outBytes, mime: "image/jpeg" };
  } catch {
    return { blob: file, bytes: rawBytes, mime: isEligiblePng ? "image/png" : "image/jpeg" };
  } finally {
    decoded.close();
  }
}

const MAX_IMAGE_RECOMPRESS_SOURCE_BYTES = 50 * 1024 * 1024;
const MAX_KEYNOTE_DEEP_INSPECT_BYTES = 32 * 1024 * 1024;
const LEGACY_TOTAL_BYTES = 32 * 1024 * 1024;

function attachmentTotalLimit(maxBytes: number): number {
  return maxBytes <= 16 * 1024 * 1024 ? LEGACY_TOTAL_BYTES : Math.max(AGENT_ATTACHMENT_MAX_TOTAL_BYTES, maxBytes);
}

export async function stageBrowserFileAttachment(
  file: File,
  options?: { readonly maxBytes?: number },
): Promise<
  | { readonly ok: true; readonly attachment: StagedDemosAttachment }
  | { readonly ok: false; readonly fileName: string; readonly invalidPresentation?: true }
> {
  const maxBytes = agentAttachmentMaxBytes(options?.maxBytes !== undefined ? { maxAttachmentBytes: options.maxBytes } : undefined);
  const maxTotalBytes = attachmentTotalLimit(maxBytes);
  const name = file.name.trim().slice(0, 200) || "attachment";
  const format = presentationFile(file);
  const mime = (format ? presentationMime(format) : inferAttachmentMime(file.name, file.type)).slice(0, 120);
  if (format === "gslides") {
    const url = file.size <= 64 * 1024 ? googleSlidesShortcut(new Uint8Array(await file.arrayBuffer())) : undefined;
    if (!url) return { ok: false, fileName: file.name, invalidPresentation: true };
    return { ok: true, attachment: { name, mime, text: JSON.stringify({ url }) } };
  }
  if (!format && isTextFile(file)) {
    if (file.size > MAX_TEXT_FILE_BYTES) return { ok: false, fileName: file.name };
    const text = await file.text();
    return {
      ok: true,
      attachment: { name, mime, text: text.slice(0, MAX_TEXT_FILE_BYTES) },
    };
  }
  if (!file.size || file.size > maxTotalBytes) {
    return { ok: false, fileName: file.name };
  }
  const lowerMime = mime.toLowerCase();
  const maybeCompressibleImage =
    !format &&
    file.size <= MAX_IMAGE_RECOMPRESS_SOURCE_BYTES &&
    (lowerMime === "image/png" || lowerMime === "image/jpeg" || lowerMime === "image/jpg");
  if (!maybeCompressibleImage && file.size > maxBytes) {
    return { ok: false, fileName: file.name };
  }
  if (format === "ppt") {
    const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    if (presentationBinary(head) !== "ppt") {
      return { ok: false, fileName: file.name, invalidPresentation: true };
    }
  } else if (format === "key") {
    if (file.size <= MAX_KEYNOTE_DEEP_INSPECT_BYTES) {
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      if (presentationBinary(rawBytes) !== "key") {
        return { ok: false, fileName: file.name, invalidPresentation: true };
      }
    } else {
      const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
      if (head[0] !== 0x50 || head[1] !== 0x4b) {
        return { ok: false, fileName: file.name, invalidPresentation: true };
      }
    }
  }
  if (maybeCompressibleImage) {
    const rawBytes = new Uint8Array(await file.arrayBuffer());
    const prepared = await prepareImageFile(file, rawBytes, mime, maxBytes);
    if (!prepared.bytes.byteLength || prepared.bytes.byteLength > maxBytes) {
      return { ok: false, fileName: file.name };
    }
    const localId = createLocalAttachmentId();
    registerStagedBlob(localId, prepared.blob, prepared.mime, prepared.bytes.byteLength);
    return {
      ok: true,
      attachment: { name, mime: prepared.mime, localId, size: prepared.bytes.byteLength },
    };
  }
  const localId = createLocalAttachmentId();
  registerStagedBlob(localId, file, mime, file.size);
  return {
    ok: true,
    attachment: { name, mime, localId, size: file.size },
  };
}

export async function readBrowserFileAttachment(
  file: File,
  options?: { readonly maxBytes?: number },
): Promise<
  | { readonly ok: true; readonly attachment: StagedDemosAttachment }
  | { readonly ok: false; readonly fileName: string; readonly invalidPresentation?: true }
> {
  return stageBrowserFileAttachment(file, options);
}

export async function prepareWireAttachments(items: readonly DemosAttachment[]): Promise<DemosAttachment[]> {
  const out: DemosAttachment[] = [];
  for (const item of items) {
    if (item.uploadId !== undefined) {
      out.push({ name: item.name, mime: item.mime, uploadId: item.uploadId });
      continue;
    }
    if (item.text !== undefined) {
      out.push({ name: item.name, mime: item.mime, text: item.text });
      continue;
    }
    if (item.base64 !== undefined) {
      out.push({
        name: item.name,
        mime: item.mime,
        base64: item.base64,
        ...(item.cid !== undefined ? { cid: item.cid } : {}),
      });
      continue;
    }
    if (item.localId !== undefined) {
      const staged = stagedBlobs.get(item.localId);
      if (staged) {
        const bytes = new Uint8Array(await staged.blob.arrayBuffer());
        out.push({
          name: item.name,
          mime: staged.mime,
          base64: bytesToBase64(bytes),
        });
      } else {
        out.push({ name: item.name, mime: item.mime });
      }
      continue;
    }
    if (item.cid !== undefined) {
      const staged = stagedBlobs.get(item.cid);
      if (staged) {
        const bytes = new Uint8Array(await staged.blob.arrayBuffer());
        out.push({
          name: item.name,
          mime: item.mime,
          cid: item.cid,
          base64: bytesToBase64(bytes),
        });
      } else {
        out.push({ name: item.name, mime: item.mime, cid: item.cid });
      }
      continue;
    }
    out.push({ name: item.name, mime: item.mime });
  }
  return out;
}

function transferredFiles(data: DataTransfer): File[] {
  if (data.files?.length) return Array.from(data.files);
  return Array.from(data.items ?? []).flatMap((item) => {
    const file = item.kind === "file" && item.getAsFile();
    return file ? [file] : [];
  });
}

export function useAttachmentInput(take: (files: File[]) => void, disabled: boolean) {
  const [over, setOver] = useState(false);
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (event.defaultPrevented || !event.clipboardData) return;
    const files = transferredFiles(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    if (!disabled) take(files);
  };
  const hover = (event: DragEvent<HTMLElement>) => {
    if (event.defaultPrevented || !Array.from(event.dataTransfer.types).includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = disabled ? "none" : "copy";
    setOver(!disabled);
  };
  const drop = {
    "data-file-drop": (over && !disabled) || undefined,
    onDragEnter: hover,
    onDragOver: hover,
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOver(false);
    },
    onDrop(event: DragEvent<HTMLElement>) {
      setOver(false);
      if (event.defaultPrevented) return;
      const files = transferredFiles(event.dataTransfer);
      if (!files.length) return;
      event.preventDefault();
      if (!disabled) take(files);
    },
  };
  return { drop, onPaste, takeFiles: take };
}

export function AttachmentThumbnail({ attachment }: { attachment: DemosAttachment }) {
  const { mime, base64, cid, localId } = attachment;
  if (!isPreviewableImageMime(mime)) return null;
  const objectUrl = stagedPreviewUrl(localId ?? cid);
  const src = objectUrl ?? (base64 ? `data:${mime};base64,${base64}` : cid ? `/.well-known/rasl/${encodeURIComponent(cid)}` : undefined);
  if (!src) return null;
  return (
    <img
      onError={(e) => {
        e.currentTarget.hidden = true;
      }}
      className="dm-attachment-thumb"
      src={src}
      alt=""
      draggable={false}
    />
  );
}

function attachmentBytes(file: StagedDemosAttachment): number {
  if (typeof file.size === "number" && Number.isFinite(file.size) && file.size >= 0) return file.size;
  const key = attachmentBlobKey(file);
  if (key) {
    const staged = stagedBlobs.get(key);
    if (staged) return staged.size;
  }
  if (!file.base64) return new TextEncoder().encode(file.text ?? "").length;
  const padding = file.base64.endsWith("==") ? 2 : file.base64.endsWith("=") ? 1 : 0;
  return (file.base64.length * 3) / 4 - padding;
}

export function useChatAttachments(snap: DemosSnapshot, ui: ChatUiState, uiActions: DemosUiActions, t: DemosTranslator) {
  const pending = useRef<File[]>([]);
  const owner = draftOwner(snap);
  const maxBytes = agentAttachmentMaxBytes(snap);
  const maxTotalBytes = attachmentTotalLimit(maxBytes);
  const maxCount = agentAttachmentMaxCount(snap);
  const totalLimitError = () =>
    maxTotalBytes === LEGACY_TOTAL_BYTES
      ? t("Keep attachments under 32 MB in total.")
      : t("Keep attachments under {mb} MB in total.", { mb: String(Math.floor(maxTotalBytes / (1024 * 1024))) });
  const take = async (files: File[]) => {
    if (!files.length || snap.cityClosed) return;
    const batch = pending.current;
    if (ui.readingFiles && !batch.length) return;
    if (ui.attachments.length + batch.length + files.length > maxCount) {
      uiActions.setFileError(
        owner,
        maxCount === 20 ? t("Attach up to 20 files.") : t("Attach up to {count} files.", { count: String(maxCount) }),
      );
      return;
    }
    const isCompressible = (file: File): boolean => {
      if (presentationFile(file) || file.size > MAX_IMAGE_RECOMPRESS_SOURCE_BYTES) return false;
      const inferred = inferAttachmentMime(file.name, file.type).toLowerCase();
      return inferred === "image/png" || inferred === "image/jpeg" || inferred === "image/jpg";
    };
    const existingBytes = ui.attachments.reduce((n, file) => n + attachmentBytes(file), 0);
    const fixedIncomingBytes = [...batch, ...files].reduce(
      (n, file) => (file.size > maxBytes || isCompressible(file) ? n : n + file.size),
      0,
    );
    if (existingBytes + fixedIncomingBytes > maxTotalBytes) {
      uiActions.setFileError(owner, totalLimitError());
      return;
    }
    const running = batch.length > 0;
    batch.push(...files);
    if (running) return;
    uiActions.setPlusOpen(false);
    uiActions.setReadingFiles(owner, true);
    const parsed: DemosAttachment[] = [];
    let runningTotal = existingBytes;
    let error = "";
    for (const file of batch) {
      if (containsTelegramToken(file.name)) {
        error = t("Use Connect Apps to enter your Telegram token.");
        continue;
      }
      const res = await stageBrowserFileAttachment(file, { maxBytes }).catch(() => undefined);
      if (!res?.ok) {
        error = !file.size
          ? t("{name} is empty. Choose another file.", { name: file.name })
          : res?.invalidPresentation
            ? t("Couldn’t read {name}. Choose a presentation or paste its sharing link.", { name: file.name })
            : presentationFile(file) && file.size > maxBytes
              ? t("{name} is too large for chat. Add it to the event in Archive, then paste the event link here.", { name: file.name })
              : t("Couldn’t attach {name}. Choose a smaller file.", { name: file.name });
        continue;
      }
      if (containsTelegramToken(res.attachment.text ?? "")) {
        releaseStagedAttachment(res.attachment);
        error = t("Use Connect Apps to enter your Telegram token.");
        continue;
      }
      const itemBytes = attachmentBytes(res.attachment);
      if (runningTotal + itemBytes > maxTotalBytes) {
        releaseStagedAttachment(res.attachment);
        error = totalLimitError();
        continue;
      }
      runningTotal += itemBytes;
      parsed.push(res.attachment);
    }
    pending.current = [];
    uiActions.addAttachments(owner, parsed, { account: ui.account, error });
  };
  return useAttachmentInput(take, snap.cityClosed);
}
