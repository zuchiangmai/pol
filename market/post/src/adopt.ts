import {
  type ActionOutcome,
  type AgentContribution,
  AgentList,
  type AppServices,
  type ArchiveTextKind,
  type CityView,
  CREATOR_ROLE_LABELS,
  type Creator,
  CreatorList,
  calendarFromHeld,
  classifyCreatorRole,
  DeckMaterials,
  detectArticleLang,
  domainCalendarOf,
  eventCredits,
  eventHeldUnit,
  type Happening,
  hashCommandInput,
  type Infer,
  isArchiveText,
  isCitySelfCredit,
  isCreatorDid,
  isRecapBold,
  type ManuscriptPara,
  manuscriptSubtitle,
  newKey,
  normalizeArticleLang,
  PostNotes,
  recapBoldHtml,
  recapSource,
  recapSpeakerCredits,
  resolveRecapCredits,
  type Source,
  s,
  v02FromHeld,
} from "@pol/app-kit";
import { ARTICLE_BLOCK_LIMIT, type PostDraft } from "./model.ts";
import { DraftSchema, DraftStore, hydrateDraft } from "./pod-store.ts";
import { type DraftPublication, parseDraftPublication, publicationArticleBlocks } from "./publication.ts";

const postDeliverableBlobSchema = s.object({
  path: s.string(512),
  cid: s.string(200),
  mime: s.string(120),
  size: s.int(),
  alt: s.optional(s.string(1000)),
});

const postDeliverableSchema = s.object({
  id: s.text(200),
  kind: s.oneOf("post_article", "archive_batch", "bulletin_notice", "report", "plugin_actions"),
  title: s.string(500),
  summary: s.string(4000),
  body: s.string(500_000),
  createdAt: s.optional(s.int()),
  blobs: s.optional(s.array(postDeliverableBlobSchema, 120)),
});

type PostDeliverableInput = Infer<typeof postDeliverableSchema>;
type PostDeliverableBlobInput = Infer<typeof postDeliverableBlobSchema>;

const postSlideFigureSchema = s.object({
  slide: s.int(),
  cid: s.text(200),
  type: s.text(80),
  size: s.int(),
  w: s.int(),
  h: s.int(),
});

export interface PostDeliverableCtx {
  readonly store: AppServices["store"];
  readonly data: AppServices["data"];
  readonly city: AppServices["city"];
  readonly clock: AppServices["clock"];
  readonly "domain.events"?: Source<unknown> | Readonly<Record<string, Source<unknown>>> | undefined;
}

export const inspectPostDeliverableArgs = s.object({
  target: s.doc(s.oneOf("post_draft", "post_note"), "Post destination kind: local draft or signed city note"),
  deliverable: s.doc(postDeliverableSchema, "Assistant deliverable to inspect before saving to Post"),
});

export const inspectedPostDeliverable = s.object({
  inspection: s.object({
    standalone: s.boolean(),
    slot: s.optional(s.string(80)),
    slidePages: s.array(s.int(), 80),
  }),
});

export type InspectPostDeliverableInput = Infer<typeof inspectPostDeliverableArgs>;
export type InspectPostDeliverableResult = Infer<typeof inspectedPostDeliverable>;

export const adoptPostDeliverableArgs = s.object({
  target: s.doc(s.oneOf("post_draft", "post_note"), "Post destination kind: local draft or signed city note"),
  job: s.doc(s.text(120), "Assistant job identifier owning the deliverable"),
  prefix: s.doc(s.text(80), "Deterministic target record or draft key prefix"),
  slot: s.optional(s.doc(s.string(80), "Language or edition slot for deduplicating article drafts")),
  now: s.optional(s.doc(s.int(), "Timestamp in milliseconds for deterministic draft updates")),
  recovering: s.optional(s.doc(s.boolean(), "Reconcile a previously interrupted write without overwriting records")),
  hasPrior: s.optional(s.doc(s.boolean(), "Reconcile against an existing legacy receipt")),
  priorKeys: s.optional(s.doc(s.array(s.text(200), 40), "Expected target keys from an existing receipt")),
  hasRoutineRecap: s.optional(s.doc(s.boolean(), "True when the assistant task ran from an event-recap routine")),
  routineSource: s.optional(s.doc(s.string(400_000), "Routine RecapSource JSON payload when drafting from an event routine")),
  deliverable: s.doc(postDeliverableSchema, "Approved assistant deliverable to save to Post"),
  slideFigures: s.optional(s.doc(s.array(postSlideFigureSchema, 80), "Rendered presentation slide figures")),
  agent: s.optional(s.doc(AgentList, "Drafting agent attribution records")),
});

export const adoptedPostDeliverable = s.object({
  keys: s.array(s.text(200), 40),
  standalone: s.boolean(),
});

export type AdoptPostDeliverableInput = Infer<typeof adoptPostDeliverableArgs>;
export type AdoptPostDeliverableResult = Infer<typeof adoptedPostDeliverable>;

function reviewWriteOutcome(): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "outcome_unknown",
      retryable: false,
      messageKey: "Check the destination before trying again.",
    },
  };
}

function writeConflictOutcome(): ActionOutcome<never> {
  return {
    ok: false,
    error: { code: "conflict", retryable: false, messageKey: "The content has changed. Review the updated request." },
  };
}

function invalidPublicationOutcome(): ActionOutcome<never> {
  return {
    ok: false,
    error: { code: "invalid", retryable: false, messageKey: "Check the manuscript length, headings and slide references before saving." },
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseBodyJson(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainRecord(parsed)) return parsed;
    if (Array.isArray(parsed)) return { actions: parsed };
    return undefined;
  } catch {
    return undefined;
  }
}

