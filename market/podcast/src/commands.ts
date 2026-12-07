import {
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  defineCommands,
  recordCodeMap,
  resolveRecordSlug,
  type Schema,
  s,
  shortCodeOfId,
  type TapeQuote,
} from "@pol/app-kit";
import { episodeLength } from "./edit.ts";
import { exportChaptersJson, exportFeedXml } from "./feed.ts";
import type {
  AddAs,
  AddedSound,
  DraftFields,
  Edit,
  EpisodeDraft,
  ExportFormat,
  ExportResult,
  PodcastRoomBookingInput,
  PodcastShow,
  PodcastSnapshot,
  ShowInput,
  SoundKit,
  StoredAsset,
  SttChunkInput,
} from "./model.ts";
import { pauseRuleOk } from "./pauses.ts";
import { exportTranscriptSrt, exportTranscriptTxt, exportTranscriptVtt } from "./transcript.ts";

interface PodcastDraftSummary {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly about: string;
  readonly episodeNumber: number;
  readonly binned: boolean;
  readonly durationMs: number;
  readonly assetCount: number;
  readonly chapterCount: number;
  readonly hasTranscript: boolean;
  readonly updatedAt: number;
}

interface PodcastShowSummary {
  readonly title: string;
  readonly about: string;
  readonly author: string;
  readonly email: string;
  readonly lang: string;
  readonly category: string;
  readonly explicit: boolean;
  readonly guid: string;
  readonly feedUrl: string;
}

interface PodcastListOutput {
  readonly show?: PodcastShowSummary;
  readonly sttAvailable: boolean;
  readonly drafts: readonly PodcastDraftSummary[];
  readonly episodeCount: number;
}

interface PodcastDraftDetail {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly about: string;
  readonly episodeNumber: number;
  readonly binned: boolean;
  readonly durationMs: number;
  readonly assets: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: "voice" | "music";
    readonly speaker: string;
    readonly cid: string;
    readonly mime: string;
    readonly durationMs: number;
    readonly muted: boolean;
  }[];
  readonly chapters: readonly {
    readonly id: string;
    readonly session: string;
    readonly atMs: number;
    readonly title: string;
  }[];
  readonly exportFormat: ExportFormat;
  readonly exportLufs: number;
  readonly transcriptCount: number;
  readonly updatedAt: number;
}

interface PodcastCommandOps {
  readStudio(): Promise<PodcastSnapshot>;
  createDraft(): Promise<string>;
  setFields(draftId: string, fields: DraftFields): Promise<void>;
  edit(draftId: string, edit: Edit): Promise<void>;
  undo(draftId: string): Promise<void>;
  redo(draftId: string): Promise<void>;
  bin(draftId: string): Promise<void>;
  unbin(draftId: string): Promise<void>;
  deleteDraft(draftId: string): Promise<void>;
  addSounds(draftId: string, sounds: readonly AddedSound[], as: AddAs): Promise<void>;
  importTapeTake(draftId: string, takeKey: string): Promise<void>;
  createEventDraft(event: string): Promise<string>;
  recordExport(draftId: string, result: Omit<ExportResult, "cid">, bytes: Uint8Array, mime: string): Promise<void>;
  saveShow(input: ShowInput): Promise<void>;
  saveSoundKit(kit: SoundKit): Promise<void>;
  storeAsset(bytes: Uint8Array, mime: string, path: string): Promise<StoredAsset>;
  pickArchiveCover?(cid: string, mime: string): Promise<StoredAsset>;
  loadTapeQuotes?(itemId: string): Promise<readonly TapeQuote[]>;
  startTranscript?(draftId: string, chunks: readonly SttChunkInput[], lang?: string): Promise<void>;
  resumeTranscript?(draftId: string): Promise<void>;
  cancelTranscript?(draftId: string): Promise<void>;
  bookRoom?(input: PodcastRoomBookingInput): Promise<{ readonly holdId: string; readonly entryId: string }>;
  cancelRoomBooking?(holdId: string): Promise<void>;
}

const LOUDNESS = new Set([-16, -14, -23]);

const anyAnswerSchema: Schema<unknown> = {
  is: (value: unknown): value is unknown => value !== undefined,
  field: { type: "any" },
};

const storedAssetSchema = s.object({
  cid: s.string(200),
  hash: s.string(64),
  mime: s.string(80),
  size: s.int(),
  path: s.string(300),
});

const kitSlotSchema = s.object({
  label: s.string(80),
  cid: s.string(200),
  mime: s.string(80),
  size: s.int(),
  durationMs: s.int(),
});

const draftSummarySchema = s.object({
  id: s.doc(s.string(), "Draft ID"),
  code: s.doc(s.string(), "Short code for CLI addressing"),
  title: s.doc(s.string(), "Episode title"),
  about: s.doc(s.string(), "Episode description"),
  episodeNumber: s.doc(s.int(), "Episode number (0 when unset)"),
  binned: s.doc(s.boolean(), "Whether the draft is in the bin"),
  durationMs: s.doc(s.int(), "Current edited duration in milliseconds"),
  assetCount: s.doc(s.int(), "Number of attached audio tracks"),
  chapterCount: s.doc(s.int(), "Number of chapters"),
  hasTranscript: s.doc(s.boolean(), "Whether transcript segments exist"),
  updatedAt: s.doc(s.int(), "Last update timestamp in milliseconds"),
});

const showSummarySchema = s.object({
  title: s.string(),
  about: s.string(),
  author: s.string(),
  email: s.string(),
  lang: s.string(),
  category: s.string(),
  explicit: s.boolean(),
  guid: s.string(),
  feedUrl: s.string(),
});

const addedSoundArgSchema = s.object({
  name: s.string(200),
  source: s.oneOf("mic", "file", "tape"),
  bytes: s.bytes(256 * 1024 * 1024),
  mime: s.string(80),
  durationMs: s.number(),
  peaks: s.optional(s.array(s.number(), 240)),
  offsetMs: s.optional(s.number()),
  cues: s.optional(s.array(s.object({ atMs: s.number(), label: s.string(160) }), 200)),
});

const sttChunkArgSchema = s.object({
  session: s.string(64),
  startMs: s.number(),
  bytes: s.bytes(64 * 1024 * 1024),
  mime: s.string(80),
});

const SCREENING_VALIDATION_ERRORS = new Set([
  "Please choose a rating from 1 to 5.",
  "Please enter complete contact details.",
  "Please select a valid option.",
  "Please fill out this field.",
  "Please enter a link starting with http:// or https://.",
  "Input exceeds the character limit.",
]);

