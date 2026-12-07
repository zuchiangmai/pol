import type { ArchiveMaterialItem, MaterialChannel, Source, TapeQuote } from "@pol/app-kit";
import type { ResolvedSocialEntity, SocialGrantRole, SocialPlatform } from "@pol/contract/svc/social";
import type { PostCommands } from "./commands.ts";

export type { MaterialChannel, SocialGrantRole, SocialPlatform, TapeQuote };

export type PostEntity = ResolvedSocialEntity;
export type MaterialItem = ArchiveMaterialItem;

export const TARGETS = ["x", "ins", "fb", "threads", "bsky", "farcaster"] as const;
export type PostTarget = (typeof TARGETS)[number];

export const INS_THEMES = ["paper", "noir", "sand", "emerald"] as const;
export type InsTheme = (typeof INS_THEMES)[number];

export const INS_FRAMES = ["matte", "crop"] as const;
export type InsFrame = (typeof INS_FRAMES)[number];

export type MediaOrigin = "archive" | "pod" | "local";

export const FARCASTER_CHANNELS = ["zuzalu", "ethereum", "builders", "design"] as const;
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

export interface PostDraft {
  readonly id: string;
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
  readonly event?: string;
  readonly from?: readonly string[];
  readonly outcomes?: readonly TargetOutcome[];
  readonly submitted?: boolean;
  readonly withdrawn?: boolean;
}

export interface ExternalReceipt {
  readonly platform: SocialPlatform;
  readonly id: string;
  readonly url: string;
  readonly handle?: string;
  readonly owner?: AccountOwner;
  readonly holder?: string;
}

export interface PublishedNote {
  readonly key: string;
  readonly cid: string;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  readonly segments: readonly string[];
  readonly media: readonly MediaAttachment[];
  readonly receipts: readonly ExternalReceipt[];
  readonly event?: string;
  readonly from?: readonly string[];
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
  readonly me: string | null;
  readonly aiAvailable: boolean;
  readonly platforms: readonly PlatformStatus[];
  readonly slotTimes: readonly string[];
  readonly drafts: readonly PostDraft[];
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
  readonly holders?: Readonly<{
    readonly coordinator: readonly string[];
    readonly curator: readonly string[];
  }>;
  readonly grants?: readonly SocialGrantEntry[];
  readonly entities?: readonly PostEntity[];
}

interface PublishInput {
  readonly draftId: string;
  readonly insSlides?: readonly MediaAttachment[];
}

interface ScheduleInput {
  readonly draftId: string;
  readonly runAt: number;
  readonly insSlides?: readonly MediaAttachment[];
}

interface UploadMediaOptions {
  readonly origin?: MediaOrigin;
  readonly fromRef?: string;
  readonly posterCid?: string;
  readonly posterMime?: string;
  readonly durationMs?: number;
  readonly width?: number;
  readonly height?: number;
  readonly size?: number;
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
  createDraft(initialText?: string | readonly string[], scheduledAt?: number, targets?: readonly DraftTarget[]): Promise<string>;
  saveDraft(draft: PostDraft): Promise<void>;
  duplicateDraft(draftId: string): Promise<string>;
  deleteDraft(draftId: string): Promise<void>;
  togglePinDraft(draftId: string): Promise<void>;
  setSlotTimes(times: readonly string[]): Promise<void>;
  uploadMedia(bytes: Uint8Array, mime: string, alt?: string, opts?: UploadMediaOptions): Promise<MediaAttachment>;
  publishDraft(input: PublishInput): Promise<PublishOutcome>;
  scheduleDraft(input: ScheduleInput): Promise<{ readonly sentCount: number; readonly errors: readonly string[] }>;
  unscheduleDraft(draftId: string): Promise<void>;
  takeDownNote(key: string): Promise<void>;
  refreshConnections(): Promise<void>;
  startPlatformAuth(
    platform: SocialPlatform,
    owner?: AccountOwner,
    returnTo?: string,
  ): Promise<{ readonly kind: string; readonly url?: string }>;
  connectPlatform(platform: SocialPlatform, input: ConnectPlatformInput): Promise<void>;
  disconnectPlatform(
    platform: SocialPlatform,
    account?: { readonly owner: AccountOwner; readonly id: string; readonly holder?: string },
  ): Promise<void>;
  setAccountGrant(input: SetAccountGrantInput): Promise<void>;
  revokeAccountGrant(account: {
    readonly platform: SocialPlatform;
    readonly owner: AccountOwner;
    readonly id: string;
    readonly holder?: string;
    readonly handle?: string;
    readonly name?: string;
  }): Promise<void>;
  refreshReplies(opts?: { readonly force?: boolean }): Promise<void>;
  sendReply(entry: ReplyEntry, text: string): Promise<void>;
  markRepliesSeen(uids: readonly string[]): Promise<void>;
  polishSegment(text: string, mode: "polish" | "continue"): Promise<string>;
  loadTapeQuotes(itemId: string): Promise<readonly TapeQuote[]>;
  updateMaterialPrefs(patch: Partial<MaterialPrefs>): Promise<void>;
  createDraftFromRefs(refs: readonly string[], eventRef?: string): Promise<string>;
  createEventDraft(input: EventDraftInput): Promise<string>;
  splitTextToSegments(title: string, text: string): Promise<readonly string[]>;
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
