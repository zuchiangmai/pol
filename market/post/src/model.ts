import {
  type ArchiveMaterialItem,
  CreatorCredits,
  type DeckChapter,
  type MaterialChannel,
  type MaterialWorkKind,
  materialWorkKind,
  normalizeLegacyCompilerRole,
  pruneAgentCollaborators,
  refusal,
  type Source,
  type TapeQuote,
} from "@pol/app-kit";
import type { ResolvedSocialEntity, SocialGrantRole, SocialPlatform } from "@pol/contract/svc/social";
import type { PostCommands } from "./commands.ts";

export type { SocialGrantRole, SocialPlatform, TapeQuote };

export type PostEntity = ResolvedSocialEntity;
export type MaterialItem = ArchiveMaterialItem;

export function materialEvent(item?: MaterialItem): string | undefined {
  return item?.sourceEvent ?? (item?.origin ? undefined : item?.eventRef);
}

export const TARGETS = ["x", "ins", "fb", "threads", "bsky", "farcaster"] as const;
export type PostTarget = (typeof TARGETS)[number];

export const INS_THEMES = ["paper", "noir", "sand", "emerald"] as const;
export type InsTheme = (typeof INS_THEMES)[number];

export const INS_FRAMES = ["matte", "crop"] as const;
export type InsFrame = (typeof INS_FRAMES)[number];

export type MediaOrigin = "archive" | "pod" | "local";

export const DEFAULT_SLOTS = ["12:00", "17:00"] as const;

declare module "cordis" {
  interface Context {
    "model.post": PostModel;
  }
}

export interface MediaVariant {
  readonly cid: string;
  readonly mime: string;
}

export interface MediaAttachment {
  readonly cid: string;
  readonly mime: string;
  readonly alt?: string;
  readonly origin?: MediaOrigin;
  readonly fromRef?: string;
  readonly posterCid?: string;
  readonly posterMime?: string;
  readonly durationMs?: number;
  readonly width?: number;
  readonly height?: number;
  readonly size?: number;
  readonly originalCid?: string;
  readonly originalMime?: string;
  readonly variants?: Readonly<Partial<Record<SocialPlatform, MediaVariant>>>;
}

export function isVideoMime(mime: string): boolean {
  return mime.trim().toLowerCase().startsWith("video/");
}

export interface ThreadSegment {
  readonly id: string;
  readonly text: string;
  readonly media: readonly MediaAttachment[];
}

export type AccountOwner = "me" | "city" | "delegated";

export interface SocialAccount {
  readonly platform: SocialPlatform;
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly avatar?: string;
  readonly owner: AccountOwner;
  readonly holder?: string;
  readonly shared?: boolean;
  readonly broken: boolean;
}

export interface DraftTarget {
  readonly platform: SocialPlatform;
  readonly owner: AccountOwner;
  readonly holder?: string;
  readonly account: string;
}

export interface TargetOutcome {
  readonly platform: SocialPlatform;
  readonly owner: AccountOwner;
  readonly holder?: string;
  readonly account: string;
  readonly state: "undelivered" | "missed" | "failed" | "partial";
  readonly error?: string;
  readonly sent?: number;
  readonly total?: number;
  readonly lastId?: string;
}

export type DraftFormat = "short" | "article";
export type ArticleBlockKind = "heading" | "paragraph" | "quote" | "image" | "divider";
export type ArticleFigureWidth = "column" | "wide";
export const ARTICLE_BLOCK_LIMIT = 360;

export interface ArticleBlock {
  readonly id: string;
  readonly kind: ArticleBlockKind;
  readonly text?: string;
  readonly html?: string;
  readonly level?: number;
  readonly media?: MediaAttachment;
  readonly cover?: boolean;
  readonly gallery?: readonly MediaAttachment[];
  readonly width?: ArticleFigureWidth;
  readonly caption?: string;
  readonly cite?: string;
  readonly slide?: number;
  readonly timeLabel?: string;
}

export function articleParts(blocks: readonly ArticleBlock[] = []) {
  const cover = blocks.find((b) => b.kind === "image" && b.cover === true && b.media);
  if (!cover) return { cover, body: blocks, ordered: blocks };
  const body = blocks.filter((b) => b !== cover);
  return { cover, body, ordered: [cover, ...body] };
}

