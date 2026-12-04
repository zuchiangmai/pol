import type {
  ArchiveMaterialItem,
  CityHold,
  CitySpace,
  FoldedFormEntry,
  MaterialChannel,
  ResolvedFormDef,
  Source,
  TapeQuote,
} from "@pol/app-kit";

export type { ArchiveMaterialItem, TapeQuote };

declare module "cordis" {
  interface Context {
    "model.podcast": PodcastModel;
  }
}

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

/** A file kept on this device through `ctx.files`. */
export interface StoredAsset {
  readonly cid: string;
  readonly hash: string;
  readonly mime: string;
  readonly size: number;
  readonly path: string;
}

/** One sound the person added: a voice track of a session, or music. */
export interface Asset {
  readonly id: string;
  /** The file's own name, or empty for a recording made here. */
  readonly name: string;
  readonly kind: "voice" | "music";
  /** Who speaks on this track; empty until the person names them. */
  readonly speaker: string;
  /** The session a voice track belongs to; tracks of one session are cut together. */
  readonly session: string;
  /** Where this track starts in its session's time, after alignment. */
  readonly offsetMs: number;
  readonly source: "mic" | "file" | "tape";
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly durationMs: number;
  /** A 0..100 envelope, up to 240 bins, for drawing the waveform without decoding. */
  readonly peaks: readonly number[];
  readonly muted: boolean;
}

/** Voice tracks recorded together. Its time is the time the clips cut. */
export interface Session {
  readonly id: string;
  readonly at: number;
  readonly durationMs: number;
}

/** One stretch of a session on the episode's voice timeline. */
export interface Clip {
  readonly id: string;
  readonly session: string;
  readonly fromMs: number;
  readonly toMs: number;
}

interface MusicClip {
  readonly id: string;
  readonly asset: string;
  readonly atMs: number;
  readonly fromMs: number;
  readonly toMs: number;
  readonly fadeInMs: number;
  readonly fadeOutMs: number;
}

/** One track kept silent for a stretch of its session's time. */
export interface MuteSpan {
  readonly id: string;
  readonly asset: string;
  readonly fromMs: number;
  readonly toMs: number;
}

/** A chapter anchored to a moment of a session, so it moves with the edits. */
export interface Chapter {
  readonly id: string;
  readonly session: string;
  readonly atMs: number;
  readonly title: string;
}

export type ExportFormat = "mp3" | "m4a" | "wav";

export interface ExportSettings {
  readonly format: ExportFormat;
  readonly stereo: boolean;
  /** Integrated loudness the export is brought to: -16 (podcasts), -14 or -23 (broadcast). */
  readonly lufs: number;
  readonly chapters: boolean;
  readonly tags: boolean;
}

/** What the last export made, measured on the finished file. */
export interface ExportResult {
  readonly at: number;
  readonly format: ExportFormat;
  readonly size: number;
  readonly durationMs: number;
  /** Measured integrated loudness in tenths of a LUFS (-161 is -16.1): records hold whole numbers only. */
  readonly lufsTenths: number;
  /** Measured true peak in tenths of a dBTP. */
  readonly peakTenths: number;
  readonly chapters: number;
  /** `editedAt` of the draft the file was made from: older than the draft means stale. */
  readonly from: number;
  /** The file kept on this device; empty when it was too large to keep. */
  readonly cid: string;
}

/** How hard the voice tracks' background noise is taken out: 轻 holds it to 12 dB less, 标准 takes it all. */
export type Denoise = "off" | "light" | "standard";

interface SoundSettings {
  readonly denoise: Denoise;
}

/** When a quiet stretch counts as a long pause, and how much of it shortening leaves. */
export interface PauseRule {
  /** A stretch where nobody speaks for at least this long is a long pause. */
  readonly minMs: number;
  /** Shortening keeps this much of it, half on each side. */
  readonly keepMs: number;
}

/** A stretch of one recording session, in that session's own time. */
export interface SessionSpan {
  readonly session: string;
  readonly fromMs: number;
  readonly toMs: number;
}

/** One phrase or clause in a session's transcript, anchored in session time. */
export interface TranscriptSeg {
  readonly id: string;
  readonly session: string;
  readonly fromMs: number;
  readonly toMs: number;
  readonly speaker: string;
  readonly text: string;
}

