import { creatorFields, type Infer, local, manuscriptSubtitle, newKey, RECAP_SUBTITLE_MAX, s, withCreatorChecks } from "@pol/app-kit";
import { isRecapDraft, recapEdition } from "./bridge-pairs.ts";
import {
  ARTICLE_BLOCK_LIMIT,
  type ArticleBlock,
  type ArticleBlockKind,
  type ArticleFigureWidth,
  articleParts,
  creditsOf,
  DEFAULT_MATERIAL_PREFS,
  type DraftFormat,
  type DraftTarget,
  INS_FRAMES,
  INS_THEMES,
  type InsFrame,
  type InsTheme,
  type MaterialPrefs,
  type MediaAttachment,
  type MediaOrigin,
  type MediaVariant,
  type PostDraft,
  type PostTarget,
  type ReplyEntry,
  TARGETS,
  type TargetOutcome,
  type ThreadSegment,
  targetKey,
} from "./model.ts";
import { splitIntoXThread } from "./x-text.ts";

const MediaVariantLocal = s.object({
  cid: s.string(200),
  mime: s.string(80),
});

const MediaLocal = s.object({
  cid: s.string(200),
  mime: s.string(80),
  alt: s.optional(s.string(1000)),
  origin: s.optional(s.oneOf("archive", "pod", "local")),
  fromRef: s.optional(s.string(600)),
  posterCid: s.optional(s.string(200)),
  posterMime: s.optional(s.string(80)),
  durationMs: s.optional(s.int()),
  width: s.optional(s.int()),
  height: s.optional(s.int()),
  size: s.optional(s.int()),
  originalCid: s.optional(s.string(200)),
  originalMime: s.optional(s.string(80)),
  variants: s.optional(s.record(MediaVariantLocal)),
});

const SegmentLocal = s.object({
  id: s.string(64),
  text: s.string(5000),
  media: s.array(MediaLocal, 10),
});

const PLATFORM = s.oneOf("bsky", "farcaster", "x", "ins", "fb", "threads");
const OWNER = s.oneOf("me", "city", "delegated");

const TargetLocal = s.object({
  platform: PLATFORM,
  owner: OWNER,
  holder: s.optional(s.string(256)),
  account: s.string(200),
});

const OutcomeLocal = s.object({
  platform: PLATFORM,
  owner: OWNER,
  holder: s.optional(s.string(256)),
  account: s.string(200),
  state: s.oneOf("undelivered", "missed", "failed", "partial"),
  error: s.optional(s.string(500)),
  sent: s.optional(s.int()),
  total: s.optional(s.int()),
  lastId: s.optional(s.string(300)),
});

const ArticleBlockLocal = s.object({
  id: s.string(64),
  kind: s.oneOf("heading", "paragraph", "quote", "image", "divider"),
  text: s.optional(s.string(5000)),
  html: s.optional(s.string(12000)),
  level: s.optional(s.int()),
  media: s.optional(MediaLocal),
  cover: s.optional(s.boolean()),
  gallery: s.optional(s.array(MediaLocal, 4)),
  width: s.optional(s.oneOf("column", "wide")),
  caption: s.optional(s.string(400)),
  cite: s.optional(s.string(200)),
  slide: s.optional(s.int()),
  timeLabel: s.optional(s.string(32)),
});