function toMediaItem(b: PostDeliverableBlobInput): {
  readonly cid: string;
  readonly mime: string;
  readonly alt?: string;
  readonly size?: number;
} {
  return {
    cid: b.cid.slice(0, 200),
    mime: (b.mime || "image/png").slice(0, 80),
    ...(b.alt ? { alt: b.alt.slice(0, 1000) } : {}),
    ...(b.size > 0 ? { size: Math.round(b.size) } : {}),
  };
}

function isSlideImageMime(mime: string): boolean {
  const normalized = mime.trim().toLowerCase();
  return (
    normalized.startsWith("image/") ||
    normalized === "image/svg+xml" ||
    normalized === "image/png" ||
    normalized === "image/jpeg" ||
    normalized === "image/webp"
  );
}

const HTML_ENTITY_TABLE: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
};

function decodeHtmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return HTML_ENTITY_TABLE[code.toLowerCase()] ?? whole;
  });
}

function htmlToPlainText(rawHtml: string): string {
  const stripped = rawHtml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|iframe|object|embed|svg|math|template|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(?:script|style|iframe|object|embed|svg|math|template|noscript)\b[^>]*\/?>/gi, "")
    .trim();
  if (!stripped) return "";
  const inlineText = (segment: string) => decodeHtmlEntities(segment.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""));
  const out: string[] = [];
  const blockRe = /<(ul|ol|p)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let lastIdx = 0;
  for (const m of stripped.matchAll(blockRe)) {
    const idx = m.index ?? 0;
    if (idx > lastIdx) {
      const loose = inlineText(stripped.slice(lastIdx, idx)).trim();
      if (loose) out.push(loose);
    }
    lastIdx = idx + m[0].length;
    const tag = (m[1] ?? "").toLowerCase();
    const inner = m[2] ?? "";
    if (tag === "ul" || tag === "ol") {
      const items: string[] = [];
      let itemIdx = 0;
      for (const li of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
        const text = inlineText(li[1] ?? "").trim();
        if (text) items.push(`${tag === "ol" ? `${++itemIdx}.` : "-"} ${text}`);
      }
      if (items.length > 0) out.push(items.join("\n"));
    } else {
      const pText = inlineText(inner).trim();
      if (pText) out.push(pText);
    }
  }
  if (lastIdx < stripped.length) {
    const tail = inlineText(stripped.slice(lastIdx)).trim();
    if (tail) out.push(tail);
  }
  return out.join("\n\n");
}

function normalizePreviewBlobPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("image:")) return `image:${trimmed.slice(6).trim()}`;
  return trimmed.replace(/^\/workspace\/+/, "").replace(/^(?:\.\/)+/, "");
}

function findBlobRef(raw: Record<string, unknown>, blobs: readonly PostDeliverableBlobInput[]): PostDeliverableBlobInput | undefined {
  const media = isPlainRecord(raw.media) ? raw.media : undefined;
  const cid = typeof raw.cid === "string" ? raw.cid.trim() : typeof media?.cid === "string" ? media.cid.trim() : "";
  const rawPath =
    typeof raw.src === "string" && raw.src.trim() !== ""
      ? raw.src.trim()
      : typeof raw.mediaPath === "string" && raw.mediaPath.trim() !== ""
        ? raw.mediaPath.trim()
        : typeof raw.path === "string"
          ? raw.path.trim()
          : "";
  const path = rawPath !== "" ? normalizePreviewBlobPath(rawPath) : "";
  if (cid !== "") {
    const matched = blobs.find((b) => b.cid === cid);
    if (matched) return matched;
    const mime = typeof raw.mime === "string" ? raw.mime : typeof media?.mime === "string" ? media.mime : "image/png";
    const size = typeof raw.size === "number" ? raw.size : typeof media?.size === "number" ? media.size : 0;
    const alt = typeof raw.alt === "string" ? raw.alt : typeof media?.alt === "string" ? media.alt : undefined;
    return { path: path || cid, cid, mime, size, ...(alt ? { alt } : {}) };
  }
  if (path !== "") {
    return blobs.find((b) => {
      const bNorm = normalizePreviewBlobPath(b.path);
      return bNorm === path || (!path.startsWith("image:") && bNorm.endsWith(`/${path}`));
    });
  }
  return undefined;
}

interface PreviewArticleBlock {
  readonly cover?: boolean;
  readonly timeLabel?: string;
  readonly slide?: number;
  readonly kind: "heading" | "paragraph" | "quote" | "image" | "divider";
  readonly text?: string;
  readonly marks?: ManuscriptPara["marks"];
  readonly level?: 2 | 3;
  readonly cite?: string;
  readonly caption?: string;
  readonly width?: "column" | "wide";
  readonly blob?: PostDeliverableBlobInput;
}

interface DeliverablePreview {
  readonly kind: PostDeliverableInput["kind"];
  readonly title: string;
  readonly subtitle?: string;
  readonly lead: string;
  readonly lang?: string;
  readonly transcriptSlides?: number;
  readonly blocks: readonly PreviewArticleBlock[];
  readonly text: string;
  readonly pinned?: boolean;
  readonly manuscript?: string;
  readonly items: readonly {
    readonly itemKind: "link" | ArchiveTextKind;
    readonly title: string;
    readonly url?: string;
    readonly text?: string;
    readonly about?: string;
    readonly desc?: string;
    readonly tags: readonly string[];
  }[];
  readonly actions: readonly {
    readonly app: string;
    readonly command: string;
    readonly label: string;
    readonly args: Readonly<Record<string, unknown>>;
  }[];
}

function archiveEntries(body: Record<string, unknown>): readonly unknown[] | undefined {
  if (!("markdown" in body)) return Array.isArray(body.items) ? body.items : undefined;
  if (
    typeof body.markdown !== "string" ||
    !body.markdown.trim() ||
    !Object.entries(body).every(([key, value]) => ["title", "lead", "lang", "markdown"].includes(key) && typeof value === "string")
  )
    return undefined;
  return [{ kind: "text", title: body.title, text: body.markdown }];
}

