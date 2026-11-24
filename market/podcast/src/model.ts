// Shared types and constants between `@pol-market/podcast`'s SES compartment
// object layer (`src/`) and its dsh-style React interface plugin (`src/client/`),
// plus the `podcast.host` child slot for optional self-hosting plugins such as
// `@pol-market/podcast-r2`. Types and pure constants only.

import type { Source } from "@pol/app-kit";

export const APPLE_CATEGORIES = [
  "Technology",
  "Society & Culture",
  "Arts",
  "Business",
  "Education",
  "Science",
  "News",
  "Leisure",
  "Health & Fitness",
  "History",
] as const;

export type EpisodeKind = "full" | "trailer" | "bonus";

declare module "cordis" {
  interface Context {
    "model.podcast": PodcastModel;
  }
}

export interface StoredAsset {
  readonly cid: string;
  readonly hash: string;
  readonly mime: string;
  readonly size: number;
  readonly path: string;
}

export interface MuteSpan {
  readonly id: string;
  readonly startMs: number;
  readonly endMs: number;
}

export interface TrackStem {
  readonly id: string;
  readonly label: string;
  readonly speaker: string;
  readonly source: "hardware" | "mic" | "file" | "tape";
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly durationMs: number;
  readonly offsetMs: number;
  readonly gainDb: number;
  readonly muted: boolean;
  readonly solo: boolean;
  readonly muteSpans: readonly MuteSpan[];
  /** Compact 0..100 peak envelope (up to 240 bins) for instant offline/mobile waveform rendering. */
  readonly peaks: readonly number[];
}

export interface TranscriptUnit {
  readonly id: string;
  readonly trackId: string;
  readonly speaker: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly cut: boolean;
  readonly filler: boolean;
  readonly jingleBefore: boolean;
}

export interface ChapterItem {
  readonly id: string;
  readonly startMs: number;
  readonly title: string;
  readonly url?: string;
}

export interface OutlineItem {
  readonly id: string;
  readonly text: string;
  readonly stampedMs?: number;
}

export interface SoundSlot {
  readonly label: string;
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly durationMs: number;
}

export interface SoundKit {
  readonly intro?: SoundSlot;
  readonly jingle?: SoundSlot;
  readonly outro?: SoundSlot;
  readonly duckDb: number;
}

export interface PolishConfig {
  readonly denoise: boolean;
  readonly bleedGate: boolean;
  readonly autoLevel: boolean;
  readonly maxPauseMs: number;
  readonly targetLufs: number;
}

export interface EpisodeDraft {
  readonly id: string;
  readonly title: string;
  readonly about: string;
  readonly season: number;
  readonly episodeNumber: number;
  readonly kind: EpisodeKind;
  readonly guests: readonly string[];
  readonly cover?: StoredAsset;
  readonly coldOpenUnitId?: string;
  readonly tracks: readonly TrackStem[];
  readonly units: readonly TranscriptUnit[];
  readonly chapters: readonly ChapterItem[];
  readonly outline: readonly OutlineItem[];
  readonly polish: PolishConfig;
  readonly updatedAt: number;
  readonly scheduledAt?: number;
  readonly publishedKey?: string;
}

export interface PodcastShow {
  readonly ref: string;
  readonly key: string;
  readonly cid: string;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  readonly title: string;
  readonly about: string;
  readonly author: string;
  readonly email: string;
  readonly lang: string;
  readonly category: string;
  readonly explicit: boolean;
  readonly guid: string;
  readonly appleVerify: string;
  readonly feedUrl: string;
  readonly cover?: StoredAsset;
}

export interface PublishedEpisode {
  readonly key: string;
  readonly cid: string;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  readonly show: string;
  readonly title: string;
  readonly about: string;
  readonly audioUrl?: string;
  readonly durationSec: number;
  readonly episodeNumber?: number;
  readonly season?: number;
  readonly kind: EpisodeKind;
  readonly guests: readonly string[];
  readonly chapters: readonly ChapterItem[];
  readonly file?: StoredAsset;
  readonly cover?: StoredAsset;
  readonly transcript?: StoredAsset;
}

export interface ImportedTapeTake {
  readonly key: string;
  readonly by: string;
  readonly title: string;
  readonly start: number;
  readonly durationMs: number;
  readonly partCids: readonly { readonly cid: string; readonly mime: string; readonly size: number; readonly durMs: number }[];
  readonly marks: readonly { readonly atMs: number; readonly text: string }[];
  readonly transcriptCid?: string;
}