export const DraftSchema = withCreatorChecks(
  s.object({
    ...creatorFields,
    id: s.string(64),
    workKind: s.optional(s.oneOf("recap", "article", "transcript", "text")),
    format: s.optional(s.oneOf("short", "article")),
    lang: s.optional(s.string(35)),
    editionSource: s.optional(s.string(600)),
    title: s.optional(s.string(300)),
    subtitle: s.optional(s.string(RECAP_SUBTITLE_MAX)),
    lead: s.optional(s.string(2000)),
    transcriptSlides: s.optional(s.int()),
    blocks: s.optional(s.array(ArticleBlockLocal, ARTICLE_BLOCK_LIMIT)),
    segments: s.array(SegmentLocal, 25),
    targets: s.array(s.oneOf("bsky", "farcaster", "x", "ins", "fb", "threads", "garden"), 7),
    to: s.optional(s.array(TargetLocal, 20)),
    outcomes: s.optional(s.array(OutcomeLocal, 20)),
    submitted: s.optional(s.boolean()),
    withdrawn: s.optional(s.boolean()),
    channel: s.string(64),
    insDark: s.boolean(),
    insTheme: s.optional(s.oneOf("paper", "noir", "sand", "emerald")),
    insCover: s.optional(s.boolean()),
    insFrame: s.optional(s.oneOf("matte", "crop")),
    xNumbered: s.optional(s.boolean()),
    xLinkLast: s.optional(s.boolean()),
    caption: s.string(2500),
    tag: s.string(40),
    pinned: s.boolean(),
    updatedAt: s.int(),
    scheduledAt: s.optional(s.int()),
    event: s.optional(s.string(600)),
    from: s.optional(s.array(s.string(600), 60)),
  }),
);

const SlotPrefsSchema = s.object({
  times: s.array(s.string(8), 12),
});

const MaterialPrefsSchema = s.object({
  kind: s.oneOf("mat-prefs"),
  saveUploadsToPod: s.optional(s.boolean()),
  autoCredit: s.boolean(),
});

const ReplyCacheItemSchema = s.object({
  uid: s.string(400),
  platform: PLATFORM,
  owner: s.optional(OWNER),
  holder: s.optional(s.string(256)),
  account: s.optional(s.string(200)),
  id: s.string(300),
  postId: s.string(300),
  authorName: s.string(200),
  authorHandle: s.string(200),
  text: s.string(4000),
  at: s.int(),
  url: s.optional(s.string(1000)),
  repliedText: s.optional(s.string(2500)),
  repliedAt: s.optional(s.int()),
  seenAt: s.optional(s.int()),
});

const ReplyCacheSchema = s.object({
  kind: s.oneOf("reply-cache"),
  items: s.array(ReplyCacheItemSchema, 120),
  syncedAt: s.optional(s.int()),
});

export const DraftStore = local("post/draft", DraftSchema);
export const SlotStore = local("post/slot", SlotPrefsSchema);
export const MaterialPrefsStore = local("post/slot", MaterialPrefsSchema);
export const ReplyCacheStore = local("post/slot", ReplyCacheSchema);

export function hydrateReplyCache(raw?: Infer<typeof ReplyCacheSchema>): {
  readonly items: ReplyEntry[];
  readonly syncedAt?: number;
} {
  if (!raw) return { items: [] };
  const items: ReplyEntry[] = raw.items.map((r) => ({
    uid: r.uid,
    platform: r.platform,
    ...(r.owner ? { owner: r.owner } : {}),
    ...(r.holder ? { holder: r.holder } : {}),
    ...(r.account ? { account: r.account } : {}),
    id: r.id,
    postId: r.postId,
    authorName: r.authorName,
    authorHandle: r.authorHandle,
    text: r.text,
    at: r.at,
    ...(r.url ? { url: r.url } : {}),
    ...(r.repliedText !== undefined ? { repliedText: r.repliedText } : {}),
    ...(r.repliedAt !== undefined ? { repliedAt: r.repliedAt } : {}),
    ...(r.seenAt !== undefined ? { seenAt: r.seenAt } : {}),
  }));
  items.sort((a, b) => b.at - a.at || (a.uid < b.uid ? 1 : a.uid > b.uid ? -1 : 0));
  return { items, ...(raw.syncedAt !== undefined ? { syncedAt: raw.syncedAt } : {}) };
}

