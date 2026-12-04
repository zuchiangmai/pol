import type { ArchiveMaterialItem, MaterialChannel, Source, TapeQuote } from "@pol/app-kit";
import type { ResolvedSocialEntity, SocialGrantRole, SocialPlatform } from "@pol/contract/svc/social";

export type { MaterialChannel, SocialGrantRole, SocialPlatform, TapeQuote };

/** One of the city's posting entities: a name and the city accounts it posts from. Entities are peers. */
export type PostEntity = ResolvedSocialEntity;
export type MaterialItem = ArchiveMaterialItem;

/** Front-and-center platform priority: X, Instagram, Facebook and Threads first, followed by Bluesky and Farcaster. */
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

/** Platform-specific cropped or edited media replacement stored on a draft attachment. */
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

/** Whether `mime` names a video attachment (`video/*`). */
export function isVideoMime(mime: string): boolean {
  return mime.trim().toLowerCase().startsWith("video/");
}

export interface ThreadSegment {
  readonly id: string;
  readonly text: string;
  readonly media: readonly MediaAttachment[];
}

/** Who holds a social account: the person on this device, the city, or a delegating team member. */
export type AccountOwner = "me" | "city" | "delegated";

/** One account the person may post from, as the city's social service lists it. */
export interface SocialAccount {
  readonly platform: SocialPlatform;
  /** The platform's own id for the account. */
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly avatar?: string;
  readonly owner: AccountOwner;
  readonly holder?: string;
  readonly shared?: boolean;
  readonly broken: boolean;
}

/**
 * An account a draft goes to. `account` is the platform's id for it; an empty `account` means the holder's first
 * account on that platform, which is what a draft saved before accounts (its targets were platform names) means.
 */
export interface DraftTarget {
  readonly platform: SocialPlatform;
  readonly owner: AccountOwner;
  readonly holder?: string;
  readonly account: string;
}

/**
 * Where sending to one account of a draft stopped. `undelivered`: the schedule never reached the host; `missed`: the
 * host has no job for it and its time has passed; `failed`: the host tried and gave up; `partial`: a thread stopped
 * after `sent` of its posts went out, and those are never sent again.
 */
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
  /** Optional city event ref (`<hostDid>~<key>`) this thread echoes. */
  readonly event?: string;
  /** Provenance refs (`<did>~<key>`, `pod:...`) included in this draft. */
  readonly from?: readonly string[];
  /** The accounts of this draft whose sending stopped, and why; an account not listed is waiting or not yet sent. */
  readonly outcomes?: readonly TargetOutcome[];
  /**
   * Whether the person submitted `scheduledAt` to the host (`scheduleDraft`): true; a draft that only sits in a time
   * slot: false. A draft kept before this mark has none, and is never submitted or flagged by read-back.
   */
  readonly submitted?: boolean;
  /**
   * Taken off the queue on this device when the host could not be told (`unscheduleDraft` with no way to the host): the
   * host may still hold its waiting jobs. Read-back takes them off the host once it can, and then drops this mark.
   */
  readonly withdrawn?: boolean;
}

export interface ExternalReceipt {
  readonly platform: SocialPlatform;
  readonly id: string;
  readonly url: string;
  /** The account's handle on the platform, when known. */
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
  /** Whether the host has answered for this platform; until it has, `authKind` is only a guess. */
  readonly known: boolean;
  readonly connected: boolean;
  readonly broken: boolean;
  readonly authKind: string;
  readonly handle?: string;
  readonly name?: string;
  readonly avatar?: string;
  readonly queued: number;
  /** The person's own accounts on this platform, then the city's they may use. */
  readonly accounts: readonly SocialAccount[];
  /** Why the latest reading did not get through (the link's word); the fields above are then from the reading before. */
  readonly trouble?: string;
}

export interface ConnectPlatformInput {
  readonly kind: string;
  /** Connect it as the city's account (coordinators only; the host refuses anyone else). */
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
  /** The account the reply came to, so the answer goes out from it. */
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
  /** When the person first opened it on this device; a reply opened or answered no longer counts as waiting. */
  readonly seenAt?: number;
}

/** Whether a reply still waits for the person: neither answered nor opened yet. */
export function replyWaiting(reply: ReplyEntry): boolean {
  return !reply.repliedText && reply.seenAt === undefined;
}

/** Active team/city delegation grant written as a `social/grant` Zu record. */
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

/** Input passed when updating team/city sharing settings on a connected social account. */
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
  /** The city's posting entities, oldest first; the page shows those with an account the person may use. */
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

/** A city event that switched 发布 on, as far as a draft about it needs. */
export interface PostEventRow {
  readonly event: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly place: string;
  readonly tz?: string;
  readonly cancelled: boolean;
  /** Refs of the event's archive materials anyone in the city may read; never anyone's private item. */
  readonly materials: readonly string[];
}