function paragraphsToBlocks(text: string): PreviewArticleBlock[] {
  const out: PreviewArticleBlock[] = [];
  for (const rawChunk of text.split(/\n{2,}/)) {
    const chunk = rawChunk.trim();
    if (!chunk) continue;
    if (chunk.startsWith("### ")) out.push({ kind: "heading", level: 3, text: chunk.slice(4).trim() });
    else if (chunk.startsWith("## ")) out.push({ kind: "heading", level: 2, text: chunk.slice(3).trim() });
    else if (chunk.startsWith("# ")) out.push({ kind: "heading", level: 2, text: chunk.slice(2).trim() });
    else if (chunk.startsWith("> ")) out.push({ kind: "quote", text: chunk.replace(/^>\s?/gm, "").trim() });
    else out.push({ kind: "paragraph", text: chunk });
  }
  return out;
}

function previewDeliverableForPost(d: PostDeliverableInput): DeliverablePreview {
  const parsed = parseBodyJson(d.body);
  const blobs = d.blobs ?? [];

  if (d.kind === "plugin_actions") {
    const rawList = Array.isArray(parsed?.actions)
      ? parsed.actions
      : Array.isArray(parsed?.items)
        ? parsed.items
        : parsed && (typeof parsed.app === "string" || typeof parsed.tool === "string" || typeof parsed.name === "string")
          ? [parsed]
          : [];
    const actions: { app: string; command: string; label: string; args: Readonly<Record<string, unknown>> }[] = [];
    for (const item of rawList) {
      if (!isPlainRecord(item)) continue;
      let app = typeof item.app === "string" ? item.app.trim() : "";
      let command = typeof item.command === "string" ? item.command.trim() : "";
      const compound = typeof item.tool === "string" ? item.tool.trim() : typeof item.name === "string" ? item.name.trim() : "";
      if ((!app || !command) && compound.includes(".")) {
        const dot = compound.indexOf(".");
        app = app || compound.slice(0, dot).trim();
        command = command || compound.slice(dot + 1).trim();
      }
      if (!app || !command) continue;
      const label =
        typeof item.label === "string" && item.label.trim()
          ? item.label.trim()
          : typeof item.title === "string" && item.title.trim()
            ? item.title.trim()
            : `${app}.${command}`;
      const rawArgs = item.args ?? item.arguments ?? item.input;
      const args =
        typeof rawArgs === "string"
          ? (() => {
              try {
                const p: unknown = JSON.parse(rawArgs);
                return isPlainRecord(p) ? p : {};
              } catch {
                return {};
              }
            })()
          : isPlainRecord(rawArgs)
            ? rawArgs
            : {};
      actions.push({ app, command, label, args });
    }
    const title = (typeof parsed?.title === "string" && parsed.title.trim() ? parsed.title.trim() : d.title).slice(0, 200);
    const summary = (typeof parsed?.summary === "string" && parsed.summary.trim() ? parsed.summary.trim() : d.summary).slice(0, 400);
    return { kind: "plugin_actions", title, lead: summary, blocks: [], text: summary, items: [], actions };
  }

  if (d.kind === "post_article") {
    const title = (typeof parsed?.title === "string" && parsed.title.trim() ? parsed.title.trim() : d.title).slice(0, 300);
    const transcriptSlides =
      parsed?.edition === "manuscript" &&
      parsed.verbatim === true &&
      typeof parsed.slideCount === "number" &&
      Number.isSafeInteger(parsed.slideCount) &&
      parsed.slideCount > 0
        ? parsed.slideCount
        : undefined;
    const isRecapBody = parsed?.workKind === "recap" || Boolean(recapSource(d.body));
    const summary = transcriptSlides || isRecapBody || d.summary.trim() === title.trim() ? "" : d.summary;
    const explicitLead = typeof parsed?.lead === "string" ? parsed.lead.trim() : "";
    const usedSummaryAsLead = !explicitLead && Boolean(summary.trim());
    const subtitle = manuscriptSubtitle(parsed?.subtitle, title, explicitLead);
    const lead = (explicitLead || (summary.trim() === subtitle ? "" : summary)).slice(0, 2000);
    const blocks: PreviewArticleBlock[] = [];
    const usedCids = new Set<string>();

    if (Array.isArray(parsed?.blocks)) {
      for (const item of parsed.blocks) {
        if (!isPlainRecord(item)) continue;
        const kind = item.kind;
        const timeLabel =
          typeof item.timeLabel === "string" && /^\d{1,4}:\d\d(?::\d\d)?$/.test(item.timeLabel) ? item.timeLabel : undefined;
        if (kind === "divider") {
          blocks.push({ kind: "divider" });
          continue;
        }
        if (kind === "image") {
          const blob = findBlobRef(item, blobs);
          if (!blob) continue;
          const slide = typeof item.slide === "number" && Number.isSafeInteger(item.slide) && item.slide > 0 ? item.slide : undefined;
          const alt = typeof item.alt === "string" ? item.alt.trim().slice(0, 1000) : "";
          const isRoomPhoto = isRecapBody && !slide;
          const caption = isRoomPhoto
            ? undefined
            : typeof item.caption === "string" && item.caption.trim()
              ? item.caption.trim()
              : isRecapBody
                ? undefined
                : blob.alt;
          const width = item.width === "wide" ? "wide" : "column";
          usedCids.add(blob.cid);
          blocks.push({
            kind: "image",
            width,
            ...(slide ? { slide } : {}),
            ...(typeof item.cover === "boolean" ? { cover: item.cover } : {}),
            ...(timeLabel ? { timeLabel } : {}),
            ...(caption ? { caption } : {}),
            blob: alt ? { ...blob, alt } : blob,
          });
          continue;
        }
        if (kind === "heading" || kind === "paragraph" || kind === "quote") {
          const rawText = typeof item.text === "string" ? item.text : "";
          const marks = kind === "paragraph" && isRecapBold(rawText, item.marks) ? item.marks : undefined;
          const explicitText = marks ? rawText : rawText.trim();
          const rawHtml = recapBoldHtml(rawText, marks) ?? (typeof item.html === "string" ? item.html.trim() : undefined);
          const text = explicitText || (rawHtml ? htmlToPlainText(rawHtml) : "");
          if (!text) continue;
          const level = item.level === 3 ? 3 : 2;
          const cite = typeof item.cite === "string" && item.cite.trim() ? item.cite.trim() : undefined;
          blocks.push({
            kind,
            text,
            ...(marks ? { marks } : {}),
            ...(kind === "heading" ? { level } : {}),
            ...(kind === "quote" && cite ? { cite } : {}),
            ...(typeof item.slide === "number" && Number.isSafeInteger(item.slide) && item.slide > 0 ? { slide: item.slide } : {}),
            ...(kind !== "heading" && timeLabel ? { timeLabel } : {}),
          });
        }
      }
    } else if (typeof parsed?.html === "string" && parsed.html.trim()) {
      const plain = htmlToPlainText(parsed.html);
      if (plain) blocks.push({ kind: "paragraph", text: plain });
    } else if (typeof parsed?.text === "string" && parsed.text.trim()) {
      blocks.push(...paragraphsToBlocks(parsed.text));
    } else if (d.body.trim() && !parsed) {
      blocks.push(...paragraphsToBlocks(d.body));
    }

    if (!Array.isArray(parsed?.blocks)) {
      for (const blob of blobs) {
        if (!usedCids.has(blob.cid) && blob.mime.startsWith("image/")) {
          blocks.push({
            kind: "image",
            width: "column",
            blob,
            ...(blob.alt ? { caption: blob.alt } : {}),
          });
        }
      }
    }

    if (!isRecapBody && blocks.length === 0 && !usedSummaryAsLead && d.summary.trim()) {
      blocks.push({ kind: "paragraph", text: d.summary.trim() });
    }

    let finalLead = lead;
    const firstBlock = blocks[0];
    if (
      !isRecapBody &&
      finalLead.trim() !== "" &&
      firstBlock?.kind === "paragraph" &&
      firstBlock.text !== undefined &&
      firstBlock.text.trim() !== "" &&
      firstBlock.text.trim().replace(/\s+/gu, " ") === finalLead.trim().replace(/\s+/gu, " ")
    ) {
      if (blocks.length === 1 || !explicitLead) finalLead = "";
      else if (!firstBlock.marks && !firstBlock.timeLabel) blocks.shift();
    }

    return {
      kind: "post_article",
      title,
      ...(subtitle && subtitle !== finalLead ? { subtitle } : {}),
      lead: finalLead,
      blocks,
      text: "",
      ...(transcriptSlides ? { transcriptSlides } : {}),
      items: [],
      actions: [],
    };
  }

  if (d.kind === "archive_batch") {
    const items: DeliverablePreview["items"][number][] = [];
    const rawItems = parsed ? (archiveEntries(parsed) ?? [parsed]) : [];
    for (const entry of rawItems) {
      if (!isPlainRecord(entry)) continue;
      const url = typeof entry.url === "string" && /^https?:\/\//i.test(entry.url.trim()) ? entry.url.trim() : undefined;
      const itemKind =
        typeof entry.kind === "string" && isArchiveText(entry.kind)
          ? entry.kind
          : entry.kind === "link" || url !== undefined
            ? "link"
            : "text";
      const title = (typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : d.title).slice(0, 120);
      const text = typeof entry.text === "string" && entry.text.trim() ? entry.text : undefined;
      const about = typeof entry.about === "string" && entry.about.trim() ? entry.about.trim() : undefined;
      const desc = typeof entry.desc === "string" && entry.desc.trim() ? entry.desc.trim() : undefined;
      const tags = Array.isArray(entry.tags)
        ? entry.tags
            .filter((t): t is string => typeof t === "string" && t.trim() !== "")
            .map((t) => t.trim().slice(0, 40))
            .slice(0, 12)
        : [];
      items.push({
        itemKind,
        title,
        ...(url ? { url } : {}),
        ...(text ? { text } : {}),
        ...(about ? { about } : {}),
        ...(desc ? { desc } : {}),
        tags,
      });
    }
    if (items.length === 0) {
      items.push({
        itemKind: "text",
        title: d.title.slice(0, 120) || "Untitled Text",
        text: d.body.trim() ? d.body : d.summary,
        tags: [],
      });
    }
    const only = items.length === 1 ? items[0] : undefined;
    return {
      kind: "archive_batch",
      title: d.title,
      lead: typeof parsed?.lead === "string" ? parsed.lead : "",
      ...(typeof parsed?.lang === "string" ? { lang: parsed.lang } : {}),
      ...(only?.itemKind === "text" && only.text && !only.url && only.title === d.title.slice(0, 120) ? { manuscript: only.text } : {}),
      blocks: [],
      text: "",
      items,
      actions: [],
    };
  }

  if (d.kind === "bulletin_notice") {
    const rawTitle = typeof parsed?.title === "string" ? parsed.title.trim() : d.title.trim();
    const text = (
      typeof parsed?.text === "string" && parsed.text.trim()
        ? parsed.text.trim()
        : !parsed && d.body.trim()
          ? d.body.trim()
          : d.summary.trim()
    ).slice(0, 4000);
    const title = rawTitle ? rawTitle.slice(0, 80) : "";
    return {
      kind: "bulletin_notice",
      title,
      lead: "",
      blocks: [],
      text: text || rawTitle || "Notice",
      pinned: parsed?.pinned === true,
      items: [],
      actions: [],
    };
  }

  const reportTitle = (typeof parsed?.title === "string" && parsed.title.trim() ? parsed.title.trim() : d.title).slice(0, 120) || "Report";
  const reportText =
    typeof parsed?.text === "string" && parsed.text.trim()
      ? parsed.text.trim()
      : typeof parsed?.markdown === "string" && parsed.markdown.trim()
        ? parsed.markdown.trim()
        : !parsed && d.body.trim()
          ? d.body.trim()
          : parsed?.garden === true || parsed?.activity
            ? d.summary.trim()
            : "";
  return { kind: "report", title: reportTitle, lead: "", blocks: [], text: reportText, items: [], actions: [] };
}