export interface ShowInput {
  readonly title: string;
  readonly about: string;
  readonly author: string;
  readonly email: string;
  readonly lang: string;
  readonly category: string;
  readonly explicit: boolean;
  readonly appleVerify: string;
  readonly feedUrl: string;
  readonly cover?: StoredAsset;
}

export interface PublishBundle {
  readonly draftId: string;
  readonly audioBytes: Uint8Array;
  readonly audioMime: string;
  readonly durationSec: number;
  readonly externalAudioUrl?: string;
  readonly feedUrl?: string;
}

export interface CompiledFeedArtifacts {
  readonly feedXml: string;
  readonly chaptersJson: string;
  readonly transcriptVtt: string;
  readonly xiaoyuzhouNotes: string;
  readonly cleanPlainNotes: string;
  readonly wechatArticle: string;
}

export interface PodcastSnapshot {
  readonly loaded: boolean;
  readonly cityDid: string;
  readonly cityName: string;
  readonly me: string;
  readonly gardenName: string | null;
  readonly sttAvailable: boolean;
  readonly aiAvailable: boolean;
  readonly nearAvailable: boolean;
  readonly now: number;
  readonly show: PodcastShow | null;
  readonly soundKit: SoundKit;
  readonly drafts: readonly EpisodeDraft[];
  readonly episodes: readonly PublishedEpisode[];
  readonly tapeTakes: readonly ImportedTapeTake[];
}

export interface PodcastModel {
  readonly sources: {
    readonly studio: Source<PodcastSnapshot>;
    readonly tile: Source<{ readonly waiting: number; readonly label: string; readonly unread: boolean }>;
  };
  saveShow(input: ShowInput): Promise<void>;
  saveSoundKit(kit: SoundKit): Promise<void>;
  createDraft(title?: string): Promise<string>;
  saveDraft(draft: EpisodeDraft): Promise<void>;
  deleteDraft(draftId: string): Promise<void>;
  importTapeTake(takeKey: string): Promise<string>;
  storeAsset(bytes: Uint8Array, mime: string, path: string): Promise<StoredAsset>;
  readAsset(cid: string): Promise<Uint8Array | undefined>;
  transcribeAsset(cid: string, mime: string, trackId: string, speaker: string): Promise<readonly TranscriptUnit[]>;
  extractNotesWithAi(draftId: string): Promise<{ readonly about: string; readonly chapters: readonly ChapterItem[] }>;
  compilePreview(draft: EpisodeDraft, baseUrl?: string): CompiledFeedArtifacts;
  publishEpisode(bundle: PublishBundle): Promise<PublishedEpisode>;
  takeDownEpisode(key: string): Promise<void>;
}

/** Payload passed by `@pol-market/podcast` to plugins rendered inside the `podcast.host` slot (such as `@pol-market/podcast-r2`). */
export interface PodcastHostSlotOwner {
  readonly show: PodcastShow | null;
  readonly activeDraft: EpisodeDraft | undefined;
  readonly episodes: readonly PublishedEpisode[];
  readonly compiled: CompiledFeedArtifacts | undefined;
  /** Compiles `feed.xml`, `chapters.json`, and `.vtt` bound to the hosting bucket's `publicBaseUrl`. */
  readonly compileForBaseUrl: (baseUrl: string) => CompiledFeedArtifacts | undefined;
  /** Renders the active draft into mastered audio bytes on the device so a hosting plugin can upload both public RSS & encrypted raw stems. */
  readonly renderMasterAudio: () => Promise<{ readonly bytes: Uint8Array; readonly mime: string; readonly durationSec: number }>;
  /** Reads raw stem bytes by CID from the device blob store for encrypted vault backup. */
  readonly readStemBytes: (cid: string) => Promise<Uint8Array | undefined>;
  /** Commits the published episode record to the city once external R2/S3 upload succeeds. */
  readonly onExternalPublished: (info: {
    readonly audioUrl: string;
    readonly feedUrl: string;
    readonly audioBytes: Uint8Array;
    readonly audioMime: string;
    readonly durationSec: number;
  }) => Promise<void>;
}

export interface PodcastPlaces {
  "podcast.host": { kind: "list"; scope: "root"; owner: PodcastHostSlotOwner };
}

declare module "../../../packages/ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "podcast.host": { kind: "list"; scope: "root"; owner: PodcastHostSlotOwner };
  }
}
