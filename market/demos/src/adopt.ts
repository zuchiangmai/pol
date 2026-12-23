import {
  type ActionOutcome,
  type AgentContribution,
  type AppServices,
  ARCHIVE_TEXT_LIMIT,
  type ArchivePublication,
  CREATOR_ROLE_LABELS,
  type Creator,
  cleanManuscript,
  creatorFields,
  type DeckArticle,
  DeckArticles,
  DeckMaterials,
  detectArticleLang,
  FileMaterials,
  hashCommandInput,
  isCitySelfCredit,
  isCreatorDid,
  local,
  type Manuscript,
  type ManuscriptPara,
  Materials,
  newKey,
  normalizeManuscriptInline,
  RECAP_SUBTITLE_MAX,
  type RecapSource,
  type RecordType,
  recapArticles,
  recapBlockId,
  recapBoldHtml,
  recapSource,
  record,
  s,
} from "@pol/app-kit";
import type { CityView } from "@pol/contract/city";
import { blobRef, utf8, type ValueMap } from "@pol/zu";
import { buildRecapCreators, compileRecapArticle, draftAgentCredit, resolveEventHappeningFromStore } from "./archive-recap.ts";
import {
  type AdoptTarget,
  archiveEntries,
  type DemosBlobItem,
  type DemosDeliverable,
  type DemosReceipt,
  type DemosScope,
  type DemosTaskDetail,
  defaultTargetFor,
  deliverableToCleanArticleText,
  isAdoptTarget,
  isAgentRole,
  isDeliverableKind,
  isDemosReceiptTarget,
  isPlainRecord,
  isRecapPostArticle,
  parseBodyJson,
  postArticleMetaOf,
  previewDeliverable,
} from "./model.ts";
import { type DemosOutboxMeta, reviewWrite, submitDeviceWrite, writeConflict } from "./outbox-sync.ts";
import { articleBlocks, imageDimensions, type Publication, prepareFigures, publicationFor, type SlideSource } from "./publication.ts";
import { savedTimeoutDraft } from "./recovery.ts";
import { HISTORY_VERSION, LOCAL_RECEIPTS_STORE_TYPE } from "./storage.ts";
import { actionReceiptKey, Receipts, receiptKeyOf } from "./units.ts";

export { LOCAL_RECEIPTS_STORE_TYPE } from "./storage.ts";

function serializeLocalReceipt(receipt: DemosReceipt, cityDid: string): ValueMap {
  return {
    historyVersion: HISTORY_VERSION,
    cityDid,
    key: receipt.key,
    cid: receipt.cid,
    by: receipt.by,
    at: receipt.at,
    job: receipt.job,
    deliverableId: receipt.deliverableId,
    ...(receipt.bot !== undefined ? { bot: receipt.bot } : {}),
    role: receipt.role,
    scope: receipt.scope,
    kind: receipt.kind,
    target: receipt.target,
    title: receipt.title,
    ...(receipt.outcome ? { outcome: receipt.outcome } : {}),
    targetKeys: [...receipt.targetKeys],
  };
}

export function parseStoredLocalReceipt(key: string, value: ValueMap): DemosReceipt | undefined {
  if (key.startsWith("operation.") || typeof value.requestId === "string") return undefined;
  const recKey = typeof value.key === "string" && value.key.trim() ? value.key.trim() : key;
  const job = typeof value.job === "string" ? value.job.trim() : "";
  const deliverableId = typeof value.deliverableId === "string" ? value.deliverableId.trim() : "";
  if (!recKey || !job || !deliverableId) return undefined;
  const role = isAgentRole(value.role) ? value.role : "general";
  const kind = isDeliverableKind(value.kind) ? value.kind : "report";
  const target = isDemosReceiptTarget(value.target) ? value.target : "post_draft";
  const targetKeys = Array.isArray(value.targetKeys)
    ? value.targetKeys.filter((k): k is string => typeof k === "string" && k.trim() !== "").slice(0, 40)
    : [];
  const bot = typeof value.bot === "string" && value.bot.trim() ? value.bot.trim() : undefined;
  const scope: DemosScope = value.scope === "self" ? "self" : "city";
  return {
    key: recKey,
    cid: typeof value.cid === "string" && value.cid.trim() ? value.cid.trim() : `local:${recKey}`,
    by: typeof value.by === "string" ? value.by : "",
    at: Number(value.at ?? 0),
    pending: false,
    job,
    deliverableId,
    ...(bot !== undefined ? { bot } : {}),
    role,
    scope,
    kind,
    target,
    title: typeof value.title === "string" && value.title.trim() ? value.title : "Deliverable",
    ...(value.outcome === "partial" || value.outcome === "waiting" || value.outcome === "declined" ? { outcome: value.outcome } : {}),
    targetKeys,
  };
}

const PostMediaSchema = s.object({
  cid: s.string(200),
  mime: s.string(80),
  alt: s.optional(s.string(1000)),
  width: s.optional(s.int()),
  height: s.optional(s.int()),
  origin: s.optional(s.oneOf("local", "pod", "archive")),
  size: s.optional(s.int()),
});

const PostSegmentSchema = s.object({
  id: s.string(64),
  text: s.string(5000),
  media: s.array(PostMediaSchema, 10),
});

const PostTargetSchema = s.object({
  platform: s.oneOf("bsky", "farcaster", "x", "ins", "fb", "threads"),
  owner: s.oneOf("me", "city", "delegated"),
  holder: s.optional(s.string(256)),
  account: s.string(200),
});

const postBlockLimit = 360;
const PostArticleBlockSchema = s.object({
  cover: s.optional(s.boolean()),
  timeLabel: s.optional(s.string(32)),
  slide: s.optional(s.int()),
  id: s.string(64),
  kind: s.oneOf("heading", "paragraph", "quote", "image", "divider"),
  text: s.optional(s.string(5000)),
  html: s.optional(s.string(12000)),
  level: s.optional(s.int()),
  media: s.optional(PostMediaSchema),
  width: s.optional(s.oneOf("column", "wide")),
  caption: s.optional(s.string(400)),
  cite: s.optional(s.string(200)),
});