function deliverableCleanText(d: PostDeliverableInput, preview: DeliverablePreview): string {
  if (preview.kind === "post_article") {
    const parts: string[] = [];
    if (preview.title.trim()) parts.push(preview.title.trim());
    if (preview.subtitle) parts.push(preview.subtitle);
    if (preview.lead.trim()) parts.push(preview.lead.trim());
    for (const block of preview.blocks) {
      if (block.kind === "image" || block.kind === "divider") continue;
      const blockText = (block.text ?? "").trim();
      if (!blockText) continue;
      if (block.timeLabel && !blockText.startsWith(`[${block.timeLabel}]`)) parts.push(`[${block.timeLabel}]`);
      if (block.kind === "heading") {
        parts.push(`${block.level === 3 ? "###" : "##"} ${blockText}`);
      } else if (block.kind === "quote") {
        const cleanedQuote = blockText.replace(/^[“"]+|[”"]+$/g, "").trim();
        parts.push(`“${cleanedQuote}”${block.cite ? `\n— ${block.cite}` : ""}`);
      } else {
        parts.push(blockText);
      }
    }
    return parts.join("\n\n");
  }
  if (preview.kind === "bulletin_notice") return [preview.title, preview.text].filter(Boolean).join("\n\n");
  if (preview.kind === "archive_batch") {
    if (preview.manuscript) return [d.title, preview.manuscript].join("\n\n");
    return [d.title, ...preview.items.map((it) => [it.title, it.text ?? it.desc ?? it.about ?? ""].filter(Boolean).join("\n"))]
      .filter(Boolean)
      .join("\n\n");
  }
  if (preview.kind === "plugin_actions") return [preview.title, preview.lead].filter(Boolean).join("\n\n");
  return [preview.title, preview.text].filter(Boolean).join("\n\n");
}