export interface DeckSlideAttachment {
  readonly page: number;
  readonly media: MediaAttachment;
}

export interface PostDeckChapter extends DeckChapter {
  readonly articleRef?: string;
}

export interface CreateDeckDraftInput {
  readonly itemId: string;
  readonly format: DraftFormat;
  readonly slides?: readonly DeckSlideAttachment[];
  readonly slideTexts?: Readonly<Record<number, string>>;
  readonly targets?: readonly DraftTarget[];
  readonly preferredLang?: string;
  readonly exactLang?: boolean;
}

export const RECEIPT_CHANNEL_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
type ReceiptChannel = string;

export interface RecordManualPublishInput {
  readonly draftId: string;
  readonly platform: SocialPlatform;
  readonly url: string;
  readonly handle?: string;
  readonly owner?: AccountOwner;
}

export interface PostRelations extends CreatorCredits {
  readonly event?: string;
  readonly from?: readonly string[];
}

export type BridgeWorkKind = "replay" | "recap" | "article" | "transcript" | "text";

export function resolvedMaterialWorkKind(item: MaterialItem): MaterialWorkKind {
  const wk = materialWorkKind(item);
  if (
    (wk === "recap" || wk === "article") &&
    item.article === undefined &&
    item.publication === undefined &&
    !(item.deck !== undefined && item.deck.articles.length > 0 && !item.deck.pairedRecapId)
  ) {
    return "text";
  }
  return wk;
}

export function isImportableArticleMaterial(item: MaterialItem): boolean {
  if (item.article !== undefined || item.publication !== undefined) return true;
  return item.deck !== undefined && item.deck.articles.length > 0 && !item.deck.pairedRecapId;
}

export function hasSlidePages(item: MaterialItem): boolean {
  return item.deck !== undefined || item.article?.slides !== undefined;
}

export function creditsOf({
  creator,
  creditText,
  agent,
  contributor,
  translator,
}: {
  readonly agent?: CreatorCredits["agent"] | undefined;
  readonly contributor?: CreatorCredits["contributor"] | undefined;
  readonly translator?: CreatorCredits["translator"] | undefined;
  readonly creator?: CreatorCredits["creator"] | undefined;
  readonly creditText?: string | undefined;
}): CreatorCredits {
  const normalized = creator?.map((person) => {
    const role = normalizeLegacyCompilerRole(person.roleName);
    return role === person.roleName || role === undefined ? person : { ...person, roleName: role };
  });
  return {
    ...(normalized ? { creator: normalized } : {}),
    ...(creditText ? { creditText } : {}),
    ...(contributor ? { contributor } : {}),
    ...(translator ? { translator } : {}),
    ...(agent ? { agent } : {}),
  };
}

export function updatedCredits(current: CreatorCredits, patch: CreatorCredits): CreatorCredits {
  const merged = { ...creditsOf(current), ...creditsOf(patch) };
  const next = patch.agent ? merged : pruneAgentCollaborators(merged);
  if (!CreatorCredits.is(next)) throw refusal("Choose collaborators credited on this post.");
  return next;
}

export function editionCredits(edition: CreatorCredits & { readonly creditsCleared?: boolean }, item: CreatorCredits): CreatorCredits {
  if (edition.creditsCleared) return {};
  if (edition.creator || edition.creditText || edition.agent || edition.contributor || edition.translator) return creditsOf(edition);
  return creditsOf({ creator: item.creator, creditText: item.creditText });
}

export function relationsOf(value: PostRelations): PostRelations {
  return {
    ...creditsOf(value),
    ...(value.event ? { event: value.event } : {}),
    ...(value.from?.length ? { from: value.from } : {}),
  };
}

export function publicationRelations(draft: PostDraft): PostRelations {
  const sources = new Set(draft.from);
  for (const segment of draft.segments) for (const item of segment.media) if (item.fromRef) sources.add(item.fromRef);
  for (const block of draft.blocks ?? []) {
    if (block.media?.fromRef) sources.add(block.media.fromRef);
    for (const item of block.gallery ?? []) if (item.fromRef) sources.add(item.fromRef);
  }
  return {
    ...creditsOf(draft),
    ...(draft.event ? { event: draft.event } : {}),
    ...(sources.size ? { from: [...sources].slice(0, 60) } : {}),
  };
}