const PostDraftSchema = s.object({
  ...creatorFields,
  id: s.string(64),
  workKind: s.optional(s.oneOf("recap", "article", "transcript", "text")),
  format: s.optional(s.oneOf("short", "article")),
  lang: s.optional(s.string(35)),
  title: s.optional(s.string(300)),
  subtitle: s.optional(s.text(RECAP_SUBTITLE_MAX)),
  lead: s.optional(s.string(2000)),
  transcriptSlides: s.optional(s.int()),
  blocks: s.optional(s.array(PostArticleBlockSchema, postBlockLimit)),
  segments: s.array(PostSegmentSchema, 25),
  targets: s.array(s.oneOf("bsky", "farcaster", "x", "ins", "fb", "threads", "garden"), 7),
  to: s.optional(s.array(PostTargetSchema, 20)),
  channel: s.string(64),
  insDark: s.boolean(),
  insTheme: s.optional(s.oneOf("paper", "noir", "sand", "emerald")),
  insCover: s.optional(s.boolean()),
  insFrame: s.optional(s.oneOf("matte", "crop")),
  xNumbered: s.optional(s.boolean()),
  caption: s.string(2500),
  tag: s.string(40),
  pinned: s.boolean(),
  updatedAt: s.int(),
  event: s.optional(s.string(600)),
  from: s.optional(s.array(s.string(600), 60)),
});

const PostDraftStore = local("post/draft", PostDraftSchema);

const PostNoteBodySchema = s.object({
  text: s.optional(s.string(100_000)),
  segments: s.array(s.string(5000), 60),
  media: s.optional(s.array(PostMediaSchema, 80)),
});

const PostNotes = record("post/note", PostNoteBodySchema);

const BulletinNoticeBodySchema = s.object({
  title: s.optional(s.text(80)),
  text: s.string(4000),
  pinned: s.optional(s.boolean()),
});

const BulletinNotices = record("notice/post", BulletinNoticeBodySchema);

export interface AdoptResult {
  readonly adopted: true;
  readonly job: string;
  readonly deliverableId: string;
  readonly target: AdoptTarget;
  readonly keys: readonly string[];
  readonly receiptKey?: string;
}

function toMediaItem(b: DemosBlobItem): {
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

function collectImageMediaItems(
  deliverable: DemosDeliverable,
  preview: ReturnType<typeof previewDeliverable>,
  maxItems: number,
): ReturnType<typeof toMediaItem>[] {
  const seen = new Set<string>();
  const blobs: DemosBlobItem[] = [];
  if (preview.kind === "post_article") {
    for (const block of preview.blocks) {
      if (block.kind === "image" && block.blob && block.blob.cid && !seen.has(block.blob.cid)) {
        const effectiveMime = isSlideImageMime(block.blob.mime) ? block.blob.mime : "image/png";
        seen.add(block.blob.cid);
        blobs.push({ ...block.blob, mime: effectiveMime });
      }
    }
  }
  for (const blob of deliverable.blobs) {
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
    if (pieces.length >= postBlockLimit) break;
  }
  pieces.push(text.slice(offset));
  return pieces;
}

function postArticleDraftSlotOf(deliverable: DemosDeliverable): string {
  const original = parseBodyJson(deliverable.body);
  const preview = previewDeliverable(deliverable);
  const blocks = preview.kind === "post_article" ? preview.blocks : [];
  const lead = preview.kind === "post_article" ? preview.lead : "";
  const explicitLang = typeof original?.lang === "string" && original.lang.trim() ? original.lang.trim() : undefined;
  const lang = detectArticleLang(blocks, lead, explicitLang);
  return original?.edition === "manuscript" || original?.verbatim === true ? `manuscript:${lang}` : lang;
}

function buildArticleDraft(
  deliverable: DemosDeliverable,
  now: number,
  draftId: string,
  isRecap = false,
): {
  readonly draftId: string;
  readonly value: Parameters<typeof PostDraftStore.put>[2];
} {
  const preview = previewDeliverable(deliverable);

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
      draftId,
      value: {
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
      },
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
    draftId,
    value: {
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
    },
  };
}

function prepareTarget<T>(destination: RecordType<T>, body: T, key?: string) {
  return {
    ...(key !== undefined ? { key } : {}),
    type: destination.type,
    valid: destination.fits(body),
    digest: hashCommandInput({ body }),
    write: (store: AppServices["store"], recordKey: string, to: string) => destination.put(store, { key: recordKey, to, body }),
  };
}

type PreparedTarget = {
  readonly key?: string;
  readonly type: string;
  readonly valid: boolean;
  readonly digest: string;
  readonly write: (store: AppServices["store"], recordKey: string, to: string) => Promise<void>;
};

interface StandalonePostArticleSpec {
  readonly workKind: "recap" | "article";
  readonly eventRef?: string;
  readonly speakers?: readonly string[];
  readonly recapSource?: RecapSource;
  readonly title: string;
  readonly subtitle?: string;
  readonly lead: string;
  readonly lang: string;
  readonly coverIndex?: number;
  readonly images: readonly {
    readonly index: number;
    readonly cid: string;
    readonly mime: string;
    readonly size: number;
    readonly caption: string;
  }[];
  readonly sections: readonly {
    readonly title: string;
    readonly paragraphs: readonly (
      | { readonly kind?: "sub" | "quote"; readonly text: string; readonly marks?: ManuscriptPara["marks"]; readonly cite?: string }
      | { readonly kind: "figure"; readonly text: string; readonly imageIndex: number; readonly alt?: string }
    )[];
  }[];
}

