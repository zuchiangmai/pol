import { Buffer } from "node:buffer";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import type { AgentDeliverableKind } from "@pol/contract/svc/demos";
import type { MadeBlobs } from "@pol/host";
import {
  DELIVERABLE_IMAGE_MAX_BYTES,
  type DemosArtifactRecord,
  detectDeliverableImageMime,
  extractJsonImageBlockSource,
  normalizeDeliverableImagePath,
  parseDeliverableCidToken,
  parseMarkdownFrontmatter,
  parseStandaloneMarkdownImage,
  splitMarkdownChunks,
} from "@pol/srv-demos";
import { Cid, sha256, toHex, utf8 } from "@pol/zu";

interface WireDeliverableBlob {
  path: string;
  cid: string;
  mime: string;
  size: number;
  alt?: string;
}

interface WireDeliverable {
  id: string;
  kind: AgentDeliverableKind;
  title: string;
  summary: string;
  body: string;
  createdAt: number;
  blobs?: WireDeliverableBlob[];
}

interface CompiledArticleBlock {
  readonly kind: "heading" | "paragraph" | "quote" | "image" | "divider";
  readonly text?: string;
  readonly level?: 2 | 3;
  readonly cite?: string;
  readonly caption?: string;
  readonly alt?: string;
  readonly cid?: string;
  readonly src?: string;
  readonly slide?: number;
  readonly cover?: boolean;
  readonly timeLabel?: string;
  readonly marks?: readonly (readonly [number, number])[];
}

interface PromotedWorkspaceImage {
  readonly relPath: string;
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
}

function sanitizeWorkSlug(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw
    .trim()
    .replace(/^work:/i, "")
    .toLowerCase();
  const slug = trimmed
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[-_]+$/, "");
  if (slug.length < 2) return undefined;
  return slug.slice(0, 80);
}

function deriveRecapWorkId(threadId: string, eventRef: string): string {
  return `recap-${toHex(sha256(utf8(`${threadId}:${eventRef}`))).slice(0, 24)}`;
}

function derivePackWorkId(workKind: "recap" | "article", threadId: string, artifactName: string): string {
  return `${workKind}-${toHex(sha256(utf8(`${threadId}:${artifactName}`))).slice(0, 24)}`;
}

function extractSpeakersList(raw: unknown): string[] {
  const speakers: string[] = [];
  if (typeof raw === "string") {
    const clean = raw.trim();
    if (clean) speakers.push(clean);
    return speakers;
  }
  if (!Array.isArray(raw)) return speakers;
  for (const item of raw) {
    if (typeof item === "string") {
      const clean = item.trim();
      if (clean && !speakers.includes(clean)) speakers.push(clean);
    } else if (item && typeof item === "object" && "name" in item && typeof (item as { name: unknown }).name === "string") {
      const clean = (item as { name: string }).name.trim();
      if (clean && !speakers.includes(clean)) speakers.push(clean);
    }
  }
  return speakers;
}

