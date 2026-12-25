import { Buffer } from "node:buffer";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, extname, isAbsolute, resolve } from "node:path";
import type { AgentDeliverableKind } from "@pol/contract/svc/agent";
import type { MadeBlobs } from "@pol/host";
import type { DemosArtifactRecord } from "@pol/srv-demos";
import { Cid } from "@pol/zu";

export interface WireDeliverableBlob {
  path: string;
  cid: string;
  mime: string;
  size: number;
  alt?: string;
}

export interface WireDeliverable {
  id: string;
  kind: AgentDeliverableKind;
  title: string;
  summary: string;
  body: string;
  createdAt: number;
  blobs?: WireDeliverableBlob[];
}

interface ParsedFrontmatter {
  readonly fields: Record<string, string>;
  readonly speakers: string[];
  readonly body: string;
  readonly hasFrontmatter: boolean;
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
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    const inner = trimmed.slice(1, -1);
    return trimmed.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\n/g, "\n").replace(/\\\\/g, "\\") : inner;
  }
  return trimmed;
}

export function parseMarkdownFrontmatter(markdown: string): ParsedFrontmatter {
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
            const arr = JSON.parse(rest) as unknown;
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

export function humanizeArtifactTitle(fileName: string): string {
  const stem = basename(fileName).replace(/\.[a-z0-9]+$/i, "");
  const cleaned = stem.replace(/[-_]+/g, " ").trim();
  if (!cleaned) return "Untitled";
  return cleaned.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function guessImageMime(filePath: string, bytes: Uint8Array): string {
  if (bytes.byteLength >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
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
  const ext = extname(filePath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".svg") return "image/svg+xml";
  if (ext === ".gif") return "image/gif";
  return "image/png";
}

function resolveSafeWorkspaceImage(workspaceDir: string, rawSrc: string): { relPath: string; bytes: Uint8Array } | undefined {
  let clean = rawSrc.trim();
  if (!clean || /^https?:\/\//i.test(clean) || clean.startsWith("data:")) return undefined;
  clean = clean
    .replace(/^\/workspace\/bots\/[^/]+\/+/, "")
    .replace(/^\/workspace\/+/, "")
    .replace(/^(?:\.\/)+/, "");
  if (!clean || isAbsolute(clean) || clean.split("/").includes("..")) return undefined;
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
    if (bytes.byteLength === 0 || bytes.byteLength > 25 * 1024 * 1024) return undefined;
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

function compileMarkdownToBlocks(
  markdown: string,
  opts: {
    workspaceDir: string;
    blobsStore: MadeBlobs;
    hostBlobSize: (cid: Cid) => number | undefined;
    at: number;
    isRecap: boolean;
  },
): { blocks: CompiledArticleBlock[]; blobs: WireDeliverableBlob[] } {
  const blocks: CompiledArticleBlock[] = [];
  const blobs: WireDeliverableBlob[] = [];
  const seenBlobCids = new Set<string>();

  const registerImage = (altText: string, rawSrc: string, explicitCaption?: string): CompiledArticleBlock | undefined => {
    const cleanAlt = altText.trim();
    const caption = (explicitCaption?.trim() || (!opts.isRecap ? cleanAlt : "")).trim() || undefined;
    const raslMatch = /^(?:\/\.well-known\/rasl\/|cid:)([a-z0-9]+)$/i.exec(rawSrc.trim());
    if (raslMatch?.[1]) {
      try {
        const cid = Cid.parse(raslMatch[1]);
        const size = opts.hostBlobSize(cid) ?? 0;
        const cidStr = cid.toString();
        if (!seenBlobCids.has(cidStr)) {
          seenBlobCids.add(cidStr);
          blobs.push({
            path: cidStr,
            cid: cidStr,
            mime: "image/png",
            size,
            ...(cleanAlt ? { alt: cleanAlt } : {}),
          });
        }
        return {
          kind: "image",
          cid: cidStr,
          src: cidStr,
          ...(cleanAlt ? { alt: cleanAlt } : {}),
          ...(caption ? { caption } : {}),
        };
      } catch {
        return undefined;
      }
    }

    const resolved = resolveSafeWorkspaceImage(opts.workspaceDir, rawSrc);
    if (!resolved) return undefined;
    const mime = guessImageMime(resolved.relPath, resolved.bytes);
    const cid = opts.blobsStore.put(resolved.bytes, opts.at);
    const cidStr = cid.toString();
    const slideMatch = /(?:^|\/)slide-0*(\d+)\.(?:png|jpe?g|webp)$/i.exec(resolved.relPath);
    const slide = slideMatch?.[1] ? Number(slideMatch[1]) : undefined;
    const slideCaption = slide ? explicitCaption?.trim() || cleanAlt || undefined : caption;
    if (!seenBlobCids.has(cidStr)) {
      seenBlobCids.add(cidStr);
      blobs.push({
        path: resolved.relPath,
        cid: cidStr,
        mime,
        size: resolved.bytes.byteLength,
        ...(cleanAlt ? { alt: cleanAlt } : {}),
      });
    }
    return {
      kind: "image",
      cid: cidStr,
      src: resolved.relPath,
      ...(slide && Number.isSafeInteger(slide) && slide > 0 ? { slide } : {}),
      ...(cleanAlt ? { alt: cleanAlt } : {}),
      ...(slideCaption ? { caption: slideCaption } : {}),
    };
  };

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
    const imgMatch = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$/.exec(chunk);
    if (imgMatch) {
      const imgBlk = registerImage(imgMatch[1] ?? "", imgMatch[2] ?? "", imgMatch[3]);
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

export function selectLatestArtifactsByName(artifacts: readonly DemosArtifactRecord[]): DemosArtifactRecord[] {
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

  for (const a of active) {
    const rawBytes = opts.readBytes(a.artifactId);
    const mimeLower = a.mime.toLowerCase();
    const ext = extname(a.name).toLowerCase();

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
        const candidate = JSON.parse(jsonText) as unknown;
        if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
          parsed = candidate as Record<string, unknown>;
        }
      } catch {}

      if (parsed) {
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
        const deliv: WireDeliverable = {
          id: a.artifactId,
          kind,
          title: baseTitle,
          summary,
          body: JSON.stringify({ title: baseTitle, ...parsed }),
          createdAt: a.createdAt,
        };
        deliverables.push(deliv);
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
      Boolean(fm.fields.subtitle || fm.fields.lead || fm.fields.eventRef || fm.fields.event || fm.speakers.length > 0) ||
      /(?:^|[-_])(?:article|essay|story|post|draft)(?:\.|$|[-_])/i.test(a.name) ||
      (headingCount >= 2 && bodyMd.length >= 600);

    if (isArticle) {
      const isRecap = fmWorkKind === "recap";
      const cleanedBodyMd = isRecap ? stripRecapProcessFooter(bodyMd) : bodyMd;
      const { blocks, blobs } = compileMarkdownToBlocks(cleanedBodyMd, {
        workspaceDir: opts.workspaceDir,
        blobsStore: opts.blobsStore,
        hostBlobSize: opts.hostBlobSize,
        at: a.createdAt,
        isRecap,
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
      const summary = cleanSummaryText(fmSubtitle || fmLead || a.description, cleanTitle, firstParagraph);

      const deliv: WireDeliverable = {
        id: a.artifactId,
        kind: "post_article",
        title: cleanTitle,
        summary,
        body: JSON.stringify({
          workKind,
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

  const latestByArtifactId = new Map<string, WireDeliverable>();
  for (const d of deliverables) {
    latestByArtifactId.set(d.id, d);
  }
  return { deliverables, latestByArtifactId };
}