function standalonePostArticleOf(deliverable: DemosDeliverable): StandalonePostArticleSpec | undefined {
  if (deliverable.kind !== "post_article") return undefined;
  const original = parseBodyJson(deliverable.body);
  if (!original || original.edition === "manuscript" || original.verbatim === true) return undefined;
  const preview = previewDeliverable(deliverable);
  if (preview.kind !== "post_article" || preview.blocks.length > postBlockLimit) return undefined;
  const meta = postArticleMetaOf(deliverable);
  const workKind: "recap" | "article" = meta.workKind === "recap" ? "recap" : "article";
  const title = preview.title.trim().replace(/\s+/gu, " ").slice(0, 300);
  if (!title) return undefined;
  let lead = preview.lead.trim().replace(/\s+/gu, " ").slice(0, 4000);
  const explicitLang = typeof original.lang === "string" && original.lang.trim() ? original.lang.trim() : undefined;
  const lang = detectArticleLang(preview.blocks, lead, explicitLang);
  const images: { index: number; cid: string; mime: string; size: number; caption: string }[] = [];
  const imageByCid = new Map<string, number>();
  let coverIndex: number | undefined;
  const ensureImage = (blob: DemosBlobItem, caption: string): number | undefined => {
    if (!blob.cid || blob.size <= 0) return undefined;
    const existing = imageByCid.get(blob.cid);
    if (existing !== undefined) return existing;
    const mime = (isSlideImageMime(blob.mime) ? blob.mime : "image/png").slice(0, 80);
    const idx = images.length;
    images.push({
      index: idx,
      cid: blob.cid.slice(0, 200),
      mime,
      size: Math.max(1, Math.round(blob.size)),
      caption: (caption || blob.alt || title).slice(0, 120),
    });
    imageByCid.set(blob.cid, idx);
    return idx;
  };
  type DraftPara =
    | { kind?: "sub" | "quote"; text: string; marks?: ManuscriptPara["marks"]; cite?: string }
    | { kind: "figure"; text: string; imageIndex: number; alt?: string };
  const sections: { title: string; paragraphs: DraftPara[] }[] = [];
  const isSourceUrl = (value: string | undefined) => /^https?:\/\/\S+$/iu.test(value?.trim() ?? "");
  for (const [idx, block] of preview.blocks.entries()) {
    if (block.kind === "divider") continue;
    const inline = normalizeManuscriptInline(block.text ?? "", block.marks);
    const text = inline.text;
    if (text && text.length > 4000) return undefined;
    if (block.kind === "image") {
      if (!block.blob) return undefined;
      const isRoomPhoto = workKind === "recap" && !block.slide;
      const caption = isRoomPhoto ? "" : (block.caption?.trim().replace(/\s+/gu, " ") ?? "");
      const imgIdx = ensureImage(block.blob, caption);
      if (imgIdx === undefined) return undefined;
      if (block.cover && coverIndex === undefined) {
        coverIndex = imgIdx;
        continue;
      }
      let section = sections.at(-1);
      if (!section) {
        section = { title: lang.startsWith("zh") ? "引言" : "Introduction", paragraphs: [] };
        sections.push(section);
      }
      section.paragraphs.push({
        kind: "figure",
        text: caption.slice(0, 400),
        ...(block.blob.alt ? { alt: block.blob.alt } : {}),
        imageIndex: imgIdx,
      });
      continue;
    }
    if (
      !lead &&
      !inline.marks &&
      block.kind === "paragraph" &&
      text &&
      !isSourceUrl(text) &&
      sections.length === 0 &&
      preview.blocks
        .slice(idx + 1)
        .some((next) => next.kind === "quote" || (next.kind === "paragraph" && Boolean(next.text?.trim()) && !isSourceUrl(next.text)))
    ) {
      lead = text;
      continue;
    }
    if (block.kind === "heading" && text) {
      if (text.length > 200) return undefined;
      const section = sections.at(-1);
      const before =
        section && sections.length === 1 && section.paragraphs.every((p) => p.kind === "figure") ? sections.pop()?.paragraphs : undefined;
      const isSub = block.level === 3 && Boolean(section);
      if (!isSub && (before || !section || section.paragraphs.some((p) => p.kind !== "figure"))) {
        sections.push({ title: text, paragraphs: before ?? [] });
      } else if (section) {
        section.paragraphs.push({ kind: "sub", text });
      }
      continue;
    }
    if (!text) continue;
    let section = sections.at(-1);
    if (!section) {
      section = { title: lang.startsWith("zh") ? "引言" : "Introduction", paragraphs: [] };
      sections.push(section);
    }
    if (block.kind === "quote") {
      const cite = block.cite?.trim().replace(/\s+/gu, " ").slice(0, 200);
      section.paragraphs.push({ kind: "quote", text, ...(cite ? { cite } : {}) });
    } else {
      section.paragraphs.push(inline);
    }
  }
  if (!sections.length || sections.some((sec) => !sec.paragraphs.some((p) => p.kind !== "figure"))) return undefined;
  return {
    workKind,
    ...(meta.eventRef ? { eventRef: meta.eventRef } : {}),
    ...(meta.speakers?.length ? { speakers: meta.speakers } : {}),
    ...(meta.recap ? { recapSource: meta.recap } : {}),
    title,
    ...(preview.subtitle ? { subtitle: preview.subtitle } : {}),
    lead,
    lang,
    ...(coverIndex !== undefined ? { coverIndex } : {}),
    images,
    sections,
  };
}

async function storeArticleJson(
  files: AppServices["files"] | undefined,
  lang: string,
  manuscript: Manuscript,
): Promise<{ readonly cid: string; readonly size: number; readonly blob: ReturnType<typeof blobRef> } | undefined> {
  const bytes = utf8(JSON.stringify({ lang, ...manuscript }));
  if (files) {
    const kept = await files.put(bytes, "application/json").catch(() => undefined);
    if (!kept) return undefined;
    return { cid: kept.cid, size: kept.size, blob: kept.ref };
  }
  const ref = blobRef(bytes, "application/json");
  return { cid: ref.ref.toString(), size: bytes.length, blob: ref };
}