function humanizeArtifactTitle(fileName: string): string {
  const stem = basename(fileName).replace(/\.[a-z0-9]+$/i, "");
  const cleaned = stem.replace(/[-_]+/g, " ").trim();
  if (!cleaned) return "Untitled";
  return cleaned.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function guessImageMime(filePath: string, bytes: Uint8Array): string {
  const detected = detectDeliverableImageMime(filePath, bytes);
  if (detected) return detected;
  const ext = extname(filePath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".svg") return "image/svg+xml";
  if (ext === ".gif") return "image/gif";
  return "image/png";
}

function resolveSafeWorkspaceImage(
  workspaceDir: string,
  rawSrc: string,
  botId?: string,
): { relPath: string; bytes: Uint8Array } | undefined {
  const clean = normalizeDeliverableImagePath(rawSrc, botId !== undefined ? { botId } : undefined);
  if (!clean) return undefined;
  if (!existsSync(workspaceDir)) return undefined;
  const rootReal = realpathSync(workspaceDir);
  const candidate = resolve(rootReal, clean);
  if (!existsSync(candidate)) return undefined;
  let realCandidate: string;
  try {
    realCandidate = realpathSync(candidate);
  } catch {
    return undefined;
  }
  if (realCandidate !== rootReal && !realCandidate.startsWith(`${rootReal}/`)) return undefined;
  try {
    const bytes = readFileSync(realCandidate);
    if (bytes.byteLength === 0 || bytes.byteLength > DELIVERABLE_IMAGE_MAX_BYTES) return undefined;
    return { relPath: clean, bytes };
  } catch {
    return undefined;
  }
}

function stripRecapProcessFooter(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const filtered = lines.filter(
    (line) =>
      !/^\s*\*\*(?:Materials|Sources|Provenance|Record(?:s)?|Verification)\s*:\*\*/i.test(line) &&
      !/^\s*-\s*(?:`?(?:tape\/take|arc\/tr|arc\/deck|arc\/item|ev\/event)`?\s+[a-z0-9_-]{6,})/i.test(line),
  );
  let out = filtered.join("\n").trim();
  out = out.replace(/(?:\n---\s*)+$/g, "").trim();
  return out;
}

function normalizeLeadCompare(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .slice(0, 64);
}

function createImageRegistrar(opts: {
  artifact: DemosArtifactRecord;
  workspaceDir: string;
  blobsStore: MadeBlobs;
  hostBlobSize: (cid: Cid) => number | undefined;
  at: number;
  isRecap: boolean;
  promotedCache: Map<string, PromotedWorkspaceImage | null>;
  knownBlobs?: ReadonlyMap<string, WireDeliverableBlob>;
  readBoundImage?: (
    artifact: DemosArtifactRecord,
    relPath: string,
  ) => { readonly relPath: string; readonly mime?: string; readonly bytes: Uint8Array } | undefined;
  resolveArtifactImage?: (rawSrc: string) => { relPath: string; bytes: Uint8Array } | undefined;
}): {
  readonly blobs: WireDeliverableBlob[];
  readonly registerImage: (input: {
    altText: string;
    rawSrc?: string;
    rawCid?: string;
    explicitCaption?: string;
    explicitSlide?: number;
    cover?: boolean;
  }) => CompiledArticleBlock | undefined;
} {
  const blobs: WireDeliverableBlob[] = [];
  const seenBlobCids = new Set<string>();

  const pushBlob = (blob: WireDeliverableBlob): void => {
    if (seenBlobCids.has(blob.cid)) return;
    seenBlobCids.add(blob.cid);
    blobs.push(blob);
  };

  const registerCidImage = (
    rawCidValue: string,
    cleanAlt: string,
    explicitCaption?: string,
    explicitSlide?: number,
    cover?: boolean,
  ): CompiledArticleBlock | undefined => {
    const cidStr = parseDeliverableCidToken(rawCidValue, true);
    if (!cidStr) return undefined;
    try {
      const cid = Cid.parse(cidStr);
      const known = opts.knownBlobs?.get(cidStr);
      const size = opts.hostBlobSize(cid) ?? known?.size ?? 0;
      const mime = known?.mime ?? "image/png";
      const path = known?.path ?? cidStr;
      const slideMatch = /(?:^|\/)slide-0*(\d+)\.(?:png|jpe?g|webp)$/i.exec(path);
      const slide =
        explicitSlide && Number.isSafeInteger(explicitSlide) && explicitSlide > 0
          ? explicitSlide
          : slideMatch?.[1]
            ? Number(slideMatch[1])
            : undefined;
      const caption = slide
        ? explicitCaption?.trim() || cleanAlt || undefined
        : (explicitCaption?.trim() || (!opts.isRecap ? cleanAlt : "")).trim() || undefined;
      pushBlob({
        path,
        cid: cidStr,
        mime,
        size,
        ...(cleanAlt ? { alt: cleanAlt } : {}),
      });
      return {
        kind: "image",
        cid: cidStr,
        src: path,
        ...(slide && Number.isSafeInteger(slide) && slide > 0 ? { slide } : {}),
        ...(cover ? { cover: true } : {}),
        ...(cleanAlt ? { alt: cleanAlt } : {}),
        ...(caption ? { caption } : {}),
      };
    } catch {
      return undefined;
    }
  };

  const registerImage = (input: {
    altText: string;
    rawSrc?: string;
    rawCid?: string;
    explicitCaption?: string;
    explicitSlide?: number;
    cover?: boolean;
  }): CompiledArticleBlock | undefined => {
    const cleanAlt = input.altText.trim();
    const rawSrc = input.rawSrc?.trim() ?? "";
    const rawCid = input.rawCid?.trim() ?? "";

    if (rawCid) {
      const byCid = registerCidImage(rawCid, cleanAlt, input.explicitCaption, input.explicitSlide, input.cover);
      if (byCid) return byCid;
    }

    if (parseDeliverableCidToken(rawSrc, false)) {
      return registerCidImage(rawSrc, cleanAlt, input.explicitCaption, input.explicitSlide, input.cover);
    }

    if (!rawSrc) return undefined;

    const normalizedRelPath = normalizeDeliverableImagePath(rawSrc, { botId: opts.artifact.botId });
    if (!normalizedRelPath) return undefined;

    const cacheKey = `${opts.artifact.artifactId}\0${normalizedRelPath}`;
    let promoted = opts.promotedCache.get(cacheKey);
    if (promoted === undefined) {
      const bound = opts.readBoundImage?.(opts.artifact, normalizedRelPath);
      const resolved =
        bound && bound.bytes.byteLength > 0 && bound.bytes.byteLength <= DELIVERABLE_IMAGE_MAX_BYTES
          ? { relPath: bound.relPath, bytes: bound.bytes, mime: bound.mime }
          : opts.artifact.imagesBound === true
            ? undefined
            : (resolveSafeWorkspaceImage(opts.workspaceDir, normalizedRelPath, opts.artifact.botId) ??
              opts.resolveArtifactImage?.(normalizedRelPath));
      if (!resolved) {
        opts.promotedCache.set(cacheKey, null);
        return undefined;
      }
      const mime = ("mime" in resolved && resolved.mime ? resolved.mime : undefined) ?? guessImageMime(resolved.relPath, resolved.bytes);
      const cid = opts.blobsStore.put(resolved.bytes, opts.at);
      promoted = {
        relPath: resolved.relPath,
        cid: cid.toString(),
        mime,
        size: resolved.bytes.byteLength,
      };
      opts.promotedCache.set(cacheKey, promoted);
    }
    if (!promoted) return undefined;

    const slideMatch = /(?:^|\/)slide-0*(\d+)\.(?:png|jpe?g|webp)$/i.exec(promoted.relPath);
    const slide =
      input.explicitSlide && Number.isSafeInteger(input.explicitSlide) && input.explicitSlide > 0
        ? input.explicitSlide
        : slideMatch?.[1]
          ? Number(slideMatch[1])
          : undefined;
    const caption = slide
      ? input.explicitCaption?.trim() || cleanAlt || undefined
      : (input.explicitCaption?.trim() || (!opts.isRecap ? cleanAlt : "")).trim() || undefined;
    pushBlob({
      path: promoted.relPath,
      cid: promoted.cid,
      mime: promoted.mime,
      size: promoted.size,
      ...(cleanAlt ? { alt: cleanAlt } : {}),
    });
    return {
      kind: "image",
      cid: promoted.cid,
      src: promoted.relPath,
      ...(slide && Number.isSafeInteger(slide) && slide > 0 ? { slide } : {}),
      ...(input.cover ? { cover: true } : {}),
      ...(cleanAlt ? { alt: cleanAlt } : {}),
      ...(caption ? { caption } : {}),
    };
  };

  return { blobs, registerImage };
}

function compileMarkdownToBlocks(
  markdown: string,
  opts: {
    artifact: DemosArtifactRecord;
    workspaceDir: string;
    blobsStore: MadeBlobs;
    hostBlobSize: (cid: Cid) => number | undefined;
    at: number;
    isRecap: boolean;
    promotedCache: Map<string, PromotedWorkspaceImage | null>;
    knownBlobs?: ReadonlyMap<string, WireDeliverableBlob>;
    readBoundImage?: (
      artifact: DemosArtifactRecord,
      relPath: string,
    ) => { readonly relPath: string; readonly mime?: string; readonly bytes: Uint8Array } | undefined;
    resolveArtifactImage?: (rawSrc: string) => { relPath: string; bytes: Uint8Array } | undefined;
  },
): { blocks: CompiledArticleBlock[]; blobs: WireDeliverableBlob[] } {
  const blocks: CompiledArticleBlock[] = [];
  const { blobs, registerImage } = createImageRegistrar(opts);

  const chunks = splitMarkdownChunks(markdown);

  for (const rawChunk of chunks) {
    const chunk = rawChunk.trim();
    if (!chunk) continue;
    if (/^(?:---|\*\*\*|___)\s*$/.test(chunk)) {
      blocks.push({ kind: "divider" });
      continue;
    }
    const h3 = /^###\s+(.+)$/.exec(chunk);
    if (h3?.[1] && !chunk.includes("\n")) {
      blocks.push({ kind: "heading", level: 3, text: h3[1].trim() });
      continue;
    }
    const h2 = /^#{1,2}\s+(.+)$/.exec(chunk);
    if (h2?.[1] && !chunk.includes("\n")) {
      blocks.push({ kind: "heading", level: 2, text: h2[1].trim() });
      continue;
    }
    const parsedImage = parseStandaloneMarkdownImage(chunk);
    if (parsedImage) {
      const imgBlk = registerImage({
        altText: parsedImage.alt,
        rawSrc: parsedImage.rawSrc,
        ...(parsedImage.title !== undefined ? { explicitCaption: parsedImage.title } : {}),
      });
      if (imgBlk) {
        blocks.push(imgBlk);
        continue;
      }
    }
    if (chunk.split("\n").every((l) => /^\s*>\s?/.test(l))) {
      const quoteLines = chunk
        .split("\n")
        .map((l) => l.replace(/^\s*>\s?/, "").trim())
        .filter(Boolean);
      let cite: string | undefined;
      const lastLine = quoteLines[quoteLines.length - 1] ?? "";
      const citeMatch = /^(?:—|--|-)\s+(.+)$/.exec(lastLine);
      if (citeMatch?.[1] && quoteLines.length > 1) {
        cite = citeMatch[1].trim();
        quoteLines.pop();
      }
      const quoteText = quoteLines.join("\n").trim();
      if (quoteText) {
        blocks.push({
          kind: "quote",
          text: quoteText,
          ...(cite ? { cite } : {}),
        });
      }
      continue;
    }
    blocks.push({ kind: "paragraph", text: chunk });
  }

  return { blocks, blobs };
}

function compileJsonBlocks(
  rawBlocks: readonly unknown[],
  opts: {
    artifact: DemosArtifactRecord;
    workspaceDir: string;
    blobsStore: MadeBlobs;
    hostBlobSize: (cid: Cid) => number | undefined;
    at: number;
    isRecap: boolean;
    promotedCache: Map<string, PromotedWorkspaceImage | null>;
    knownBlobs?: ReadonlyMap<string, WireDeliverableBlob>;
    readBoundImage?: (
      artifact: DemosArtifactRecord,
      relPath: string,
    ) => { readonly relPath: string; readonly mime?: string; readonly bytes: Uint8Array } | undefined;
    resolveArtifactImage?: (rawSrc: string) => { relPath: string; bytes: Uint8Array } | undefined;
  },
): { blocks: CompiledArticleBlock[]; blobs: WireDeliverableBlob[] } {
  const blocks: CompiledArticleBlock[] = [];
  const { blobs, registerImage } = createImageRegistrar(opts);

  for (const item of rawBlocks) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const b = item as Record<string, unknown>;
    const kind = typeof b.kind === "string" ? b.kind.trim() : "";
    if (kind === "divider") {
      blocks.push({ kind: "divider" });
      continue;
    }
    if (kind === "heading") {
      const text = typeof b.text === "string" ? b.text.trim() : "";
      if (!text) continue;
      blocks.push({ kind: "heading", level: b.level === 3 ? 3 : 2, text });
      continue;
    }
    if (kind === "quote") {
      const text = typeof b.text === "string" ? b.text.trim() : "";
      if (!text) continue;
      const cite = typeof b.cite === "string" && b.cite.trim() ? b.cite.trim() : undefined;
      const timeLabel = typeof b.timeLabel === "string" && b.timeLabel.trim() ? b.timeLabel.trim() : undefined;
      blocks.push({
        kind: "quote",
        text,
        ...(cite ? { cite } : {}),
        ...(timeLabel ? { timeLabel } : {}),
      });
      continue;
    }
    if (kind === "paragraph") {
      const text = typeof b.text === "string" ? b.text.trim() : "";
      if (!text) continue;
      const timeLabel = typeof b.timeLabel === "string" && b.timeLabel.trim() ? b.timeLabel.trim() : undefined;
      const marks = Array.isArray(b.marks)
        ? b.marks.filter(
            (m): m is readonly [number, number] =>
              Array.isArray(m) && m.length === 2 && typeof m[0] === "number" && typeof m[1] === "number",
          )
        : undefined;
      blocks.push({
        kind: "paragraph",
        text,
        ...(timeLabel ? { timeLabel } : {}),
        ...(marks && marks.length > 0 ? { marks } : {}),
      });
      continue;
    }
    if (kind === "image") {
      const { rawSrc, rawCid } = extractJsonImageBlockSource(b);
      const altText = typeof b.alt === "string" ? b.alt : "";
      const explicitCaption = typeof b.caption === "string" ? b.caption : undefined;
      const explicitSlide = typeof b.slide === "number" && Number.isSafeInteger(b.slide) && b.slide > 0 ? b.slide : undefined;
      const imgBlk = registerImage({
        altText,
        ...(rawSrc ? { rawSrc } : {}),
        ...(rawCid ? { rawCid } : {}),
        ...(explicitCaption !== undefined ? { explicitCaption } : {}),
        ...(explicitSlide !== undefined ? { explicitSlide } : {}),
        ...(b.cover === true ? { cover: true } : {}),
      });
      if (imgBlk) {
        blocks.push(imgBlk);
      }
    }
  }

  return { blocks, blobs };
}

