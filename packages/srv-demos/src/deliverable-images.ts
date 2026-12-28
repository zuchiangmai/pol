import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { extname, posix, sep } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { type ExecutionEnv, FileError } from "@earendil-works/pi-durable/env";
import { Cid } from "@pol/zu";
import { pathInside } from "./workspace-files.ts";

export const DELIVERABLE_IMAGE_MAX_BYTES = 25 * 1024 * 1024;
export const DELIVERABLE_IMAGES_TOTAL_MAX_BYTES = 100 * 1024 * 1024;
export const DELIVERABLE_IMAGE_MAX_COUNT = 64;

const ALLOWED_IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"]);
const NON_ARTICLE_ARTIFACT_KINDS = new Set([
  "document",
  "markdown",
  "file",
  "report",
  "site",
  "notice",
  "archive",
  "archive_batch",
  "plugin_actions",
  "input",
  "image",
  "attachment",
]);

function isNonArticleKind(kind: string): boolean {
  return NON_ARTICLE_ARTIFACT_KINDS.has(kind) || kind.endsWith("_notice");
}
const RASL_OR_CID_RE = /^(?:\/\.well-known\/rasl\/|cid:)([a-z0-9]+)$/i;
const EXTERNAL_URL_RE = /^(?:https?:\/\/|data:)/i;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;
const STANDALONE_MD_IMAGE_RE = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$/;

export interface ParsedMarkdownFrontmatter {
  readonly fields: Record<string, string>;
  readonly speakers: string[];
  readonly body: string;
  readonly hasFrontmatter: boolean;
}

export interface StandaloneMarkdownImage {
  readonly alt: string;
  readonly rawSrc: string;
  readonly title?: string;
}

export type DeliverableImageRef =
  | { readonly kind: "relative"; readonly raw: string; readonly relPath: string }
  | { readonly kind: "cid"; readonly raw: string; readonly cid: string }
  | { readonly kind: "external"; readonly raw: string }
  | { readonly kind: "invalid"; readonly raw: string }
  | { readonly kind: "empty" };

export interface DeliverableImageExtraction {
  readonly isArticleDeliverable: boolean;
  readonly refs: readonly DeliverableImageRef[];
}

export type DeliverableImageReadErrorReason =
  | "not_found"
  | "permission_denied"
  | "not_file"
  | "empty"
  | "too_large"
  | "total_too_large"
  | "invalid_type"
  | "provenance_unclear"
  | "disconnected"
  | "read_error";

type BoundedImageReadResult =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly mime: string }
  | { readonly ok: false; readonly reason: DeliverableImageReadErrorReason };

function cloudBotFolderName(botId: string): string {
  const plain = botId.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (plain === botId) return plain;
  const hash = createHash("sha256").update(botId).digest("hex").slice(0, 12);
  return `${plain}-${hash}`;
}

export function isAllowedDeliverableImageExtension(relPath: string): boolean {
  return ALLOWED_IMAGE_EXTENSIONS.has(extname(relPath).toLowerCase());
}

export function parseDeliverableCidToken(raw: string, allowBare = false): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const matched = RASL_OR_CID_RE.exec(trimmed);
  const token = matched?.[1] ?? (allowBare ? trimmed : undefined);
  if (!token) return undefined;
  try {
    return Cid.parse(token).toString();
  } catch {
    return undefined;
  }
}

export function normalizeDeliverableImagePath(rawPath: string, opts?: { readonly botId?: string }): string | undefined {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0") || EXTERNAL_URL_RE.test(trimmed)) return undefined;
  if (RASL_OR_CID_RE.test(trimmed)) return undefined;

  let portable = trimmed.replace(/\\/g, "/");
  if (portable.startsWith("~") || WINDOWS_DRIVE_RE.test(portable)) return undefined;

  if (portable.startsWith("/workspace/bots/")) {
    const botMatch = /^\/workspace\/bots\/([^/]+)\/+(.+)$/.exec(portable);
    if (!botMatch?.[1] || !botMatch[2]) return undefined;
    const segment = botMatch[1];
    if (opts?.botId !== undefined) {
      const expectedPlain = opts.botId;
      const expectedFolder = cloudBotFolderName(opts.botId);
      if (segment !== expectedPlain && segment !== expectedFolder) return undefined;
    }
    portable = botMatch[2];
  } else if (portable.startsWith("/workspace/")) {
    portable = portable.slice("/workspace/".length).replace(/^\/+/, "");
  } else if (portable.startsWith("/")) {
    return undefined;
  }

  portable = portable.replace(/^(?:\.\/)+/, "");
  if (!portable || portable.startsWith("/")) return undefined;

  const rawParts = portable.split("/");
  const cleanParts: string[] = [];
  for (const part of rawParts) {
    if (!part || part === "..") return undefined;
    if (part === ".") continue;
    cleanParts.push(part);
  }
  if (cleanParts.length === 0) return undefined;

  const normalized = posix.join(...cleanParts);
  if (!normalized || normalized.startsWith("/") || normalized === "." || normalized === ".." || normalized.startsWith("../")) {
    return undefined;
  }
  return normalized;
}

