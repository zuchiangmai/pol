// Shared types and constants between `@pol-market/post`'s compartment object layer
// (`src/`) and its dsh-style React interface plugin (`src/client/`). Neither side
// imports runtime code from the other.

import type { Source } from "@pol/app-kit";
import type { SocialPlatform } from "@pol/contract/svc/social";

export type { SocialPlatform };

/** Front-and-center platform priority: X and Instagram first, followed by Bluesky and Farcaster. */
export const TARGETS = ["x", "ins", "bsky", "farcaster"] as const;
export type PostTarget = (typeof TARGETS)[number];

export const INS_THEMES = ["paper", "noir", "sand", "emerald"] as const;
export type InsTheme = (typeof INS_THEMES)[number];

export const INS_FRAMES = ["matte", "crop"] as const;
export type InsFrame = (typeof INS_FRAMES)[number];

export type MediaOrigin = "archive" | "pod" | "local";
export type MaterialKind = "image" | "audio" | "text" | "link" | "file";

export const CHAR_LIMITS: Readonly<Record<PostTarget, number>> = {
  x: 280,
  ins: 2200,
  bsky: 300,
  farcaster: 320,
};

export const FARCASTER_CHANNELS = ["zuzalu", "ethereum", "builders", "design"] as const;
export const DEFAULT_SLOTS = ["12:00", "17:00"] as const;

declare module "cordis" {
  interface Context {
    "model.post": PostModel;
  }
}

export interface MediaAttachment {
  readonly cid: string;
  readonly mime: string;
  readonly alt?: string;
  readonly origin?: MediaOrigin;
  readonly fromRef?: string;
}

export interface ThreadSegment {
  readonly id: string;
  readonly text: string;
  readonly media: readonly MediaAttachment[];
}

export interface PostDraft {
  readonly id: string;
  readonly segments: readonly ThreadSegment[];
  readonly targets: readonly PostTarget[];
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
}

export interface ExternalReceipt {
  readonly platform: SocialPlatform;
  readonly id: string;
  readonly url: string;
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
  readonly connected: boolean;
  readonly broken: boolean;
  readonly authKind: string;
  readonly handle?: string;
  readonly name?: string;
  readonly avatar?: string;
  readonly queued: number;
}

export interface ConnectPlatformInput {
  readonly kind: string;
  readonly handle?: string;
  readonly secret?: string;
  readonly pds?: string;
  readonly fid?: string;
  readonly apiKey?: string;
}

export interface ReplyEntry {
  readonly uid: string;
  readonly platform: SocialPlatform;
  readonly id: string;
  readonly postId: string;
  readonly authorName: string;
  readonly authorHandle: string;
  readonly text: string;
  readonly at: number;
  readonly url?: string;
  readonly repliedText?: string;
}

export interface MaterialChannel {
  readonly id: string;
  readonly kind: "event" | "topic";
  readonly title: string;
  readonly at: number;
}

export interface TapeQuote {
  readonly timeMs: number;
  readonly timeLabel: string;
  readonly speaker: string;
  readonly text: string;
  readonly marked: boolean;
}

export interface MaterialItem {
  readonly id: string;
  readonly ref: string;
  readonly source: "archive" | "pod";
  readonly kind: MaterialKind;
  readonly title: string;
  readonly excerpt: string;
  readonly fullText?: string;
  readonly url?: string;
  readonly cid?: string;
  readonly mime?: string;
  readonly authorDid?: string;
  readonly authorNameOverride?: string;
  readonly channelRef?: string;
  readonly channelTitle?: string;
  readonly eventRef?: string;
  readonly badge?: string;
  readonly at: number;
  readonly tapeTextCid?: string;
  readonly tapeWave?: string;
  readonly inlineQuotes?: readonly TapeQuote[];
}

export interface MaterialPrefs {
  readonly saveUploadsToPod: boolean;
  readonly autoCredit: boolean;
}

export const DEFAULT_MATERIAL_PREFS: MaterialPrefs = {
  saveUploadsToPod: true,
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
  readonly channels?: readonly MaterialChannel[];
  readonly archiveMaterials?: readonly MaterialItem[];
  readonly podVaultMaterials?: readonly MaterialItem[];
  readonly materialPrefs?: MaterialPrefs;
  readonly tapeQuotes?: Readonly<Record<string, readonly TapeQuote[]>>;
}

export interface PublishInput {
  readonly draftId: string;
  /** Rendered 1080×1350 (4:5) JPEG carousel slides (typography cards + framed photos) for Instagram. */
  readonly insSlides?: readonly MediaAttachment[];
}

export interface ScheduleInput {
  readonly draftId: string;
  readonly runAt: number;
  readonly insSlides?: readonly MediaAttachment[];
}

export interface UploadMediaOptions {
  readonly saveToPod?: boolean;
  readonly title?: string;
  readonly origin?: MediaOrigin;
  readonly fromRef?: string;
}

export interface ImportedDraftSeed {
  readonly segments: readonly { readonly text: string; readonly media?: readonly MediaAttachment[] }[];
  readonly eventRef?: string;
  readonly from?: readonly string[];
}

export interface PostModel {
  readonly sources: {
    readonly studio: Source<PostSnapshot>;
    readonly tile: Source<{ readonly waiting: number; readonly label: string; readonly unread: boolean }>;
  };
  createDraft(initialText?: string | readonly string[], scheduledAt?: number): Promise<string>;
  saveDraft(draft: PostDraft): Promise<void>;
  duplicateDraft(draftId: string): Promise<string>;
  deleteDraft(draftId: string): Promise<void>;
  togglePinDraft(draftId: string): Promise<void>;
  setSlotTimes(times: readonly string[]): Promise<void>;
  uploadMedia(bytes: Uint8Array, mime: string, alt?: string, opts?: UploadMediaOptions): Promise<MediaAttachment>;
  publishDraft(input: PublishInput): Promise<{ readonly sentCount: number; readonly errors: readonly string[] }>;
  scheduleDraft(input: ScheduleInput): Promise<void>;
  unscheduleDraft(draftId: string): Promise<void>;
  takeDownNote(key: string): Promise<void>;
  refreshConnections(): Promise<void>;
  startPlatformAuth(platform: SocialPlatform): Promise<{ readonly kind: string; readonly url?: string }>;
  connectPlatform(platform: SocialPlatform, input: ConnectPlatformInput): Promise<void>;
  disconnectPlatform(platform: SocialPlatform): Promise<void>;
  refreshReplies(): Promise<void>;
  sendReply(entry: ReplyEntry, text: string): Promise<void>;
  polishSegment(text: string, mode: "polish" | "continue"): Promise<string>;
  loadTapeQuotes(itemId: string): Promise<readonly TapeQuote[]>;
  updateMaterialPrefs(patch: Partial<MaterialPrefs>): Promise<void>;
  savePodClip(input: { readonly title: string; readonly text: string; readonly cid?: string; readonly mime?: string }): Promise<string>;
  removePodClip(id: string): Promise<void>;
  createDraftFromRefs(refs: readonly string[], eventRef?: string): Promise<string>;
  createDraftFromSeed(seed: ImportedDraftSeed): Promise<string>;
  splitTextToSegments(title: string, text: string): Promise<readonly string[]>;
}