function collectImageMediaItems(
  deliverable: PostDeliverableInput,
  preview: DeliverablePreview,
  maxItems: number,
): ReturnType<typeof toMediaItem>[] {
  const seen = new Set<string>();
  const blobs: PostDeliverableBlobInput[] = [];
  if (preview.kind === "post_article") {
    for (const block of preview.blocks) {
      if (block.kind === "image" && block.blob && block.blob.cid && !seen.has(block.blob.cid)) {
        const effectiveMime = isSlideImageMime(block.blob.mime) ? block.blob.mime : "image/png";
        seen.add(block.blob.cid);
        blobs.push({ ...block.blob, mime: effectiveMime });
      }
    }
  }
  for (const blob of deliverable.blobs ?? []) {
    if (blob.cid && !seen.has(blob.cid) && isSlideImageMime(blob.mime)) {
      seen.add(blob.cid);
      blobs.push(blob);
    }
  }
  return blobs.slice(0, maxItems).map(toMediaItem);
}

function splitDraftText(text: string): string[] {
  const pieces: string[] = [];
  let offset = 0;
  while (text.length - offset > 5000) {
    const block = text.slice(offset, offset + 5000);
    const boundary = block.lastIndexOf("\n") + 1;
    const end = boundary > 2500 ? boundary : /[\uD800-\uDBFF]$/.test(block) ? 4999 : 5000;
    pieces.push(block.slice(0, end));
    offset += end;
    if (pieces.length >= ARTICLE_BLOCK_LIMIT) break;
  }
  pieces.push(text.slice(offset));
  return pieces;
}

function postArticleDraftSlotOf(deliverable: PostDeliverableInput): string {
  const original = parseBodyJson(deliverable.body);
  const preview = previewDeliverableForPost(deliverable);
  const blocks = preview.kind === "post_article" ? preview.blocks : [];
  const lead = preview.kind === "post_article" ? preview.lead : "";
  const explicitLang = typeof original?.lang === "string" && original.lang.trim() ? original.lang.trim() : undefined;
  const lang = detectArticleLang(blocks, lead, explicitLang);
  return original?.edition === "manuscript" || original?.verbatim === true ? `manuscript:${lang}` : lang;
}

function publicationForPostDeliverable(deliverable: PostDeliverableInput): DraftPublication | null | undefined {
  if (deliverable.kind !== "archive_batch") return;
  const preview = previewDeliverableForPost(deliverable);
  return parseDraftPublication({
    title: deliverable.title,
    markdown: preview.manuscript,
    lead: preview.lead || undefined,
    lang: preview.lang,
  });
}

