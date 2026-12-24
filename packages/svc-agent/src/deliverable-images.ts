import type { RecapSource } from "@pol/app-kit";
import { asArray, asObject } from "@pol/svc-kit";
import { Cid, RAW } from "@pol/zu";
import { detectImageMimeType } from "rakazo-context/attachments";
import type { DeliverableBlobItem, DeliverableItem } from "./store.ts";

const DELIVERABLE_IMAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const DELIVERABLE_IMAGE_PREFIX = "image:";
export const DELIVERABLE_IMAGES_MAX = 80;

type DeliverableImageSources = Record<string, string>;

export function detectDeliverableImageMime(bytes: Uint8Array): string | undefined {
  const raster = detectImageMimeType(bytes);
  if (raster) return raster;
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.byteLength, 1024))).trimStart();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "image/svg+xml";
  return undefined;
}

function normalizeDeliverablePath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith(DELIVERABLE_IMAGE_PREFIX)) {
    return `${DELIVERABLE_IMAGE_PREFIX}${trimmed.slice(DELIVERABLE_IMAGE_PREFIX.length).trim()}`;
  }
  return trimmed.replace(/^\/workspace\/+/, "").replace(/^(?:\.\/)+/, "");
}

export function parseDeliverableImageSources(value: unknown): DeliverableImageSources {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("images must be an object mapping names to host blob CIDs or workspace paths.");
  }
  const sources: DeliverableImageSources = {};
  for (const [name, source] of Object.entries(value)) {
    if (!DELIVERABLE_IMAGE_NAME.test(name)) {
      throw new Error(`Image name "${name.slice(0, 80)}" must be letters, digits, ".", "_" or "-", up to 64.`);
    }
    if (typeof source !== "string" || !source.trim()) {
      throw new Error(`Image ${name}: provide a host blob CID or a workspace file path.`);
    }
    sources[name] = source.trim();
  }
  if (Object.keys(sources).length > DELIVERABLE_IMAGES_MAX) {
    throw new Error(`A draft supports at most ${DELIVERABLE_IMAGES_MAX} images.`);
  }
  return sources;
}

