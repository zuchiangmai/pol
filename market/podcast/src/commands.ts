import {
  type ActionError,
  type ActionOutcome,
  actionErrorOf,
  type CommandConfirm,
  type CommandEffect,
  type CommandEnv,
  defineCommands,
  type NextStepResolver,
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
  ExportResult,
  PodcastRoomBookingInput,
  PodcastShow,
  PodcastSnapshot,
  ShowInput,
  SoundKit,
  StoredAsset,
  SttChunkInput,
} from "./model.ts";
import { PAUSE_KEEP_CHOICES, PAUSE_MIN_CHOICES, PAUSE_RULE, pauseRuleOk } from "./pauses.ts";
import { exportTranscriptSrt, exportTranscriptTxt, exportTranscriptVtt } from "./transcript.ts";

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

function notFoundDraft(field = "id"): ErrOutcome {
  return {
    ok: false,
    error: {
      code: "not_found",
      field,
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
  return trimmed ? resolveRecordSlug(trimmed, all, (d) => d.id, undefined, codes) : undefined;
}

function summarizeDraft(draft: EpisodeDraft, codes: ReadonlyMap<string, string>) {
  return {
    id: draft.id,
    code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes),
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

function summarizeShow(show: PodcastShow) {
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

type ErrOutcome = Readonly<{ readonly ok: false; readonly error: ActionError }>;

function cmd<A = Record<never, never>, R = never>(spec: {
  readonly doc: string;
  readonly effect: CommandEffect;
  readonly args?: Schema<A>;
  readonly ret?: Schema<unknown>;
  readonly errs?: Readonly<Record<string, string>>;
  readonly confirm?: CommandConfirm<NoInfer<A>>;
  readonly nextStep?: NextStepResolver;
  readonly run: (args: NoInfer<A>, env?: CommandEnv) => Promise<ActionOutcome<R>>;
}) {
  return spec;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> }
    ? [A] extends [never]
      ? Record<never, never>
      : A
    : Record<never, never>;
};
type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...a: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

const LIMIT_ARG = s.optional(s.doc(s.int(), "Maximum number of items to return"));
const CURSOR_ARG = s.optional(s.doc(s.string(256), "Pagination cursor from a previous call"));

function paginateItems<T>(
  all: readonly T[],
  limit: number | undefined,
  cursor: string | undefined,
  keyOf?: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") return { items: all };
  let start = 0;
  if (trimmed !== "") {
    const byKey = keyOf ? all.findIndex((item) => keyOf(item) === trimmed) : -1;
    if (byKey >= 0) {
      start = byKey + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(trimmed);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
  const items = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  const end = start + items.length;
  if (end >= all.length || items.length === 0) return { items };
  const last = items.at(-1);
  const token = keyOf && last !== undefined ? keyOf(last) : String(end);
  return { items, nextCursor: token !== "" ? token : String(end) };
}

function multiPageWindow(
  lengths: readonly number[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly active: boolean; readonly start: number; readonly end?: number; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") return { active: false, start: 0 };
  const maxLen = lengths.reduce((m, n) => Math.max(m, n), 0);
  const m = trimmed === "" ? undefined : /^(?:offset:)?(\d+)$/.exec(trimmed);
  const start = trimmed === "" ? 0 : m ? Math.min(maxLen, Number.parseInt(m[1] ?? "0", 10)) : maxLen;
  const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
  const end = cap !== undefined ? start + cap : undefined;
  const nextCursor = end !== undefined && end < maxLen ? String(end) : undefined;
  return {
    active: true,
    start,
    ...(end !== undefined ? { end } : {}),
    ...(nextCursor !== undefined ? { nextCursor } : {}),
  };
}

export const settingsCommands = ["saveSoundKit", "saveShow"] as const satisfies readonly (keyof ReturnType<typeof podcastCommands>)[];

export function podcastCommands(ops: PodcastCommandOps) {
  const withDraft = async <T>(
    rawId: string,
    fn: (draft: EpisodeDraft, code: string, snap: PodcastSnapshot) => Promise<ActionOutcome<T>>,
  ): Promise<ActionOutcome<T>> => {
    const snap = await ops.readStudio();
    const all = allDraftsOf(snap);
    const codes = recordCodeMap(all.map((d) => d.id));
    const draft = resolveDraft(rawId, all, codes);
    if (!draft) return notFoundDraft();
    return fn(draft, codes.get(draft.id) ?? shortCodeOfId(draft.id, codes), snap);
  };

  const transcriptExport = <F extends "srt" | "vtt" | "txt">(
    format: F,
    render: (draft: EpisodeDraft, speaker: (sp: string) => string) => string,
  ) => ({
    args: s.object({
      id: s.doc(s.text(128), "Episode draft short code or ID"),
      speakerPrefix: s.optional(s.doc(s.string(40), "Fallback label prefix for unnamed speakers")),
    }),
    ret: s.object({
      id: s.string(),
      code: s.string(),
      format: s.oneOf(format),
      content: s.string(),
    }),
    errs: { not_found: "Couldn’t find this episode." } as const,
    run: ({ id, speakerPrefix }: { readonly id: string; readonly speakerPrefix?: string }) =>
      withDraft(id, async (draft, code) => {
        const prefix = speakerPrefix ?? "Speaker ";
        return { ok: true, data: { id: draft.id, code, format, content: render(draft, (sp) => `${prefix}${sp}`) } };
      }),
  });

  const defs = {
    list: cmd({
      doc: "List local podcast episode drafts and show metadata.",
      effect: "read",
      args: s.object({
        includeBinned: s.optional(s.doc(s.boolean(), "Include binned drafts")),
        limit: s.optional(s.doc(s.int(), "Maximum number of drafts to return")),
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        show: s.optional(showSummarySchema),
        sttAvailable: s.boolean(),
        drafts: s.array(draftSummarySchema),
        episodeCount: s.int(),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry podcast.list.",
      async run(args) {
        const snap = await ops.readStudio();
        const all = allDraftsOf(snap);
        const codes = recordCodeMap(all.map((d) => d.id));
        const list = args.includeBinned ? all : snap.drafts;
        const page = paginateItems(list, args.limit, args.cursor, (d) => d.id);
        return {
          ok: true,
          data: {
            ...(snap.show ? { show: summarizeShow(snap.show) } : {}),
            sttAvailable: snap.sttAvailable,
            drafts: page.items.map((d) => summarizeDraft(d, codes)),
            episodeCount: snap.episodes.length,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    show: cmd({
      doc: "Inspect one podcast episode draft by short code or ID.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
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
        nextCursor: s.optional(s.string()),
      }),
      errs: { not_found: "Couldn’t find this episode." },
      nextStep: "Run podcast.list to inspect draft IDs, then retry podcast.show.",
      run: ({ id, limit, cursor }) =>
        withDraft(id, async (draft, code) => {
          const allAssets = draft.assets.map((a) => ({
            id: a.id,
            name: a.name,
            kind: a.kind,
            speaker: a.speaker,
            cid: a.cid,
            mime: a.mime,
            durationMs: a.durationMs,
            muted: a.muted,
          }));
          const allChapters = draft.chapters.map((c) => ({ id: c.id, session: c.session, atMs: c.atMs, title: c.title }));
          const win = multiPageWindow([allAssets.length, allChapters.length], limit, cursor);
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
              assets: win.active ? allAssets.slice(win.start, win.end) : allAssets,
              chapters: win.active ? allChapters.slice(win.start, win.end) : allChapters,
              exportFormat: draft.export.format,
              exportLufs: draft.export.lufs,
              transcriptCount: draft.transcript?.segs.length ?? 0,
              updatedAt: draft.updatedAt,
              ...(win.nextCursor !== undefined ? { nextCursor: win.nextCursor } : {}),
            },
          };
        }),
    }),
    create: cmd({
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
      errs: { invalid: "Episode number must be zero or positive." },
      nextStep: "Check local device storage and retry podcast.create.",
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
        await ops.readStudio();
        const id = await ops.createDraft();
        const fields: DraftFields = {
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.about !== undefined ? { about: args.about } : {}),
          ...(args.episodeNumber !== undefined ? { episodeNumber: args.episodeNumber } : {}),
        };
        if (Object.keys(fields).length > 0) await ops.setFields(id, fields);
        const all = allDraftsOf(await ops.readStudio());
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
      },
    }),
    update: cmd({
      doc: "Update metadata, export settings, denoise level, or pause rule on an episode draft.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        title: s.optional(s.doc(s.string(120), "Episode title, up to 120 characters")),
        about: s.optional(s.doc(s.string(4000), "Episode description, up to 4,000 characters")),
        episodeNumber: s.optional(s.doc(s.int(), "Nonnegative episode number. Use 0 to leave it unset.")),
        clearCover: s.optional(s.doc(s.boolean(), "Remove the episode cover even if a new cover is supplied")),
        cover: s.optional(s.doc(storedAssetSchema, "Stored cover image with its CID, hash, MIME type, byte size and path")),
        exportFormat: s.optional(s.doc(s.oneOf("mp3", "m4a", "wav"), "Audio file format for future exports")),
        exportStereo: s.optional(s.doc(s.boolean(), "Export stereo audio instead of mono")),
        exportLufs: s.optional(s.doc(s.int(), "Target loudness in LUFS. Choose -16, -14 or -23.")),
        exportChapters: s.optional(s.doc(s.boolean(), "Include chapter markers in exports")),
        exportTags: s.optional(s.doc(s.boolean(), "Include metadata tags in exports")),
        denoise: s.optional(s.doc(s.oneOf("off", "light", "standard"), "Noise reduction level for the episode")),
        pauseMinMs: s.optional(s.doc(s.int(), `Minimum pause to shorten in milliseconds. Choose from ${PAUSE_MIN_CHOICES.join(", ")}.`)),
        pauseKeepMs: s.optional(
          s.doc(s.int(), `Pause to keep in milliseconds. Choose from ${PAUSE_KEEP_CHOICES.join(", ")} and stay below pauseMinMs.`),
        ),
      }),
      ret: s.object({ id: s.string(), code: s.string(), updated: s.boolean() }),
      errs: {
        not_found: "Couldn’t find this episode.",
        invalid: "Choose -16, -14 or -23 LUFS for loudness.",
      },
      nextStep: "Check episode fields and retry podcast.update.",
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
        return withDraft(args.id, async (draft, code) => {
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
                minMs: args.pauseMinMs ?? draft.pauseRule?.minMs ?? PAUSE_RULE.minMs,
                keepMs: args.pauseKeepMs ?? draft.pauseRule?.keepMs ?? PAUSE_RULE.keepMs,
              }
            : undefined;
          if (nextPause && !pauseRuleOk(nextPause)) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field:
                  !PAUSE_MIN_CHOICES.some((min) => min === nextPause.minMs) || args.pauseKeepMs === undefined
                    ? "pauseMinMs"
                    : "pauseKeepMs",
                retryable: false,
                messageKey: "Check the long pause settings.",
                nextStep: `Choose pauseMinMs from ${PAUSE_MIN_CHOICES.join(", ")} and pauseKeepMs from ${PAUSE_KEEP_CHOICES.join(", ")}. Keep less than the minimum.`,
              },
            };
          }
          await ops.setFields(draft.id, {
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.about !== undefined ? { about: args.about } : {}),
            ...(args.episodeNumber !== undefined ? { episodeNumber: args.episodeNumber } : {}),
            ...(args.clearCover ? { cover: null } : args.cover ? { cover: args.cover } : {}),
            ...(nextExport ? { export: nextExport } : {}),
            ...(args.denoise !== undefined ? { sound: { denoise: args.denoise } } : {}),
            ...(nextPause ? { pauseRule: nextPause } : {}),
          });
          return { ok: true, data: { id: draft.id, code, updated: true } };
        });
      },
    }),
    edit: cmd({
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
        fromMs: s.optional(s.doc(s.number(), "Start of the range to cut or mute, in milliseconds")),
        toMs: s.optional(s.doc(s.number(), "End of the range to cut or mute, in milliseconds")),
        atMs: s.optional(s.doc(s.number(), "Timeline position in milliseconds for split, restore, chapter or placeMusic")),
        clip: s.optional(s.doc(s.string(64), "Clip ID to move")),
        to: s.optional(s.doc(s.int(), "Zero-based destination index for the moved clip")),
        asset: s.optional(s.doc(s.string(64), "Audio asset ID to mute, place as music, rename or remove")),
        mute: s.optional(s.doc(s.string(64), "Mute region ID to remove with unmute")),
        muted: s.optional(s.doc(s.boolean(), "Set to true to silence the entire track or false to restore it")),
        chapter: s.optional(s.doc(s.string(64), "Chapter ID to rename or remove")),
        title: s.optional(s.doc(s.string(160), "New or updated chapter title, up to 160 characters")),
        music: s.optional(s.doc(s.string(64), "Music placement ID to fade or remove")),
        fadeInMs: s.optional(s.doc(s.number(), "Music fade-in duration in milliseconds")),
        fadeOutMs: s.optional(s.doc(s.number(), "Music fade-out duration in milliseconds")),
        speaker: s.optional(s.doc(s.string(60), "Speaker label to assign with renameAsset")),
        segId: s.optional(s.doc(s.string(64), "Transcript segment ID to correct")),
        text: s.optional(s.doc(s.string(500), "Replacement text for the transcript segment, up to 500 characters")),
        segIds: s.optional(s.doc(s.array(s.string(64), 20_000), "Up to 20,000 transcript segment IDs to ignore, delete or restore")),
        speakerId: s.optional(s.doc(s.string(60), "Transcript speaker ID to rename")),
        name: s.optional(s.doc(s.string(60), "New display name for the speaker, up to 60 characters")),
        keys: s.optional(s.doc(s.array(s.string(80), 4000), "Up to 4,000 pause keys in session@fromMs format to skip")),
        spans: s.optional(
          s.doc(
            s.array(s.object({ session: s.string(64), fromMs: s.number(), toMs: s.number() }), 4000),
            "Up to 4,000 ranges to shorten, with session ID and start and end offsets in milliseconds",
          ),
        ),
      }),
      ret: s.object({ id: s.string(), code: s.string(), op: s.string() }),
      errs: {
        not_found: "Couldn’t find this episode.",
        invalid: "Missing required parameters for the requested edit operation.",
      },
      nextStep: "Inspect episode state via podcast.show and retry podcast.edit.",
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
        return withDraft(args.id, async (draft, code) => {
          await ops.edit(draft.id, parsed);
          return { ok: true, data: { id: draft.id, code, op: parsed.op as string } };
        });
      },
    }),
    undo: cmd({
      doc: "Undo the most recent timeline or transcript edit on an episode draft.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Episode draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string() }),
      errs: { not_found: "Couldn’t find this episode." },
      nextStep: "Run podcast.list to inspect draft IDs, then retry podcast.undo.",
      run: ({ id }) =>
        withDraft(id, async (draft, code) => {
          await ops.undo(draft.id);
          return { ok: true, data: { id: draft.id, code } };
        }),
    }),
    redo: cmd({
      doc: "Redo the most recently undone edit on an episode draft.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Episode draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string() }),
      errs: { not_found: "Couldn’t find this episode." },
      nextStep: "Run podcast.list to inspect draft IDs, then retry podcast.redo.",
      run: ({ id }) =>
        withDraft(id, async (draft, code) => {
          await ops.redo(draft.id);
          return { ok: true, data: { id: draft.id, code } };
        }),
    }),
    bin: cmd({
      doc: "Move an episode draft to the bin or restore it from the bin.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        restore: s.optional(s.doc(s.boolean(), "Set true to restore a binned draft")),
      }),
      ret: s.object({ id: s.string(), code: s.string(), binned: s.boolean() }),
      errs: { not_found: "Couldn’t find this episode." },
      nextStep: "Run podcast.list --include-binned to verify the episode ID.",
      run: ({ id, restore }) =>
        withDraft(id, async (draft, code) => {
          if (restore) await ops.unbin(draft.id);
          else await ops.bin(draft.id);
          return { ok: true, data: { id: draft.id, code, binned: !restore } };
        }),
    }),
    remove: cmd({
      doc: "Permanently delete a local podcast episode draft.",
      effect: "write",
      confirm: true,
      args: s.object({ id: s.doc(s.text(128), "Episode draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string(), removed: s.boolean() }),
      errs: { not_found: "Couldn’t find this episode." },
      nextStep: "Run podcast.list --include-binned to verify the episode ID.",
      run: ({ id }) =>
        withDraft(id, async (draft, code) => {
          await ops.deleteDraft(draft.id);
          return { ok: true, data: { id: draft.id, code, removed: true } };
        }),
    }),
    importAudio: cmd({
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
      nextStep: "Verify audio bytes and MIME type (audio/*), then retry podcast.importAudio.",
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
        return withDraft(args.id, async (draft, code) => {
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
          return { ok: true, data: { id: draft.id, code, added: normalized.length } };
        });
      },
    }),
    importTape: cmd({
      doc: "Import an existing city tape recording into an episode draft.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        takeKey: s.doc(s.text(200), "Tape recording key"),
      }),
      ret: s.object({ id: s.string(), code: s.string(), takeKey: s.string() }),
      errs: { not_found: "Couldn’t find this recording." },
      nextStep: "Verify the draft and recording key, then retry podcast.importTape.",
      run: ({ id, takeKey }) =>
        withDraft(id, async (draft, code, snap) => {
          if (!snap.tapeTakes.some((t) => t.key === takeKey)) {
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
          return { ok: true, data: { id: draft.id, code, takeKey } };
        }),
    }),
    createEventDraft: cmd({
      doc: "Create or open the episode draft populated from an event's readable recordings.",
      effect: "write",
      args: s.object({ event: s.doc(s.text(256), "Event record ref") }),
      ret: s.object({ id: s.string(), code: s.string(), event: s.string() }),
      errs: { not_found: "This event has no recordings you can use." },
      nextStep: "Ensure the event has at least one readable recording before retrying.",
      async run({ event }) {
        try {
          const id = await ops.createEventDraft(event);
          const all = allDraftsOf(await ops.readStudio());
          const codes = recordCodeMap(all.map((d) => d.id));
          return { ok: true, data: { id, code: codes.get(id) ?? shortCodeOfId(id, codes), event } };
        } catch (err) {
          return { ok: false, error: { ...actionErrorOf(err), code: "not_found", field: "event" } };
        }
      },
    }),
    storeAsset: cmd({
      doc: "Store cover art or audio asset bytes in the local device blob store.",
      effect: "write",
      args: s.object({
        bytes: s.doc(s.bytes(64 * 1024 * 1024), "Raw image or audio bytes"),
        mime: s.doc(s.text(80), "MIME type (image/* or audio/*)"),
        path: s.doc(s.text(300), "Logical asset path"),
      }),
      ret: storedAssetSchema,
      nextStep: "Ensure MIME type is image/* or audio/* and retry podcast.storeAsset.",
      async run({ bytes, mime, path }) {
        return { ok: true, data: await ops.storeAsset(bytes, mime, path) };
      },
    }),
    recordExport: cmd({
      doc: "Store mastered export audio bytes and metadata on an episode draft.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        at: s.optional(s.doc(s.int(), "Export time as a Unix timestamp in milliseconds. Defaults to now.")),
        format: s.doc(s.oneOf("mp3", "m4a", "wav"), "File format of the exported audio"),
        size: s.doc(s.int(), "Size of the exported audio in bytes"),
        durationMs: s.doc(s.int(), "Duration of the exported audio in milliseconds"),
        lufsTenths: s.doc(s.int(), "Measured loudness in tenths of a LUFS, for example -160 for -16 LUFS"),
        peakTenths: s.doc(s.int(), "Measured peak level in tenths of a decibel"),
        chapters: s.doc(s.int(), "Number of chapter markers in the export"),
        from: s.doc(s.int(), "Source draft’s editedAt timestamp in milliseconds when the export began"),
        bytes: s.doc(s.bytes(256 * 1024 * 1024), "Mastered audio file bytes, up to 256 MiB"),
        mime: s.doc(s.text(80), "MIME type of the exported audio"),
      }),
      ret: s.object({ id: s.string(), code: s.string(), format: s.oneOf("mp3", "m4a", "wav") }),
      errs: { not_found: "Couldn’t find this episode." },
      nextStep: "Check local device storage and retry podcast.recordExport.",
      run: (args) =>
        withDraft(args.id, async (draft, code, snap) => {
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
          return { ok: true, data: { id: draft.id, code, format: args.format } };
        }),
    }),
    saveShow: cmd({
      doc: "Create or update this resident's podcast show metadata record.",
      effect: "write",
      args: s.object({
        title: s.doc(s.string(80), "Show title"),
        about: s.optional(s.doc(s.string(2000), "Show description for the podcast feed, up to 2,000 characters")),
        author: s.optional(s.doc(s.string(200), "Author name for the podcast feed, up to 200 characters")),
        email: s.optional(s.doc(s.string(254), "Podcast contact email address, up to 254 characters")),
        lang: s.optional(s.doc(s.string(35), "Language tag for the podcast feed")),
        category: s.optional(s.doc(s.string(40), "Show category for the podcast directory, up to 40 characters")),
        explicit: s.optional(s.doc(s.boolean(), "Mark the show as containing explicit content")),
        appleVerify: s.optional(s.doc(s.string(200), "Apple Podcasts verification code for the feed")),
        feedUrl: s.optional(s.doc(s.string(2000), "Public URL of the podcast RSS feed")),
        cover: s.optional(s.doc(storedAssetSchema, "Stored cover image with its CID, hash, MIME type, byte size and path")),
      }),
      ret: s.object({ saved: s.boolean(), title: s.string() }),
      errs: { invalid: "Enter a show title." },
      nextStep: "Verify identity and show metadata, then retry podcast.saveShow.",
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
      },
    }),
    saveSoundKit: cmd({
      doc: "Save intro and outro music slots for the local sound kit.",
      effect: "write",
      args: s.object({
        intro: s.optional(s.doc(kitSlotSchema, "Opening audio with its label, CID, MIME type, byte size and duration in milliseconds")),
        outro: s.optional(s.doc(kitSlotSchema, "Closing audio with its label, CID, MIME type, byte size and duration in milliseconds")),
      }),
      ret: s.object({ saved: s.boolean(), hasIntro: s.boolean(), hasOutro: s.boolean() }),
      nextStep: "Check local device storage and retry podcast.saveSoundKit.",
      async run(args) {
        await ops.readStudio();
        const kit: SoundKit = {
          ...(args.intro ? { intro: args.intro } : {}),
          ...(args.outro ? { outro: args.outro } : {}),
        };
        await ops.saveSoundKit(kit);
        return { ok: true, data: { saved: true, hasIntro: Boolean(kit.intro), hasOutro: Boolean(kit.outro) } };
      },
    }),
    pickArchiveCover: cmd({
      doc: "Select an archive image blob as cover artwork.",
      effect: "write",
      args: s.object({
        cid: s.doc(s.text(200), "Archive image CID to use as the cover"),
        mime: s.doc(s.text(80), "MIME type of the Archive cover image"),
      }),
      ret: storedAssetSchema,
      errs: { unavailable: "Archive cover picking is not available." },
      nextStep: "Verify the archive image CID and retry podcast.pickArchiveCover.",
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
        await ops.readStudio();
        return { ok: true, data: await ops.pickArchiveCover(cid, mime) };
      },
    }),
    loadTapeQuotes: cmd({
      doc: "Extract timestamped transcript quotes from an archived recording item.",
      effect: "read",
      args: s.object({
        itemId: s.doc(s.text(200), "Archive material item ID"),
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        itemId: s.string(),
        quotes: s.array(
          s.object({
            timeMs: s.int(),
            timeLabel: s.string(),
            speaker: s.string(),
            text: s.string(),
            marked: s.boolean(),
          }),
        ),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Verify the archive item ID and retry podcast.loadTapeQuotes.",
      async run({ itemId, limit, cursor }) {
        await ops.readStudio();
        const allQuotes = ops.loadTapeQuotes ? await ops.loadTapeQuotes(itemId) : [];
        const page = paginateItems(allQuotes, limit, cursor);
        return {
          ok: true,
          data: {
            itemId,
            quotes: page.items,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    startTranscript: cmd({
      doc: "Submit compressed audio chunks for background speech transcription.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Episode draft short code or ID"),
        chunks: s.doc(
          s.array(sttChunkArgSchema, 100),
          "Up to 100 compressed audio chunks with session ID, offset in milliseconds, bytes and MIME type",
        ),
        lang: s.optional(s.doc(s.string(35), "Spoken language tag for transcription")),
      }),
      ret: s.object({ id: s.string(), code: s.string(), chunks: s.int() }),
      errs: {
        not_found: "Couldn’t find this episode.",
        unavailable: "This city doesn’t have speech transcription.",
      },
      nextStep: "Check speech transcription service availability and retry.",
      async run({ id, chunks, lang }) {
        const start = ops.startTranscript;
        if (!start) {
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
        return withDraft(id, async (draft, code, snap) => {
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
          await start(draft.id, chunks, lang);
          return { ok: true, data: { id: draft.id, code, chunks: chunks.length } };
        });
      },
    }),
    resumeTranscript: cmd({
      doc: "Resume a pending or failed background transcription job on an episode draft.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Episode draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string() }),
      errs: {
        not_found: "Couldn’t find this episode.",
        unavailable: "This city doesn’t have speech transcription.",
      },
      nextStep: "Check speech transcription status and retry.",
      async run({ id }) {
        const resume = ops.resumeTranscript;
        if (!resume) {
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
        return withDraft(id, async (draft, code) => {
          await resume(draft.id);
          return { ok: true, data: { id: draft.id, code } };
        });
      },
    }),
    cancelTranscript: cmd({
      doc: "Cancel an active background transcription job on an episode draft.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Episode draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string() }),
      errs: { not_found: "Couldn’t find this episode." },
      nextStep: "Run podcast.list to inspect draft IDs, then retry.",
      run: ({ id }) =>
        withDraft(id, async (draft, code) => {
          await ops.cancelTranscript?.(draft.id);
          return { ok: true, data: { id: draft.id, code } };
        }),
    }),
    bookRoom: cmd({
      doc: "Book a podcast recording studio space with required screening form answers.",
      effect: "write",
      args: s.object({
        spaceId: s.doc(s.text(128), "Podcast space ID"),
        start: s.doc(s.int(), "Booking start timestamp in milliseconds"),
        end: s.doc(s.int(), "Booking end timestamp in milliseconds"),
        title: s.doc(s.text(200), "Session title"),
        answers: s.optional(s.doc(s.record(anyAnswerSchema), "Room booking answers keyed by form field ID")),
      }),
      ret: s.object({ holdId: s.string(), entryId: s.string() }),
      errs: {
        invalid: "Please fill out this field.",
        not_found: "Choose a podcast room.",
        conflict: "Conflicts with an existing booking.",
        unavailable: "Room booking is not available.",
      },
      nextStep: "Verify room availability and required screening answers, then retry.",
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
          return {
            ok: true,
            data: await ops.bookRoom({
              spaceId: args.spaceId,
              start: args.start,
              end: args.end,
              title: args.title,
              answers: args.answers ?? {},
            }),
          };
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
          throw err;
        }
      },
    }),
    cancelRoomBooking: cmd({
      doc: "Cancel one of your own podcast room bookings.",
      effect: "write",
      args: s.object({ holdId: s.doc(s.text(200), "Room hold ID") }),
      ret: s.object({ holdId: s.string(), cancelled: s.boolean() }),
      errs: {
        not_found: "Reservation not found.",
        forbidden: "You can only cancel your own bookings.",
      },
      nextStep: "Verify booking ownership and retry podcast.cancelRoomBooking.",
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
      },
    }),
    exportSrt: cmd({
      doc: "Export an episode draft's active transcript as SubRip (.srt) subtitles.",
      effect: "read",
      nextStep: "Run podcast.list to inspect draft IDs, then retry podcast.exportSrt.",
      ...transcriptExport("srt", exportTranscriptSrt),
    }),
    exportVtt: cmd({
      doc: "Export an episode draft's active transcript as WebVTT (.vtt) captions.",
      effect: "read",
      nextStep: "Run podcast.list to inspect draft IDs, then retry podcast.exportVtt.",
      ...transcriptExport("vtt", exportTranscriptVtt),
    }),
    exportTxt: cmd({
      doc: "Export an episode draft's active transcript as plain text.",
      effect: "read",
      nextStep: "Run podcast.list to inspect draft IDs, then retry podcast.exportTxt.",
      ...transcriptExport("txt", exportTranscriptTxt),
    }),
    exportFeed: cmd({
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
      nextStep: "Check show and draft metadata and retry podcast.exportFeed.",
      async run({ baseUrl, draftId }) {
        const snap = await ops.readStudio();
        let draft: EpisodeDraft | undefined;
        if (draftId !== undefined && draftId.trim() !== "") {
          const all = allDraftsOf(snap);
          const codes = recordCodeMap(all.map((d) => d.id));
          draft = resolveDraft(draftId, all, codes);
          if (!draft) return notFoundDraft("draftId");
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
          data: { feedXml, ...(chaptersJson !== undefined ? { chaptersJson } : {}), itemCount },
        };
      },
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type PodcastCommands = ReturnType<typeof podcastCommands>;