async function buildPublicationArticleTargets(opts: {
  readonly publication: Publication;
  readonly figures: ArchivePublication["figures"];
  readonly city: CityView;
  readonly files: AppServices["files"] | undefined;
  readonly me: string;
  readonly prefix: string;
}): Promise<PreparedTarget[] | undefined> {
  const { publication, figures, city, files, me, prefix } = opts;
  const captionBySlide = new Map<number, string>();
  for (const b of publication.blocks) {
    if (b.kind === "image" && b.slide && b.caption && !captionBySlide.has(b.slide)) {
      captionBySlide.set(b.slide, b.caption);
    }
  }
  const figKeyBySlide = new Map<number, string>();
  const figureTargets: PreparedTarget[] = [];
  const fromRefs: string[] = [];
  for (const fig of figures) {
    const figKey = `${prefix}-fig-${fig.slide}`;
    figKeyBySlide.set(fig.slide, figKey);
    fromRefs.push(`${me}~${figKey}`);
    figureTargets.push(
      prepareTarget(
        FileMaterials,
        {
          kind: "image",
          title: (captionBySlide.get(fig.slide) || publication.title).slice(0, 120),
          w: fig.w,
          h: fig.h,
          file: {
            cid: fig.cid,
            type: fig.type,
            size: fig.size,
            blob: fig.blob,
          },
        },
        figKey,
      ),
    );
  }
  const sections = publication.article.sections.map((sec) => ({
    slide: 0,
    t: 0,
    ...(sec.title ? { title: sec.title } : {}),
    paragraphs: sec.paragraphs.map((p): ManuscriptPara => {
      if (p.kind === "figure" && p.slide) {
        const figKey = figKeyBySlide.get(p.slide);
        return {
          t: 0,
          kind: "figure",
          text: p.text,
          ...(p.alt ? { alt: p.alt } : {}),
          ...(figKey ? { photo: recapBlockId(`${me}~${figKey}`) } : { slide: p.slide }),
        };
      }
      return {
        t: 0,
        text: p.text,
        ...(p.kind ? { kind: p.kind } : {}),
        ...(p.marks?.length ? { marks: p.marks } : {}),
        ...(p.cite ? { cite: p.cite } : {}),
      };
    }),
  }));
  const cleaned = cleanManuscript({
    title: publication.title.slice(0, 200),
    ...(publication.article.subtitle ? { subtitle: publication.article.subtitle } : {}),
    ...(publication.lead ? { lead: publication.lead } : {}),
    sections,
  });
  if (!cleaned) return undefined;
  const stored = await storeArticleJson(files, publication.lang, cleaned);
  if (!stored) return undefined;
  const firstFig = figures[0];
  const body: DeckArticle = {
    kind: "article",
    work: `article-${prefix.slice(6)}`,
    title: publication.title.slice(0, 300),
    ...(publication.lead ? { about: publication.lead.slice(0, 1000) } : {}),
    ...(fromRefs.length > 0 ? { from: fromRefs } : {}),
    ...(firstFig
      ? {
          cover: {
            cid: firstFig.cid,
            type: firstFig.type,
            size: firstFig.size,
            w: firstFig.w,
            h: firstFig.h,
            blob: firstFig.blob,
          },
        }
      : {}),
    ...(isCreatorDid(me) && !isCitySelfCredit({ did: me }, city) ? { creator: [{ did: me, roleName: CREATOR_ROLE_LABELS.author }] } : {}),
    lang: publication.lang,
    file: stored.cid,
    size: stored.size,
    blob: stored.blob,
  };
  return [prepareTarget(DeckArticles, body, prefix), ...figureTargets];
}