function fail(
  err: unknown,
  nextStep: string,
  overrides?: { readonly code?: ActionErrorCode; readonly field?: string },
): ActionOutcome<never> {
  const base = actionErrorOf(err);
  return {
    ok: false,
    error: {
      ...base,
      ...(overrides?.code !== undefined ? { code: overrides.code } : {}),
      ...(overrides?.field !== undefined ? { field: overrides.field } : {}),
      nextStep: base.nextStep ?? nextStep,
    },
  };
}

function notFoundDraft(): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "not_found",
      field: "id",
      retryable: false,
      messageKey: "Couldn’t find this episode.",
      nextStep: "Run podcast.list to inspect episode codes and IDs.",
    },
  };
}

function allDraftsOf(snap: PodcastSnapshot): readonly EpisodeDraft[] {
  return [...snap.drafts, ...snap.binned];
}

function resolveDraft(target: string, all: readonly EpisodeDraft[], codes: ReadonlyMap<string, string>): EpisodeDraft | undefined {
  const trimmed = target.trim();
  if (!trimmed) return undefined;
  return resolveRecordSlug(trimmed, all, (d) => d.id, undefined, codes);
}

function summarizeDraft(draft: EpisodeDraft, codes: ReadonlyMap<string, string>): PodcastDraftSummary {
  const code = codes.get(draft.id) ?? shortCodeOfId(draft.id, codes);
  return {
    id: draft.id,
    code,
    title: draft.title,
    about: draft.about,
    episodeNumber: draft.episodeNumber,
    binned: draft.binnedAt !== undefined,
    durationMs: episodeLength(draft.clips),
    assetCount: draft.assets.length,
    chapterCount: draft.chapters.length,
    hasTranscript: (draft.transcript?.segs.length ?? 0) > 0,
    updatedAt: draft.updatedAt,
  };
}

function summarizeShow(show: PodcastShow): PodcastShowSummary {
  return {
    title: show.title,
    about: show.about,
    author: show.author,
    email: show.email,
    lang: show.lang,
    category: show.category,
    explicit: show.explicit,
    guid: show.guid,
    feedUrl: show.feedUrl,
  };
}

function parseEditArgs(args: {
  readonly op: string;
  readonly fromMs?: number;
  readonly toMs?: number;
  readonly atMs?: number;
  readonly clip?: string;
  readonly to?: number;
  readonly asset?: string;
  readonly mute?: string;
  readonly muted?: boolean;
  readonly chapter?: string;
  readonly title?: string;
  readonly music?: string;
  readonly fadeInMs?: number;
  readonly fadeOutMs?: number;
  readonly speaker?: string;
  readonly segId?: string;
  readonly text?: string;
  readonly segIds?: readonly string[];
  readonly speakerId?: string;
  readonly name?: string;
  readonly keys?: readonly string[];
  readonly spans?: readonly { readonly session: string; readonly fromMs: number; readonly toMs: number }[];
}): Edit | string {
  switch (args.op) {
    case "cut":
      return args.fromMs !== undefined && args.toMs !== undefined
        ? { op: "cut", fromMs: args.fromMs, toMs: args.toMs }
        : "cut requires fromMs and toMs";
    case "shorten":
      return args.spans !== undefined ? { op: "shorten", spans: args.spans } : "shorten requires spans";
    case "skipPauses":
      return args.keys !== undefined ? { op: "skipPauses", keys: args.keys } : "skipPauses requires keys";
    case "split":
      return args.atMs !== undefined ? { op: "split", atMs: args.atMs } : "split requires atMs";
    case "restore":
      return args.atMs !== undefined ? { op: "restore", atMs: args.atMs } : "restore requires atMs";
    case "move":
      return args.clip !== undefined && args.to !== undefined ? { op: "move", clip: args.clip, to: args.to } : "move requires clip and to";
    case "mute":
      return args.asset !== undefined && args.fromMs !== undefined && args.toMs !== undefined
        ? { op: "mute", asset: args.asset, fromMs: args.fromMs, toMs: args.toMs }
        : "mute requires asset, fromMs, and toMs";
    case "unmute":
      return args.mute !== undefined ? { op: "unmute", mute: args.mute } : "unmute requires mute";
    case "muteTrack":
      return args.asset !== undefined && args.muted !== undefined
        ? { op: "muteTrack", asset: args.asset, muted: args.muted }
        : "muteTrack requires asset and muted";
    case "chapter":
      return args.atMs !== undefined && args.title !== undefined
        ? { op: "chapter", atMs: args.atMs, title: args.title }
        : "chapter requires atMs and title";
    case "renameChapter":
      return args.chapter !== undefined && args.title !== undefined
        ? { op: "renameChapter", chapter: args.chapter, title: args.title }
        : "renameChapter requires chapter and title";
    case "removeChapter":
      return args.chapter !== undefined ? { op: "removeChapter", chapter: args.chapter } : "removeChapter requires chapter";
    case "placeMusic":
      return args.asset !== undefined && args.atMs !== undefined
        ? { op: "placeMusic", asset: args.asset, atMs: args.atMs }
        : "placeMusic requires asset and atMs";
    case "fadeMusic":
      return args.music !== undefined && args.fadeInMs !== undefined && args.fadeOutMs !== undefined
        ? { op: "fadeMusic", music: args.music, fadeInMs: args.fadeInMs, fadeOutMs: args.fadeOutMs }
        : "fadeMusic requires music, fadeInMs, and fadeOutMs";
    case "removeMusic":
      return args.music !== undefined ? { op: "removeMusic", music: args.music } : "removeMusic requires music";
    case "renameAsset":
      return args.asset !== undefined && args.speaker !== undefined
        ? { op: "renameAsset", asset: args.asset, speaker: args.speaker }
        : "renameAsset requires asset and speaker";
    case "removeAsset":
      return args.asset !== undefined ? { op: "removeAsset", asset: args.asset } : "removeAsset requires asset";
    case "correctTranscript":
      return args.segId !== undefined && args.text !== undefined
        ? { op: "correctTranscript", segId: args.segId, text: args.text }
        : "correctTranscript requires segId and text";
    case "ignoreTranscript":
      return args.segIds !== undefined ? { op: "ignoreTranscript", segIds: args.segIds } : "ignoreTranscript requires segIds";
    case "deleteTranscript":
      return args.segIds !== undefined ? { op: "deleteTranscript", segIds: args.segIds } : "deleteTranscript requires segIds";
    case "restoreTranscript":
      return args.segIds !== undefined ? { op: "restoreTranscript", segIds: args.segIds } : "restoreTranscript requires segIds";
    case "renameSpeaker":
      return args.speakerId !== undefined && args.name !== undefined
        ? { op: "renameSpeaker", speakerId: args.speakerId, name: args.name }
        : "renameSpeaker requires speakerId and name";
    default:
      return `unknown edit op "${args.op}"`;
  }
}