function buildArticleDraft(
  deliverable: PostDeliverableInput,
  preview: DeliverablePreview,
  now: number,
  draftId: string,
  isRecap = false,
): Infer<typeof DraftSchema> {
  if (preview.kind === "post_article") {
    const blocks = preview.blocks.map((b, idx) => {
      const isRoomPhoto = isRecap && b.kind === "image" && !b.slide;
      const html = b.text && recapBoldHtml(b.text, b.marks);
      return {
        id: newKey(now + idx + 1, `blk${idx}`).slice(0, 64),
        kind: b.kind,
        ...(b.text !== undefined ? { text: b.text.slice(0, 5000) } : {}),
        ...(html ? { html } : {}),
        ...(b.level !== undefined ? { level: b.level } : {}),
        ...(b.cite !== undefined ? { cite: b.cite.slice(0, 200) } : {}),
        ...(!isRoomPhoto && b.caption !== undefined ? { caption: b.caption.slice(0, 400) } : {}),
        ...(b.width !== undefined ? { width: b.width } : {}),
        ...(b.cover !== undefined ? { cover: b.cover } : {}),
        ...(b.slide !== undefined ? { slide: b.slide } : {}),
        ...(b.timeLabel ? { timeLabel: b.timeLabel } : {}),
        ...(b.blob !== undefined
          ? { media: toMediaItem({ ...b.blob, mime: isSlideImageMime(b.blob.mime) ? b.blob.mime : "image/png" }) }
          : {}),
      };
    });
    const imageBlobs = collectImageMediaItems(deliverable, preview, 10);
    const segmentText = [preview.title, preview.lead].filter(Boolean).join("\n\n").slice(0, 5000) || deliverable.title.slice(0, 5000);
    return {
      id: draftId,
      format: "article",
      title: preview.title.slice(0, 300),
      ...(preview.subtitle ? { subtitle: preview.subtitle } : {}),
      lead: preview.lead.slice(0, 2000),
      ...(blocks.length > 0 ? { blocks } : {}),
      ...(preview.transcriptSlides ? { transcriptSlides: preview.transcriptSlides } : {}),
      segments: [
        {
          id: newKey(now, "seg0").slice(0, 64),
          text: segmentText,
          media: imageBlobs,
        },
      ],
      targets: [],
      to: [],
      channel: "zuzalu",
      insDark: false,
      insTheme: "paper",
      insCover: true,
      insFrame: "matte",
      xNumbered: false,
      caption: (preview.lead || deliverable.summary).slice(0, 2500),
      tag: "",
      pinned: false,
      updatedAt: now,
    };
  }

  const fallbackText =
    preview.kind === "bulletin_notice"
      ? [preview.title, preview.text].filter(Boolean).join("\n\n")
      : preview.kind === "report"
        ? preview.text
        : preview.kind === "plugin_actions"
          ? preview.actions.map((act) => `${act.app}.${act.command} ${JSON.stringify(act.args)}`).join("\n")
          : (preview.manuscript ?? preview.items.map((item) => [item.title, item.url, item.text].filter(Boolean).join("\n")).join("\n\n"));
  const sections =
    preview.kind === "archive_batch"
      ? splitDraftText(fallbackText || deliverable.summary)
      : [(fallbackText || deliverable.summary).slice(0, 5000)];
  return {
    id: draftId,
    format: "article",
    title: deliverable.title.slice(0, 300),
    lead: preview.kind === "archive_batch" && preview.lead ? preview.lead.slice(0, 2000) : deliverable.summary.slice(0, 1000),
    ...(preview.kind === "archive_batch" && preview.lang ? { lang: preview.lang.slice(0, 35) } : {}),
    blocks: sections.map((text, i) => ({
      id: newKey(now + i + 1, `blk${i}`).slice(0, 64),
      kind: "paragraph",
      text,
    })),
    segments: [
      {
        id: newKey(now, "seg0").slice(0, 64),
        text:
          preview.kind === "archive_batch"
            ? sections[0] || deliverable.title.slice(0, 5000)
            : (fallbackText || deliverable.title).slice(0, 5000),
        media: collectImageMediaItems(deliverable, preview, 10),
      },
    ],
    targets: [],
    to: [],
    channel: "zuzalu",
    insDark: false,
    insTheme: "paper",
    insCover: true,
    insFrame: "matte",
    xNumbered: false,
    caption: deliverable.summary.slice(0, 2500),
    tag: "",
    pinned: false,
    updatedAt: now,
  };
}

function buildPostNoteBody(deliverable: PostDeliverableInput, preview: DeliverablePreview) {
  const original = parseBodyJson(deliverable.body);
  if (!original) return undefined;
  if (preview.kind === "bulletin_notice" || preview.kind === "report") {
    const source = original.text ?? original.markdown;
    if (typeof source !== "string" || !source.trim() || source.trim() !== preview.text) return undefined;
    if (typeof original.title === "string" && original.title.trim() && original.title.trim() !== preview.title) return undefined;
  }
  const text =
    preview.kind === "plugin_actions"
      ? preview.actions.map((action) => `${action.app}.${action.command} ${JSON.stringify(action.args)}`).join("\n")
      : preview.kind === "archive_batch"
        ? preview.items.map((item) => [item.title, item.url, item.text].filter(Boolean).join("\n")).join("\n\n")
        : deliverableCleanText(deliverable, preview);
  if (!text.trim()) return undefined;
  const media = collectImageMediaItems(deliverable, preview, 20);
  const body = { text, segments: [text.slice(0, 5000)], ...(media.length ? { media } : {}) };
  return PostNotes.fits(body) ? body : undefined;
}

export function inspectPostDeliverable(args: InspectPostDeliverableInput): ActionOutcome<InspectPostDeliverableResult> {
  const { target, deliverable } = args;
  const preview = previewDeliverableForPost(deliverable);
  if (target === "post_note") {
    const body = buildPostNoteBody(deliverable, preview);
    if (!body) {
      return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Review the complete draft before publishing." } };
    }
    return { ok: true, data: { inspection: { standalone: false, slidePages: [] } } };
  }

  if (deliverable.kind === "post_article") {
    if (preview.blocks.length > ARTICLE_BLOCK_LIMIT || preview.blocks.some((b) => (b.text?.length ?? 0) > 5000)) {
      return {
        ok: false,
        error: { code: "invalid", retryable: false, messageKey: "Split the article into shorter sections before saving it to Post." },
      };
    }
    return { ok: true, data: { inspection: { standalone: false, slot: postArticleDraftSlotOf(deliverable), slidePages: [] } } };
  }

  const publication = publicationForPostDeliverable(deliverable);
  if (publication === null || (publication && publication.blocks.length > ARTICLE_BLOCK_LIMIT)) {
    return invalidPublicationOutcome();
  }
  return {
    ok: true,
    data: {
      inspection: {
        standalone: Boolean(publication),
        slidePages: publication ? [...publication.pages] : [],
      },
    },
  };
}