async function buildStandalonePostArticleTargets(opts: {
  readonly spec: StandalonePostArticleSpec;
  readonly contribution: AgentContribution;
  readonly deliverable: DemosDeliverable;
  readonly store: AppServices["store"];
  readonly city: CityView;
  readonly files: AppServices["files"] | undefined;
  readonly me: string;
  readonly prefix: string;
}): Promise<PreparedTarget[] | undefined> {
  const { spec, deliverable, store, city, files, me, prefix } = opts;
  if (spec.workKind === "recap" && spec.recapSource) {
    const source = spec.recapSource;
    const articles = recapArticles([deliverable], source);
    const matched = articles?.[0];
    const compiled = matched ? compileRecapArticle(source, { ...matched, title: spec.title, lead: spec.lead }, spec.lang) : undefined;
    if (compiled && matched) {
      const [decks, existingFiles, happening] = await Promise.all([
        DeckMaterials.list(store, { to: city.did }),
        FileMaterials.list(store, { to: city.did }),
        resolveEventHappeningFromStore(store, city, city.did, source.event),
      ]);
      const publicDecks = decks.filter((d) => d.body.private !== true);
      const matchedDeck =
        (compiled.slides ? publicDecks.find((d) => `${d.by}~${d.key}` === compiled.slides) : undefined) ??
        publicDecks.find(
          (d) =>
            d.body.event === source.event &&
            ((d.body.take !== undefined && d.body.take === compiled.recording) ||
              (source.presentation !== undefined && d.body.files[0]?.cid === source.presentation) ||
              (source.presentationFile !== undefined && d.body.files[0]?.cid === source.presentationFile.cid)),
        );
      const publicFiles = existingFiles.filter((f) => f.body.private !== true);
      const matchedSlideFile =
        (compiled.slides ? publicFiles.find((f) => `${f.by}~${f.key}` === compiled.slides)?.body.file : undefined) ??
        (source.presentationFile ? publicFiles.find((f) => f.body.file.cid === source.presentationFile?.cid)?.body.file : undefined) ??
        (source.presentation ? publicFiles.find((f) => f.body.file.cid === source.presentation)?.body.file : undefined);
      const resolvedSlides =
        matchedSlideFile ??
        (source.presentationFile
          ? {
              cid: source.presentationFile.cid,
              type: source.presentationFile.mime,
              size: source.presentationFile.size,
              ...(source.presentationFile.name ? { name: source.presentationFile.name } : {}),
            }
          : matchedDeck?.body.files.length === 1
            ? matchedDeck.body.files[0]
            : undefined);
      const hasSlides =
        Boolean(resolvedSlides) ||
        Boolean(matchedDeck) ||
        Boolean(source.presentation) ||
        source.pictures.some((p) => p.slide !== undefined && p.slide > 0) ||
        compiled.promotedSlides.length > 0;
      const maxReferencedSlide = compiled.manuscript.sections.reduce(
        (max, sec) => Math.max(max, sec.slide, ...sec.paragraphs.map((p) => p.slide ?? 0)),
        0,
      );
      const rawPages = Math.max(matched.slideCount ?? 0, source.slideCount ?? 0, matchedDeck?.body.pages ?? 0, maxReferencedSlide);
      const resolvedPages = hasSlides && rawPages > 0 ? Math.min(rawPages, 2000) : undefined;
      let resolvedCover: DeckArticle["cover"];
      if (compiled.cover) {
        const coverFile = publicFiles.find((f) => `${f.by}~${f.key}` === compiled.cover);
        const coverPic = source.pictures.find((p) => p.ref === compiled.cover);
        if (coverFile && (coverFile.body.w ?? 0) > 0 && (coverFile.body.h ?? 0) > 0) {
          resolvedCover = {
            cid: coverFile.body.file.cid,
            type: coverFile.body.file.type,
            size: coverFile.body.file.size,
            w: coverFile.body.w ?? 0,
            h: coverFile.body.h ?? 0,
            ...(coverFile.body.file.blob ? { blob: coverFile.body.file.blob } : {}),
          };
        } else {
          const cid = coverFile?.body.file.cid ?? coverPic?.cid;
          const mime = coverFile?.body.file.type ?? coverPic?.mime;
          const size = coverFile?.body.file.size ?? coverPic?.size;
          if (cid && mime?.startsWith("image/") && size && size > 0 && files) {
            const bytes = await files.read(cid).catch(() => undefined);
            const dims = bytes && imageDimensions(bytes);
            if (bytes && dims) {
              resolvedCover = { cid, type: mime, size, w: dims.w, h: dims.h, blob: blobRef(bytes, mime) };
            }
          }
        }
      }
      const work = `recap-${recapBlockId(`${source.event}\0${compiled.recording}`).slice(0, 32)}`;
      const figureTargets: PreparedTarget[] = [];
      const promotedFromRefs: string[] = [];
      for (const fig of compiled.promotedSlides) {
        const bytes = files ? await files.read(fig.cid).catch(() => undefined) : undefined;
        const dims = bytes ? imageDimensions(bytes) : undefined;
        const ref = bytes ? blobRef(bytes, fig.mime) : undefined;
        const figKey = `${work}-fig-${fig.slide}`;
        promotedFromRefs.push(`${me}~${figKey}`);
        figureTargets.push(
          prepareTarget(
            FileMaterials,
            {
              kind: "image",
              title: (fig.caption || spec.title).slice(0, 120),
              ...(dims ? { w: dims.w, h: dims.h } : {}),
              file: {
                cid: fig.cid,
                type: fig.mime,
                size: bytes ? bytes.byteLength : Math.max(1, fig.size),
                ...(ref ? { blob: ref } : {}),
              },
            },
            figKey,
          ),
        );
      }
      const stored = await storeArticleJson(files, spec.lang, compiled.manuscript);
      if (!stored) return undefined;
      const creator = buildRecapCreators({
        view: city,
        event: happening,
        deckCreators: matchedDeck?.body.creator,
        explicitSpeakers: spec.speakers,
      });
      const fromList = [...new Set([...source.from, ...promotedFromRefs])].slice(0, 60);
      const articleKey = `${work}:${spec.lang}`;
      const body: DeckArticle = {
        kind: "recap",
        work,
        title: (compiled.manuscript.title ?? spec.title).slice(0, 300),
        ...(compiled.manuscript.lead ? { about: compiled.manuscript.lead.slice(0, 1000) } : {}),
        event: source.event,
        from: fromList,
        ...(resolvedSlides ? { slides: resolvedSlides } : {}),
        ...(resolvedPages !== undefined ? { pages: resolvedPages } : {}),
        ...(resolvedCover ? { cover: resolvedCover } : {}),
        ...(creator.length > 0 ? { creator: [...creator] } : {}),
        agent: [opts.contribution],
        lang: spec.lang,
        file: stored.cid,
        size: stored.size,
        blob: stored.blob,
      };
      return [prepareTarget(DeckArticles, body, articleKey), ...figureTargets];
    }
  }
  const imageTargets: PreparedTarget[] = [];
  const fromRefs: string[] = [];
  let resolvedCover: DeckArticle["cover"];
  const chosenCoverIdx = spec.coverIndex ?? spec.images[0]?.index;
  for (const img of spec.images) {
    const imgKey = `${prefix}-img-${img.index}`;
    fromRefs.push(`${me}~${imgKey}`);
    const bytes = files ? await files.read(img.cid).catch(() => undefined) : undefined;
    const dims = bytes ? imageDimensions(bytes) : undefined;
    const ref = bytes ? blobRef(bytes, img.mime) : undefined;
    if (img.index === chosenCoverIdx && dims && ref) {
      resolvedCover = {
        cid: img.cid,
        type: img.mime,
        size: img.size,
        w: dims.w,
        h: dims.h,
        blob: ref,
      };
    }
    imageTargets.push(
      prepareTarget(
        FileMaterials,
        {
          kind: "image",
          title: img.caption || spec.title.slice(0, 120),
          ...(dims ? { w: dims.w, h: dims.h } : {}),
          file: {
            cid: img.cid,
            type: img.mime,
            size: img.size,
            ...(ref ? { blob: ref } : {}),
          },
        },
        imgKey,
      ),
    );
  }
  const sections = spec.sections.map((sec) => ({
    slide: 0,
    t: 0,
    title: sec.title,
    paragraphs: sec.paragraphs.map((p): ManuscriptPara => {
      if (p.kind === "figure") {
        return {
          t: 0,
          kind: "figure",
          text: p.text,
          ...(p.alt ? { alt: p.alt } : {}),
          photo: recapBlockId(`${me}~${prefix}-img-${p.imageIndex}`),
        };
      }
      return {
        t: 0,
        text: p.text,
        ...(p.kind ? { kind: p.kind } : {}),
        ...(p.marks ? { marks: p.marks } : {}),
        ...(p.cite ? { cite: p.cite } : {}),
      };
    }),
  }));
  const cleaned = cleanManuscript({
    title: spec.title.slice(0, 200),
    ...(spec.subtitle ? { subtitle: spec.subtitle } : {}),
    ...(spec.lead ? { lead: spec.lead } : {}),
    sections,
  });
  if (!cleaned) return undefined;
  const stored = await storeArticleJson(files, spec.lang, cleaned);
  if (!stored) return undefined;
  const isRecap = spec.workKind === "recap";
  const happening = isRecap && spec.eventRef ? await resolveEventHappeningFromStore(store, city, city.did, spec.eventRef) : undefined;
  const creators: readonly Creator[] = isRecap
    ? buildRecapCreators({ view: city, event: happening, explicitSpeakers: spec.speakers })
    : isCreatorDid(me) && !isCitySelfCredit({ did: me }, city)
      ? [{ did: me, roleName: CREATOR_ROLE_LABELS.author }]
      : [];
  const body: DeckArticle = {
    kind: isRecap ? "recap" : "article",
    work: `${isRecap ? "recap" : "article"}-${prefix.slice(6)}`,
    title: spec.title,
    ...(spec.lead ? { about: spec.lead.slice(0, 1000) } : {}),
    ...(isRecap && spec.eventRef ? { event: spec.eventRef } : {}),
    ...(fromRefs.length > 0 ? { from: fromRefs } : {}),
    ...(resolvedCover ? { cover: resolvedCover } : {}),
    ...(creators.length > 0 ? { creator: [...creators] } : {}),
    agent: [opts.contribution],
    lang: spec.lang,
    file: stored.cid,
    size: stored.size,
    blob: stored.blob,
  };
  return [prepareTarget(DeckArticles, body, prefix), ...imageTargets];
}