export interface UpsertExternalReceiptInput extends PostRelations {
  readonly cityDid?: string;
  readonly viewerDid?: string;
  readonly draftId?: string;
  readonly noteKey?: string;
  readonly platform: ReceiptChannel;
  readonly url: string;
  readonly handle?: string;
  readonly owner?: AccountOwner;
  readonly title?: string;
  readonly text?: string;
  readonly segments?: readonly string[];
  readonly media?: readonly MediaAttachment[];
  readonly archiveDraft?: boolean;
}

export interface PostDraft extends PostRelations {
  readonly id: string;
  readonly workKind?: "replay" | "recap" | "article" | "transcript" | "text";
  readonly format?: DraftFormat;
  readonly lang?: string;
  readonly editionSource?: string;
  readonly title?: string;
  readonly subtitle?: string;
  readonly lead?: string;
  readonly transcriptSlides?: number;
  readonly blocks?: readonly ArticleBlock[];
  readonly segments: readonly ThreadSegment[];
  readonly targets: readonly DraftTarget[];
  readonly channel: string;
  readonly insDark: boolean;
  readonly insTheme: InsTheme;
  readonly insCover: boolean;
  readonly insFrame: InsFrame;
  readonly xNumbered: boolean;
  readonly caption: string;
  readonly tag: string;
  readonly pinned: boolean;
  readonly updatedAt: number;
  readonly scheduledAt?: number;
  readonly outcomes?: readonly TargetOutcome[];
  readonly submitted?: boolean;
  readonly withdrawn?: boolean;
}

export interface ExternalReceipt {
  readonly platform: ReceiptChannel;
  readonly id: string;
  readonly url: string;
  readonly handle?: string;
  readonly owner?: AccountOwner;
  readonly holder?: string;
}

export interface PublishedNote extends PostRelations {
  readonly text?: string;
  readonly key: string;
  readonly cid: string;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  readonly segments: readonly string[];
  readonly media: readonly MediaAttachment[];
  readonly receipts: readonly ExternalReceipt[];
}

export interface PlatformStatus {
  readonly platform: SocialPlatform;
  readonly available: boolean;
  readonly known: boolean;
  readonly connected: boolean;
  readonly broken: boolean;
  readonly authKind: string;
  readonly handle?: string;
  readonly name?: string;
  readonly avatar?: string;
  readonly queued: number;
  readonly accounts: readonly SocialAccount[];
  readonly trouble?: string;
}

export interface ConnectPlatformInput {
  readonly kind: string;
  readonly owner?: AccountOwner;
  readonly handle?: string;
  readonly secret?: string;
  readonly pds?: string;
  readonly fid?: string;
  readonly apiKey?: string;
}

export interface ReplyEntry {
  readonly uid: string;
  readonly platform: SocialPlatform;
  readonly owner?: AccountOwner;
  readonly holder?: string;
  readonly account?: string;
  readonly id: string;
  readonly postId: string;
  readonly authorName: string;
  readonly authorHandle: string;
  readonly text: string;
  readonly at: number;
  readonly url?: string;
  readonly repliedText?: string;
  readonly repliedAt?: number;
  readonly seenAt?: number;
}

export function replyWaiting(reply: ReplyEntry): boolean {
  return !reply.repliedText && reply.seenAt === undefined;
}

export interface SocialGrantEntry {
  readonly key: string;
  readonly cid: string;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  readonly platform: SocialPlatform;
  readonly holder: string;
  readonly account: string;
  readonly handle?: string;
  readonly name?: string;
  readonly shared: boolean;
  readonly members: readonly string[];
  readonly roles: readonly SocialGrantRole[];
}

export interface SetAccountGrantInput {
  readonly platform: SocialPlatform;
  readonly owner: AccountOwner;
  readonly account: string;
  readonly handle?: string;
  readonly name?: string;
  readonly shared: boolean;
  readonly members: readonly string[];
  readonly roles: readonly SocialGrantRole[];
}

export interface MaterialPrefs {
  readonly autoCredit: boolean;
}

export const DEFAULT_MATERIAL_PREFS: MaterialPrefs = {
  autoCredit: true,
};