/** The events 发布 can write about, by ref; `loaded` once the device has folded them. */
export interface PostEvents {
  readonly loaded: boolean;
  readonly rows: ReadonlyMap<string, PostEventRow>;
}

/** Asks for the warm-up or recap draft of an event; `refs` narrows a recap to some of its readable materials. */
export interface EventDraftInput {
  readonly event: string;
  readonly kind: "promote" | "recap";
  readonly refs?: readonly string[];
  /** The event's public address, put in a warm-up post. */
  readonly link?: string;
}

/** How sending a draft to one account went. */
export interface PublishResult {
  readonly platform: SocialPlatform;
  /** The platform and the account's handle, as the person knows it. */
  readonly label: string;
  readonly ok: boolean;
  readonly url?: string;
  /** Why it was not sent: `offline`, `account` (gone or broken, to connect again), or the platform's own words. */
  readonly error?: string;
}

/** What sending a draft did: how many accounts got it, the failures in words, and each account's result. */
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
  /** Makes a draft; `targets` replaces the default accounts (the person's own), as when writing as an entity. */
  createDraft(initialText?: string | readonly string[], scheduledAt?: number, targets?: readonly DraftTarget[]): Promise<string>;
  saveDraft(draft: PostDraft): Promise<void>;
  duplicateDraft(draftId: string): Promise<string>;
  deleteDraft(draftId: string): Promise<void>;
  togglePinDraft(draftId: string): Promise<void>;
  setSlotTimes(times: readonly string[]): Promise<void>;
  uploadMedia(bytes: Uint8Array, mime: string, alt?: string, opts?: UploadMediaOptions): Promise<MediaAttachment>;
  publishDraft(input: PublishInput): Promise<PublishOutcome>;
  /** Submits the schedule to the host for every account; `errors` names the ones it did not reach. */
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
  /** Disconnects one account; with none named, the platform's only own account. */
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
  /** Marks replies as opened on this device, so they stop counting as waiting. */
  markRepliesSeen(uids: readonly string[]): Promise<void>;
  polishSegment(text: string, mode: "polish" | "continue"): Promise<string>;
  loadTapeQuotes(itemId: string): Promise<readonly TapeQuote[]>;
  updateMaterialPrefs(patch: Partial<MaterialPrefs>): Promise<void>;
  createDraftFromRefs(refs: readonly string[], eventRef?: string): Promise<string>;
  /** Makes the event's warm-up or recap draft on this device once, and hands back its id; refused when the event keeps 发布 off. */
  createEventDraft(input: EventDraftInput): Promise<string>;
  splitTextToSegments(title: string, text: string): Promise<readonly string[]>;
}

/** A stable string for a draft target, for keys and comparisons. */
export function targetKey(target: DraftTarget): string {
  return target.holder
    ? `${target.platform}:${target.owner}:${target.holder}:${target.account}`
    : `${target.platform}:${target.owner}:${target.account}`;
}

/** The account a draft target means now: a named one, or the holder's first on that platform. */
export function accountOf(platforms: readonly PlatformStatus[], target: DraftTarget): SocialAccount | undefined {
  const list = platforms.find((p) => p.platform === target.platform)?.accounts ?? [];
  const matchesOwner = (a: SocialAccount) =>
    a.owner === target.owner && (target.owner !== "delegated" || !target.holder || a.holder === target.holder);
  if (!target.account) return list.find(matchesOwner);
  return list.find((a) => matchesOwner(a) && a.id === target.account);
}

/** Whether two targets mean the same account now. */
export function sameTarget(platforms: readonly PlatformStatus[], a: DraftTarget, b: DraftTarget): boolean {
  if (a.platform !== b.platform || a.owner !== b.owner) return false;
  if (a.holder && b.holder && a.holder !== b.holder) return false;
  if (a.account === b.account && (a.holder ?? "") === (b.holder ?? "")) return true;
  const x = accountOf(platforms, a);
  const y = accountOf(platforms, b);
  return x !== undefined && y !== undefined && x.id === y.id && (x.holder ?? "") === (y.holder ?? "");
}

/** Resolves the media CID and MIME for `platform`, preferring a platform crop variant over the base attachment. */
export function mediaForPlatform(media: MediaAttachment, platform: SocialPlatform): MediaVariant {
  const variant = media.variants?.[platform];
  return variant ? { cid: variant.cid, mime: variant.mime } : { cid: media.cid, mime: media.mime };
}

/** Resolves the uncropped source CID and MIME for non-destructive re-cropping. */
export function sourceMediaOf(media: MediaAttachment): MediaVariant {
  return media.originalCid ? { cid: media.originalCid, mime: media.originalMime ?? media.mime } : { cid: media.cid, mime: media.mime };
}