function savedArchiveText(task: DemosTaskDetail, draft: DemosDeliverable, expectedSource: DemosDeliverable = draft) {
  if (draft.kind !== "archive_batch" || savedTimeoutDraft(task)?.id !== expectedSource.id) return false;
  const body = parseBodyJson(draft.body);
  if (!body || !Object.keys(body).every((key) => ["title", "lead", "lang", "markdown", "items"].includes(key))) return false;
  const items = archiveEntries(body);
  const item = items?.[0];
  return (
    items?.length === 1 &&
    isPlainRecord(item) &&
    item.kind === "text" &&
    Object.keys(item).every((key) => ["kind", "text", "title"].includes(key)) &&
    (item.title === undefined || item.title === draft.title) &&
    draft.title.length <= 120 &&
    typeof item.text === "string" &&
    !!item.text.trim()
  );
}

function publicTargets(deliverable: DemosDeliverable, target: AdoptTarget) {
  if (target === "post_draft") return [];
  const preview = previewDeliverable(deliverable);
  const original = parseBodyJson(deliverable.body);
  if (!original) return [];
  if (preview.kind === "bulletin_notice" || preview.kind === "report") {
    const source = original.text ?? original.markdown;
    if (typeof source !== "string" || !source.trim() || source.trim() !== preview.text) return [];
    if (typeof original.title === "string" && original.title.trim() && original.title.trim() !== preview.title) return [];
  }
  if (target === "archive_item" && preview.kind === "archive_batch") {
    if (archiveEntries(original)?.length !== preview.items.length) return [];
    if (preview.items.some((item) => (item.text?.length ?? 0) > ARCHIVE_TEXT_LIMIT || (item.itemKind === "link" ? !item.url : !item.text)))
      return [];
    return preview.items.map((item) =>
      prepareTarget(Materials, {
        kind: item.itemKind,
        title: item.title,
        ...(item.url ? { url: item.url } : {}),
        ...(item.text ? { text: item.text } : {}),
        ...(item.about ? { about: item.about } : {}),
        ...(item.desc ? { desc: item.desc } : {}),
        ...(item.tags.length ? { tags: [...item.tags] } : {}),
      }),
    );
  }
  const text =
    preview.kind === "plugin_actions"
      ? preview.actions.map((action) => `${action.app}.${action.command} ${JSON.stringify(action.args)}`).join("\n")
      : preview.kind === "archive_batch"
        ? preview.items.map((item) => [item.title, item.url, item.text].filter(Boolean).join("\n")).join("\n\n")
        : deliverableToCleanArticleText(deliverable);
  if (!text.trim()) return [];
  if (target === "post_note") {
    const media = collectImageMediaItems(deliverable, preview, 20);
    return [prepareTarget(PostNotes, { text, segments: [text.slice(0, 5000)], ...(media.length ? { media } : {}) })];
  }
  if (target === "archive_item") {
    const tags = preview.kind === "report" ? preview.tags : [];
    return [
      prepareTarget(Materials, {
        kind: "text",
        title: deliverable.title,
        text: preview.kind === "report" ? preview.text : text,
        ...(deliverable.summary ? { about: deliverable.summary } : {}),
        ...(tags.length ? { tags: [...tags] } : {}),
      }),
    ];
  }
  const title = preview.kind === "bulletin_notice" ? preview.title : deliverable.title.trim();
  return [
    prepareTarget(BulletinNotices, {
      ...(title ? { title } : {}),
      text: preview.kind === "bulletin_notice" || preview.kind === "report" ? preview.text : text,
      ...(preview.kind === "bulletin_notice" && preview.pinned ? { pinned: true } : {}),
    }),
  ];
}