export interface PostSnapshot {
  readonly now: number;
  readonly zoneMinutes: number;
  readonly cityDid?: string;
  readonly me: string | null;
  readonly aiAvailable: boolean;
  readonly platforms: readonly PlatformStatus[];
  readonly slotTimes: readonly string[];
  readonly drafts: readonly PostDraft[];
  readonly recordings?: readonly { prefix: string; ref: string }[];
  readonly readyForFill?: readonly { id: string; bot: string; source: string; received: number; revision: string }[];
  readonly revisions?: readonly { job: string; base: string; proposed: PostDraft }[];
  readonly posted: readonly PublishedNote[];
  readonly replies: readonly ReplyEntry[];
  readonly loadingReplies: boolean;
  readonly repliesSyncedAt?: number;
  readonly replyErrors?: Readonly<Record<string, string>>;
  readonly channels?: readonly MaterialChannel[];
  readonly archiveMaterials?: readonly MaterialItem[];
  readonly privateMaterials?: readonly MaterialItem[];
  readonly materialPrefs?: MaterialPrefs;
  readonly tapeQuotes?: Readonly<Record<string, readonly TapeQuote[]>>;
  readonly residents?: readonly string[];
  readonly openSeats?: Readonly<Record<string, string>>;
  readonly seatDids?: Readonly<Record<string, string>>;
  readonly holders?: Readonly<{
    readonly coordinator: readonly string[];
    readonly curator: readonly string[];
  }>;
  readonly grants?: readonly SocialGrantEntry[];
  readonly entities?: readonly PostEntity[];
}

export interface PostEventRow {
  readonly event: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly place: string;
  readonly tz?: string;
  readonly cancelled: boolean;
  readonly materials: readonly string[];
}

export interface PostEvents {
  readonly loaded: boolean;
  readonly rows: ReadonlyMap<string, PostEventRow>;
}

export interface EventDraftInput {
  readonly event: string;
  readonly kind: "promote" | "recap";
  readonly refs?: readonly string[];
  readonly link?: string;
}

export interface PublishResult {
  readonly platform: SocialPlatform;
  readonly label: string;
  readonly ok: boolean;
  readonly url?: string;
  readonly error?: string;
}

export interface PublishOutcome {
  readonly sentCount: number;
  readonly errors: readonly string[];
  readonly results: readonly PublishResult[];
}

export interface PostModel {
  readonly sources: {
    readonly studio: Source<PostSnapshot>;
    readonly tile: Source<{ readonly waiting: number; readonly label: string; readonly unread: boolean }>;
    readonly events: Source<PostEvents>;
  };
  readonly commands: PostCommands;
}

export function targetKey(target: DraftTarget): string {
  return target.holder
    ? `${target.platform}:${target.owner}:${target.holder}:${target.account}`
    : `${target.platform}:${target.owner}:${target.account}`;
}

export function accountOf(platforms: readonly PlatformStatus[], target: DraftTarget): SocialAccount | undefined {
  const list = platforms.find((p) => p.platform === target.platform)?.accounts ?? [];
  const matchesOwner = (a: SocialAccount) =>
    a.owner === target.owner && (target.owner !== "delegated" || !target.holder || a.holder === target.holder);
  if (!target.account) return list.find(matchesOwner);
  return list.find((a) => matchesOwner(a) && a.id === target.account);
}

export function sameTarget(platforms: readonly PlatformStatus[], a: DraftTarget, b: DraftTarget): boolean {
  if (a.platform !== b.platform || a.owner !== b.owner) return false;
  if (a.holder && b.holder && a.holder !== b.holder) return false;
  if (a.account === b.account && (a.holder ?? "") === (b.holder ?? "")) return true;
  const x = accountOf(platforms, a);
  const y = accountOf(platforms, b);
  return x !== undefined && y !== undefined && x.id === y.id && (x.holder ?? "") === (y.holder ?? "");
}

export function mediaForPlatform(media: MediaAttachment, platform: SocialPlatform): MediaVariant {
  const variant = media.variants?.[platform];
  return variant ? { cid: variant.cid, mime: variant.mime } : { cid: media.cid, mime: media.mime };
}

export function sourceMediaOf(media: MediaAttachment): MediaVariant {
  return media.originalCid ? { cid: media.originalCid, mime: media.originalMime ?? media.mime } : { cid: media.cid, mime: media.mime };
}