/** Persistent transcript attached to an episode draft. */
export interface Transcript {
  readonly segs: readonly TranscriptSeg[];
  readonly speakers: Readonly<Record<string, string>>;
  readonly lang?: string;
}

/** Queued compressed audio chunk waiting to be sent to `svc.stt`. */
export interface TranscriptChunk {
  readonly session: string;
  readonly startMs: number;
  readonly cid: string;
  readonly mime: string;
}

/** Resumable background STT job state persisted on `EpisodeDraft`. */
export interface TranscriptJob {
  readonly status: "pending" | "failed";
  readonly session: string;
  readonly jobId: string;
  readonly chunkIndex: number;
  readonly totalChunks: number;
  readonly chunkStartMs: number;
  readonly chunkCid?: string;
  readonly chunkMime?: string;
  readonly chunksLeft?: readonly TranscriptChunk[];
  readonly lang?: string;
  readonly startedAt: number;
  readonly error?: string;
}

/** One timed piece returned by `svc.stt`. */
export interface SttToken {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly speaker?: string;
}

/** Compressed audio chunk handed to the object layer for transcription. */
export interface SttChunkInput {
  readonly session: string;
  readonly startMs: number;
  readonly bytes: Uint8Array;
  readonly mime: string;
}

export interface EpisodeDraft {
  readonly v: 2;
  readonly id: string;
  /** Empty until the person writes one. */
  readonly title: string;
  readonly about: string;
  /** 0 until the person numbers it. */
  readonly episodeNumber: number;
  readonly cover?: StoredAsset;
  readonly assets: readonly Asset[];
  readonly sessions: readonly Session[];
  readonly clips: readonly Clip[];
  readonly music: readonly MusicClip[];
  readonly mutes: readonly MuteSpan[];
  readonly chapters: readonly Chapter[];
  readonly export: ExportSettings;
  readonly lastExport?: ExportResult;
  /** Sound processing; none when unset. */
  readonly sound?: SoundSettings;
  /** The long-pause rule this episode uses; the default (`PAUSE_RULE`) when unset. */
  readonly pauseRule?: PauseRule;
  /** The long pauses the person skipped, by `pauseKey`. */
  readonly skippedPauses?: readonly string[];
  /** Transcribed speech anchored in session time; unset until transcribed. */
  readonly transcript?: Transcript;
  /** Segment IDs ignored by the person: shown with strikethrough and cut from playback. */
  readonly ignoredSegs?: readonly string[];
  /** Active or failed background STT job state for resume across navigation and reloads. */
  readonly transcriptJob?: TranscriptJob;
  /** When the cut last changed (what the export is compared with). */
  readonly editedAt: number;
  readonly updatedAt: number;
  /** Set when the episode is in the bin. */
  readonly binnedAt?: number;
}