export function classifyDeliverableImageRef(input: {
  readonly rawSrc?: string;
  readonly rawCid?: string;
  readonly botId?: string;
}): DeliverableImageRef {
  const rawCid = input.rawCid?.trim() ?? "";
  if (rawCid) {
    const parsedCid = parseDeliverableCidToken(rawCid, true);
    if (parsedCid) return { kind: "cid", raw: rawCid, cid: parsedCid };
  }

  const rawSrc = input.rawSrc?.trim() ?? "";
  if (!rawSrc) return { kind: "empty" };

  const srcCid = parseDeliverableCidToken(rawSrc, false);
  if (srcCid) return { kind: "cid", raw: rawSrc, cid: srcCid };

  if (EXTERNAL_URL_RE.test(rawSrc)) {
    return { kind: "external", raw: rawSrc };
  }

  const relPath = normalizeDeliverableImagePath(rawSrc, input.botId !== undefined ? { botId: input.botId } : undefined);
  if (!relPath) return { kind: "invalid", raw: rawSrc };
  return { kind: "relative", raw: rawSrc, relPath };
}

export function detectDeliverableImageMime(filePath: string, bytes: Uint8Array): string | undefined {
  if (bytes.byteLength === 0) return undefined;
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (
    bytes.byteLength >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }
  if (extname(filePath).toLowerCase() === ".svg") {
    for (let i = 0; i < Math.min(bytes.byteLength, 512); i++) {
      if (bytes[i] === 0) return undefined;
    }
    const head = new TextDecoder("utf-8", { fatal: false })
      .decode(bytes.subarray(0, Math.min(bytes.byteLength, 2048)))
      .replace(/^\uFEFF/, "")
      .trimStart();
    if (/^(?:<svg[\s>]|<\?xml[\s\S]*?<svg[\s>])/i.test(head)) {
      return "image/svg+xml";
    }
  }
  return undefined;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    const inner = trimmed.slice(1, -1);
    return trimmed.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\n/g, "\n").replace(/\\\\/g, "\\") : inner;
  }
  return trimmed;
}

export function parseMarkdownFrontmatter(markdown: string): ParsedMarkdownFrontmatter {
  const normalized = markdown.replace(/^\uFEFF/, "");
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(normalized);
  if (!match) {
    return { fields: {}, speakers: [], body: normalized, hasFrontmatter: false };
  }
  const yamlBlock = match[1] ?? "";
  const body = normalized.slice(match[0].length);
  const fields: Record<string, string> = {};
  const speakers: string[] = [];

  const lines = yamlBlock.split(/\r?\n/);
  let currentListKey = "";
  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const topMatch = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
    if (topMatch) {
      const key = topMatch[1] ?? "";
      const rest = (topMatch[2] ?? "").trim();
      currentListKey = "";
      if (key === "speakers") {
        if (rest.startsWith("[") && rest.endsWith("]")) {
          try {
            const arr: unknown = JSON.parse(rest);
            if (Array.isArray(arr)) {
              for (const item of arr) {
                if (typeof item === "string" && item.trim()) speakers.push(item.trim());
                else if (item && typeof item === "object" && "name" in item && typeof (item as { name: unknown }).name === "string") {
                  const n = (item as { name: string }).name.trim();
                  if (n) speakers.push(n);
                }
              }
            }
          } catch {
            for (const part of rest.slice(1, -1).split(",")) {
              const s = unquoteYamlScalar(part);
              if (s) speakers.push(s);
            }
          }
        } else if (rest) {
          speakers.push(unquoteYamlScalar(rest));
        } else {
          currentListKey = "speakers";
        }
      } else if (rest) {
        fields[key] = unquoteYamlScalar(rest);
      } else {
        currentListKey = key;
      }
      continue;
    }

    if (currentListKey === "speakers") {
      const nameProp = /^\s*(?:-\s*)?name\s*:\s*(.+)$/.exec(line);
      if (nameProp?.[1]) {
        const n = unquoteYamlScalar(nameProp[1]);
        if (n && !speakers.includes(n)) speakers.push(n);
        continue;
      }
      const listItem = /^\s*-\s+(.+)$/.exec(line);
      if (listItem?.[1] && !/^[A-Za-z0-9_-]+\s*:/.test(listItem[1])) {
        const n = unquoteYamlScalar(listItem[1]);
        if (n && !speakers.includes(n)) speakers.push(n);
      }
    }
  }

  return { fields, speakers, body, hasFrontmatter: true };
}