interface PodcastCommandArgs {
  readonly list: { readonly includeBinned?: boolean; readonly limit?: number };
  readonly show: { readonly id: string };
  readonly create: { readonly title?: string; readonly about?: string; readonly episodeNumber?: number };
  readonly update: {
    readonly id: string;
    readonly title?: string;
    readonly about?: string;
    readonly episodeNumber?: number;
    readonly clearCover?: boolean;
    readonly cover?: StoredAsset;
    readonly exportFormat?: ExportFormat;
    readonly exportStereo?: boolean;
    readonly exportLufs?: number;
    readonly exportChapters?: boolean;
    readonly exportTags?: boolean;
    readonly denoise?: "off" | "light" | "standard";
    readonly pauseMinMs?: number;
    readonly pauseKeepMs?: number;
  };
  readonly edit: {
    readonly id: string;
    readonly op: string;
    readonly fromMs?: number;
    readonly toMs?: number;
    readonly atMs?: number;
    readonly clip?: string;
    readonly to?: number;
    readonly asset?: string;
    readonly mute?: string;
    readonly muted?: boolean;
    readonly chapter?: string;
    readonly title?: string;
    readonly music?: string;
    readonly fadeInMs?: number;
    readonly fadeOutMs?: number;
    readonly speaker?: string;
    readonly segId?: string;
    readonly text?: string;
    readonly segIds?: readonly string[];
    readonly speakerId?: string;
    readonly name?: string;
    readonly keys?: readonly string[];
    readonly spans?: readonly { readonly session: string; readonly fromMs: number; readonly toMs: number }[];
  };
  readonly undo: { readonly id: string };
  readonly redo: { readonly id: string };
  readonly bin: { readonly id: string; readonly restore?: boolean };
  readonly remove: { readonly id: string };
  readonly importAudio: {
    readonly id: string;
    readonly sounds: readonly {
      readonly name: string;
      readonly source: "mic" | "file" | "tape";
      readonly bytes: Uint8Array;
      readonly mime: string;
      readonly durationMs: number;
      readonly peaks?: readonly number[];
      readonly offsetMs?: number;
      readonly cues?: readonly { readonly atMs: number; readonly label: string }[];
    }[];
    readonly as?: AddAs;
  };
  readonly importTape: { readonly id: string; readonly takeKey: string };
  readonly createEventDraft: { readonly event: string };
  readonly storeAsset: { readonly bytes: Uint8Array; readonly mime: string; readonly path: string };
  readonly recordExport: {
    readonly id: string;
    readonly at?: number;
    readonly format: ExportFormat;
    readonly size: number;
    readonly durationMs: number;
    readonly lufsTenths: number;
    readonly peakTenths: number;
    readonly chapters: number;
    readonly from: number;
    readonly bytes: Uint8Array;
    readonly mime: string;
  };
  readonly saveShow: {
    readonly title: string;
    readonly about?: string;
    readonly author?: string;
    readonly email?: string;
    readonly lang?: string;
    readonly category?: string;
    readonly explicit?: boolean;
    readonly appleVerify?: string;
    readonly feedUrl?: string;
    readonly cover?: StoredAsset;
  };
  readonly saveSoundKit: {
    readonly intro?: SoundKit["intro"];
    readonly outro?: SoundKit["outro"];
  };
  readonly pickArchiveCover: { readonly cid: string; readonly mime: string };
  readonly loadTapeQuotes: { readonly itemId: string };
  readonly startTranscript: {
    readonly id: string;
    readonly chunks: readonly { readonly session: string; readonly startMs: number; readonly bytes: Uint8Array; readonly mime: string }[];
    readonly lang?: string;
  };
  readonly resumeTranscript: { readonly id: string };
  readonly cancelTranscript: { readonly id: string };
  readonly bookRoom: {
    readonly spaceId: string;
    readonly start: number;
    readonly end: number;
    readonly title: string;
    readonly answers?: Readonly<Record<string, unknown>>;
  };
  readonly cancelRoomBooking: { readonly holdId: string };
  readonly exportSrt: { readonly id: string; readonly speakerPrefix?: string };
  readonly exportVtt: { readonly id: string; readonly speakerPrefix?: string };
  readonly exportTxt: { readonly id: string; readonly speakerPrefix?: string };
  readonly exportFeed: { readonly baseUrl?: string; readonly draftId?: string };
}

interface PodcastCommandRet {
  readonly list: PodcastListOutput;
  readonly show: PodcastDraftDetail;
  readonly create: { readonly id: string; readonly code: string; readonly title: string; readonly episodeNumber: number };
  readonly update: { readonly id: string; readonly code: string; readonly updated: boolean };
  readonly edit: { readonly id: string; readonly code: string; readonly op: string };
  readonly undo: { readonly id: string; readonly code: string };
  readonly redo: { readonly id: string; readonly code: string };
  readonly bin: { readonly id: string; readonly code: string; readonly binned: boolean };
  readonly remove: { readonly id: string; readonly code: string; readonly removed: boolean };
  readonly importAudio: { readonly id: string; readonly code: string; readonly added: number };
  readonly importTape: { readonly id: string; readonly code: string; readonly takeKey: string };
  readonly createEventDraft: { readonly id: string; readonly code: string; readonly event: string };
  readonly storeAsset: StoredAsset;
  readonly recordExport: { readonly id: string; readonly code: string; readonly format: ExportFormat };
  readonly saveShow: { readonly saved: boolean; readonly title: string };
  readonly saveSoundKit: { readonly saved: boolean; readonly hasIntro: boolean; readonly hasOutro: boolean };
  readonly pickArchiveCover: StoredAsset;
  readonly loadTapeQuotes: { readonly itemId: string; readonly quotes: readonly TapeQuote[] };
  readonly startTranscript: { readonly id: string; readonly code: string; readonly chunks: number };
  readonly resumeTranscript: { readonly id: string; readonly code: string };
  readonly cancelTranscript: { readonly id: string; readonly code: string };
  readonly bookRoom: { readonly holdId: string; readonly entryId: string };
  readonly cancelRoomBooking: { readonly holdId: string; readonly cancelled: boolean };
  readonly exportSrt: { readonly id: string; readonly code: string; readonly format: "srt"; readonly content: string };
  readonly exportVtt: { readonly id: string; readonly code: string; readonly format: "vtt"; readonly content: string };
  readonly exportTxt: { readonly id: string; readonly code: string; readonly format: "txt"; readonly content: string };
  readonly exportFeed: { readonly feedXml: string; readonly chaptersJson?: string; readonly itemCount: number };
}