/** Intro and outro music the show uses in every episode. */
export interface SoundKit {
  readonly intro?: {
    readonly label: string;
    readonly cid: string;
    readonly mime: string;
    readonly size: number;
    readonly durationMs: number;
  };
  readonly outro?: {
    readonly label: string;
    readonly cid: string;
    readonly mime: string;
    readonly size: number;
    readonly durationMs: number;
  };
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
  readonly kind: "full" | "trailer" | "bonus";
  readonly guests: readonly string[];
  readonly chapters: readonly { readonly id: string; readonly startMs: number; readonly title: string; readonly url?: string }[];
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
  readonly eventRef?: string;
  readonly eventTitle?: string;
  readonly eventStart?: number;
  readonly eventTz?: string;
  readonly tags?: readonly string[];
  readonly transcriptCid?: string;
  readonly speakers?: Readonly<Record<string, string>>;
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

/** A sound decoded on the page, handed to the object layer to keep. */
export interface AddedSound {
  readonly name: string;
  readonly source: Asset["source"];
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly durationMs: number;
  readonly peaks: readonly number[];
  /** Where it starts relative to the first file of the same session. */
  readonly offsetMs: number;
  /** Markers the recorder wrote into the file, in the file's time. */
  readonly cues: readonly { readonly atMs: number; readonly label: string }[];
}

/** How several added files relate: tracks of one session, or pieces one after another. */
export type AddAs = "session" | "pieces" | "music";

/** Submitted room booking paired with its optional compliance screening entry. */
export interface PodcastRoomBooking {
  readonly hold: CityHold;
  readonly space?: CitySpace;
  readonly entry?: FoldedFormEntry;
}

/** Input payload for reserving a podcast studio with its compliance screening answers. */
export interface PodcastRoomBookingInput {
  readonly spaceId: string;
  readonly start: number;
  readonly end: number;
  readonly title: string;
  readonly answers: Readonly<Record<string, unknown>>;
}

/** City podcast studio schedule and user's own room reservations. */
export interface PodcastRoomSnapshot {
  readonly spaces: readonly CitySpace[];
  readonly holds: readonly CityHold[];
  readonly defs: ReadonlyMap<string, ResolvedFormDef>;
  readonly mine: readonly PodcastRoomBooking[];
}

export interface PodcastSnapshot {
  readonly loaded: boolean;
  readonly cityDid: string;
  readonly me: string;
  readonly sttAvailable: boolean;
  readonly now: number;
  readonly zone?: number;
  readonly show: PodcastShow | null;
  readonly soundKit: SoundKit;
  /** Drafts not in the bin, newest edit first. */
  readonly drafts: readonly EpisodeDraft[];
  readonly binned: readonly EpisodeDraft[];
  readonly episodes: readonly PublishedEpisode[];
  readonly tapeTakes: readonly ImportedTapeTake[];
  readonly channels?: readonly MaterialChannel[];
  readonly archiveMaterials?: readonly ArchiveMaterialItem[];
  readonly privateMaterials?: readonly ArchiveMaterialItem[];
  readonly room?: PodcastRoomSnapshot;
  /** How many steps each draft can undo and redo in this session. */
  readonly history: Readonly<Record<string, { readonly undo: number; readonly redo: number }>>;
}

/** An edit to one draft; the model applies it, keeps it for undo and saves. */
export type Edit =
  | { readonly op: "cut"; readonly fromMs: number; readonly toMs: number }
  | { readonly op: "shorten"; readonly spans: readonly SessionSpan[] }
  | { readonly op: "skipPauses"; readonly keys: readonly string[] }
  | { readonly op: "split"; readonly atMs: number }
  | { readonly op: "restore"; readonly atMs: number }
  | { readonly op: "move"; readonly clip: string; readonly to: number }
  | { readonly op: "mute"; readonly asset: string; readonly fromMs: number; readonly toMs: number }
  | { readonly op: "unmute"; readonly mute: string }
  | { readonly op: "muteTrack"; readonly asset: string; readonly muted: boolean }
  | { readonly op: "chapter"; readonly atMs: number; readonly title: string }
  | { readonly op: "renameChapter"; readonly chapter: string; readonly title: string }
  | { readonly op: "removeChapter"; readonly chapter: string }
  | { readonly op: "placeMusic"; readonly asset: string; readonly atMs: number }
  | { readonly op: "fadeMusic"; readonly music: string; readonly fadeInMs: number; readonly fadeOutMs: number }
  | { readonly op: "removeMusic"; readonly music: string }
  | { readonly op: "renameAsset"; readonly asset: string; readonly speaker: string }
  | { readonly op: "removeAsset"; readonly asset: string }
  | { readonly op: "correctTranscript"; readonly segId: string; readonly text: string }
  | { readonly op: "ignoreTranscript"; readonly segIds: readonly string[] }
  | { readonly op: "deleteTranscript"; readonly segIds: readonly string[] }
  | { readonly op: "restoreTranscript"; readonly segIds: readonly string[] }
  | { readonly op: "renameSpeaker"; readonly speakerId: string; readonly name: string };

export interface DraftFields {
  readonly title?: string;
  readonly about?: string;
  readonly episodeNumber?: number;
  readonly cover?: StoredAsset | null;
  readonly export?: ExportSettings;
  readonly sound?: SoundSettings;
  readonly pauseRule?: PauseRule;
}

/** A city event with 播客 on and recordings the person may read, as far as cutting an episode from them needs. */
export interface PodcastEventRow {
  readonly event: string;
  readonly title: string;
  readonly start: number;
  readonly cancelled: boolean;
  /** How many of the event's recordings the person may read: their own, or a resident's the city has not hidden or kept private. */
  readonly takes: number;
  readonly durationMs: number;
}

/** The events 播客 can cut an episode from, by ref; `loaded` once the device has folded them. */
export interface PodcastEvents {
  readonly loaded: boolean;
  readonly rows: ReadonlyMap<string, PodcastEventRow>;
}

export interface PodcastModel {
  readonly sources: {
    readonly studio: Source<PodcastSnapshot>;
    readonly tile: Source<{ readonly waiting: number; readonly label: string; readonly unread: boolean }>;
    readonly events: Source<PodcastEvents>;
  };
  saveShow(input: ShowInput): Promise<void>;
  saveSoundKit(kit: SoundKit): Promise<void>;
  createDraft(): Promise<string>;
  setFields(draftId: string, fields: DraftFields): Promise<void>;
  edit(draftId: string, edit: Edit): Promise<void>;
  undo(draftId: string): Promise<void>;
  redo(draftId: string): Promise<void>;
  addSounds(draftId: string, sounds: readonly AddedSound[], as: AddAs): Promise<void>;
  importTapeTake(draftId: string, takeKey: string): Promise<void>;
  /** Makes the event's episode on this device once from every recording of it the person may read; refused when there is none. */
  createEventDraft(event: string): Promise<string>;
  bin(draftId: string): Promise<void>;
  unbin(draftId: string): Promise<void>;
  deleteDraft(draftId: string): Promise<void>;
  recordExport(draftId: string, result: Omit<ExportResult, "cid">, bytes: Uint8Array, mime: string): Promise<void>;
  storeAsset(bytes: Uint8Array, mime: string, path: string): Promise<StoredAsset>;
  readAsset(cid: string): Promise<Uint8Array | undefined>;
  pickArchiveCover?(cid: string, mime: string): Promise<StoredAsset>;
  loadTapeQuotes?(itemId: string): Promise<readonly TapeQuote[]>;
  startTranscript?(draftId: string, chunks: readonly SttChunkInput[], lang?: string): Promise<void>;
  resumeTranscript?(draftId: string): Promise<void>;
  cancelTranscript?(draftId: string): Promise<void>;
  bookRoom?(input: PodcastRoomBookingInput): Promise<{ readonly holdId: string; readonly entryId: string }>;
  cancelRoomBooking?(holdId: string): Promise<void>;
}

/**
 * Kept for `@pol-market/podcast-r2`, which renders in `podcast.host`. The
 * editor does not draw that place while publishing is not part of it (the
 * owner's roadmap, 2026-11-26: publishing comes after the editor).
 */
export interface CompiledFeedArtifacts {
  readonly feedXml: string;
  readonly chaptersJson: string;
  readonly transcriptVtt: string;
  readonly xiaoyuzhouNotes: string;
  readonly cleanPlainNotes: string;
  readonly wechatArticle: string;
}

export interface PodcastHostSlotOwner {
  readonly show: PodcastShow | null;
  readonly activeDraft:
    | { readonly id: string; readonly episodeNumber: number; readonly tracks: readonly { readonly id: string; readonly cid: string }[] }
    | undefined;
  readonly episodes: readonly PublishedEpisode[];
  readonly compiled: CompiledFeedArtifacts | undefined;
  readonly compileForBaseUrl: (baseUrl: string) => CompiledFeedArtifacts | undefined;
  readonly renderMasterAudio: () => Promise<{ readonly bytes: Uint8Array; readonly mime: string; readonly durationSec: number }>;
  readonly readStemBytes: (cid: string) => Promise<Uint8Array | undefined>;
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

/** What a failed transcription says: the English sentence the page translates. */
export const TRANSCRIPT_FAILED = {
  chunkLost: "Audio chunk is missing on this device. Start transcription again.",
  noChunk: "Missing audio chunk.",
  timedOut: "Transcription timed out. Choose Retry to continue.",
  expired: "The transcription job expired on the host. Choose Retry to start again.",
} as const;

/** The same sentences as a draft saved before they were said in English keeps them, each to its English. */
export const TRANSCRIPT_FAILED_BEFORE: Readonly<Record<string, string>> = {
  "转写音频分片已丢失，请重新转写": TRANSCRIPT_FAILED.chunkLost,
  缺少音频分片: TRANSCRIPT_FAILED.noChunk,
  "转写等待超时，请点击重试": TRANSCRIPT_FAILED.timedOut,
  "转写任务已过期，请点击重试": TRANSCRIPT_FAILED.expired,
};

declare module "../../../packages/ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "podcast.host": { kind: "list"; scope: "root"; owner: PodcastHostSlotOwner };
  }
}