export async function adoptDeliverable(input: {
  readonly store: AppServices["store"];
  readonly data: AppServices["data"];
  readonly outbox?: import("@pol/app-kit").ReliableOutbox<DemosOutboxMeta> | undefined;
  readonly files?: AppServices["files"];
  readonly city: CityView;
  readonly now: number;
  readonly task: DemosTaskDetail;
  readonly deliverable: DemosDeliverable;
  readonly expectedSource?: DemosDeliverable;
  readonly slides?: SlideSource;
  readonly canUseAssistant?: boolean;
  readonly stillAllowed?: () => boolean;
  readonly target?: AdoptTarget;
  readonly onLocalReceipt?: (receipt: DemosReceipt) => void;
}): Promise<ActionOutcome<AdoptResult>> {
  const { store, data, city, task, deliverable } = input;
  if (input.target !== undefined && !isAdoptTarget(input.target)) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "target",
        retryable: false,
        messageKey: "Choose a valid deliverable and destination.",
      },
    };
  }
  if (deliverable.kind === "plugin_actions" && input.target === undefined) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "target",
        retryable: false,
        messageKey: "Run proposed plugin actions via runAction, or choose Post drafts or Archive.",
      },
    };
  }
  const target: AdoptTarget = input.target ?? defaultTargetFor(deliverable.kind);
  const me = city.me ?? "";
  const cityDid = city.did;
  const cityClosed = city.closed !== undefined;
  const isCoordinator = me !== "" && city.holders.coordinator.includes(me);
  const canUseAssistant = isCoordinator || input.canUseAssistant === true;

  if (!me || !cityDid) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Sign in to use Assistant.",
      },
    };
  }
  if (target === "bulletin_notice" && !isCoordinator) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Only coordinators can post to Notices.",
      },
    };
  }
  if (!canUseAssistant || task.scope !== "self" || task.owner !== me) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Only coordinators can use Assistant.",
      },
    };
  }

  if (target !== "post_draft" && cityClosed) {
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

  if (
    target === "archive_item" &&
    deliverable.kind === "post_article" &&
    task.events.some((e) => e.kind === "routine" && !!parseBodyJson(e.data)?.recap)
  ) {
    return {
      ok: false,
      error: {
        code: "invalid",
        retryable: false,
        messageKey: "Open the Recap and choose Add to Archive.",
        nextStep: "Review the Recap with demos.open, then confirm demos.archiveRecap.",
      },
    };
  }
  if (target === "post_draft" && deliverable.kind === "post_article") {
    const article = previewDeliverable(deliverable);
    if (
      article.kind === "post_article" &&
      (article.blocks.length > postBlockLimit || article.blocks.some((b) => (b.text?.length ?? 0) > 5000))
    ) {
      return {
        ok: false,
        error: { code: "invalid", retryable: false, messageKey: "Split the article into shorter sections before saving it to Post." },
      };
    }
  }
  const standalonePostArticle =
    target === "archive_item" && deliverable.kind === "post_article" ? standalonePostArticleOf(deliverable) : undefined;
  if (target === "archive_item" && deliverable.kind === "post_article" && !standalonePostArticle) {
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Review the complete draft before publishing." } };
  }
  const originalTargets = standalonePostArticle ? [] : publicTargets(deliverable, target);
  const expectedSource = input.expectedSource ?? deliverable;
  const recovered = task.state === "stopped" && input.target === "archive_item" && savedArchiveText(task, deliverable, expectedSource);
  if (
    target !== "post_draft" &&
    ((task.state !== "done" && !recovered) ||
      (!standalonePostArticle &&
        (!originalTargets.length || originalTargets.length > 40 || originalTargets.some((record) => !record.valid))))
  ) {
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Review the complete draft before publishing." } };
  }
  const source = task.deliverables.find((d) => d.id === expectedSource.id);
  if (!source || hashCommandInput({ source }) !== hashCommandInput({ source: expectedSource })) return writeConflict();
  const publication = target === "post_draft" || target === "archive_item" ? publicationFor(deliverable) : undefined;
  const invalidPublication: ActionOutcome<never> = {
    ok: false,
    error: { code: "invalid", retryable: false, messageKey: "Check the manuscript length, headings and slide references before saving." },
  };
  if (
    publication === null ||
    (publication && (target === "post_draft" ? publication.blocks.length > postBlockLimit : publication.title.length > 300))
  )
    return invalidPublication;
  const standaloneArchive = Boolean(publication || standalonePostArticle);
  const postArticleSlot = target === "post_draft" && deliverable.kind === "post_article" ? postArticleDraftSlotOf(deliverable) : undefined;
  const receiptKey = receiptKeyOf(task.job, deliverable.id, standaloneArchive ? `${target}-layout` : target);
  const success = (keys: readonly string[]): ActionOutcome<AdoptResult> => ({
    ok: true,
    data: { adopted: true, job: task.job, deliverableId: deliverable.id, target, keys, receiptKey },
  });
  return submitDeviceWrite<AdoptResult>({
    data,
    outbox: input.outbox,
    cityDid,
    me,
    now: input.now,
    identity: {
      cityDid,
      me,
      job: task.job,
      deliverableId: deliverable.id,
      target,
      ...(standaloneArchive ? { publication: 2 } : {}),
      ...(target === "post_draft" && deliverable.kind === "archive_batch" && typeof parseBodyJson(deliverable.body)?.markdown === "string"
        ? { archiveMarkdown: true }
        : {}),
    },
    content: { deliverable },
    keys: (result) => result.keys,
    replay: success,
    async run({ key, at: now, recovering }) {
      const prefix = `demos-${key.slice(-32)}`;
      const draftKey =
        postArticleSlot !== undefined
          ? `demos-${hashCommandInput({ cityDid, me, job: task.job, target, lang: postArticleSlot }).slice(-32)}`
          : prefix;
      if (input.stillAllowed?.() === false) return writeConflict();
      const keys: string[] = [];
      const allowed = () => input.stillAllowed?.() !== false;
      const figures = publication ? await prepareFigures(deliverable, publication.pages, input.slides, allowed).catch(() => undefined) : [];
      if (!allowed()) return writeConflict();
      if (!figures)
        return {
          ok: false,
          error: {
            code: "invalid",
            retryable: true,
            messageKey: "Couldn’t save all the illustrations. Check the attached PDF and try again.",
          },
        };
      if (target === "post_draft") {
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
          const routineTrigger = task.events.findLast((e) => e.kind === "routine");
          const routineSource = routineTrigger ? recapSource(routineTrigger.data) : undefined;
          const meta = postArticleMetaOf(deliverable);
          isRecap = isRecapPostArticle(deliverable, Boolean(routineSource));
          const activeRecap = isRecap ? (routineSource ?? meta.recap) : undefined;
          const eventRef = isRecap ? (activeRecap?.event ?? meta.eventRef) : undefined;
          const langPatch = postArticleSlot && !postArticleSlot.startsWith("manuscript:") ? { lang: postArticleSlot.slice(0, 35) } : {};
          if (isRecap) {
            const [decks, happening] = eventRef
              ? await Promise.all([
                  DeckMaterials.list(store, { to: cityDid }),
                  resolveEventHappeningFromStore(store, city, cityDid, eventRef),
                ])
              : [[], undefined];
            const matchedDeck = eventRef ? decks.find((d) => d.body.private !== true && d.body.event === eventRef) : undefined;
            const creators = buildRecapCreators({
              view: city,
              event: happening,
              deckCreators: matchedDeck?.body.creator,
              explicitSpeakers: meta.speakers,
            });
            postMetaPatch = {
              workKind: "recap",
              agent: [draftAgentCredit(task, deliverable, cityDid)],
              ...langPatch,
              ...(eventRef ? { event: eventRef } : {}),
              ...(activeRecap?.from.length ? { from: [...activeRecap.from] } : {}),
              ...(creators.length > 0 ? { creator: [...creators] } : {}),
            };
          } else {
            postMetaPatch = {
              workKind: "article",
              agent: [draftAgentCredit(task, deliverable, cityDid)],
              ...langPatch,
              ...(isCreatorDid(me) && !isCitySelfCredit({ did: me }, city)
                ? { creator: [{ did: me, roleName: CREATOR_ROLE_LABELS.author }] }
                : {}),
            };
          }
        }
        const existingDraft = (await PostDraftStore.list(data)).find((row) => row.key === draftKey);
        const draftNow = !recovering && existingDraft ? Math.max(now, existingDraft.value.updatedAt + 1) : now;
        const { value: base } = buildArticleDraft(deliverable, draftNow, draftKey, isRecap);
        const value = publication
          ? {
              ...base,
              ...postMetaPatch,
              title: publication.title,
              ...(publication.article.subtitle ? { subtitle: publication.article.subtitle } : {}),
              lead: publication.lead,
              caption: publication.lead,
              blocks: articleBlocks(publication, figures).map((b, i) => ({ ...b, id: newKey(draftNow + i + 1, `blk${i}`) })),
              segments: [{ id: newKey(draftNow, "seg0"), text: publication.lead || publication.title, media: [] }],
            }
          : { ...base, ...postMetaPatch };
        if (!PostDraftSchema.is(value)) return invalidPublication;
        if ((value.blocks?.length ?? 0) > postBlockLimit)
          return {
            ok: false,
            error: { code: "invalid", retryable: false, messageKey: "Split the article into shorter sections before saving it to Post." },
          };
        if (recovering) {
          if (!existingDraft || hashCommandInput({ value: existingDraft.value }) !== hashCommandInput({ value })) return reviewWrite();
        } else {
          await PostDraftStore.put(data, draftKey, value);
        }
        keys.push(draftKey);
      } else {
        const targets: PreparedTarget[] | undefined = publication
          ? await buildPublicationArticleTargets({
              publication,
              figures,
              city,
              files: input.files,
              me,
              prefix,
            })
          : standalonePostArticle
            ? await buildStandalonePostArticleTargets({
                spec: standalonePostArticle,
                contribution: draftAgentCredit(task, deliverable, cityDid),
                deliverable,
                store,
                city,
                files: input.files,
                me,
                prefix,
              })
            : originalTargets;
        if (!targets || !targets.length || targets.some((record) => !record.valid)) return invalidPublication;
        const existing = await store.query({ type: Receipts.type, by: me, key: receiptKey, to: cityDid, limit: 2 });
        const prior = existing[0] ? Receipts.parse(existing[0])?.body : undefined;
        if (
          existing.length &&
          (!prior ||
            existing.length > 1 ||
            prior.scope !== "self" ||
            prior.job !== task.job ||
            prior.deliverableId !== deliverable.id ||
            prior.kind !== deliverable.kind ||
            prior.target !== target ||
            prior.targetKeys.length !== targets.length)
        )
          return writeConflict();
        for (const [index, record] of targets.entries()) {
          const recordKey = prior?.targetKeys[index] ?? record.key ?? (targets.length > 1 ? `${prefix}-${index}` : prefix);
          const held = await store.query({ type: record.type, by: me, key: recordKey, to: cityDid, limit: 2 });
          if (held.length) {
            if (held.length !== 1 || hashCommandInput({ body: held[0]?.body }) !== record.digest) return reviewWrite();
          } else {
            if (recovering || prior) return reviewWrite();
            if (input.stillAllowed?.() === false) return keys.length ? reviewWrite() : writeConflict();
            await record.write(store, recordKey, cityDid);
          }
          keys.push(recordKey);
        }
        if (prior) return success(keys);
      }

      const receiptTitle = (deliverable.title || task.ask || "Deliverable").slice(0, 300);
      const receiptTargetKeys = keys.map((k) => k.slice(0, 200)).slice(0, 40);
      if (input.stillAllowed?.() === false) return reviewWrite();
      const localReceipt: DemosReceipt = {
        key: receiptKey,
        cid: `local:${receiptKey}`,
        by: me,
        at: now,
        pending: false,
        job: task.job.slice(0, 120),
        deliverableId: deliverable.id.slice(0, 120),
        ...(task.bot ? { bot: task.bot.slice(0, 80) } : {}),
        role: task.role,
        scope: task.scope,
        kind: deliverable.kind,
        target,
        title: receiptTitle,
        targetKeys: receiptTargetKeys,
      };
      await data.write(LOCAL_RECEIPTS_STORE_TYPE, receiptKey, serializeLocalReceipt(localReceipt, cityDid));
      input.onLocalReceipt?.(localReceipt);

      return success(keys);
    },
  });
}