export function podcastCommands(ops: PodcastCommandOps) {
  return defineCommands<PodcastCommandArgs, PodcastCommandRet>({
    list: {
      doc: "List local podcast episode drafts and show metadata.",
      effect: "read",
      args: s.object({
        includeBinned: s.optional(s.doc(s.boolean(), "Include binned drafts")),
        limit: s.optional(s.doc(s.int(), "Maximum number of drafts to return")),
      }),
      ret: s.object({
        show: s.optional(showSummarySchema),
        sttAvailable: s.boolean(),
        drafts: s.array(draftSummarySchema),
        episodeCount: s.int(),
      }),
      async run(args) {
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          let list = args.includeBinned ? all : snap.drafts;
          if (args.limit !== undefined) {
            list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          }
          return {
            ok: true,
            data: {
              ...(snap.show ? { show: summarizeShow(snap.show) } : {}),
              sttAvailable: snap.sttAvailable,
              drafts: list.map((d) => summarizeDraft(d, codes)),
              episodeCount: snap.episodes.length,
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry podcast.list.");
        }
      },
    },
    show: {
      doc: "Inspect one podcast episode draft by short code or ID.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        title: s.string(),
        about: s.string(),
        episodeNumber: s.int(),
        binned: s.boolean(),
        durationMs: s.int(),
        assets: s.array(
          s.object({
            id: s.string(),
            name: s.string(),
            kind: s.oneOf("voice", "music"),
            speaker: s.string(),
            cid: s.string(),
            mime: s.string(),
            durationMs: s.int(),
            muted: s.boolean(),
          }),
        ),
        chapters: s.array(
          s.object({
            id: s.string(),
            session: s.string(),
            atMs: s.int(),
            title: s.string(),
          }),
        ),
        exportFormat: s.oneOf("mp3", "m4a", "wav"),
        exportLufs: s.int(),
        transcriptCount: s.int(),
        updatedAt: s.int(),
      }),
      errs: {
        not_found: "Couldn’t find this episode.",
      },
      async run({ id }) {
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(id, all, codes);
          if (!draft) return notFoundDraft();
          const code = codes.get(draft.id) ?? shortCodeOfId(draft.id, codes);
          return {
            ok: true,
            data: {
              id: draft.id,
              code,
              title: draft.title,
              about: draft.about,
              episodeNumber: draft.episodeNumber,
              binned: draft.binnedAt !== undefined,
              durationMs: episodeLength(draft.clips),
              assets: draft.assets.map((a) => ({
                id: a.id,
                name: a.name,
                kind: a.kind,
                speaker: a.speaker,
                cid: a.cid,
                mime: a.mime,
                durationMs: a.durationMs,
                muted: a.muted,
              })),
              chapters: draft.chapters.map((c) => ({
                id: c.id,
                session: c.session,
                atMs: c.atMs,
                title: c.title,
              })),
              exportFormat: draft.export.format,
              exportLufs: draft.export.lufs,
              transcriptCount: draft.transcript?.segs.length ?? 0,
              updatedAt: draft.updatedAt,
            },
          };
        } catch (err) {
          return fail(err, "Run podcast.list to inspect draft IDs, then retry podcast.show.");
        }
      },
    },
    create: {
      doc: "Create a new local podcast episode draft.",
      effect: "write",
      args: s.object({
        title: s.optional(s.doc(s.string(120), "Optional episode title")),
        about: s.optional(s.doc(s.string(4000), "Optional episode description")),
        episodeNumber: s.optional(s.doc(s.int(), "Optional episode number")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        title: s.string(),
        episodeNumber: s.int(),
      }),
      errs: {
        invalid: "Episode number must be zero or positive.",
      },
      async run(args) {
        if (args.episodeNumber !== undefined && args.episodeNumber < 0) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "episodeNumber",
              retryable: false,
              messageKey: "Episode number must be zero or positive.",
              nextStep: "Pass a non-negative integer for --episode-number.",
            },
          };
        }
        try {
          await ops.readStudio();
          const id = await ops.createDraft();
          const fields: DraftFields = {
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.about !== undefined ? { about: args.about } : {}),
            ...(args.episodeNumber !== undefined ? { episodeNumber: args.episodeNumber } : {}),
          };
          if (Object.keys(fields).length > 0) {
            await ops.setFields(id, fields);
          }
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const created = all.find((d) => d.id === id);
          return {
            ok: true,
            data: {
              id,
              code: codes.get(id) ?? shortCodeOfId(id, codes),
              title: created?.title ?? args.title ?? "",
              episodeNumber: created?.episodeNumber ?? args.episodeNumber ?? 0,
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry podcast.create.");
        }
      },
    },
    update: {
      doc: "Update metadata, export settings, denoise level, or pause rule on an episode draft.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        title: s.optional(s.string(120)),
        about: s.optional(s.string(4000)),
        episodeNumber: s.optional(s.int()),
        clearCover: s.optional(s.boolean()),
        cover: s.optional(storedAssetSchema),
        exportFormat: s.optional(s.oneOf("mp3", "m4a", "wav")),
        exportStereo: s.optional(s.boolean()),
        exportLufs: s.optional(s.int()),
        exportChapters: s.optional(s.boolean()),
        exportTags: s.optional(s.boolean()),
        denoise: s.optional(s.oneOf("off", "light", "standard")),
        pauseMinMs: s.optional(s.int()),
        pauseKeepMs: s.optional(s.int()),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        updated: s.boolean(),
      }),
      errs: {
        not_found: "Couldn’t find this episode.",
        invalid: "Choose -16, -14 or -23 LUFS for loudness.",
      },
      async run(args) {
        if (args.episodeNumber !== undefined && args.episodeNumber < 0) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "episodeNumber",
              retryable: false,
              messageKey: "Episode number must be zero or positive.",
              nextStep: "Pass a non-negative integer for --episode-number.",
            },
          };
        }
        if (args.exportLufs !== undefined && !LOUDNESS.has(args.exportLufs)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "exportLufs",
              retryable: false,
              messageKey: "Choose -16, -14 or -23 LUFS for loudness.",
              nextStep: "Pass --export-lufs with -16, -14, or -23.",
            },
          };
        }
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(args.id, all, codes);
          if (!draft) return notFoundDraft();

          const hasExport =
            args.exportFormat !== undefined ||
            args.exportStereo !== undefined ||
            args.exportLufs !== undefined ||
            args.exportChapters !== undefined ||
            args.exportTags !== undefined;
          const nextExport = hasExport
            ? {
                format: args.exportFormat ?? draft.export.format,
                stereo: args.exportStereo ?? draft.export.stereo,
                lufs: args.exportLufs ?? draft.export.lufs,
                chapters: args.exportChapters ?? draft.export.chapters,
                tags: args.exportTags ?? draft.export.tags,
              }
            : undefined;
          const hasPause = args.pauseMinMs !== undefined || args.pauseKeepMs !== undefined;
          const nextPause = hasPause
            ? {
                minMs: args.pauseMinMs ?? draft.pauseRule?.minMs ?? 1200,
                keepMs: args.pauseKeepMs ?? draft.pauseRule?.keepMs ?? 450,
              }
            : undefined;
          if (nextPause && !pauseRuleOk(nextPause)) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "pauseMinMs",
                retryable: false,
                messageKey: "Check the long pause settings.",
                nextStep: "Ensure pauseMinMs is between 300 and 10000 and pauseKeepMs is smaller than pauseMinMs.",
              },
            };
          }

          const fields: DraftFields = {
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.about !== undefined ? { about: args.about } : {}),
            ...(args.episodeNumber !== undefined ? { episodeNumber: args.episodeNumber } : {}),
            ...(args.clearCover ? { cover: null } : args.cover ? { cover: args.cover } : {}),
            ...(nextExport ? { export: nextExport } : {}),
            ...(args.denoise !== undefined ? { sound: { denoise: args.denoise } } : {}),
            ...(nextPause ? { pauseRule: nextPause } : {}),
          };
          await ops.setFields(draft.id, fields);
          return {
            ok: true,
            data: {
              id: draft.id,
              code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes),
              updated: true,
            },
          };
        } catch (err) {
          return fail(err, "Check episode fields and retry podcast.update.");
        }
      },
    },
    edit: {
      doc: "Apply a non-destructive timeline, chapter, music, or transcript edit to an episode draft.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        op: s.doc(
          s.oneOf(
            "cut",
            "shorten",
            "skipPauses",
            "split",
            "restore",
            "move",
            "mute",
            "unmute",
            "muteTrack",
            "chapter",
            "renameChapter",
            "removeChapter",
            "placeMusic",
            "fadeMusic",
            "removeMusic",
            "renameAsset",
            "removeAsset",
            "correctTranscript",
            "ignoreTranscript",
            "deleteTranscript",
            "restoreTranscript",
            "renameSpeaker",
          ),
          "Edit operation name",
        ),
        fromMs: s.optional(s.number()),
        toMs: s.optional(s.number()),
        atMs: s.optional(s.number()),
        clip: s.optional(s.string(64)),
        to: s.optional(s.int()),
        asset: s.optional(s.string(64)),
        mute: s.optional(s.string(64)),
        muted: s.optional(s.boolean()),
        chapter: s.optional(s.string(64)),
        title: s.optional(s.string(160)),
        music: s.optional(s.string(64)),
        fadeInMs: s.optional(s.number()),
        fadeOutMs: s.optional(s.number()),
        speaker: s.optional(s.string(60)),
        segId: s.optional(s.string(64)),
        text: s.optional(s.string(500)),
        segIds: s.optional(s.array(s.string(64), 20_000)),
        speakerId: s.optional(s.string(60)),
        name: s.optional(s.string(60)),
        keys: s.optional(s.array(s.string(80), 4000)),
        spans: s.optional(s.array(s.object({ session: s.string(64), fromMs: s.number(), toMs: s.number() }), 4000)),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        op: s.string(),
      }),
      errs: {
        not_found: "Couldn’t find this episode.",
        invalid: "Missing required parameters for the requested edit operation.",
      },
      async run(args) {
        const parsed = parseEditArgs(args);
        if (typeof parsed === "string") {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "op",
              retryable: false,
              messageKey: parsed,
              nextStep: "Pass the required arguments for the selected edit operation.",
            },
          };
        }
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(args.id, all, codes);
          if (!draft) return notFoundDraft();
          await ops.edit(draft.id, parsed);
          return {
            ok: true,
            data: {
              id: draft.id,
              code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes),
              op: parsed.op,
            },
          };
        } catch (err) {
          return fail(err, "Inspect episode state via podcast.show and retry podcast.edit.");
        }
      },
    },
    undo: {
      doc: "Undo the most recent timeline or transcript edit on an episode draft.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Episode draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string() }),
      errs: { not_found: "Couldn’t find this episode." },
      async run({ id }) {
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(id, all, codes);
          if (!draft) return notFoundDraft();
          await ops.undo(draft.id);
          return { ok: true, data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes) } };
        } catch (err) {
          return fail(err, "Run podcast.list to inspect draft IDs, then retry podcast.undo.");
        }
      },
    },
    redo: {
      doc: "Redo the most recently undone edit on an episode draft.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Episode draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string() }),
      errs: { not_found: "Couldn’t find this episode." },
      async run({ id }) {
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(id, all, codes);
          if (!draft) return notFoundDraft();
          await ops.redo(draft.id);
          return { ok: true, data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes) } };
        } catch (err) {
          return fail(err, "Run podcast.list to inspect draft IDs, then retry podcast.redo.");
        }
      },
    },
    bin: {
      doc: "Move an episode draft to the bin or restore it from the bin.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        restore: s.optional(s.doc(s.boolean(), "Set true to restore a binned draft")),
      }),
      ret: s.object({ id: s.string(), code: s.string(), binned: s.boolean() }),
      errs: { not_found: "Couldn’t find this episode." },
      async run({ id, restore }) {
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(id, all, codes);
          if (!draft) return notFoundDraft();
          if (restore) await ops.unbin(draft.id);
          else await ops.bin(draft.id);
          return {
            ok: true,
            data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes), binned: !restore },
          };
        } catch (err) {
          return fail(err, "Run podcast.list --include-binned to verify the episode ID.");
        }
      },
    },
    remove: {
      doc: "Permanently delete a local podcast episode draft.",
      effect: "write",
      confirm: true,
      args: s.object({ id: s.doc(s.text(128), "Episode draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string(), removed: s.boolean() }),
      errs: { not_found: "Couldn’t find this episode." },
      async run({ id }) {
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(id, all, codes);
          if (!draft) return notFoundDraft();
          const code = codes.get(draft.id) ?? shortCodeOfId(draft.id, codes);
          await ops.deleteDraft(draft.id);
          return { ok: true, data: { id: draft.id, code, removed: true } };
        } catch (err) {
          return fail(err, "Run podcast.list --include-binned to verify the episode ID.");
        }
      },
    },
    importAudio: {
      doc: "Import one or more audio tracks (raw bytes) into an episode draft.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        sounds: s.doc(s.array(addedSoundArgSchema, 32), "Audio tracks with raw bytes"),
        as: s.optional(s.doc(s.oneOf("session", "pieces", "music"), "How to place imported tracks")),
      }),
      ret: s.object({ id: s.string(), code: s.string(), added: s.int() }),
      errs: {
        not_found: "Couldn’t find this episode.",
        invalid: "At least one audio track is required.",
      },
      async run(args) {
        if (args.sounds.length === 0) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "sounds",
              retryable: false,
              messageKey: "At least one audio track is required.",
              nextStep: "Pass one or more audio entries with raw bytes and MIME type.",
            },
          };
        }
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(args.id, all, codes);
          if (!draft) return notFoundDraft();
          const normalized: AddedSound[] = args.sounds.map((item) => ({
            name: item.name,
            source: item.source,
            bytes: item.bytes,
            mime: item.mime,
            durationMs: item.durationMs,
            peaks: item.peaks ?? [],
            offsetMs: item.offsetMs ?? 0,
            cues: item.cues ?? [],
          }));
          await ops.addSounds(draft.id, normalized, args.as ?? "pieces");
          return {
            ok: true,
            data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes), added: normalized.length },
          };
        } catch (err) {
          return fail(err, "Verify audio bytes and MIME type (audio/*), then retry podcast.importAudio.");
        }
      },
    },
    importTape: {
      doc: "Import an existing city tape recording into an episode draft.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        takeKey: s.doc(s.text(200), "Tape recording key"),
      }),
      ret: s.object({ id: s.string(), code: s.string(), takeKey: s.string() }),
      errs: {
        not_found: "Couldn’t find this recording.",
      },
      async run({ id, takeKey }) {
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(id, all, codes);
          if (!draft) return notFoundDraft();
          const take = snap.tapeTakes.find((t) => t.key === takeKey);
          if (!take) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "takeKey",
                retryable: false,
                messageKey: "Couldn’t find this recording.",
                nextStep: "Verify the tape recording key exists on this device and retry.",
              },
            };
          }
          await ops.importTapeTake(draft.id, takeKey);
          return { ok: true, data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes), takeKey } };
        } catch (err) {
          return fail(err, "Verify the draft and recording key, then retry podcast.importTape.");
        }
      },
    },
    createEventDraft: {
      doc: "Create or open the episode draft populated from an event's readable recordings.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event record ref"),
      }),
      ret: s.object({ id: s.string(), code: s.string(), event: s.string() }),
      errs: {
        not_found: "This event has no recordings you can use.",
      },
      async run({ event }) {
        try {
          const id = await ops.createEventDraft(event);
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          return { ok: true, data: { id, code: codes.get(id) ?? shortCodeOfId(id, codes), event } };
        } catch (err) {
          return fail(err, "Ensure the event has at least one readable recording before retrying.", { code: "not_found", field: "event" });
        }
      },
    },
    storeAsset: {
      doc: "Store cover art or audio asset bytes in the local device blob store.",
      effect: "write",
      args: s.object({
        bytes: s.doc(s.bytes(64 * 1024 * 1024), "Raw image or audio bytes"),
        mime: s.doc(s.text(80), "MIME type (image/* or audio/*)"),
        path: s.doc(s.text(300), "Logical asset path"),
      }),
      ret: storedAssetSchema,
      async run({ bytes, mime, path }) {
        try {
          const stored = await ops.storeAsset(bytes, mime, path);
          return { ok: true, data: stored };
        } catch (err) {
          return fail(err, "Ensure MIME type is image/* or audio/* and retry podcast.storeAsset.");
        }
      },
    },
    recordExport: {
      doc: "Store mastered export audio bytes and metadata on an episode draft.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        at: s.optional(s.int()),
        format: s.oneOf("mp3", "m4a", "wav"),
        size: s.int(),
        durationMs: s.int(),
        lufsTenths: s.int(),
        peakTenths: s.int(),
        chapters: s.int(),
        from: s.int(),
        bytes: s.bytes(256 * 1024 * 1024),
        mime: s.text(80),
      }),
      ret: s.object({ id: s.string(), code: s.string(), format: s.oneOf("mp3", "m4a", "wav") }),
      errs: { not_found: "Couldn’t find this episode." },
      async run(args) {
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(args.id, all, codes);
          if (!draft) return notFoundDraft();
          await ops.recordExport(
            draft.id,
            {
              at: args.at ?? snap.now,
              format: args.format,
              size: args.size,
              durationMs: args.durationMs,
              lufsTenths: args.lufsTenths,
              peakTenths: args.peakTenths,
              chapters: args.chapters,
              from: args.from,
            },
            args.bytes,
            args.mime,
          );
          return { ok: true, data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes), format: args.format } };
        } catch (err) {
          return fail(err, "Check local device storage and retry podcast.recordExport.");
        }
      },
    },
    saveShow: {
      doc: "Create or update this resident's podcast show metadata record.",
      effect: "write",
      args: s.object({
        title: s.doc(s.string(80), "Show title"),
        about: s.optional(s.string(2000)),
        author: s.optional(s.string(200)),
        email: s.optional(s.string(254)),
        lang: s.optional(s.string(35)),
        category: s.optional(s.string(40)),
        explicit: s.optional(s.boolean()),
        appleVerify: s.optional(s.string(200)),
        feedUrl: s.optional(s.string(2000)),
        cover: s.optional(storedAssetSchema),
      }),
      ret: s.object({ saved: s.boolean(), title: s.string() }),
      errs: { invalid: "Enter a show title." },
      async run(args) {
        const title = args.title.trim();
        if (!title) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "title",
              retryable: false,
              messageKey: "Enter a show title.",
              nextStep: "Pass a non-empty --title for the podcast show.",
            },
          };
        }
        try {
          await ops.readStudio();
          await ops.saveShow({
            title,
            about: args.about ?? "",
            author: args.author ?? "",
            email: args.email ?? "",
            lang: args.lang ?? "zh-CN",
            category: args.category ?? "Technology",
            explicit: args.explicit ?? false,
            appleVerify: args.appleVerify ?? "",
            feedUrl: args.feedUrl ?? "",
            ...(args.cover ? { cover: args.cover } : {}),
          });
          return { ok: true, data: { saved: true, title } };
        } catch (err) {
          return fail(err, "Verify identity and show metadata, then retry podcast.saveShow.");
        }
      },
    },
    saveSoundKit: {
      doc: "Save intro and outro music slots for the local sound kit.",
      effect: "write",
      args: s.object({
        intro: s.optional(kitSlotSchema),
        outro: s.optional(kitSlotSchema),
      }),
      ret: s.object({ saved: s.boolean(), hasIntro: s.boolean(), hasOutro: s.boolean() }),
      async run(args) {
        try {
          await ops.readStudio();
          const kit: SoundKit = {
            ...(args.intro ? { intro: args.intro } : {}),
            ...(args.outro ? { outro: args.outro } : {}),
          };
          await ops.saveSoundKit(kit);
          return { ok: true, data: { saved: true, hasIntro: Boolean(kit.intro), hasOutro: Boolean(kit.outro) } };
        } catch (err) {
          return fail(err, "Check local device storage and retry podcast.saveSoundKit.");
        }
      },
    },
    pickArchiveCover: {
      doc: "Select an archive image blob as cover artwork.",
      effect: "write",
      args: s.object({ cid: s.text(200), mime: s.text(80) }),
      ret: storedAssetSchema,
      errs: { unavailable: "Archive cover picking is not available." },
      async run({ cid, mime }) {
        if (!ops.pickArchiveCover) {
          return {
            ok: false,
            error: {
              code: "unavailable",
              retryable: false,
              messageKey: "Archive cover picking is not available.",
              nextStep: "Use podcast.storeAsset with raw image bytes instead.",
            },
          };
        }
        try {
          await ops.readStudio();
          const stored = await ops.pickArchiveCover(cid, mime);
          return { ok: true, data: stored };
        } catch (err) {
          return fail(err, "Verify the archive image CID and retry podcast.pickArchiveCover.");
        }
      },
    },
    loadTapeQuotes: {
      doc: "Extract timestamped transcript quotes from an archived recording item.",
      effect: "read",
      args: s.object({ itemId: s.doc(s.text(200), "Archive material item ID") }),
      ret: s.object({
        itemId: s.string(),
        quotes: s.array(
          s.object({
            id: s.string(),
            text: s.string(),
            speaker: s.string(),
            timeMs: s.int(),
            timeLabel: s.string(),
            kind: s.oneOf("mark", "quote"),
          }),
        ),
      }),
      async run({ itemId }) {
        try {
          await ops.readStudio();
          const quotes = ops.loadTapeQuotes ? await ops.loadTapeQuotes(itemId) : [];
          return { ok: true, data: { itemId, quotes } };
        } catch (err) {
          return fail(err, "Verify the archive item ID and retry podcast.loadTapeQuotes.");
        }
      },
    },
    startTranscript: {
      doc: "Submit compressed audio chunks for background speech transcription.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        chunks: s.array(sttChunkArgSchema, 100),
        lang: s.optional(s.string(35)),
      }),
      ret: s.object({ id: s.string(), code: s.string(), chunks: s.int() }),
      errs: {
        not_found: "Couldn’t find this episode.",
        unavailable: "This city doesn’t have speech transcription.",
      },
      async run({ id, chunks, lang }) {
        if (!ops.startTranscript) {
          return {
            ok: false,
            error: {
              code: "unavailable",
              retryable: false,
              messageKey: "This city doesn’t have speech transcription.",
              nextStep: "Enable svc.stt on the city host before starting transcription.",
            },
          };
        }
        try {
          const snap = await ops.readStudio();
          if (!snap.sttAvailable) {
            return {
              ok: false,
              error: {
                code: "unavailable",
                retryable: false,
                messageKey: "This city doesn’t have speech transcription.",
                nextStep: "Enable svc.stt on the city host before starting transcription.",
              },
            };
          }
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(id, all, codes);
          if (!draft) return notFoundDraft();
          await ops.startTranscript(draft.id, chunks, lang);
          return { ok: true, data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes), chunks: chunks.length } };
        } catch (err) {
          return fail(err, "Check speech transcription service availability and retry.");
        }
      },
    },
    resumeTranscript: {
      doc: "Resume a pending or failed background transcription job on an episode draft.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Episode draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string() }),
      errs: {
        not_found: "Couldn’t find this episode.",
        unavailable: "This city doesn’t have speech transcription.",
      },
      async run({ id }) {
        if (!ops.resumeTranscript) {
          return {
            ok: false,
            error: {
              code: "unavailable",
              retryable: false,
              messageKey: "This city doesn’t have speech transcription.",
              nextStep: "Enable svc.stt on the city host before resuming transcription.",
            },
          };
        }
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(id, all, codes);
          if (!draft) return notFoundDraft();
          await ops.resumeTranscript(draft.id);
          return { ok: true, data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes) } };
        } catch (err) {
          return fail(err, "Check speech transcription status and retry.");
        }
      },
    },
    cancelTranscript: {
      doc: "Cancel an active background transcription job on an episode draft.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Episode draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string() }),
      errs: { not_found: "Couldn’t find this episode." },
      async run({ id }) {
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(id, all, codes);
          if (!draft) return notFoundDraft();
          await ops.cancelTranscript?.(draft.id);
          return { ok: true, data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes) } };
        } catch (err) {
          return fail(err, "Run podcast.list to inspect draft IDs, then retry.");
        }
      },
    },
    bookRoom: {
      doc: "Book a podcast recording studio space with required screening form answers.",
      effect: "write",
      args: s.object({
        spaceId: s.doc(s.text(128), "Podcast space ID"),
        start: s.doc(s.int(), "Booking start timestamp in milliseconds"),
        end: s.doc(s.int(), "Booking end timestamp in milliseconds"),
        title: s.doc(s.text(200), "Session title"),
        answers: s.optional(s.record(anyAnswerSchema)),
      }),
      ret: s.object({ holdId: s.string(), entryId: s.string() }),
      errs: {
        invalid: "Please fill out this field.",
        not_found: "Choose a podcast room.",
        conflict: "Conflicts with an existing booking.",
        unavailable: "Room booking is not available.",
      },
      async run(args) {
        if (!ops.bookRoom) {
          return {
            ok: false,
            error: {
              code: "unavailable",
              retryable: false,
              messageKey: "Room booking is not available.",
              nextStep: "Ensure the city has spaces configured before booking.",
            },
          };
        }
        if (args.end <= args.start) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "end",
              retryable: false,
              messageKey: "End time must be after start time.",
              nextStep: "Pass an --end timestamp greater than --start.",
            },
          };
        }
        try {
          const res = await ops.bookRoom({
            spaceId: args.spaceId,
            start: args.start,
            end: args.end,
            title: args.title,
            answers: args.answers ?? {},
          });
          return { ok: true, data: res };
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          if (msg === "Choose a podcast room.") {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "spaceId",
                retryable: false,
                messageKey: msg,
                nextStep: "Run podcast.roomState to list available podcast room space IDs.",
              },
            };
          }
          if (SCREENING_VALIDATION_ERRORS.has(msg)) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "answers",
                retryable: false,
                messageKey: msg,
                nextStep: "Provide all required screening answers from podcast.roomState, then retry.",
              },
            };
          }
          if (msg === "Enter a purpose.") {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "title",
                retryable: false,
                messageKey: msg,
                nextStep: "Pass a non-empty --title for the booking.",
              },
            };
          }
          if (msg === "Choose an end time after the start time.") {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "end",
                retryable: false,
                messageKey: msg,
                nextStep: "Pass an --end timestamp greater than --start.",
              },
            };
          }
          if (msg === "The reservation details aren’t in the expected format.") {
            return {
              ok: false,
              error: {
                code: "invalid",
                retryable: false,
                messageKey: msg,
                nextStep: "Check spaceId, title, start, and end values, then retry.",
              },
            };
          }
          return fail(err, "Verify room availability and required screening answers, then retry.");
        }
      },
    },
    cancelRoomBooking: {
      doc: "Cancel one of your own podcast room bookings.",
      effect: "write",
      args: s.object({ holdId: s.doc(s.text(200), "Room hold ID") }),
      ret: s.object({ holdId: s.string(), cancelled: s.boolean() }),
      errs: {
        not_found: "Reservation not found.",
        forbidden: "You can only cancel your own bookings.",
      },
      async run({ holdId }) {
        if (!ops.cancelRoomBooking) {
          return {
            ok: false,
            error: {
              code: "unavailable",
              retryable: false,
              messageKey: "Room booking cancellation is not available.",
              nextStep: "Check spaces availability and retry.",
            },
          };
        }
        try {
          const snap = await ops.readStudio();
          const hold = snap.room?.holds.find((h) => h.id === holdId);
          if (!hold) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "holdId",
                retryable: false,
                messageKey: "Reservation not found.",
                nextStep: "Check active bookings and pass a valid --hold-id.",
              },
            };
          }
          if (!snap.me || hold.by !== snap.me || hold.eventHold) {
            return {
              ok: false,
              error: {
                code: "forbidden",
                field: "holdId",
                retryable: false,
                messageKey: "You can only cancel your own bookings.",
                nextStep: "Sign in as the booking author before cancelling.",
              },
            };
          }
          await ops.cancelRoomBooking(holdId);
          return { ok: true, data: { holdId, cancelled: true } };
        } catch (err) {
          return fail(err, "Verify booking ownership and retry podcast.cancelRoomBooking.");
        }
      },
    },
    exportSrt: {
      doc: "Export an episode draft's active transcript as SubRip (.srt) subtitles.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        speakerPrefix: s.optional(s.doc(s.string(40), "Fallback label prefix for unnamed speakers")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        format: s.oneOf("srt"),
        content: s.string(),
      }),
      errs: { not_found: "Couldn’t find this episode." },
      async run({ id, speakerPrefix }) {
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(id, all, codes);
          if (!draft) return notFoundDraft();
          const prefix = speakerPrefix ?? "Speaker ";
          const content = exportTranscriptSrt(draft, (sp) => `${prefix}${sp}`);
          return {
            ok: true,
            data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes), format: "srt", content },
          };
        } catch (err) {
          return fail(err, "Run podcast.list to inspect draft IDs, then retry podcast.exportSrt.");
        }
      },
    },
    exportVtt: {
      doc: "Export an episode draft's active transcript as WebVTT (.vtt) captions.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        speakerPrefix: s.optional(s.doc(s.string(40), "Fallback label prefix for unnamed speakers")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        format: s.oneOf("vtt"),
        content: s.string(),
      }),
      errs: { not_found: "Couldn’t find this episode." },
      async run({ id, speakerPrefix }) {
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(id, all, codes);
          if (!draft) return notFoundDraft();
          const prefix = speakerPrefix ?? "Speaker ";
          const content = exportTranscriptVtt(draft, (sp) => `${prefix}${sp}`);
          return {
            ok: true,
            data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes), format: "vtt", content },
          };
        } catch (err) {
          return fail(err, "Run podcast.list to inspect draft IDs, then retry podcast.exportVtt.");
        }
      },
    },
    exportTxt: {
      doc: "Export an episode draft's active transcript as plain text.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        speakerPrefix: s.optional(s.doc(s.string(40), "Fallback label prefix for unnamed speakers")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        format: s.oneOf("txt"),
        content: s.string(),
      }),
      errs: { not_found: "Couldn’t find this episode." },
      async run({ id, speakerPrefix }) {
        try {
          const snap = await ops.readStudio();
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          const draft = resolveDraft(id, all, codes);
          if (!draft) return notFoundDraft();
          const prefix = speakerPrefix ?? "Speaker ";
          const content = exportTranscriptTxt(draft, (sp) => `${prefix}${sp}`);
          return {
            ok: true,
            data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes), format: "txt", content },
          };
        } catch (err) {
          return fail(err, "Run podcast.list to inspect draft IDs, then retry podcast.exportTxt.");
        }
      },
    },
    exportFeed: {
      doc: "Compile the local podcast RSS 2.0 feed XML and optional episode chapters JSON.",
      effect: "read",
      args: s.object({
        baseUrl: s.optional(s.doc(s.string(500), "Public hosting base URL for enclosure links")),
        draftId: s.optional(s.doc(s.string(128), "Optional draft short code or ID to include in the feed")),
      }),
      ret: s.object({
        feedXml: s.string(),
        chaptersJson: s.optional(s.string()),
        itemCount: s.int(),
      }),
      errs: { not_found: "Couldn’t find this episode." },
      async run({ baseUrl, draftId }) {
        try {
          const snap = await ops.readStudio();
          let draft: EpisodeDraft | undefined;
          if (draftId !== undefined && draftId.trim() !== "") {
            const all = allDraftsOf(snap);
            const codes = recordCodeMap(all.map((d) => d.id));
            draft = resolveDraft(draftId, all, codes);
            if (!draft) {
              return {
                ok: false,
                error: {
                  code: "not_found",
                  field: "draftId",
                  retryable: false,
                  messageKey: "Couldn’t find this episode.",
                  nextStep: "Run podcast.list to inspect episode codes and IDs.",
                },
              };
            }
          }
          const feedXml = exportFeedXml({
            show: snap.show,
            episodes: snap.episodes,
            ...(draft ? { draft } : {}),
            ...(baseUrl ? { baseUrl } : {}),
          });
          const chaptersJson = draft ? exportChaptersJson(draft) : undefined;
          const itemCount = snap.episodes.length + (draft && !snap.episodes.some((ep) => ep.key === draft.id) ? 1 : 0);
          return {
            ok: true,
            data: {
              feedXml,
              ...(chaptersJson !== undefined ? { chaptersJson } : {}),
              itemCount,
            },
          };
        } catch (err) {
          return fail(err, "Check show and draft metadata and retry podcast.exportFeed.");
        }
      },
    },
  });
}

export type PodcastCommands = ReturnType<typeof podcastCommands>;