async function resolveEventHappening(
  store: AppServices["store"],
  view: CityView,
  cityDid: string,
  eventRef: string,
  sharedEvents?: Source<unknown> | Readonly<Record<string, Source<unknown>>>,
): Promise<Happening | undefined> {
  const shared = domainCalendarOf(sharedEvents);
  const sharedSnap = shared?.getSnapshot();
  if (sharedSnap?.ready) {
    const direct = sharedSnap.happenings.find((h) => h.ref === eventRef);
    if (direct) return direct;
  }
  const unit = eventHeldUnit(cityDid, "post.adopt-events");
  const slices = await Promise.all(unit.reads.map((q) => store.query(q)));
  const held = slices.flat();
  if (!held.length) return undefined;
  const v02 = v02FromHeld(held, cityDid);
  const target = v02.here(eventRef);
  return calendarFromHeld(held, view, v02).find((h) => h.ref === target || h.ref === eventRef);
}

function buildRecapSpeakers(opts: {
  readonly view: CityView;
  readonly event?: Happening | undefined;
  readonly deckCreators?: readonly Creator[] | undefined;
  readonly explicitSpeakers?: readonly string[] | undefined;
}): readonly Creator[] {
  const { view, event, deckCreators, explicitSpeakers } = opts;
  const explicit = recapSpeakerCredits(explicitSpeakers, view);
  const performers = event && eventCredits(event.body.agenda ?? [], event.hosts ?? [event.host]).performer;
  const deck = deckCreators?.filter((person) => classifyCreatorRole(person.roleName) === "speaker");
  const resolved = resolveRecapCredits(
    explicit.length ? { creator: explicit } : {},
    deck?.length ? { creator: deck } : undefined,
    performers,
    view,
  );
  return CreatorList.is(resolved.creator) ? resolved.creator : [];
}

interface PostArticleMeta {
  readonly isVerbatim: boolean;
  readonly workKind?: "recap" | "article";
  readonly lang?: string;
  readonly eventRef?: string;
  readonly speakers?: readonly string[];
  readonly recap?: ReturnType<typeof recapSource>;
}

function extractPostArticleMeta(d: PostDeliverableInput): PostArticleMeta {
  if (d.kind !== "post_article") return { isVerbatim: false };
  const parsed = parseBodyJson(d.body);
  const embeddedRecap = recapSource(d.body);
  const lang = typeof parsed?.lang === "string" && parsed.lang.length <= 35 ? normalizeArticleLang(parsed.lang) : undefined;
  const explicitWorkKind = parsed?.workKind === "recap" || parsed?.workKind === "article" ? parsed.workKind : undefined;
  const workKind = explicitWorkKind ?? (embeddedRecap ? "recap" : undefined);
  const rawEventRef =
    typeof parsed?.eventRef === "string" && parsed.eventRef.trim()
      ? parsed.eventRef.trim()
      : typeof parsed?.event === "string" && parsed.event.trim()
        ? parsed.event.trim()
        : undefined;
  const eventRef = rawEventRef ?? (workKind !== "article" ? embeddedRecap?.event : undefined);
  const speakers =
    typeof parsed?.speaker === "string" && parsed.speaker.trim()
      ? [parsed.speaker.trim().slice(0, 160)]
      : Array.isArray(parsed?.speakers)
        ? parsed.speakers
            .filter((s): s is string => typeof s === "string" && s.trim() !== "")
            .map((s) => s.trim().slice(0, 160))
            .slice(0, 12)
        : undefined;
  const isVerbatim = parsed?.edition === "manuscript" || parsed?.verbatim === true;
  return {
    isVerbatim,
    ...(workKind ? { workKind } : {}),
    ...(lang ? { lang } : {}),
    ...(eventRef ? { eventRef } : {}),
    ...(speakers && speakers.length > 0 ? { speakers } : {}),
    ...(embeddedRecap && workKind !== "article" ? { recap: embeddedRecap } : {}),
  };
}