export function storedReplyCache(items: readonly ReplyEntry[], syncedAt?: number): Infer<typeof ReplyCacheSchema> {
  return {
    kind: "reply-cache",
    items: items.slice(0, 100).map((r) => ({
      uid: r.uid.slice(0, 400),
      platform: r.platform,
      ...(r.owner ? { owner: r.owner } : {}),
      ...(r.holder ? { holder: r.holder.slice(0, 256) } : {}),
      ...(r.account ? { account: r.account.slice(0, 200) } : {}),
      id: r.id.slice(0, 300),
      postId: r.postId.slice(0, 300),
      authorName: r.authorName.slice(0, 200),
      authorHandle: r.authorHandle.slice(0, 200),
      text: r.text.slice(0, 4000),
      at: Math.round(r.at),
      ...(r.url ? { url: r.url.slice(0, 1000) } : {}),
      ...(r.repliedText !== undefined ? { repliedText: r.repliedText.slice(0, 2500) } : {}),
      ...(r.repliedAt !== undefined ? { repliedAt: Math.round(r.repliedAt) } : {}),
      ...(r.seenAt !== undefined ? { seenAt: Math.round(r.seenAt) } : {}),
    })),
    ...(syncedAt !== undefined ? { syncedAt: Math.round(syncedAt) } : {}),
  };
}

export function normalizeMaterialPrefs(raw?: Infer<typeof MaterialPrefsSchema>): MaterialPrefs {
  if (!raw) return DEFAULT_MATERIAL_PREFS;
  return {
    autoCredit: raw.autoCredit,
  };
}

function isTarget(x: string): x is PostTarget {
  return (TARGETS as readonly string[]).includes(x);
}

function isInsTheme(x: unknown): x is InsTheme {
  return typeof x === "string" && (INS_THEMES as readonly string[]).includes(x);
}

function isInsFrame(x: unknown): x is InsFrame {
  return typeof x === "string" && (INS_FRAMES as readonly string[]).includes(x);
}

function isMediaOrigin(x: string | undefined): x is MediaOrigin {
  return x === "archive" || x === "pod" || x === "local";
}

function cleanVariants(
  raw: Readonly<Partial<Record<string, { readonly cid: string; readonly mime: string }>>> | undefined,
): Partial<Record<PostTarget, MediaVariant>> | undefined {
  if (!raw) return undefined;
  const out: Partial<Record<PostTarget, MediaVariant>> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (!isTarget(k) || !v) continue;
    const cid = v.cid.trim().slice(0, 200);
    const mime = v.mime.trim().slice(0, 80);
    if (!cid || !mime) continue;
    out[k] = { cid, mime };
    count += 1;
  }
  return count > 0 ? out : undefined;
}

function cleanMediaItem(m: MediaAttachment): MediaAttachment {
  const variants = cleanVariants(m.variants);
  const originalCid = m.originalCid?.trim().slice(0, 200);
  const originalMime = m.originalMime?.trim().slice(0, 80);
  const posterCid = m.posterCid?.trim().slice(0, 200);
  const posterMime = m.posterMime?.trim().slice(0, 80);
  return {
    cid: m.cid,
    mime: m.mime,
    ...(m.alt !== undefined ? { alt: m.alt.slice(0, 1000) } : {}),
    ...(isMediaOrigin(m.origin) ? { origin: m.origin } : {}),
    ...(m.fromRef?.trim() ? { fromRef: m.fromRef.trim().slice(0, 600) } : {}),
    ...(posterCid ? { posterCid, ...(posterMime ? { posterMime } : {}) } : {}),
    ...(m.durationMs !== undefined && Number.isFinite(m.durationMs) && m.durationMs > 0 ? { durationMs: Math.round(m.durationMs) } : {}),
    ...(m.width !== undefined && Number.isFinite(m.width) && m.width > 0 ? { width: Math.round(m.width) } : {}),
    ...(m.height !== undefined && Number.isFinite(m.height) && m.height > 0 ? { height: Math.round(m.height) } : {}),
    ...(m.size !== undefined && Number.isFinite(m.size) && m.size > 0 ? { size: Math.round(m.size) } : {}),
    ...(originalCid ? { originalCid, ...(originalMime ? { originalMime } : {}) } : {}),
    ...(variants ? { variants } : {}),
  };
}

const MAX_TARGETS = 20;

function cleanTargets(list: readonly DraftTarget[]): DraftTarget[] {
  const seen = new Set<string>();
  const out: DraftTarget[] = [];
  for (const t of list) {
    if (!isTarget(t.platform) || (t.owner !== "me" && t.owner !== "city" && t.owner !== "delegated")) continue;
    const holder = t.owner === "delegated" ? t.holder?.trim().slice(0, 256) : undefined;
    const clean: DraftTarget = {
      platform: t.platform,
      owner: t.owner,
      ...(holder ? { holder } : {}),
      account: t.account.trim().slice(0, 200),
    };
    const k = targetKey(clean);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(clean);
  }
  return out.slice(0, MAX_TARGETS);
}