function parseRawBlobCid(candidate: string): Cid | undefined {
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.includes("/")) return undefined;
  try {
    const parsed = Cid.parse(trimmed);
    return parsed.codec === RAW ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function previousDeliverableImages(deliverables: readonly DeliverableItem[] | undefined): {
  readonly byHandle: ReadonlyMap<string, DeliverableBlobItem>;
  readonly byCid: ReadonlyMap<string, DeliverableBlobItem>;
} {
  const byHandle = new Map<string, DeliverableBlobItem>();
  const byCid = new Map<string, DeliverableBlobItem>();
  for (const item of deliverables ?? []) {
    if (item.kind !== "post_article") continue;
    for (const blob of item.blobs ?? []) {
      if (!blob.cid || !blob.mime.startsWith("image/")) continue;
      byCid.set(blob.cid, blob);
      if (blob.path) {
        byHandle.set(blob.path, blob);
        byHandle.set(normalizeDeliverablePath(blob.path), blob);
      }
    }
  }
  return { byHandle, byCid };
}

interface PrepareArticleImagesOptions {
  readonly blocks: readonly unknown[];
  readonly imageSources: DeliverableImageSources;
  readonly rawFiles: readonly unknown[];
  readonly workKind?: "recap" | "article";
  readonly recapSource?: RecapSource | undefined;
  readonly recapAlt: (value: unknown) => string | undefined;
  readonly previousDeliverables?: readonly DeliverableItem[] | undefined;
  readonly mintedBlobs: ReadonlyMap<string, { readonly mime: string; readonly size: number }>;
  readonly hasStorage: boolean;
  readonly isVerifiedDeckSlide?: ((normPath: string) => boolean) | undefined;
  readonly readHostImageBytes: (cid: string) => Promise<Uint8Array | undefined>;
  readonly readWorkspaceFiles: (paths: readonly string[]) => Promise<ReadonlyMap<string, Uint8Array | string>>;
  readonly storeImageBlob: (bytes: Uint8Array, mime: string, normPath: string) => Promise<{ readonly cid: string; readonly size: number }>;
}

function blockRefOf(block: Record<string, unknown>): string {
  for (const key of ["src", "mediaPath", "path"] as const) {
    const val = block[key];
    if (typeof val === "string" && val.trim() !== "") return val.trim();
  }
  return "";
}

function matchesRecapPicture(
  block: Record<string, unknown>,
  normRef: string,
  explicitCid: string,
  recapSource: RecapSource | undefined,
): boolean {
  if (!recapSource) return false;
  if (typeof block.asset === "number") return recapSource.pictures[block.asset - 1] !== undefined;
  if (normRef) {
    const visualMatch = /(?:^|\/)visual-(\d+)\.[a-z0-9]+$/i.exec(normRef);
    if (visualMatch && recapSource.pictures[Number(visualMatch[1]) - 1]) return true;
  }
  const isDeckPath = Boolean(normRef && /^work\/deck\/[^/]+\.png$/i.test(normRef));
  if (explicitCid && recapSource.pictures.some((p) => p.cid === explicitCid && (!isDeckPath || p.slide === block.slide))) {
    return true;
  }
  if (!normRef && !explicitCid && typeof block.slide === "number") {
    return recapSource.pictures.some((p) => p.slide === block.slide);
  }
  return false;
}

export async function prepareArticleImages(opts: PrepareArticleImagesOptions): Promise<{
  readonly blocks: unknown[];
  readonly blobs: DeliverableBlobItem[];
}> {
  const previous = previousDeliverableImages(opts.previousDeliverables);
  const fileHints = new Map<string, { readonly alt?: string }>();
  for (const rawFile of opts.rawFiles) {
    const fileObj = asObject(rawFile);
    if (!fileObj || typeof fileObj.path !== "string") {
      throw new Error("each deliver_draft file entry requires a string path");
    }
    const norm = normalizeDeliverablePath(fileObj.path);
    const alt = typeof fileObj.alt === "string" && fileObj.alt.trim() !== "" ? fileObj.alt.trim() : undefined;
    fileHints.set(norm, alt ? { alt } : {});
  }

  const workspaceToRead = new Set<string>();
  for (const rawBlock of opts.blocks) {
    const block = asObject(rawBlock);
    if (block?.kind !== "image" && block?.kind !== "figure") continue;
    const explicitCid = typeof block.cid === "string" ? block.cid.trim() : "";
    const rawRef = blockRefOf(block);
    const normRef = rawRef ? normalizeDeliverablePath(rawRef) : "";
    if (matchesRecapPicture(block, normRef, explicitCid, opts.recapSource)) continue;
    if (normRef.startsWith(DELIVERABLE_IMAGE_PREFIX)) {
      const name = normRef.slice(DELIVERABLE_IMAGE_PREFIX.length);
      const mapped = opts.imageSources[name];
      if (mapped && !parseRawBlobCid(mapped)) workspaceToRead.add(normalizeDeliverablePath(mapped));
    } else if (!explicitCid && normRef) {
      workspaceToRead.add(normRef);
    }
  }

  const workspaceReadResults =
    workspaceToRead.size > 0 ? await opts.readWorkspaceFiles([...workspaceToRead]) : new Map<string, Uint8Array | string>();
  const resolvedByCid = new Map<string, DeliverableBlobItem>();
  const resolvedByWorkspacePath = new Map<string, DeliverableBlobItem | string>();

  const resolveCidBlob = async (
    label: string,
    rawCid: string,
    preferredPath: string,
    alt: string | undefined,
  ): Promise<DeliverableBlobItem | string> => {
    const parsed = parseRawBlobCid(rawCid);
    if (!parsed) return `Image ${label}: invalid raw blob CID "${rawCid.slice(0, 80)}".`;
    const cidStr = parsed.toString();
    const existing = resolvedByCid.get(cidStr);
    if (existing) return alt && !existing.alt ? { ...existing, alt } : existing;

    let bytes: Uint8Array | undefined;
    try {
      bytes = await opts.readHostImageBytes(cidStr);
    } catch (err) {
      return `Image ${label}: ${err instanceof Error ? err.message : "could not read host blob"}.`;
    }
    if (bytes) {
      const mime = detectDeliverableImageMime(bytes);
      if (!mime) return `Image ${label}: only PNG, JPEG, GIF, WebP or SVG pictures can be shown.`;
      const item: DeliverableBlobItem = {
        path: preferredPath,
        cid: cidStr,
        mime,
        size: bytes.byteLength,
        ...(alt ? { alt } : {}),
      };
      resolvedByCid.set(cidStr, item);
      return item;
    }

    const fallback = !opts.hasStorage ? (opts.mintedBlobs.get(cidStr) ?? previous.byCid.get(cidStr)) : undefined;
    if (fallback && fallback.mime.startsWith("image/")) {
      const item: DeliverableBlobItem = {
        path: preferredPath,
        cid: cidStr,
        mime: fallback.mime,
        size: fallback.size,
        ...(alt ? { alt } : {}),
      };
      resolvedByCid.set(cidStr, item);
      return item;
    }
    return `Image ${label}: could not read host blob ${cidStr}.`;
  };

  const resolveWorkspaceBlob = async (
    label: string,
    normPath: string,
    preferredPath: string,
    alt: string | undefined,
  ): Promise<DeliverableBlobItem | string> => {
    const cached = resolvedByWorkspacePath.get(normPath);
    if (cached) {
      if (typeof cached === "string") return cached;
      return { ...cached, path: preferredPath, ...(alt ? { alt } : cached.alt ? { alt: cached.alt } : {}) };
    }
    const readRes = workspaceReadResults.get(normPath);
    if (readRes instanceof Uint8Array) {
      const mime = detectDeliverableImageMime(readRes) ?? (opts.isVerifiedDeckSlide?.(normPath) ? "image/png" : undefined);
      if (!mime) {
        const msg = `Image ${label}: only PNG, JPEG, GIF, WebP or SVG pictures can be shown.`;
        resolvedByWorkspacePath.set(normPath, msg);
        return msg;
      }
      const kept = await opts.storeImageBlob(readRes, mime, normPath);
      const item: DeliverableBlobItem = {
        path: preferredPath,
        cid: kept.cid,
        mime,
        size: kept.size,
        ...(alt ? { alt } : {}),
      };
      resolvedByWorkspacePath.set(normPath, item);
      resolvedByCid.set(kept.cid, item);
      return item;
    }
    const retained = previous.byHandle.get(normPath);
    if (retained) {
      const item: DeliverableBlobItem = {
        ...retained,
        path: preferredPath,
        ...(alt ? { alt } : {}),
      };
      resolvedByWorkspacePath.set(normPath, item);
      resolvedByCid.set(item.cid, item);
      return item;
    }
    const reason = typeof readRes === "string" ? readRes : `could not read workspace file "${normPath}"`;
    const msg = `Image ${label}: ${reason}.`;
    resolvedByWorkspacePath.set(normPath, msg);
    return msg;
  };

  const problems: string[] = [];
  const keptBlobs: DeliverableBlobItem[] = [];
  const keptCids = new Set<string>();
  const recordKept = (blob: DeliverableBlobItem) => {
    if (keptCids.has(blob.cid)) return;
    keptCids.add(blob.cid);
    keptBlobs.push(blob);
  };

  const nextBlocks: unknown[] = [];
  for (const [idx, rawBlock] of opts.blocks.entries()) {
    const block = asObject(rawBlock);
    if (block?.kind !== "image" && block?.kind !== "figure") {
      nextBlocks.push(rawBlock);
      continue;
    }

    const blockAlt =
      opts.workKind === "recap"
        ? opts.recapAlt(block.alt)
        : (typeof block.alt === "string" && block.alt.trim()) || (typeof block.caption === "string" && block.caption.trim()) || undefined;

    const explicitCid = typeof block.cid === "string" ? block.cid.trim() : "";
    const rawRef = blockRefOf(block);
    const normRef = rawRef ? normalizeDeliverablePath(rawRef) : "";

    if (matchesRecapPicture(block, normRef, explicitCid, opts.recapSource)) {
      nextBlocks.push(normRef ? { ...block, mediaPath: normRef } : rawBlock);
      continue;
    }

    if (normRef.startsWith(DELIVERABLE_IMAGE_PREFIX)) {
      const name = normRef.slice(DELIVERABLE_IMAGE_PREFIX.length);
      if (!DELIVERABLE_IMAGE_NAME.test(name)) {
        problems.push(`Image "${name.slice(0, 80)}": name must be letters, digits, ".", "_" or "-", up to 64.`);
        nextBlocks.push(rawBlock);
        continue;
      }
      const handlePath = `${DELIVERABLE_IMAGE_PREFIX}${name}`;
      const mapped = opts.imageSources[name];
      if (mapped !== undefined) {
        const isCid = parseRawBlobCid(mapped) !== undefined;
        const normMapped = isCid ? mapped.trim() : normalizeDeliverablePath(mapped);
        const preferredPath = !isCid && /^work\/deck\/slide-\d+\.png$/i.test(normMapped) ? normMapped : handlePath;
        const resolved = isCid
          ? await resolveCidBlob(name, normMapped, preferredPath, blockAlt)
          : await resolveWorkspaceBlob(name, normMapped, preferredPath, blockAlt);
        if (typeof resolved === "string") {
          problems.push(resolved);
          nextBlocks.push(rawBlock);
          continue;
        }
        recordKept(resolved);
        nextBlocks.push({ ...block, cid: resolved.cid, mediaPath: preferredPath });
        continue;
      }
      const retained = previous.byHandle.get(handlePath);
      if (retained) {
        const item = blockAlt && !retained.alt ? { ...retained, alt: blockAlt } : retained;
        recordKept(item);
        nextBlocks.push({ ...block, cid: item.cid, mediaPath: handlePath });
        continue;
      }
      problems.push(`Image ${name}: the draft references ${handlePath}, which was not provided in images.`);
      nextBlocks.push(rawBlock);
      continue;
    }

    if (explicitCid !== "") {
      const preferredPath = normRef || `image:block-${idx + 1}`;
      const resolved = await resolveCidBlob(`block-${idx + 1}`, explicitCid, preferredPath, blockAlt);
      if (typeof resolved === "string") {
        problems.push(resolved);
        nextBlocks.push(rawBlock);
        continue;
      }
      recordKept(resolved);
      nextBlocks.push({ ...block, cid: resolved.cid, ...(normRef ? { mediaPath: normRef } : {}) });
      continue;
    }

    if (normRef !== "") {
      const hintAlt = fileHints.get(normRef)?.alt;
      const resolved = await resolveWorkspaceBlob(normRef, normRef, normRef, blockAlt ?? hintAlt);
      if (typeof resolved === "string") {
        problems.push(resolved);
        nextBlocks.push(rawBlock);
        continue;
      }
      const isStagedRoomPhoto = opts.recapSource?.pictures.some((p) => !p.slide && p.cid === resolved.cid) === true;
      const cleanBlob =
        isStagedRoomPhoto && resolved.alt ? { path: resolved.path, cid: resolved.cid, mime: resolved.mime, size: resolved.size } : resolved;
      recordKept(cleanBlob);
      nextBlocks.push({ ...block, cid: cleanBlob.cid, mediaPath: normRef });
      continue;
    }

    problems.push(`Image block ${idx + 1}: provide an image:<name> entry in images, a workspace mediaPath, or a valid image blob CID.`);
    nextBlocks.push(rawBlock);
  }

  if (problems.length > 0) {
    throw new Error(problems.join(" "));
  }

  return { blocks: nextBlocks, blobs: keptBlobs };
}

export function extractCorrectionBlocks(corrections: unknown): {
  readonly blocks: unknown[];
  readonly applyResolved: (resolvedBlocks: readonly unknown[]) => unknown;
} {
  const list = asArray(corrections);
  if (!list) return { blocks: [], applyResolved: () => corrections };
  const indices: number[] = [];
  const extracted: unknown[] = [];
  list.forEach((item, idx) => {
    const obj = asObject(item);
    if (obj?.kind === "image" || obj?.kind === "figure") {
      indices.push(idx);
      extracted.push(obj);
    }
  });
  return {
    blocks: extracted,
    applyResolved(resolvedBlocks) {
      const copy = [...list];
      indices.forEach((listIdx, i) => {
        const orig = asObject(copy[listIdx]);
        const res = asObject(resolvedBlocks[i]);
        if (orig && res) copy[listIdx] = { ...orig, ...res };
      });
      return copy;
    },
  };
}