function indexKnownBlobs(raw: unknown): Map<string, WireDeliverableBlob> {
  const map = new Map<string, WireDeliverableBlob>();
  if (!Array.isArray(raw)) return map;
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const cid = typeof rec.cid === "string" ? rec.cid.trim() : "";
    const path = typeof rec.path === "string" ? rec.path.trim() : cid;
    const mime = typeof rec.mime === "string" && rec.mime.trim() ? rec.mime.trim() : "image/png";
    const size = typeof rec.size === "number" && Number.isFinite(rec.size) && rec.size >= 0 ? rec.size : 0;
    const alt = typeof rec.alt === "string" && rec.alt.trim() ? rec.alt.trim() : undefined;
    if (!cid) continue;
    map.set(cid, { path, cid, mime, size, ...(alt ? { alt } : {}) });
  }
  return map;
}

function cleanSummaryText(description: string, title: string, fallbackText: string): string {
  const cleanedDesc = description.replace(/^Recap\s+v\d+\s*[—-]\s*/i, "").trim();
  if (cleanedDesc && cleanedDesc.toLowerCase() !== title.toLowerCase() && !cleanedDesc.endsWith(".md")) {
    return cleanedDesc.slice(0, 280);
  }
  const plainFallback = fallbackText
    .replace(/^[#>*\s-]+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return (plainFallback || title).slice(0, 280);
}

function selectLatestArtifactsByName(artifacts: readonly DemosArtifactRecord[]): DemosArtifactRecord[] {
  const bestByName = new Map<string, DemosArtifactRecord>();
  for (const a of artifacts) {
    if (a.artifactKind === "input") continue;
    const prev = bestByName.get(a.name);
    if (!prev || a.version > prev.version || (a.version === prev.version && a.createdAt > prev.createdAt)) {
      bestByName.set(a.name, a);
    }
  }
  return [...bestByName.values()].sort((a, b) => a.createdAt - b.createdAt);
}

export function compileThreadDeliverables(opts: {
  artifacts: readonly DemosArtifactRecord[];
  readBytes: (artifactId: string) => Uint8Array | undefined;
  readBoundImage?: (
    artifact: DemosArtifactRecord,
    relPath: string,
  ) => { readonly relPath: string; readonly mime?: string; readonly bytes: Uint8Array } | undefined;
  workspaceDir: string;
  blobsStore: MadeBlobs;
  hostBlobSize: (cid: Cid) => number | undefined;
}): {
  deliverables: WireDeliverable[];
  latestByArtifactId: Map<string, WireDeliverable>;
} {
  const active = selectLatestArtifactsByName(opts.artifacts);
  const nameToLatest = new Map<string, WireDeliverable>();
  const deliverables: WireDeliverable[] = [];
  const latestByArtifactId = new Map<string, WireDeliverable>();
  const imageArtifactsByName = new Map<string, DemosArtifactRecord>();
  const imageArtifactsByBase = new Map<string, DemosArtifactRecord>();
  for (const art of opts.artifacts) {
    const isImg = art.mime.toLowerCase().startsWith("image/") || /\.(?:png|jpe?g|webp|gif|svg)$/i.test(art.name);
    if (!isImg) continue;
    const norm = art.name.trim().replace(/^\/+/, "");
    const base = basename(norm);
    const prevName = imageArtifactsByName.get(norm);
    if (!prevName || art.version > prevName.version || (art.version === prevName.version && art.createdAt >= prevName.createdAt)) {
      imageArtifactsByName.set(norm, art);
    }
    const prevBase = imageArtifactsByBase.get(base);
    if (!prevBase || art.version > prevBase.version || (art.version === prevBase.version && art.createdAt >= prevBase.createdAt)) {
      imageArtifactsByBase.set(base, art);
    }
  }
  const resolveArtifactImage = (rawSrc: string): { relPath: string; bytes: Uint8Array } | undefined => {
    const clean = normalizeDeliverableImagePath(rawSrc);
    if (!clean) return undefined;
    const matched = imageArtifactsByName.get(clean) ?? imageArtifactsByBase.get(basename(clean));
    if (!matched) return undefined;
    const bytes = opts.readBytes(matched.artifactId);
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > DELIVERABLE_IMAGE_MAX_BYTES) return undefined;
    return { relPath: clean, bytes };
  };

  for (const a of active) {
    const artifactPromotedCache = new Map<string, PromotedWorkspaceImage | null>();
    const rawBytes = opts.readBytes(a.artifactId);
    const mimeLower = a.mime.toLowerCase();
    const ext = extname(a.name).toLowerCase();

    if (
      a.artifactKind === "image" ||
      a.artifactKind === "attachment" ||
      mimeLower.startsWith("image/") ||
      mimeLower.startsWith("audio/") ||
      mimeLower.startsWith("video/") ||
      mimeLower === "application/octet-stream" ||
      mimeLower === "application/pdf"
    ) {
      continue;
    }

    if (a.artifactKind === "site" || mimeLower === "text/html" || ext === ".html" || ext === ".htm") {
      const htmlText = rawBytes ? Buffer.from(rawBytes).toString("utf8") : "";
      const titleMatch = /<title[^>]*>([^<]+)<\/title>/i.exec(htmlText);
      const baseTitle = titleMatch?.[1]?.trim() || humanizeArtifactTitle(a.name);
      const blobs: WireDeliverableBlob[] = [];
      if (rawBytes && rawBytes.byteLength > 0) {
        const cid = opts.blobsStore.put(rawBytes, a.createdAt);
        blobs.push({
          path: a.name,
          cid: cid.toString(),
          mime: "text/html",
          size: rawBytes.byteLength,
        });
      }
      const summary = cleanSummaryText(a.description, baseTitle, "");
      const deliv: WireDeliverable = {
        id: a.artifactId,
        kind: "report",
        title: baseTitle,
        summary,
        body: JSON.stringify({
          garden: true,
          title: baseTitle,
          text: summary,
        }),
        createdAt: a.createdAt,
        ...(blobs.length > 0 ? { blobs } : {}),
      };
      deliverables.push(deliv);
      nameToLatest.set(a.name, deliv);
      continue;
    }

    if (mimeLower === "application/json" || ext === ".json") {
      const jsonText = rawBytes ? Buffer.from(rawBytes).toString("utf8") : "{}";
      let parsed: Record<string, unknown> | undefined;
      try {
        const candidate: unknown = JSON.parse(jsonText);
        if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
          parsed = candidate as Record<string, unknown>;
        }
      } catch {}

      if (parsed) {
        if (Array.isArray(parsed.editions) && parsed.editions.length > 0) {
          const topWorkKind: "recap" | "article" =
            parsed.workKind === "recap" || parsed.workKind === "article"
              ? parsed.workKind
              : /(?:^|[-_])recap(?:\.|$|[-_])/i.test(a.name) || a.artifactKind === "recap"
                ? "recap"
                : "article";
          const topIsRecap = topWorkKind === "recap";
          const topEventRef =
            (typeof parsed.eventRef === "string" && parsed.eventRef.trim()) ||
            (typeof parsed.event === "string" && parsed.event.trim()) ||
            undefined;
          const topSpeakers = extractSpeakersList(parsed.speakers);
          const topTitle = (typeof parsed.title === "string" && parsed.title.trim()) || humanizeArtifactTitle(a.name);
          const explicitWork = sanitizeWorkSlug(parsed.work);
          const sharedWork =
            explicitWork ??
            (topIsRecap && topEventRef ? deriveRecapWorkId(a.threadId, topEventRef) : derivePackWorkId(topWorkKind, a.threadId, a.name));
          const topKnownBlobs = indexKnownBlobs(parsed.blobs);

          const packDeliverables: WireDeliverable[] = [];
          const usedLangKeys = new Set<string>();

          for (const [idx, rawEd] of parsed.editions.entries()) {
            if (!rawEd || typeof rawEd !== "object" || Array.isArray(rawEd)) continue;
            const ed = rawEd as Record<string, unknown>;
            const edWorkKind: "recap" | "article" = ed.workKind === "recap" || ed.workKind === "article" ? ed.workKind : topWorkKind;
            const edIsRecap = edWorkKind === "recap";
            const edEventRef =
              (typeof ed.eventRef === "string" && ed.eventRef.trim()) || (typeof ed.event === "string" && ed.event.trim()) || topEventRef;
            const edSpeakersRaw = extractSpeakersList(ed.speakers);
            const edSpeakers = edSpeakersRaw.length > 0 ? edSpeakersRaw : topSpeakers;
            const rawLang = typeof ed.lang === "string" && ed.lang.trim() ? ed.lang.trim() : "";
            const langKeyBase = rawLang || `ed-${idx}`;
            let langKey = langKeyBase;
            let suffix = 2;
            while (usedLangKeys.has(langKey)) {
              langKey = `${langKeyBase}-${suffix++}`;
            }
            usedLangKeys.add(langKey);

            const edKnownBlobs = new Map(topKnownBlobs);
            for (const [cid, blob] of indexKnownBlobs(ed.blobs)) {
              edKnownBlobs.set(cid, blob);
            }

            let leadingH1: string | undefined;
            let blocks: CompiledArticleBlock[] = [];
            let blobs: WireDeliverableBlob[] = [];

            if (typeof ed.markdown === "string" && ed.markdown.trim()) {
              const fm = parseMarkdownFrontmatter(ed.markdown);
              let bodyMd = fm.body.trim();
              const h1Match = /^#\s+([^\r\n]+)\s*(?:\r?\n|$)/.exec(bodyMd);
              if (h1Match?.[1]) {
                leadingH1 = h1Match[1].trim().replace(/\s+#+\s*$/, "");
                bodyMd = bodyMd.slice(h1Match[0].length).trim();
              }
              const cleanedMd = edIsRecap ? stripRecapProcessFooter(bodyMd) : bodyMd;
              ({ blocks, blobs } = compileMarkdownToBlocks(cleanedMd, {
                artifact: a,
                workspaceDir: opts.workspaceDir,
                blobsStore: opts.blobsStore,
                hostBlobSize: opts.hostBlobSize,
                at: a.createdAt,
                isRecap: edIsRecap,
                promotedCache: artifactPromotedCache,
                knownBlobs: edKnownBlobs,
                ...(opts.readBoundImage ? { readBoundImage: opts.readBoundImage } : {}),
                resolveArtifactImage,
              }));
            } else if (Array.isArray(ed.blocks)) {
              ({ blocks, blobs } = compileJsonBlocks(ed.blocks, {
                artifact: a,
                workspaceDir: opts.workspaceDir,
                blobsStore: opts.blobsStore,
                hostBlobSize: opts.hostBlobSize,
                at: a.createdAt,
                isRecap: edIsRecap,
                promotedCache: artifactPromotedCache,
                knownBlobs: edKnownBlobs,
                ...(opts.readBoundImage ? { readBoundImage: opts.readBoundImage } : {}),
                resolveArtifactImage,
              }));
            } else if (typeof ed.text === "string" && ed.text.trim()) {
              let bodyMd = ed.text.trim();
              const h1Match = /^#\s+([^\r\n]+)\s*(?:\r?\n|$)/.exec(bodyMd);
              if (h1Match?.[1]) {
                leadingH1 = h1Match[1].trim().replace(/\s+#+\s*$/, "");
                bodyMd = bodyMd.slice(h1Match[0].length).trim();
              }
              const cleanedMd = edIsRecap ? stripRecapProcessFooter(bodyMd) : bodyMd;
              ({ blocks, blobs } = compileMarkdownToBlocks(cleanedMd, {
                artifact: a,
                workspaceDir: opts.workspaceDir,
                blobsStore: opts.blobsStore,
                hostBlobSize: opts.hostBlobSize,
                at: a.createdAt,
                isRecap: edIsRecap,
                promotedCache: artifactPromotedCache,
                knownBlobs: edKnownBlobs,
                ...(opts.readBoundImage ? { readBoundImage: opts.readBoundImage } : {}),
                resolveArtifactImage,
              }));
            }

            const edTitle = (typeof ed.title === "string" && ed.title.trim()) || leadingH1 || topTitle;
            const edSubtitle = (typeof ed.subtitle === "string" && ed.subtitle.trim()) || "";
            const edLead = (typeof ed.lead === "string" && ed.lead.trim()) || "";
            const firstParagraph = blocks.find((b) => b.kind === "paragraph")?.text ?? "";
            const leadDuplicatesFirstPara =
              edLead.length > 0 && firstParagraph.length > 0 && normalizeLeadCompare(edLead) === normalizeLeadCompare(firstParagraph);
            const effectiveLead = leadDuplicatesFirstPara ? edSubtitle : edLead || edSubtitle;
            const edSummary = cleanSummaryText(
              edSubtitle || effectiveLead || (typeof ed.summary === "string" ? ed.summary : "") || a.description,
              edTitle,
              firstParagraph,
            );

            const deliv: WireDeliverable = {
              id: `${a.artifactId}:${langKey}`,
              kind: "post_article",
              title: edTitle,
              summary: edSummary,
              body: JSON.stringify({
                workKind: edWorkKind,
                work: sharedWork,
                title: edTitle,
                ...(edSubtitle ? { subtitle: edSubtitle } : {}),
                ...(effectiveLead ? { lead: effectiveLead } : {}),
                ...(edEventRef ? { eventRef: edEventRef } : {}),
                ...(rawLang ? { lang: rawLang } : {}),
                ...(edSpeakers.length > 0 ? { speakers: edSpeakers } : {}),
                blocks,
              }),
              createdAt: a.createdAt,
              ...(blobs.length > 0 ? { blobs } : {}),
            };
            packDeliverables.push(deliv);
          }

          const primary = packDeliverables[0];
          if (primary) {
            for (const deliv of packDeliverables) {
              deliverables.push(deliv);
              latestByArtifactId.set(deliv.id, deliv);
            }
            latestByArtifactId.set(a.artifactId, primary);
            nameToLatest.set(a.name, primary);
            continue;
          }
        }

        const baseTitle = (typeof parsed.title === "string" && parsed.title.trim()) || humanizeArtifactTitle(a.name);
        const kind: AgentDeliverableKind = Array.isArray(parsed.actions)
          ? "plugin_actions"
          : parsed.kind === "bulletin_notice" || parsed.type === "notice/post"
            ? "bulletin_notice"
            : parsed.kind === "archive_batch" || Array.isArray(parsed.items)
              ? "archive_batch"
              : parsed.kind === "post_article" ||
                  Array.isArray(parsed.blocks) ||
                  parsed.workKind === "recap" ||
                  parsed.workKind === "article"
                ? "post_article"
                : "report";
        const summary = cleanSummaryText(
          a.description,
          baseTitle,
          typeof parsed.summary === "string" ? parsed.summary : typeof parsed.lead === "string" ? parsed.lead : "",
        );
        if (kind === "post_article") {
          const workKind: "recap" | "article" =
            parsed.workKind === "recap" || parsed.workKind === "article"
              ? parsed.workKind
              : /(?:^|[-_])recap(?:\.|$|[-_])/i.test(a.name) || a.artifactKind === "recap"
                ? "recap"
                : "article";
          const isRecap = workKind === "recap";
          const eventRef =
            (typeof parsed.eventRef === "string" && parsed.eventRef.trim()) ||
            (typeof parsed.event === "string" && parsed.event.trim()) ||
            undefined;
          const explicitWork = sanitizeWorkSlug(parsed.work);
          const work = explicitWork ?? (isRecap && eventRef ? deriveRecapWorkId(a.threadId, eventRef) : undefined);
          let compiledBlobs: WireDeliverableBlob[] = [];
          let nextBodyObj: Record<string, unknown> = {
            title: baseTitle,
            ...parsed,
            workKind,
            ...(work ? { work } : {}),
          };
          if (Array.isArray(parsed.blocks)) {
            const knownBlobs = indexKnownBlobs(parsed.blobs);
            const compiled = compileJsonBlocks(parsed.blocks, {
              artifact: a,
              workspaceDir: opts.workspaceDir,
              blobsStore: opts.blobsStore,
              hostBlobSize: opts.hostBlobSize,
              at: a.createdAt,
              isRecap,
              promotedCache: artifactPromotedCache,
              knownBlobs,
              ...(opts.readBoundImage ? { readBoundImage: opts.readBoundImage } : {}),
              resolveArtifactImage,
            });
            nextBodyObj = { ...nextBodyObj, blocks: compiled.blocks };
            compiledBlobs = compiled.blobs;
          }
          const deliv: WireDeliverable = {
            id: a.artifactId,
            kind,
            title: baseTitle,
            summary,
            body: JSON.stringify(nextBodyObj),
            createdAt: a.createdAt,
            ...(compiledBlobs.length > 0 ? { blobs: compiledBlobs } : {}),
          };
          deliverables.push(deliv);
          latestByArtifactId.set(deliv.id, deliv);
          nameToLatest.set(a.name, deliv);
          continue;
        }
        const deliv: WireDeliverable = {
          id: a.artifactId,
          kind,
          title: baseTitle,
          summary,
          body: JSON.stringify({ title: baseTitle, ...parsed }),
          createdAt: a.createdAt,
        };
        deliverables.push(deliv);
        latestByArtifactId.set(deliv.id, deliv);
        nameToLatest.set(a.name, deliv);
        continue;
      }
    }

    const rawText = rawBytes ? Buffer.from(rawBytes).toString("utf8") : a.description;
    const fm = parseMarkdownFrontmatter(rawText);
    let bodyMd = fm.body.trim();

    let leadingH1: string | undefined;
    const h1Match = /^#\s+([^\r\n]+)\s*(?:\r?\n|$)/.exec(bodyMd);
    if (h1Match?.[1]) {
      leadingH1 = h1Match[1].trim().replace(/\s+#+\s*$/, "");
      bodyMd = bodyMd.slice(h1Match[0].length).trim();
    }

    const cleanTitle = fm.fields.title?.trim() || leadingH1 || humanizeArtifactTitle(a.name);
    const fmKind = fm.fields.kind?.trim();
    const fmWorkKind =
      fm.fields.workKind === "recap" || fm.fields.workKind === "article"
        ? fm.fields.workKind
        : /(?:^|[-_])recap(?:\.|$|[-_])/i.test(a.name) || a.artifactKind === "recap"
          ? "recap"
          : undefined;

    if (fmKind === "bulletin_notice" || a.artifactKind === "notice") {
      const summary = cleanSummaryText(a.description, cleanTitle, bodyMd);
      const deliv: WireDeliverable = {
        id: a.artifactId,
        kind: "bulletin_notice",
        title: cleanTitle,
        summary,
        body: JSON.stringify({
          title: cleanTitle,
          text: bodyMd,
          pinned: fm.fields.pinned === "true",
        }),
        createdAt: a.createdAt,
      };
      deliverables.push(deliv);
      nameToLatest.set(a.name, deliv);
      continue;
    }

    if (fmKind === "archive_batch" || a.artifactKind === "archive") {
      const summary = cleanSummaryText(a.description, cleanTitle, bodyMd);
      const deliv: WireDeliverable = {
        id: a.artifactId,
        kind: "archive_batch",
        title: cleanTitle,
        summary,
        body: JSON.stringify({
          title: cleanTitle,
          ...(fm.fields.lead ? { lead: fm.fields.lead } : {}),
          ...(fm.fields.lang ? { lang: fm.fields.lang } : {}),
          markdown: bodyMd,
        }),
        createdAt: a.createdAt,
      };
      deliverables.push(deliv);
      nameToLatest.set(a.name, deliv);
      continue;
    }

    const headingCount = (bodyMd.match(/^#{1,3}\s+/gm) ?? []).length;
    const isArticle =
      fmWorkKind !== undefined ||
      fmKind === "post_article" ||
      a.artifactKind === "article" ||
      Boolean(fm.fields.work || fm.fields.subtitle || fm.fields.lead || fm.fields.eventRef || fm.fields.event || fm.speakers.length > 0) ||
      /(?:^|[-_])(?:article|essay|story|post|draft)(?:\.|$|[-_])/i.test(a.name) ||
      (headingCount >= 2 && bodyMd.length >= 600);

    if (isArticle) {
      const isRecap = fmWorkKind === "recap";
      const cleanedBodyMd = isRecap ? stripRecapProcessFooter(bodyMd) : bodyMd;
      const { blocks, blobs } = compileMarkdownToBlocks(cleanedBodyMd, {
        artifact: a,
        workspaceDir: opts.workspaceDir,
        blobsStore: opts.blobsStore,
        hostBlobSize: opts.hostBlobSize,
        at: a.createdAt,
        isRecap,
        promotedCache: artifactPromotedCache,
        ...(opts.readBoundImage ? { readBoundImage: opts.readBoundImage } : {}),
        resolveArtifactImage,
      });

      const firstParagraph = blocks.find((b) => b.kind === "paragraph")?.text ?? "";
      const fmLead = fm.fields.lead?.trim() ?? "";
      const fmSubtitle = fm.fields.subtitle?.trim() ?? "";
      const leadDuplicatesFirstPara =
        fmLead.length > 0 && firstParagraph.length > 0 && normalizeLeadCompare(fmLead) === normalizeLeadCompare(firstParagraph);
      const effectiveLead = leadDuplicatesFirstPara ? fmSubtitle : fmLead || fmSubtitle;
      const eventRef = (fm.fields.eventRef || fm.fields.event)?.trim();
      const lang = fm.fields.lang?.trim();
      const workKind = fmWorkKind ?? "article";
      const explicitWork = sanitizeWorkSlug(fm.fields.work);
      const work = explicitWork ?? (isRecap && eventRef ? deriveRecapWorkId(a.threadId, eventRef) : undefined);
      const summary = cleanSummaryText(fmSubtitle || fmLead || a.description, cleanTitle, firstParagraph);

      const deliv: WireDeliverable = {
        id: a.artifactId,
        kind: "post_article",
        title: cleanTitle,
        summary,
        body: JSON.stringify({
          workKind,
          ...(work ? { work } : {}),
          title: cleanTitle,
          ...(fmSubtitle ? { subtitle: fmSubtitle } : {}),
          ...(effectiveLead ? { lead: effectiveLead } : {}),
          ...(eventRef ? { eventRef } : {}),
          ...(lang ? { lang } : {}),
          ...(fm.speakers.length > 0 ? { speakers: fm.speakers } : {}),
          blocks,
        }),
        createdAt: a.createdAt,
        ...(blobs.length > 0 ? { blobs } : {}),
      };
      deliverables.push(deliv);
      latestByArtifactId.set(deliv.id, deliv);
      nameToLatest.set(a.name, deliv);
      continue;
    }

    const summary = cleanSummaryText(a.description, cleanTitle, bodyMd);
    const deliv: WireDeliverable = {
      id: a.artifactId,
      kind: "report",
      title: cleanTitle,
      summary,
      body: JSON.stringify({
        title: cleanTitle,
        text: bodyMd || rawText,
        markdown: bodyMd || rawText,
      }),
      createdAt: a.createdAt,
    };
    deliverables.push(deliv);
    nameToLatest.set(a.name, deliv);
  }

  for (const d of deliverables) {
    if (!latestByArtifactId.has(d.id)) {
      latestByArtifactId.set(d.id, d);
    }
  }
  return { deliverables, latestByArtifactId };
}