function cleanOutcomes(list: readonly TargetOutcome[] | undefined, targets: readonly DraftTarget[]): TargetOutcome[] {
  const kept = new Set(targets.map(targetKey));
  const seen = new Set<string>();
  const out: TargetOutcome[] = [];
  for (const o of list ?? []) {
    const holder = o.owner === "delegated" ? o.holder?.trim().slice(0, 256) : undefined;
    const norm: TargetOutcome = {
      platform: o.platform,
      owner: o.owner,
      ...(holder ? { holder } : {}),
      account: o.account,
      state: o.state,
      ...(o.error ? { error: o.error.slice(0, 500) } : {}),
      ...(o.sent !== undefined ? { sent: Math.max(0, Math.round(o.sent)) } : {}),
      ...(o.total !== undefined ? { total: Math.max(0, Math.round(o.total)) } : {}),
      ...(o.lastId ? { lastId: o.lastId.slice(0, 300) } : {}),
    };
    const k = targetKey(norm);
    if (!kept.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(norm);
  }
  return out;
}

function storedTargets(raw: Infer<typeof DraftSchema>): DraftTarget[] {
  if (raw.to !== undefined) return cleanTargets(raw.to);
  return cleanTargets(raw.targets.filter(isTarget).map((platform) => ({ platform, owner: "me", account: "" })));
}

function isBlockKind(x: unknown): x is ArticleBlockKind {
  return x === "heading" || x === "paragraph" || x === "quote" || x === "image" || x === "divider";
}

function isFigureWidth(x: unknown): x is ArticleFigureWidth {
  return x === "column" || x === "wide";
}

function cleanArticleBlocks(list: readonly ArticleBlock[] | undefined, now: number, draftId: string): ArticleBlock[] | undefined {
  if (!list || list.length === 0) return undefined;
  const out: ArticleBlock[] = [];
  const { ordered } = articleParts(list);
  for (let i = 0; i < ordered.length && out.length < ARTICLE_BLOCK_LIMIT; i++) {
    const b = ordered[i];
    if (!b || !isBlockKind(b.kind)) continue;
    const text = b.text !== undefined ? b.text.slice(0, 5000) : undefined;
    const html = b.html?.trim() ? b.html.trim().slice(0, 12000) : undefined;
    const level: 2 | 3 | undefined = b.level === 3 ? 3 : b.level === 2 ? 2 : undefined;
    const media = b.media ? cleanMediaItem(b.media) : undefined;
    const gallery = b.gallery && b.gallery.length > 0 ? b.gallery.slice(0, 4).map(cleanMediaItem) : undefined;
    const width = isFigureWidth(b.width) ? b.width : undefined;
    const caption = b.caption?.trim() ? b.caption.trim().slice(0, 400) : undefined;
    const cite = b.cite?.trim() ? b.cite.trim().slice(0, 200) : undefined;
    const slide = b.slide !== undefined && Number.isFinite(b.slide) && b.slide >= 0 ? Math.round(b.slide) : undefined;
    const timeLabel = b.timeLabel?.trim() ? b.timeLabel.trim().slice(0, 32) : undefined;
    out.push({
      id: (b.id || newKey(now + i + 1, `blk${i}`)).slice(0, 64),
      kind: b.kind,
      ...(text !== undefined ? { text } : {}),
      ...(html ? { html } : {}),
      ...(level ? { level } : {}),
      ...(media ? { media } : {}),
      ...(b.kind === "image" && media && typeof b.cover === "boolean" ? { cover: b.cover } : {}),
      ...(gallery ? { gallery } : {}),
      ...(width ? { width } : {}),
      ...(caption ? { caption } : {}),
      ...(cite ? { cite } : {}),
      ...(slide !== undefined ? { slide } : {}),
      ...(timeLabel ? { timeLabel } : {}),
    });
  }
  const first = out[0];
  if (
    /^recap-[a-f0-9]{32}-[A-Za-z0-9-]+$/.test(draftId) &&
    first?.id === "block-0" &&
    first.kind === "image" &&
    first.media?.origin === "archive" &&
    first.slide === undefined &&
    !first.gallery?.length &&
    !out.some((b) => b.cover !== undefined) &&
    out.slice(1).some((b) => b.kind === "image" && b.media) &&
    !out.slice(1).some((b) => b.media?.cid === first.media?.cid || b.gallery?.some((img) => img.cid === first.media?.cid))
  )
    out[0] = { ...first, cover: true };
  return out.length > 0 ? out : undefined;
}

export function storedDraft(draft: PostDraft): Infer<typeof DraftSchema> {
  const { targets, outcomes, blocks, format, lang, title, subtitle: rawSubtitle, lead, workKind, ...rest } = draft;
  const subtitle = manuscriptSubtitle(rawSubtitle, title, lead);
  return {
    ...rest,
    ...(workKind && workKind !== "replay" ? { workKind } : {}),
    ...(format ? { format } : {}),
    ...(lang ? { lang: lang.slice(0, 35) } : {}),
    ...(title !== undefined ? { title: title.slice(0, 300) } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(lead !== undefined ? { lead: lead.slice(0, 2000) } : {}),
    ...(blocks && blocks.length > 0
      ? {
          blocks: blocks.map((b) => ({
            ...b,
            ...(b.gallery ? { gallery: [...b.gallery] } : {}),
          })),
        }
      : {}),
    targets: [...new Set(targets.map((t) => t.platform))],
    to: targets.map((t) => ({
      platform: t.platform,
      owner: t.owner,
      ...(t.owner === "delegated" && t.holder ? { holder: t.holder } : {}),
      account: t.account,
    })),
    ...(outcomes && outcomes.length > 0 ? { outcomes: [...outcomes] } : {}),
  };
}

export function hydrateDraft(raw: Infer<typeof DraftSchema>): PostDraft {
  const insTheme: InsTheme = isInsTheme(raw.insTheme) ? raw.insTheme : raw.insDark ? "noir" : "paper";
  const segments: ThreadSegment[] = raw.segments.map((seg) => ({
    id: seg.id,
    text: seg.text,
    media: seg.media.map(cleanMediaItem),
  }));
  const blocks = cleanArticleBlocks(raw.blocks as readonly ArticleBlock[] | undefined, raw.updatedAt, raw.id);
  const recapLocked = raw.workKind === "recap" || /^recap-[0-9a-fA-F]+(?:-|$)/.test(raw.id);
  const format: DraftFormat | undefined =
    recapLocked || raw.format === "article" ? "article" : raw.format === "short" ? "short" : undefined;
  const targets = storedTargets(raw);
  const outcomes = cleanOutcomes(raw.outcomes, targets);
  return {
    id: raw.id,
    ...(raw.workKind ? { workKind: raw.workKind } : {}),
    ...(format ? { format } : {}),
    ...(raw.editionSource ? { editionSource: raw.editionSource } : {}),
    ...(raw.lang?.trim() ? { lang: raw.lang.trim().slice(0, 35) } : {}),
    ...(raw.title !== undefined ? { title: raw.title } : {}),
    ...(raw.subtitle ? { subtitle: raw.subtitle } : {}),
    ...(raw.lead !== undefined ? { lead: raw.lead } : {}),
    ...(raw.transcriptSlides ? { transcriptSlides: raw.transcriptSlides } : {}),
    ...(blocks ? { blocks } : {}),
    segments,
    targets,
    channel: raw.channel,
    insDark: insTheme === "noir" || insTheme === "emerald",
    insTheme,
    insCover: raw.insCover ?? true,
    insFrame: isInsFrame(raw.insFrame) ? raw.insFrame : "matte",
    xNumbered: raw.xNumbered ?? false,
    caption: raw.caption,
    tag: raw.tag,
    pinned: raw.pinned,
    updatedAt: raw.updatedAt,
    ...(raw.scheduledAt !== undefined ? { scheduledAt: raw.scheduledAt } : {}),
    ...creditsOf(raw),
    ...(raw.event?.trim() ? { event: raw.event.trim().slice(0, 600) } : {}),
    ...(raw.from && raw.from.length > 0 ? { from: raw.from } : {}),
    ...(outcomes.length > 0 ? { outcomes } : {}),
    ...(raw.submitted !== undefined ? { submitted: raw.submitted } : {}),
    ...(raw.withdrawn === true ? { withdrawn: true } : {}),
  };
}

export function cleanDraft(draft: PostDraft, now: number): PostDraft {
  const blocks = cleanArticleBlocks(draft.blocks, now, draft.id);
  const recapLocked = isRecapDraft(draft);
  const segments: ThreadSegment[] =
    recapLocked && blocks && blocks.length > 0
      ? []
      : draft.segments.length > 0
        ? draft.segments.slice(0, 25).map((seg, i) => ({
            id: seg.id || newKey(now + i, `seg${i}`),
            text: seg.text.slice(0, 5000),
            media: seg.media.slice(0, 10).map(cleanMediaItem),
          }))
        : recapLocked || recapEdition(draft).edition || recapEdition(draft).lang
          ? []
          : [{ id: newKey(now, "seg0"), text: "", media: [] }];
  const format: DraftFormat | undefined =
    recapLocked || draft.format === "article" ? "article" : draft.format === "short" ? "short" : undefined;
  const targets = cleanTargets(draft.targets);
  const outcomes = cleanOutcomes(draft.outcomes, targets);
  const insTheme: InsTheme = isInsTheme(draft.insTheme) ? draft.insTheme : draft.insDark ? "noir" : "paper";
  const from = [...new Set((draft.from ?? []).map((r) => r.trim()).filter(Boolean))].slice(0, 60);
  const lang = draft.lang?.trim().slice(0, 35);
  const subtitle = manuscriptSubtitle(draft.subtitle, draft.title, draft.lead);
  const workKind =
    draft.workKind === "recap" || draft.workKind === "article" || draft.workKind === "transcript" || draft.workKind === "text"
      ? draft.workKind
      : undefined;
  return {
    id: draft.id,
    ...(workKind ? { workKind } : {}),
    ...(format ? { format } : {}),
    ...(lang ? { lang } : {}),
    ...(draft.editionSource && from.includes(draft.editionSource) ? { editionSource: draft.editionSource } : {}),
    ...(draft.title !== undefined ? { title: draft.title.slice(0, 300) } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(draft.lead !== undefined ? { lead: draft.lead.slice(0, 2000) } : {}),
    ...(draft.transcriptSlides ? { transcriptSlides: draft.transcriptSlides } : {}),
    ...(blocks ? { blocks } : {}),
    segments,
    targets,
    channel: draft.channel.replace(/^\/+/, "").slice(0, 64) || "zuzalu",
    insDark: insTheme === "noir" || insTheme === "emerald",
    insTheme,
    insCover: draft.insCover ?? true,
    insFrame: isInsFrame(draft.insFrame) ? draft.insFrame : "matte",
    xNumbered: draft.xNumbered ?? false,
    caption: draft.caption.slice(0, 2500),
    tag: draft.tag.trim().slice(0, 40),
    pinned: draft.pinned,
    updatedAt: now,
    ...(draft.scheduledAt !== undefined ? { scheduledAt: Math.round(draft.scheduledAt) } : {}),
    ...creditsOf(draft),
    ...(draft.event?.trim() ? { event: draft.event.trim().slice(0, 600) } : {}),
    ...(from.length > 0 ? { from } : {}),
    ...(outcomes.length > 0 ? { outcomes } : {}),
    ...(draft.submitted !== undefined ? { submitted: draft.submitted } : {}),
    ...(draft.withdrawn === true ? { withdrawn: true } : {}),
  };
}

export function splitTextDeterministic(title: string, text: string): readonly string[] {
  const cleanTitle = title.trim();
  const cleanBody = text.trim();
  const combined = cleanTitle && !cleanBody.startsWith(cleanTitle) ? `${cleanTitle}\n\n${cleanBody}` : cleanBody || cleanTitle;
  if (!combined) return [];
  return splitIntoXThread(combined, 264).slice(0, 12);
}