export async function adoptPostDeliverable(
  ctx: PostDeliverableCtx,
  args: AdoptPostDeliverableInput,
  onDraftSaved?: (draft: PostDraft) => void,
): Promise<ActionOutcome<AdoptPostDeliverableResult>> {
  const cityView = ctx.city.now();
  const me = cityView.me ?? "";
  const cityDid = cityView.did;
  if (!me || !cityDid) {
    return { ok: false, error: { code: "forbidden", retryable: false, messageKey: "Sign in to use Assistant." } };
  }

  const { target, deliverable, prefix } = args;
  const preview = previewDeliverableForPost(deliverable);

  if (target === "post_note") {
    if (cityView.closed !== undefined) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          retryable: false,
          messageKey: "This city is closed to new records.",
          nextStep: "Save to Post drafts locally instead.",
        },
      };
    }
    const body = buildPostNoteBody(deliverable, preview);
    if (!body) return invalidPublicationOutcome();
    if (args.priorKeys && args.priorKeys.length !== 1) return writeConflictOutcome();
    const recordKey = args.priorKeys?.[0] ?? prefix;
    const digest = hashCommandInput({ body });
    const held = await ctx.store.query({ type: PostNotes.type, by: me, key: recordKey, to: cityDid, limit: 2 });
    if (held.length) {
      if (held.length !== 1 || hashCommandInput({ body: held[0]?.body }) !== digest) return reviewWriteOutcome();
    } else {
      if (args.recovering || args.hasPrior) return reviewWriteOutcome();
      try {
        await PostNotes.put(ctx.store, { key: recordKey, to: cityDid, body });
      } catch {
        return reviewWriteOutcome();
      }
    }
    return { ok: true, data: { keys: [recordKey], standalone: false } };
  }

  if (deliverable.kind === "post_article") {
    if (preview.blocks.length > ARTICLE_BLOCK_LIMIT || preview.blocks.some((b) => (b.text?.length ?? 0) > 5000)) {
      return {
        ok: false,
        error: { code: "invalid", retryable: false, messageKey: "Split the article into shorter sections before saving it to Post." },
      };
    }
  }

  const publication = publicationForPostDeliverable(deliverable);
  if (publication === null || (publication && publication.blocks.length > ARTICLE_BLOCK_LIMIT)) {
    return invalidPublicationOutcome();
  }
  const figures = args.slideFigures ?? [];
  if (publication && figures.length !== publication.pages.length) {
    return {
      ok: false,
      error: {
        code: "invalid",
        retryable: true,
        messageKey: "Couldn’t save all the illustrations. Check the attached PDF and try again.",
      },
    };
  }

  const postArticleSlot = deliverable.kind === "post_article" ? (args.slot ?? postArticleDraftSlotOf(deliverable)) : undefined;
  const draftKey =
    postArticleSlot !== undefined
      ? `demos-${hashCommandInput({ cityDid, me, job: args.job, target: "post_draft", lang: postArticleSlot }).slice(-32)}`
      : prefix;

  let isRecap = false;
  let postMetaPatch: {
    readonly workKind?: "recap" | "article";
    readonly lang?: string;
    readonly event?: string;
    readonly from?: readonly string[];
    readonly creator?: readonly Creator[];
    readonly agent?: readonly AgentContribution[];
  } = {};

  if (deliverable.kind === "post_article") {
    const routineSource = args.routineSource ? recapSource(args.routineSource) : undefined;
    const meta = extractPostArticleMeta(deliverable);
    isRecap =
      !meta.isVerbatim &&
      (meta.workKind === "recap" ? true : meta.workKind === "article" ? false : Boolean(args.hasRoutineRecap || routineSource));
    const activeRecap = isRecap ? (routineSource ?? meta.recap) : undefined;
    const eventRef = isRecap ? (activeRecap?.event ?? meta.eventRef) : undefined;
    const langPatch = postArticleSlot && !postArticleSlot.startsWith("manuscript:") ? { lang: postArticleSlot.slice(0, 35) } : {};
    const contribution: AgentContribution = args.agent?.[0] ?? { name: "Demos", roleName: "Drafting" };
    if (isRecap) {
      const [decks, happening] = eventRef
        ? await Promise.all([
            DeckMaterials.list(ctx.store, { to: cityDid }),
            resolveEventHappening(ctx.store, cityView, cityDid, eventRef, ctx["domain.events"]),
          ])
        : [[], undefined];
      const matchedDeck = eventRef ? decks.find((d) => d.body.private !== true && d.body.event === eventRef) : undefined;
      const creators = buildRecapSpeakers({
        view: cityView,
        event: happening,
        deckCreators: matchedDeck?.body.creator,
        explicitSpeakers: meta.speakers,
      });
      postMetaPatch = {
        workKind: "recap",
        agent: [contribution],
        ...langPatch,
        ...(eventRef ? { event: eventRef } : {}),
        ...(activeRecap?.from.length ? { from: [...activeRecap.from] } : {}),
        ...(creators.length > 0 ? { creator: [...creators] } : {}),
      };
    } else {
      postMetaPatch = {
        workKind: "article",
        agent: [contribution],
        ...langPatch,
        ...(isCreatorDid(me) && !isCitySelfCredit({ did: me }, cityView)
          ? { creator: [{ did: me, roleName: CREATOR_ROLE_LABELS.author }] }
          : {}),
      };
    }
  }

  const existingDraft = (await DraftStore.list(ctx.data)).find((row) => row.key === draftKey);
  const baseNow = args.now ?? ctx.clock.now();
  const draftNow = !args.recovering && existingDraft ? Math.max(baseNow, existingDraft.value.updatedAt + 1) : baseNow;
  const base = buildArticleDraft(deliverable, preview, draftNow, draftKey, isRecap);
  const value: Infer<typeof DraftSchema> = publication
    ? {
        ...base,
        ...postMetaPatch,
        title: publication.title,
        ...(publication.article.subtitle ? { subtitle: publication.article.subtitle } : {}),
        lead: publication.lead,
        caption: publication.lead,
        blocks: publicationArticleBlocks(publication, figures).map((b, i) => ({ ...b, id: newKey(draftNow + i + 1, `blk${i}`) })),
        segments: [{ id: newKey(draftNow, "seg0"), text: publication.lead || publication.title, media: [] }],
      }
    : { ...base, ...postMetaPatch };

  if (!DraftSchema.is(value)) return invalidPublicationOutcome();
  if ((value.blocks?.length ?? 0) > ARTICLE_BLOCK_LIMIT) {
    return {
      ok: false,
      error: { code: "invalid", retryable: false, messageKey: "Split the article into shorter sections before saving it to Post." },
    };
  }
  if (args.recovering) {
    if (!existingDraft || hashCommandInput({ value: existingDraft.value }) !== hashCommandInput({ value })) return reviewWriteOutcome();
  } else {
    await DraftStore.put(ctx.data, draftKey, value);
    onDraftSaved?.(hydrateDraft(value));
  }

  return { ok: true, data: { keys: [draftKey], standalone: Boolean(publication) } };
}