export function splitMarkdownChunks(markdown: string): string[] {
  const chunks: string[] = [];
  let cur: string[] = [];
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      cur.push(line);
      continue;
    }
    if (!inFence && line.trim() === "") {
      if (cur.length > 0) {
        chunks.push(cur.join("\n"));
        cur = [];
      }
      continue;
    }
    cur.push(line);
  }
  if (cur.length > 0) chunks.push(cur.join("\n"));
  return chunks;
}

export function parseStandaloneMarkdownImage(chunk: string): StandaloneMarkdownImage | undefined {
  const match = STANDALONE_MD_IMAGE_RE.exec(chunk.trim());
  if (!match) return undefined;
  return {
    alt: match[1] ?? "",
    rawSrc: match[2] ?? "",
    ...(match[3] !== undefined ? { title: match[3] } : {}),
  };
}

export function extractJsonImageBlockSource(block: Record<string, unknown>): {
  readonly rawSrc: string;
  readonly rawCid: string;
} {
  const rawSrc =
    (typeof block.src === "string" && block.src.trim()) ||
    (typeof block.mediaPath === "string" && block.mediaPath.trim()) ||
    (typeof block.path === "string" && block.path.trim()) ||
    "";
  const rawCid = typeof block.cid === "string" && block.cid.trim() ? block.cid.trim() : "";
  return { rawSrc, rawCid };
}

function collectMarkdownImageRefs(markdown: string, botId: string | undefined, out: DeliverableImageRef[]): void {
  let bodyMd = markdown.trim();
  const h1Match = /^#\s+([^\r\n]+)\s*(?:\r?\n|$)/.exec(bodyMd);
  if (h1Match?.[1]) {
    bodyMd = bodyMd.slice(h1Match[0].length).trim();
  }
  for (const rawChunk of splitMarkdownChunks(bodyMd)) {
    const parsed = parseStandaloneMarkdownImage(rawChunk);
    if (!parsed) continue;
    const ref = classifyDeliverableImageRef({ rawSrc: parsed.rawSrc, ...(botId !== undefined ? { botId } : {}) });
    if (ref.kind !== "empty") out.push(ref);
  }
}

function collectJsonBlockImageRefs(rawBlocks: readonly unknown[], botId: string | undefined, out: DeliverableImageRef[]): void {
  for (const item of rawBlocks) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const block = item as Record<string, unknown>;
    const kind = typeof block.kind === "string" ? block.kind.trim() : "";
    if (kind !== "image") continue;
    const { rawSrc, rawCid } = extractJsonImageBlockSource(block);
    const ref = classifyDeliverableImageRef({
      ...(rawSrc ? { rawSrc } : {}),
      ...(rawCid ? { rawCid } : {}),
      ...(botId !== undefined ? { botId } : {}),
    });
    if (ref.kind !== "empty") out.push(ref);
  }
}