export async function recordPluginActionReceipt(input: {
  readonly outcome?: DemosReceipt["outcome"];
  readonly data: AppServices["data"];
  readonly city: CityView;
  readonly now: number;
  readonly job: string;
  readonly bot: string;
  readonly role: DemosTaskDetail["role"];
  readonly scope: DemosTaskDetail["scope"];
  readonly deliverableId: string;
  readonly title: string;
  readonly targetKeys: readonly string[];
  readonly onLocalReceipt?: (receipt: DemosReceipt) => void;
}): Promise<string> {
  const me = input.city.me ?? "";
  const actionId = input.targetKeys[1];
  const receiptKey = actionReceiptKey(input.job, input.deliverableId, actionId);
  const localReceipt: DemosReceipt = {
    key: receiptKey,
    cid: `local:${receiptKey}`,
    by: me,
    at: input.now,
    pending: false,
    job: input.job.slice(0, 120),
    deliverableId: input.deliverableId.slice(0, 120),
    ...(input.bot ? { bot: input.bot.slice(0, 80) } : {}),
    role: input.role,
    scope: input.scope,
    kind: "plugin_actions",
    target: "plugin_command",
    title: (input.title || "Plugin Action").slice(0, 300),
    ...(input.outcome ? { outcome: input.outcome } : {}),
    targetKeys: input.targetKeys.map((k) => k.slice(0, 200)).slice(0, 40),
  };
  await input.data.write(LOCAL_RECEIPTS_STORE_TYPE, receiptKey, serializeLocalReceipt(localReceipt, input.city.did));
  input.onLocalReceipt?.(localReceipt);
  return receiptKey;
}