export function extractDeliverableImageRefs(input: {
  readonly name: string;
  readonly artifactKind?: string;
  readonly mime?: string;
  readonly bytes: Uint8Array;
  readonly botId?: string;
}): DeliverableImageExtraction {
  const artifactKind = input.artifactKind?.trim() ?? "";
  const mimeLower = (input.mime ?? "").trim().toLowerCase();
  const ext = extname(input.name).toLowerCase();

  if (
    artifactKind === "input" ||
    artifactKind === "image" ||
    artifactKind === "attachment" ||
    mimeLower.startsWith("image/") ||
    mimeLower.startsWith("audio/") ||
    mimeLower.startsWith("video/") ||
    mimeLower === "application/octet-stream" ||
    mimeLower === "application/pdf" ||
    artifactKind === "site" ||
    mimeLower === "text/html" ||
    ext === ".html" ||
    ext === ".htm"
  ) {
    return { isArticleDeliverable: false, refs: [] };
  }

  const refs: DeliverableImageRef[] = [];

  if (mimeLower === "application/json" || ext === ".json") {
    const jsonText = new TextDecoder("utf-8", { fatal: false }).decode(input.bytes);
    let parsed: Record<string, unknown> | undefined;
    try {
      const candidate: unknown = JSON.parse(jsonText);
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        parsed = candidate as Record<string, unknown>;
      }
    } catch {}

    if (parsed) {
      if (Array.isArray(parsed.editions) && parsed.editions.length > 0) {
        for (const rawEd of parsed.editions) {
          if (!rawEd || typeof rawEd !== "object" || Array.isArray(rawEd)) continue;
          const ed = rawEd as Record<string, unknown>;

          if (typeof ed.markdown === "string" && ed.markdown.trim()) {
            const fm = parseMarkdownFrontmatter(ed.markdown);
            collectMarkdownImageRefs(fm.body, input.botId, refs);
          } else if (Array.isArray(ed.blocks)) {
            collectJsonBlockImageRefs(ed.blocks, input.botId, refs);
          } else if (typeof ed.text === "string" && ed.text.trim()) {
            collectMarkdownImageRefs(ed.text, input.botId, refs);
          }
        }
        return { isArticleDeliverable: true, refs };
      }

      const parsedKind = typeof parsed.kind === "string" ? parsed.kind.trim() : "";
      const parsedType = typeof parsed.type === "string" ? parsed.type.trim() : "";
      const hasBlocks = Array.isArray(parsed.blocks);
      const hasWorkKind = typeof parsed.workKind === "string" && parsed.workKind.trim().length > 0;
      const isPluginActions = Array.isArray(parsed.actions);
      const isTypedRecord = parsedType.length > 0 && (parsedType.includes("/") || (!hasBlocks && !hasWorkKind));
      const isNotice = parsedKind === "notice" || parsedKind.endsWith("_notice");
      const isArchiveBatch = parsedKind === "archive_batch" || Array.isArray(parsed.items);
      const isCustomEditorialJsonKind = parsedKind !== "" && !isNonArticleKind(parsedKind);
      const isArticleJson =
        !isPluginActions && !isTypedRecord && !isNotice && !isArchiveBatch && (hasBlocks || hasWorkKind || isCustomEditorialJsonKind);
      if (!isArticleJson) return { isArticleDeliverable: false, refs: [] };

      if (Array.isArray(parsed.blocks)) {
        collectJsonBlockImageRefs(parsed.blocks, input.botId, refs);
      }
      return { isArticleDeliverable: true, refs };
    }
  }

  const rawText = new TextDecoder("utf-8", { fatal: false }).decode(input.bytes);
  const fm = parseMarkdownFrontmatter(rawText);
  let bodyMd = fm.body.trim();
  const h1Match = /^#\s+([^\r\n]+)\s*(?:\r?\n|$)/.exec(bodyMd);
  if (h1Match?.[1]) {
    bodyMd = bodyMd.slice(h1Match[0].length).trim();
  }

  const fmKind = fm.fields.kind?.trim() ?? "";
  if (
    fmKind === "notice" ||
    fmKind.endsWith("_notice") ||
    artifactKind === "notice" ||
    artifactKind.endsWith("_notice") ||
    fmKind === "archive_batch" ||
    artifactKind === "archive"
  ) {
    return { isArticleDeliverable: false, refs: [] };
  }

  const hasWorkKind = Boolean(fm.fields.workKind?.trim());
  const isCustomEditorialKind = artifactKind !== "" && !isNonArticleKind(artifactKind);
  const isCustomFrontmatterKind = fmKind !== "" && !isNonArticleKind(fmKind);
  const headingCount = (bodyMd.match(/^#{1,3}\s+/gm) ?? []).length;
  const isArticle =
    hasWorkKind ||
    isCustomFrontmatterKind ||
    isCustomEditorialKind ||
    Boolean(fm.fields.work || fm.fields.subtitle || fm.fields.lead || fm.fields.eventRef || fm.fields.event || fm.speakers.length > 0) ||
    /(?:^|[-_])(?:article|essay|story|post|draft)(?:\.|$|[-_])/i.test(input.name) ||
    (headingCount >= 2 && bodyMd.length >= 600);

  if (!isArticle) return { isArticleDeliverable: false, refs: [] };

  for (const rawChunk of splitMarkdownChunks(bodyMd)) {
    const parsed = parseStandaloneMarkdownImage(rawChunk);
    if (!parsed) continue;
    const ref = classifyDeliverableImageRef({ rawSrc: parsed.rawSrc, ...(input.botId !== undefined ? { botId: input.botId } : {}) });
    if (ref.kind !== "empty") refs.push(ref);
  }
  return { isArticleDeliverable: true, refs };
}

function mapFileErrorToReason(error: FileError): DeliverableImageReadErrorReason {
  switch (error.code) {
    case "not_found":
      return "not_found";
    case "permission_denied":
      return "permission_denied";
    case "is_directory":
    case "not_directory":
      return "not_file";
    case "invalid":
      return "permission_denied";
    case "aborted":
      return "disconnected";
    default: {
      const msg = error.message.toLowerCase();
      if (
        msg.includes("closed") ||
        msg.includes("disconnect") ||
        msg.includes("broken pipe") ||
        msg.includes("eof") ||
        msg.includes("econn") ||
        msg.includes("paused") ||
        msg.includes("unreachable") ||
        msg.includes("terminated") ||
        msg.includes("exited")
      ) {
        return "disconnected";
      }
      return "read_error";
    }
  }
}

function isWithinCanonicalRoot(root: string, target: string): boolean {
  const normRoot = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const normTarget = target.replace(/\\/g, "/").replace(/\/+$/, "");
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}/`);
}

export async function readBoundedEnvImage(
  env: ExecutionEnv,
  relPath: string,
  opts: {
    readonly canonicalRoot?: string;
    readonly maxBytes?: number;
    readonly remainingTotalBytes?: number;
  },
  ctx: Context,
): Promise<BoundedImageReadResult> {
  if (!isAllowedDeliverableImageExtension(relPath)) {
    return { ok: false, reason: "invalid_type" };
  }
  const maxBytes = opts.maxBytes ?? DELIVERABLE_IMAGE_MAX_BYTES;
  const remainingTotalBytes = opts.remainingTotalBytes ?? DELIVERABLE_IMAGES_TOTAL_MAX_BYTES;

  if (opts.canonicalRoot !== undefined && typeof env.canonicalPath === "function") {
    const canonRes = await env.canonicalPath(relPath, ctx);
    if (!canonRes.ok) {
      return { ok: false, reason: mapFileErrorToReason(canonRes.error) };
    }
    if (!isWithinCanonicalRoot(opts.canonicalRoot, canonRes.value)) {
      return { ok: false, reason: "permission_denied" };
    }
  }

  if (typeof env.openBinaryReader === "function") {
    const opened = await env.openBinaryReader(relPath, { noFollow: true }, ctx);
    if (!opened.ok) {
      return { ok: false, reason: mapFileErrorToReason(opened.error) };
    }
    const reader = opened.value;
    try {
      const infoRes = await reader.info(ctx);
      if (!infoRes.ok) {
        return { ok: false, reason: mapFileErrorToReason(infoRes.error) };
      }
      if (infoRes.value.kind !== "file") {
        return { ok: false, reason: "not_file" };
      }
      if (infoRes.value.size <= 0) {
        return { ok: false, reason: "empty" };
      }
      if (infoRes.value.size > maxBytes) {
        return { ok: false, reason: "too_large" };
      }
      if (infoRes.value.size > remainingTotalBytes) {
        return { ok: false, reason: "total_too_large" };
      }

      const cap = Math.min(maxBytes, remainingTotalBytes);
      const readRes = await reader.read(0, Math.min(infoRes.value.size, cap) + 1, ctx);
      if (!readRes.ok) {
        return { ok: false, reason: mapFileErrorToReason(readRes.error) };
      }
      const bytes = readRes.value;
      if (bytes.byteLength === 0) return { ok: false, reason: "empty" };
      if (bytes.byteLength > maxBytes) return { ok: false, reason: "too_large" };
      if (bytes.byteLength > remainingTotalBytes) return { ok: false, reason: "total_too_large" };

      const mime = detectDeliverableImageMime(relPath, bytes);
      if (!mime) return { ok: false, reason: "invalid_type" };
      return { ok: true, bytes, mime };
    } finally {
      await reader.close(ctx).catch(() => undefined);
    }
  }

  if (typeof env.fileInfo === "function") {
    const infoRes = await env.fileInfo(relPath, ctx);
    if (!infoRes.ok) {
      return { ok: false, reason: mapFileErrorToReason(infoRes.error) };
    }
    if (infoRes.value.kind !== "file") {
      return { ok: false, reason: infoRes.value.kind === "symlink" ? "permission_denied" : "not_file" };
    }
    if (infoRes.value.size <= 0) return { ok: false, reason: "empty" };
    if (infoRes.value.size > maxBytes) return { ok: false, reason: "too_large" };
    if (infoRes.value.size > remainingTotalBytes) return { ok: false, reason: "total_too_large" };
  }

  const readRes = await env.readBinaryFile(relPath, ctx);
  if (!readRes.ok) {
    return { ok: false, reason: mapFileErrorToReason(readRes.error) };
  }
  const bytes = readRes.value;
  if (bytes.byteLength === 0) return { ok: false, reason: "empty" };
  if (bytes.byteLength > maxBytes) return { ok: false, reason: "too_large" };
  if (bytes.byteLength > remainingTotalBytes) return { ok: false, reason: "total_too_large" };

  const mime = detectDeliverableImageMime(relPath, bytes);
  if (!mime) return { ok: false, reason: "invalid_type" };
  return { ok: true, bytes, mime };
}

export function readBoundedLocalImage(
  workspaceDir: string,
  relPath: string,
  opts: {
    readonly maxBytes?: number;
    readonly remainingTotalBytes?: number;
  },
): BoundedImageReadResult {
  if (!isAllowedDeliverableImageExtension(relPath)) {
    return { ok: false, reason: "invalid_type" };
  }
  const maxBytes = opts.maxBytes ?? DELIVERABLE_IMAGE_MAX_BYTES;
  const remainingTotalBytes = opts.remainingTotalBytes ?? DELIVERABLE_IMAGES_TOTAL_MAX_BYTES;

  let target: string;
  try {
    target = pathInside(workspaceDir, relPath);
  } catch (error) {
    if (error instanceof FileError) return { ok: false, reason: mapFileErrorToReason(error) };
    return { ok: false, reason: "permission_denied" };
  }

  const lst = lstatSync(target, { throwIfNoEntry: false });
  if (!lst) return { ok: false, reason: "not_found" };
  if (lst.isSymbolicLink()) return { ok: false, reason: "permission_denied" };
  if (!lst.isFile()) return { ok: false, reason: "not_file" };

  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = realpathSync(workspaceDir);
    realTarget = realpathSync(target);
  } catch {
    return { ok: false, reason: "permission_denied" };
  }
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
    return { ok: false, reason: "permission_denied" };
  }

  if (lst.size <= 0) return { ok: false, reason: "empty" };
  if (lst.size > maxBytes) return { ok: false, reason: "too_large" };
  if (lst.size > remainingTotalBytes) return { ok: false, reason: "total_too_large" };

  let fd: number | undefined;
  try {
    fd = openSync(realTarget, "r");
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, reason: "not_file" };
    if (st.size <= 0) return { ok: false, reason: "empty" };
    if (st.size > maxBytes) return { ok: false, reason: "too_large" };
    if (st.size > remainingTotalBytes) return { ok: false, reason: "total_too_large" };

    const cap = Math.min(maxBytes, remainingTotalBytes);
    const buf = Buffer.allocUnsafe(Math.min(st.size, cap) + 1);
    let total = 0;
    while (total < buf.byteLength) {
      const n = readSync(fd, buf, total, buf.byteLength - total, total);
      if (n <= 0) break;
      total += n;
    }
    const bytes = new Uint8Array(buf.subarray(0, total));
    if (bytes.byteLength === 0) return { ok: false, reason: "empty" };
    if (bytes.byteLength > maxBytes) return { ok: false, reason: "too_large" };
    if (bytes.byteLength > remainingTotalBytes) return { ok: false, reason: "total_too_large" };

    const mime = detectDeliverableImageMime(relPath, bytes);
    if (!mime) return { ok: false, reason: "invalid_type" };
    return { ok: true, bytes, mime };
  } catch {
    return { ok: false, reason: "read_error" };
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

export function sanitizeImagePathForError(raw: string): string {
  const trimmed = raw.trim().replace(/[\r\n\0]+/g, " ");
  if (!trimmed) return "(empty path)";
  if (trimmed.startsWith("/") && !trimmed.startsWith("/workspace/") && !trimmed.startsWith("/.well-known/")) {
    return "(outside workspace path)";
  }
  if (WINDOWS_DRIVE_RE.test(trimmed)) {
    return "(outside workspace path)";
  }
  return trimmed.slice(0, 180);
}
