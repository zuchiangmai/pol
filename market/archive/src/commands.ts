import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  ARCHIVE_RECORD_TEXT_LIMIT,
  ARCHIVE_TEXT_KINDS,
  ARCHIVE_TEXT_LIMIT,
  type ArticleDelivery,
  actionErrorOf,
  archiveCreditsOf,
  articleDelivery,
  type CommandConfirm,
  type CommandEffect,
  type CommandEnv,
  CreatorCredits,
  cleanManuscript,
  collectionCreditFields,
  compileManuscript,
  creatorFields,
  creatorMatches,
  defineCommands,
  hashCommandInput,
  type Infer,
  isArchiveText,
  isManuscript,
  type Manuscript,
  manuscriptMarkdown,
  manuscriptProblems,
  type NextStepResolver,
  paginateEventItems as paginateItems,
  pruneAgentCollaborators,
  recordCodeMap,
  recordingBreaks,
  resolveRecordSlug,
  type Schema,
  type ServiceBridge,
  s,
  shortCodeOfId,
  type TranscriptFile,
  translationLang,
  utf8,
  withInteraction,
} from "@pol/app-kit";
import { readingTape, restoreFigureMetadata } from "./article.ts";
import { legacyCityPair, manuscriptKeys, manuscriptLang, manuscriptStatus } from "./article-languages.ts";
import { CatalogBody, catalogFields, TidyInput } from "./catalog.ts";
import {
  type Composition,
  type CompositionResult,
  composeChanged,
  composeConflict,
  composeInvalid,
  composeMismatch,
  composeMissing,
  compositionArgs,
} from "./composition.ts";
import { eventBlocks, hasArticle, materialKind } from "./event-materials.ts";
import { pairedArticleBlockOf } from "./fold.ts";
import { guestInboxCommands } from "./guest-inbox.ts";
import type { ArcCard, ArcFlip, Archive, ArcMarkTo, ArcNewItem, ArcSharer, Block, Chan, TranscriptMode } from "./model.ts";
import { PREVIEW_PAGES } from "./model.ts";
import { formatTranscriptExport, orderedChannelBlocks, parseIntakeText, queryRecordingOptions, wallKindOf } from "./query.ts";
import {
  type AdoptArchiveDeliverableInput,
  type AdoptArchiveDeliverableResult,
  type ArchiveDeliverableCtx,
  type ArchiveDeliverableInput,
  adoptArchiveDeliverable,
  adoptArchiveDeliverableArgs,
  adoptedArchiveDeliverable,
  type InspectArchiveDeliverableInput,
  type InspectArchiveDeliverableResult,
  inspectArchiveDeliverable,
  inspectArchiveDeliverableArgs,
  inspectedArchiveDeliverable,
  type SaveRecapInput,
  type SaveRecapResult,
  saveArchiveRecap,
  savedRecapResult,
  saveRecapArgs,
} from "./recap.ts";
import { blockHrefOf, chanHref, eventMatsHref } from "./routes.ts";
import { sha256 } from "./sha.ts";
import { visibleSources } from "./sources.ts";
import { transcriptChanges } from "./transcript-edit.ts";

interface ArchiveDeckAudioPartInput {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly dur: number;
  readonly lv?: string;
}

const creatorTerms = (b: CreatorCredits) => b.creator?.flatMap((c) => [c.name ?? "", c.roleName ?? ""]) ?? [];

interface ArchiveDeckInput extends CreatorCredits {
  readonly from?: readonly string[];
  readonly title: string;
  readonly bytes: Uint8Array;
  readonly type: string;
  readonly name: string;
  readonly pages: number;
  readonly picture?: {
    readonly bytes: Uint8Array;
    readonly type: string;
    readonly w: number;
    readonly h: number;
  };
  readonly take?: string;
  readonly audio?: {
    readonly bytes: Uint8Array;
    readonly mime: string;
    readonly dur: number;
    readonly name?: string;
  };
  readonly audioParts?: readonly ArchiveDeckAudioPartInput[];
  readonly flips?: readonly ArcFlip[];
  readonly end?: number;
}

interface PublishArticleFigureInput {
  readonly photo?: string;
  readonly cid?: string;
  readonly bytes?: Uint8Array;
  readonly type?: string;
  readonly title?: string;
  readonly w?: number;
  readonly h?: number;
}

interface PublishArticleCoverInput {
  readonly cid?: string;
  readonly bytes?: Uint8Array;
  readonly type?: string;
  readonly w?: number;
  readonly h?: number;
}

export interface PublishArticleInput extends CreatorCredits {
  readonly work: string;
  readonly lang: string;
  readonly title?: string;
  readonly subtitle?: string;
  readonly about?: string;
  readonly manuscript: Manuscript;
  readonly figures?: readonly PublishArticleFigureInput[];
  readonly cover?: PublishArticleCoverInput | null;
  readonly channel?: string;
}

export interface PublishArticleResult {
  readonly id: string;
  readonly code: string;
  readonly work: string;
  readonly lang: string;
  readonly file: string;
  readonly created: boolean;
  readonly pending: boolean;
  readonly delivery: ArticleDelivery;
  readonly publishedAt: number;
  readonly updatedAt: number;
  readonly sections: number;
  readonly href: string;
}

interface ArchiveCommandOps {
  guestInbox?(): ServiceBridge | undefined;
  publishArticle?(input: PublishArticleInput): Promise<PublishArticleResult>;
  saveRecap?(input: SaveRecapInput): Promise<ActionOutcome<SaveRecapResult>>;
  inspectDeliverable?(deliverable: ArchiveDeliverableInput): ActionOutcome<InspectArchiveDeliverableResult>;
  adoptDeliverable?(input: AdoptArchiveDeliverableInput): Promise<ActionOutcome<AdoptArchiveDeliverableResult>>;
  readArchive(
    target?:
      | "index"
      | { readonly deck: string; readonly lang: string }
      | { readonly take: string; readonly lang: string; readonly articleRef?: string }
      | { readonly link: string },
  ): Promise<Archive>;
  setPref(key: "space" | "tidy" | "tr", value: string | boolean): Promise<void>;
  newChannel(title: string, set?: boolean, owner?: string, credits?: CreatorCredits): Promise<string>;
  setCollectionCredits(id: string, credits: CreatorCredits): Promise<void>;
  addItem(chanId: string, item: ArcNewItem, priv?: boolean, sharer?: ArcSharer | null): Promise<string>;
  composeArticle(input: Composition): Promise<CompositionResult>;
  addDeck(chanId: string, deck: ArchiveDeckInput, priv?: boolean, sharer?: ArcSharer | null): Promise<string>;
  connect(chanId: string, targetId: string, on: boolean): Promise<void>;
  autoCollect(chanId: string, events: readonly string[], tags: readonly string[]): Promise<void>;
  reorder(chanId: string, id: string, before: string | null): Promise<void>;
  edit(kind: "b" | "c", id: string, key: string, value: unknown): Promise<void>;
  dropChannel(id: string): Promise<void>;
  comment(id: string, text: string): Promise<void>;
  mark(id: string, to: ArcMarkTo): Promise<void>;
  saveFlips(blockId: string, flips: readonly ArcFlip[], end: number): Promise<void>;
  alignReplayFlips?(blockId: string): Promise<void>;
  setCredits(id: string, credits: CreatorCredits, articleLanguage?: string): Promise<void>;
  saveArticle(blockId: string, lang: string, article: Manuscript, credits?: CreatorCredits): Promise<void>;
  translateTake(
    takeId: string,
    lang: string,
    stop?: AbortSignal,
    part?: "transcript" | "article",
    sourceLang?: string,
  ): Promise<{ readonly done: number; readonly total: number }>;
  transcribeTake(takeId: string, mode?: TranscriptMode): Promise<void>;
  transcriptVersions(takeId: string): Promise<{ previous: TranscriptFile; current: TranscriptFile }>;
  importTranscript(takeId: string, captions: string): Promise<number>;
  fillCard(id: string): Promise<void>;
  card(url: string): Promise<ArcCard | null>;
  readFile(cid: string): Promise<Uint8Array | undefined>;
  loadTapes(takeIds?: readonly string[]): Promise<void>;
  loadSearchTranscripts(ids: ReadonlySet<string>): void;
  loadReports(reportIds?: readonly string[]): Promise<void>;
  design(payload: unknown): Promise<unknown>;
}

const MAX_FILE_BYTES = 200 * 1024 * 1024;

const anyDefinedSchema: Schema<unknown> = {
  is: (value: unknown): value is unknown => value !== undefined,
  field: { type: "any" },
};

function parseCursorOffset(cursor: string | undefined): number | undefined {
  const trimmed = cursor?.trim() ?? "";
  if (trimmed === "") return 0;
  const match = /^(?:offset:)?(\d+)$/.exec(trimmed);
  const offset = Number(match?.[1]);
  return Number.isSafeInteger(offset) ? offset : undefined;
}

const pictureSchema = s.object({
  bytes: s.doc(s.bytes(MAX_FILE_BYTES), "Image bytes"),
  type: s.doc(s.text(120), "Image MIME type"),
  w: s.doc(s.int(), "Image width in pixels"),
  h: s.doc(s.int(), "Image height in pixels"),
});

const sharerSchema = s.object({
  by: s.optional(s.doc(s.string(128), "Resident sharer DID")),
  who: s.optional(s.doc(s.string(80), "External sharer name")),
  url: s.optional(s.doc(s.string(2000), "External sharer URL")),
});

const flipSchema = s.object({
  t: s.doc(s.int(), "Timestamp in milliseconds"),
  page: s.doc(s.int(), "1-based slide page number"),
});

const channelSummarySchema = s.object({
  ...collectionCreditFields,
  id: s.string(),
  code: s.string(),
  href: s.string(),
  ref: s.string(),
  kind: s.oneOf("channel", "set", "event"),
  title: s.string(),
  about: s.string(),
  status: s.oneOf("open", "closed", "event"),
  by: s.string(),
  owner: s.string(),
  updated: s.int(),
  itemCount: s.int(),
  ordered: s.boolean(),
  pending: s.boolean(),
});

const ARC_BLOCK_KINDS = [
  ...ARCHIVE_TEXT_KINDS,
  "link",
  "image",
  "video",
  "file",
  "audio",
  "deck",
  "recap",
  "article",
  "report",
  "post",
] as const;

const hiddenCollectionCredits = {
  creator: { control: "hidden" },
  contributor: { control: "hidden" },
  agent: { control: "hidden" },
  creditText: { control: "hidden" },
} as const;

const hiddenCreatorFields = {
  ...hiddenCollectionCredits,
  translator: { control: "hidden" },
} as const;

const replayArgs = withInteraction(
  s.object({
    channel: s.doc(s.text(600), "Public event ID, reference, short code or slug"),
    slides: s.doc(s.text(600), "Existing presentation file or Replay in that event, by ID, code or reference"),
    recording: s.doc(s.text(600), "Existing recording in that event, by ID, code or take reference"),
    title: s.optional(s.doc(s.text(120), "Title for a new Replay. Defaults to the presentation title.")),
    cover: s.optional(s.doc(s.text(600), "Existing photo in that event, by ID, code or reference")),
    flips: s.optional(s.doc(s.array(flipSchema, 2000), "Optional slide turn timestamps in milliseconds")),
    end: s.optional(s.doc(s.int(), "Optional end of the slide timeline in milliseconds")),
    expect: s.optional(
      s.doc(
        s.object({
          slides: s.optional(s.text(200)),
          pages: s.optional(s.int()),
          audio: s.optional(s.array(s.text(200), 2000)),
          parts: s.optional(s.array(s.object({ cid: s.text(200), offset: s.int() }), 2000)),
          durationMs: s.optional(s.int()),
          transcript: s.optional(s.text(200)),
          photos: s.optional(s.array(s.object({ id: s.text(64), cid: s.text(200) }), 40)),
        }),
        "Pin the source files and recording parts the assistant reviewed. Changes stop the write.",
      ),
    ),
  }),
  {
    action: "publish",
    previewKind: "summary",
    submitLabel: "Create Replay",
    receiptRoute: "{href}",
    receiptLinkLabel: "Open Replay",
    fields: {
      title: { control: "text", maxLength: 120, label: "Title" },
      channel: { control: "hidden" },
      slides: { control: "hidden" },
      recording: { control: "hidden" },
      cover: { control: "hidden" },
      flips: { control: "hidden" },
      end: { control: "hidden" },
      expect: { control: "hidden" },
    },
  },
);

const blockSummarySchema = s.object({
  ...creatorFields,
  articles: s.optional(s.array(s.object({ by: s.string(), key: s.string(), lang: s.string(), ...creatorFields }))),
  event: s.optional(s.string()),
  from: s.optional(s.array(s.string())),
  id: s.string(),
  code: s.string(),
  href: s.string(),
  ref: s.string(),
  kind: s.oneOf(...ARC_BLOCK_KINDS),
  wallKind: s.string(),
  title: s.string(),
  body: s.string(ARCHIVE_RECORD_TEXT_LIMIT),
  incomplete: s.optional(s.boolean()),
  url: s.string(),
  pic: s.optional(s.string()),
  desc: s.string(),
  catalog: s.optional(CatalogBody),
  site: s.string(),
  by: s.string(),
  at: s.int(),
  state: s.oneOf("open", "hide", "drop"),
  private: s.boolean(),
  pending: s.boolean(),
  take: s.optional(s.string()),
  dur: s.int(),
  pages: s.optional(s.int()),
  channels: s.array(s.string()),
});

const FORBIDDEN_MESSAGES = new Set<string>([
  "You can’t add items here.",
  "Only coordinators can change this.",
  "You don’t have permission.",
  "Only the author can edit this.",
  "You can’t comment here.",
  "Only images can be added here.",
]);

const NOT_FOUND_MESSAGES = new Set<string>(["Item not found"]);

const INVALID_MESSAGES = new Set<string>([
  composeMissing,
  composeInvalid,
  "Write something first.",
  "Enter a name.",
  "Enter a valid link, like https://example.com.",
  "Can’t read this file.",
  "This file is over the 200 MB limit.",
  "Only images, videos, PDF and PPTX are supported.",
  "Audio file is invalid or exceeds the 200 MB limit.",
  "Invalid page turns.",
  "This file has no timed captions. Choose an SRT or WebVTT file.",
  "This recording has no audio to transcribe.",
  "No speech was heard in this recording.",
  "The content isn’t in the right format.",
]);

const CONFLICT_MESSAGES = new Set<string>([
  composeChanged,
  composeConflict,
  composeMismatch,
  "This recording already has a transcript.",
  "The recording changed. Try again.",
  "There’s no previous transcript on this device.",
]);

const BUSY_CONFLICT_MESSAGES = new Set<string>(["This recording is being transcribed. Try again when it’s done."]);

const UNAVAILABLE_PERMANENT_MESSAGES = new Set<string>(["AI isn’t turned on in this city.", "Transcription isn’t turned on in this city."]);

function defaultRetryable(code: ActionErrorCode): boolean {
  return code === "offline" || code === "unavailable" || code === "external_failed" || code === "outcome_unknown";
}

function classifyArchiveError(err: unknown, messageKey: string): { readonly code: ActionErrorCode; readonly retryable: boolean } | null {
  if (FORBIDDEN_MESSAGES.has(messageKey)) return { code: "forbidden", retryable: false };
  if (NOT_FOUND_MESSAGES.has(messageKey)) return { code: "not_found", retryable: false };
  if (INVALID_MESSAGES.has(messageKey) || err instanceof SyntaxError) return { code: "invalid", retryable: false };
  if (CONFLICT_MESSAGES.has(messageKey)) return { code: "conflict", retryable: false };
  if (BUSY_CONFLICT_MESSAGES.has(messageKey)) return { code: "conflict", retryable: true };
  if (UNAVAILABLE_PERMANENT_MESSAGES.has(messageKey)) return { code: "unavailable", retryable: false };
  return null;
}

function fail(
  err: unknown,
  nextStep: string,
  overrides?: {
    readonly code?: ActionErrorCode;
    readonly retryable?: boolean;
    readonly field?: string;
  },
): ErrOutcome {
  const base = actionErrorOf(err);
  const messageKey =
    base.messageKey === "Something went wrong here." && err instanceof Error && err.message.trim() !== "" ? err.message : base.messageKey;
  const classified = overrides?.code === undefined ? classifyArchiveError(err, messageKey) : null;
  const code = overrides?.code ?? classified?.code ?? base.code;
  const retryable =
    overrides?.retryable ?? (overrides?.code !== undefined ? defaultRetryable(overrides.code) : (classified?.retryable ?? base.retryable));
  return {
    ok: false,
    error: {
      ...base,
      code,
      retryable,
      messageKey,
      ...(overrides?.field !== undefined ? { field: overrides.field } : {}),
      nextStep: base.nextStep ?? nextStep,
    },
  };
}

function errOutcome(code: ActionErrorCode, messageKey: string, nextStep: string, field?: string): ErrOutcome {
  return {
    ok: false,
    error: {
      code,
      ...(field !== undefined ? { field } : {}),
      retryable: false,
      messageKey,
      nextStep,
    },
  };
}

const notFound = (field: string, nextStep: string, messageKey = "Item not found"): ErrOutcome =>
  errOutcome("not_found", messageKey, nextStep, field);

const invalid = (field: string, messageKey: string, nextStep: string): ErrOutcome => errOutcome("invalid", messageKey, nextStep, field);

const creditShape = s.object(creatorFields);
const invalidCredits = () =>
  invalid(
    "agent",
    "Check the contribution and collaborators.",
    "Use a name or model and roleName. Each with DID must appear in creator, contributor or translator on this object.",
  );

function revisedCredits(
  current: (CreatorCredits & { readonly declaredCredits?: CreatorCredits }) | undefined,
  patch: CreatorCredits,
  remove: readonly (keyof CreatorCredits)[] = [],
) {
  const next = { ...archiveCreditsOf(current?.declaredCredits ?? current) };
  if (patch.creator || patch.creditText) {
    delete next.creator;
    delete next.creditText;
  }
  for (const key of remove) delete next[key];
  const updated = { ...next, ...patch };
  return patch.agent || !creditShape.is(updated) ? updated : pruneAgentCollaborators(updated);
}

const channelCodeMap = (snap: Archive): ReadonlyMap<string, string> => recordCodeMap([...snap.chans.keys()]);
const blockCodeMap = (snap: Archive): ReadonlyMap<string, string> => recordCodeMap([...snap.blocks.keys()]);

function resolveChannel(raw: string, snap: Archive): Chan | undefined {
  const target = raw.trim();
  if (target === "") return undefined;
  const direct = snap.chans.get(target);
  if (direct) return direct;
  const list = [...snap.chans.values()];
  const byRef = list.find((c) => c.ref === target);
  if (byRef) return byRef;
  const codes = channelCodeMap(snap);
  const bySlug = resolveRecordSlug(
    target,
    list,
    (c) => c.id,
    (c) => c.title,
    codes,
  );
  if (bySlug) return bySlug;
  const lower = target.toLowerCase();
  return list.find((c) => c.title.toLowerCase() === lower);
}

function resolveBlock(raw: string, snap: Archive): Block | undefined {
  const target = raw.trim();
  if (target === "") return undefined;
  const direct = snap.blocks.get(target);
  if (direct) return direct;
  const list = [...snap.blocks.values()];
  const byRef = list.find((b) => b.ref === target);
  if (byRef) return byRef;
  const codes = blockCodeMap(snap);
  return resolveRecordSlug(
    target,
    list,
    (b) => b.id,
    (b) => b.title,
    codes,
  );
}

function serializeChannel(c: Chan, snap: Archive, codes: ReadonlyMap<string, string>) {
  return {
    ...archiveCreditsOf(c),
    id: c.id,
    code: codes.get(c.id) ?? shortCodeOfId(c.id, codes),
    href: c.kind === "event" ? eventMatsHref(snap, c, codes) : chanHref(snap, c, codes),
    ref: c.ref,
    kind: c.kind,
    title: c.title,
    about: c.about,
    status: c.status,
    by: c.by,
    owner: c.owner ?? c.by,
    updated: c.updated,
    itemCount: orderedChannelBlocks(snap, c).length,
    ordered: c.ordered === true,
    pending: c.pending,
  };
}

function serializeBlock(b: Block, codes: ReadonlyMap<string, string>, snap: Archive) {
  const event = b.event ? snap.chans.get(b.event)?.ev : undefined;
  const from = visibleSources(snap, b).map((s) => s.ref);
  return {
    ...archiveCreditsOf(b),
    ...(b.articleCredits?.size
      ? { articles: [...b.articleCredits.values()].map((a) => ({ by: a.by, key: a.key, lang: a.lang, ...archiveCreditsOf(a) })) }
      : {}),
    ...(event?.review === "ok" ? { event: event.ref } : {}),
    ...(from.length ? { from } : {}),
    id: b.id,
    code: codes.get(b.id) ?? shortCodeOfId(b.id, codes),
    href: blockHrefOf(snap, b.id, undefined, undefined, codes),
    ref: b.ref,
    kind: b.kind,
    wallKind: wallKindOf(b),
    title: b.title,
    body: b.body,
    ...(b.incomplete ? { incomplete: true } : {}),
    url: b.url,
    ...(b.pic !== "" ? { pic: b.pic } : {}),
    desc: b.desc,
    ...(b.catalog ? { catalog: b.catalog } : {}),
    site: b.site,
    by: b.by,
    at: b.at,
    state: b.state,
    private: b.private,
    pending: b.pending,
    ...(b.take !== "" ? { take: b.take } : {}),
    dur: b.dur,
    ...(b.pages !== undefined ? { pages: b.pages } : {}),
    channels: b.in.map((x) => x.chan),
  };
}

const MAX_INDEX_ITEMS = 50;
const MAX_INDEX_BYTES = 15 * 1024;
const MAX_RANGE_CHARS = 2_000;

const materialFilters = {
  channel: s.optional(s.doc(s.string(), "Channel ID, short code, slug, or title")),
  kind: s.optional(
    s.doc(s.oneOf(...ARC_BLOCK_KINDS, "minutes"), "Filter by item kind. Recaps include historical summaries and live reports."),
  ),
  by: s.optional(s.doc(s.string(), "Filter by the DID that published the record")),
  creator: s.optional(s.doc(s.text(512), "Filter by an explicitly credited creator DID, including reserved identities")),
  articleCreator: s.optional(s.doc(s.text(512), "Find works or decks with a manuscript credited to this DID")),
  query: s.optional(s.doc(s.string(256), "Filter by title, body, URL, or site")),
};

const indexArgs = s.object({
  ...materialFilters,
  limit: s.optional(s.doc(s.int(), "Maximum items, default 20 and up to 50 within the page byte limit")),
  cursor: s.optional(s.doc(s.text(), "Exact nextCursor from archive.index with the same filters")),
});

const materialTarget = {
  id: s.text(),
  ref: s.text(),
  version: s.text(),
  href: s.text(),
};

const searchTarget = {
  ...materialTarget,
  code: s.string(),
  title: s.string(),
};

const searchItem = s.object({
  ...searchTarget,
  kind: s.oneOf(...ARC_BLOCK_KINDS),
  channelId: s.optional(s.string()),
  channelTitle: s.optional(s.string()),
  snippet: s.optional(s.string()),
});

const searchLine = s.object({
  ...searchTarget,
  t: s.doc(s.int(), "Recording position in milliseconds. Pass as fromMs to archive.readRange."),
  text: s.string(),
});

const indexItem = s.object({
  ...materialTarget,
  kind: s.oneOf(...ARC_BLOCK_KINDS),
  title: s.string(),
  by: s.string(),
  at: s.int(),
  state: s.oneOf("open", "hide", "drop"),
  private: s.boolean(),
  pending: s.boolean(),
  summary: s.optional(s.string()),
  pages: s.optional(s.int()),
  durationMs: s.optional(s.int()),
  incomplete: s.optional(s.boolean()),
});

const rangePart = s.oneOf("body", "article", "transcript", "link");
const rangeArgs = s.object({
  ref: s.doc(s.text(), "Full archive reference or ID returned by archive.index or archive.search"),
  version: s.optional(s.doc(s.text(), "Expected source version from archive.index, archive.search or the previous range")),
  part: s.optional(
    s.doc(rangePart, "Read an article, body, transcript or cached link. Recap and Article default to the selected manuscript."),
  ),
  chapter: s.optional(s.doc(s.int(), "One-based chapter of an article")),
  page: s.optional(s.doc(s.int(), "One-based slide number in an article")),
  lang: s.optional(
    s.doc(
      s.string(40),
      "Article or transcript language. Omit for a published article or the original timed transcript. An empty string selects the original.",
    ),
  ),
  fromMs: s.optional(s.doc(s.int(), "Include transcript segments starting at or after this millisecond")),
  toMs: s.optional(s.doc(s.int(), "Exclude transcript segments starting at or after this millisecond")),
  offset: s.optional(s.doc(s.int(), "Zero-based Unicode code point offset within the selected text")),
  limit: s.optional(s.doc(s.int(), "Maximum Unicode code points, default and maximum 2000")),
});

const cannotRead = (field: string) =>
  errOutcome("forbidden", "You can’t read this item.", "Run archive.index to find items visible to you.", field);

function matchingBlocks(snap: Archive, args: Infer<typeof indexArgs>) {
  const channel = args.channel?.trim();
  const chan = channel ? resolveChannel(channel, snap) : undefined;
  if (channel && !chan) return;
  const blocks = chan
    ? orderedChannelBlocks(snap, chan)
    : [...snap.blocks.values()].filter((b) => b.may.see && !b.supersededBy).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  const who = args.by?.trim();
  const creator = args.creator?.trim();
  const articleCreator = args.articleCreator?.trim();
  const needle = args.query?.trim().toLowerCase();
  const items = blocks.filter((b) => {
    if (args.kind === "text") {
      if (!isArchiveText(b.kind)) return false;
    } else if (args.kind === "minutes" || args.kind === "recap") {
      if (wallKindOf(b) !== "recap") return false;
    } else if (args.kind === "article") {
      if (wallKindOf(b) !== "article") return false;
    } else if (args.kind === "deck") {
      if (wallKindOf(b) !== "deck") return false;
    } else if (args.kind && b.kind !== args.kind) return false;
    if (who && b.by !== who) return false;
    if (creator && !creatorMatches(b.creator, creator, snap)) return false;
    if (articleCreator && ![...(b.articleCredits?.values() ?? [])].some((article) => creatorMatches(article.creator, articleCreator, snap)))
      return false;
    return (
      !needle ||
      [b.title, b.body, b.url, b.desc, b.site, ...creatorTerms(b), ...catalogFields(b.catalog)].some((text) =>
        text.toLowerCase().includes(needle),
      )
    );
  });
  return { items, channelId: chan?.id };
}

function restrictedRecordings(snap: Archive) {
  const denied = new Set<string>();
  for (const b of snap.blocks.values()) if (b.kind === "audio" && b.take && !b.may.see) denied.add(b.take);
  return denied;
}

function versionOf(b: Block, snap: Archive, denied: ReadonlySet<string>): string {
  const revision = b.revision ?? b.id;
  const tape = b.take && !denied.has(b.take) ? snap.tapes.get(b.take)?.revision : undefined;
  return tape ? hashCommandInput({ revision, tape }) : revision;
}

function indexPage(snap: Archive, args: Infer<typeof indexArgs>) {
  const { limit = 20, cursor, ...filters } = args;
  if (limit < 1) return invalid("limit", "Choose a positive limit.", "Use a limit between 1 and 50.");
  const matches = matchingBlocks(snap, args);
  if (!matches) return notFound("channel", "Run archive.channels to inspect channel IDs and short codes.", "Channel not found.");
  const { items: blocks, channelId } = matches;
  const denied = restrictedRecordings(snap);
  const snapshot = hashCommandInput({
    city: snap.here?.id,
    me: snap.me,
    filters,
    channelId,
    rows: blocks.map((b) => [b.id, versionOf(b, snap, denied), b.state, b.private, b.pending]),
  });
  let start = 0;
  if (cursor !== undefined) {
    const retry = "Restart archive.index without a cursor and match prior items by ref.";
    const split = cursor.indexOf(":");
    if (split !== snapshot.length) return invalid("cursor", "Invalid archive cursor.", retry);
    if (cursor.slice(0, split) !== snapshot) return errOutcome("conflict", "The archive selection changed.", retry, "cursor");
    const last = cursor.slice(split + 1);
    start = blocks.findIndex((b) => b.ref === last) + 1;
    if (!start || start === blocks.length) return invalid("cursor", "Invalid archive cursor.", retry);
  }
  const items: Infer<typeof indexItem>[] = [];
  const codes = blockCodeMap(snap);
  const head = { snapshot, syncing: snap.syncing === true, ...(channelId ? { channelId } : {}) };
  let bytes = utf8(JSON.stringify(head)).length;
  let nextCursor: string | undefined;
  for (const b of blocks.slice(start, start + Math.min(limit, MAX_INDEX_ITEMS))) {
    const { id, ref, kind, title, by, at, state, pending } = b;
    const q = args.query?.trim().toLowerCase();
    const summary =
      (q
        ? b.catalog?.entries.find((e) =>
            [e.title, e.summary, ...(b.catalog?.keywords ?? e.keywords)].some((x) => x.toLowerCase().includes(q)),
          )
        : undefined
      )?.summary ??
      b.catalog?.entries[0]?.summary ??
      b.site;
    const item = {
      id,
      ref,
      kind,
      title,
      by,
      at,
      state,
      pending,
      version: versionOf(b, snap, denied),
      href: blockHrefOf(snap, id, undefined, undefined, codes),
      ...(b.incomplete ? { incomplete: true } : {}),
      private: b.private,
      ...(summary ? { summary } : {}),
      ...(b.pages !== undefined ? { pages: b.pages } : {}),
      ...(b.dur ? { durationMs: b.dur } : {}),
    };
    const next = start + items.length + 1 < blocks.length ? `${snapshot}:${ref}` : undefined;
    bytes += utf8(JSON.stringify(item)).length + 1;
    if (bytes + (next?.length ?? 0) > MAX_INDEX_BYTES) break;
    nextCursor = next;
    items.push(item);
  }
  if (!items.length && start < blocks.length) return errOutcome("unavailable", "The item exceeds the index limit.", "Narrow the search.");
  const data = { ...head, items, count: items.length, hasMore: nextCursor !== undefined, ...(nextCursor ? { nextCursor } : {}) };
  return { ok: true as const, data };
}

function textRange(content: string, offset: number, limit: number) {
  let pos = 0;
  const chars: string[] = [];
  for (const ch of content) {
    if (pos < offset) {
      pos++;
      continue;
    }
    if (chars.length === limit) return { content: chars.join(""), offset, end: pos, hasMore: true, nextOffset: pos };
    chars.push(ch);
    pos++;
  }
  if (!chars.length && offset !== 0) return;
  return { content: chars.join(""), offset, end: pos, hasMore: false };
}

async function readRange(ops: ArchiveCommandOps, args: Infer<typeof rangeArgs>) {
  const { ref, chapter, page, fromMs, toMs, offset = 0, limit = MAX_RANGE_CHARS } = args;
  const article = chapter !== undefined || page !== undefined;
  const timed = fromMs !== undefined || toMs !== undefined;
  let lang = translationLang(args.lang ?? "");
  const retry = "Check the selected part and range in archive.readRange.";
  if (offset < 0) return invalid("offset", "Choose a nonnegative offset.", retry);
  if (limit < 1) return invalid("limit", "Choose a positive limit.", retry);
  if (
    (article && args.part !== undefined && args.part !== "article") ||
    (timed && args.part !== undefined && args.part !== "transcript") ||
    (article && timed) ||
    (lang && args.part !== undefined && args.part !== "article" && args.part !== "transcript")
  ) {
    return invalid("part", "Choose one source for the range.", retry);
  }
  if (chapter !== undefined && page !== undefined) return invalid("page", "Choose a chapter or a slide.", retry);
  if (chapter !== undefined && chapter < 1) return invalid("chapter", "Chapters start at one.", retry);
  if (page !== undefined && page < 1) return invalid("page", "Slides start at one.", retry);
  if (fromMs !== undefined && fromMs < 0) return invalid("fromMs", "Choose a nonnegative start time.", retry);
  if (toMs !== undefined && toMs <= (fromMs ?? 0)) return invalid("toMs", "The end time must follow the start.", retry);
  const snap = await ops.readArchive("index");
  const b = snap.blocks.get(ref) ?? snap.blocks.get(sha256(ref));
  if (!b || (b.ref !== ref && b.id !== ref)) return notFound("ref", "Run archive.index and pass a full ref or ID.");
  if (!b.may.see) return cannotRead("ref");
  const part =
    args.part ??
    (article
      ? "article"
      : timed
        ? "transcript"
        : b.kind === "recap" || b.kind === "article"
          ? "article"
          : b.kind === "audio" && !b.body.trim() && b.take
            ? "transcript"
            : b.kind === "deck" && !b.body.trim()
              ? (() => {
                  const paired = pairedArticleBlockOf(snap.blocks, b);
                  return paired?.articleCredits?.size || paired?.articles?.size ? "article" : b.take ? "transcript" : "body";
                })()
              : b.kind === "link" && !b.body.trim() && b.linkCache
                ? "link"
                : "body");
  if (lang && part !== "article" && part !== "transcript") {
    return invalid("part", "Choose one source for the range.", retry);
  }
  const changed = () => errOutcome("conflict", "The item changed.", "Run archive.index and restart with the new version.", "version");
  const denied = restrictedRecordings(snap);
  if (part === "transcript" && denied.has(b.take)) return cannotRead("ref");
  const version = versionOf(b, snap, denied);
  if (args.version !== undefined && args.version !== version) return changed();
  const missing = () =>
    errOutcome("unavailable", "The selected text is unavailable.", "Check the language and sync this item before retrying.", "part");
  const standalone = part === "transcript" && b.kind === "transcript";
  if (standalone && (timed || lang)) return invalid("part", "Standalone transcripts support only text offsets.", retry);
  let text: string | undefined = part === "body" || standalone ? b.body : undefined;
  if (part !== "body" && !standalone) {
    if (part === "article" && b.kind !== "deck" && b.kind !== "recap" && b.kind !== "article")
      return invalid("part", "Select a recap, article, or deck.", retry);
    if (part === "transcript" && !b.take) return notFound("part", "Select an item with a recording.", "Recording not found.");
    if (part === "link" && !b.linkCache) return notFound("part", "Select a link with saved text.", "Saved text not found.");
    const artHolder = part === "article" ? (pairedArticleBlockOf(snap.blocks, b) ?? b) : b;
    const codes = part === "article" ? manuscriptKeys(artHolder, snap.here?.id, args.lang === undefined ? undefined : lang) : [lang];
    for (const key of codes) {
      if (part === "article" && args.lang === undefined && !key && !legacyCityPair(artHolder, snap.here?.id)) continue;
      const source =
        part === "article"
          ? { deck: artHolder.ref, lang: key }
          : part === "transcript"
            ? {
                take: b.take,
                lang,
                ...(b.kind === "deck" ? { articleRef: (pairedArticleBlockOf(snap.blocks, b) ?? b).ref } : {}),
              }
            : { link: b.linkCache?.file ?? "" };
      const fresh = await ops.readArchive(source);
      const current = fresh.blocks.get(b.id);
      const currentArt = current ? (pairedArticleBlockOf(fresh.blocks, current) ?? current) : undefined;
      if (!current?.may.see || fresh.me !== snap.me || fresh.here?.id !== snap.here?.id) return cannotRead("ref");
      const currentDenied = restrictedRecordings(fresh);
      if (part === "transcript" && currentDenied.has(current.take)) return cannotRead("ref");
      if (versionOf(current, fresh, currentDenied) !== version) return changed();
      if (part === "article") {
        const manuscript = currentArt?.articles?.get(key);
        if (!manuscript || !currentArt) continue;
        if (args.lang === undefined || key !== lang) {
          const edition = manuscriptLang(currentArt, key, fresh.here?.id);
          if (!edition || !isManuscript(manuscript) || (args.lang !== undefined && edition !== lang)) continue;
          lang = edition;
        }
        if (article) {
          const sections = manuscript.sections.filter((section, i) => (chapter !== undefined ? i + 1 === chapter : section.slide === page));
          if (!sections.length) return notFound(chapter !== undefined ? "chapter" : "page", retry, "No article text for this selection.");
          text = manuscriptMarkdown({ sections });
        } else {
          text = manuscriptMarkdown(manuscript);
        }
      } else if (part === "transcript") {
        const tape = readingTape(current, fresh.tapes.get(current.take), currentArt);
        if (!tape?.segs.length || (lang && !tape.langs.has(lang))) return missing();
        const segs = tape.segs.filter((seg) => seg.t >= (fromMs ?? 0) && (toMs === undefined || seg.t < toMs));
        if (!segs.length) return notFound("fromMs", retry, "No transcript segments in this interval.");
        const exported = formatTranscriptExport({ ...tape, segs }, "", "txt", lang);
        if (!exported) return missing();
        text = exported.content;
      } else {
        if (!current.cachedText) return missing();
        text = current.cachedText;
      }
      break;
    }
  }
  if (text === undefined) return missing();
  const range = textRange(text, offset, Math.min(limit, MAX_RANGE_CHARS));
  if (!range) return invalid("offset", "The offset is beyond the selected text.", "Restart at offset 0 or follow nextOffset.");
  return {
    ok: true as const,
    data: {
      id: b.id,
      ref: b.ref,
      version,
      part,
      ...range,
      ...((part === "body" || standalone) && b.incomplete ? { incomplete: true } : {}),
      ...(chapter !== undefined ? { chapter } : {}),
      ...(page !== undefined ? { page } : {}),
      ...(lang ? { lang } : {}),
      ...(fromMs !== undefined ? { fromMs } : {}),
      ...(toMs !== undefined ? { toMs } : {}),
    },
  };
}

function normalizeSharer(raw: { readonly by?: string; readonly who?: string; readonly url?: string } | undefined): ArcSharer | null {
  if (!raw) return null;
  if (raw.by !== undefined && raw.by.trim() !== "") return { by: raw.by.trim() };
  if (raw.who !== undefined && raw.who.trim() !== "") {
    return {
      who: raw.who.trim(),
      ...(raw.url !== undefined && raw.url.trim() !== "" ? { url: raw.url.trim() } : {}),
    };
  }
  return null;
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
  readonly [K in keyof D]: D[K] extends {
    readonly run: (...a: never[]) => Promise<ActionOutcome<infer R>>;
  }
    ? R
    : never;
};

function archiveDeliverableDefs(ops: {
  readonly saveRecap?: (input: SaveRecapInput) => Promise<ActionOutcome<SaveRecapResult>>;
  readonly inspectDeliverable?: (deliverable: ArchiveDeliverableInput) => ActionOutcome<InspectArchiveDeliverableResult>;
  readonly adoptDeliverable?: (input: AdoptArchiveDeliverableInput) => Promise<ActionOutcome<AdoptArchiveDeliverableResult>>;
  readonly getCtx?: () => ArchiveDeliverableCtx;
}) {
  return {
    saveRecap: cmd({
      doc: "Save a verified event Recap to Archive as a standalone Recap work linked to its event sources. Preview and confirm first.",
      effect: "write",
      confirm: true,
      args: saveRecapArgs,
      ret: savedRecapResult,
      errs: {
        conflict: "Review the latest Recap draft and source files.",
        forbidden: "Archive access is required.",
        invalid: "Choose a finished event Recap.",
        offline: "Connect to the city and try again.",
      },
      async run(args: SaveRecapInput) {
        if (ops.saveRecap) return ops.saveRecap(args);
        if (ops.getCtx) return saveArchiveRecap(ops.getCtx(), args);
        return errOutcome("unavailable", "Archive Recap publishing is unavailable.", "Retry archive.saveRecap.");
      },
    }),
    inspectDeliverable: cmd({
      doc: "Validate an assistant deliverable for Archive publication and list any presentation slide pages to render.",
      effect: "read",
      args: inspectArchiveDeliverableArgs,
      ret: inspectedArchiveDeliverable,
      errs: {
        invalid: "Review the complete draft before publishing.",
      },
      async run({ deliverable }: InspectArchiveDeliverableInput) {
        if (ops.inspectDeliverable) return ops.inspectDeliverable(deliverable);
        return inspectArchiveDeliverable(deliverable);
      },
    }),
    adoptDeliverable: cmd({
      doc: "Publish an approved assistant deliverable into Archive as a standalone Recap, standalone Article, or Archive item.",
      effect: "write",
      args: adoptArchiveDeliverableArgs,
      ret: adoptedArchiveDeliverable,
      errs: {
        conflict: "The content has changed. Review the updated request.",
        forbidden: "You don’t have permission.",
        invalid: "Review the complete draft before publishing.",
      },
      async run(args: AdoptArchiveDeliverableInput) {
        if (ops.adoptDeliverable) return ops.adoptDeliverable(args);
        if (ops.getCtx) return adoptArchiveDeliverable(ops.getCtx(), args);
        return errOutcome("unavailable", "Archive deliverable publishing is unavailable.", "Retry archive.adoptDeliverable.");
      },
    }),
  };
}

export function archiveDeliverableCommands(ops: Parameters<typeof archiveDeliverableDefs>[0]) {
  const defs = archiveDeliverableDefs(ops);
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export function archiveCommands(ops: ArchiveCommandOps) {
  const guard = async <T>(
    nextStep: string,
    fn: () => Promise<ActionOutcome<T>>,
    onError?: (err: unknown) => ErrOutcome | undefined,
  ): Promise<ActionOutcome<T>> => {
    try {
      return await fn();
    } catch (err) {
      return onError?.(err) ?? fail(err, nextStep);
    }
  };

  const withChannel = <T>(
    raw: string,
    missingNextStep: string,
    failNextStep: string,
    fn: (chan: Chan, snap: Archive) => Promise<ActionOutcome<T>>,
  ): Promise<ActionOutcome<T>> =>
    guard(failNextStep, async () => {
      const snap = await ops.readArchive("index");
      const chan = resolveChannel(raw, snap);
      if (!chan) return notFound("channel", missingNextStep);
      return fn(chan, snap);
    });

  const withBlock = <T>(
    raw: string,
    missingNextStep: string,
    failNextStep: string,
    fn: (block: Block, snap: Archive) => Promise<ActionOutcome<T>>,
    onError?: (err: unknown) => ErrOutcome | undefined,
  ): Promise<ActionOutcome<T>> =>
    guard(
      failNextStep,
      async () => {
        const snap = await ops.readArchive();
        const block = resolveBlock(raw, snap);
        if (!block) return notFound("id", missingNextStep);
        return fn(block, snap);
      },
      onError,
    );

  const defs = {
    ...guestInboxCommands(() => ops.guestInbox?.()),
    channels: cmd({
      doc: "List archive channels, collections, and event shelves from local state.",
      effect: "read",
      args: s.object({
        kind: s.optional(s.doc(s.oneOf("channel", "set", "event"), "Filter by channel kind")),
        query: s.optional(s.doc(s.string(256), "Filter channels by title or description")),
        by: s.optional(s.doc(s.string(128), "Filter channels by creator DID")),
        owner: s.optional(s.doc(s.text(128), "Filter channels by owner DID")),
        limit: s.optional(s.doc(s.int(), "Maximum number of channels to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        count: s.int(),
        channels: s.array(channelSummarySchema),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check local device storage and retry archive.channels.", async () => {
          const snap = await ops.readArchive();
          const codes = channelCodeMap(snap);
          let list = [...snap.chans.values()];
          if (args.kind !== undefined) list = list.filter((c) => c.kind === args.kind);
          if (args.by !== undefined && args.by.trim() !== "") {
            const author = args.by.trim();
            list = list.filter((c) => c.by === author);
          }
          const owner = args.owner?.trim();
          if (owner) list = list.filter((c) => (c.owner ?? c.by) === owner);
          if (args.query !== undefined && args.query.trim() !== "") {
            const needle = args.query.trim().toLowerCase();
            list = list.filter((c) => c.title.toLowerCase().includes(needle) || c.about.toLowerCase().includes(needle));
          }
          list.sort((a, b) => b.updated - a.updated || (a.id < b.id ? -1 : 1));
          const page = paginateItems(list, args.limit, args.cursor, (c) => c.id);
          return {
            ok: true,
            data: {
              count: page.items.length,
              channels: page.items.map((c) => serializeChannel(c, snap, codes)),
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    index: cmd({
      doc: "Discover visible archive materials without bodies. Follow nextCursor, then pass a selected ref and version to archive.readRange.",
      effect: "read",
      args: indexArgs,
      ret: s.object({
        count: s.int(),
        items: s.array(indexItem, MAX_INDEX_ITEMS),
        channelId: s.optional(s.string()),
        snapshot: s.text(),
        syncing: s.boolean(),
        hasMore: s.boolean(),
        nextCursor: s.optional(s.text()),
      }),
      errs: {
        invalid: "Invalid cursor or limit.",
        conflict: "The archive selection changed.",
        not_found: "Channel not found.",
        unavailable: "The item exceeds the index limit.",
      },
      run: (args) => guard("Check local storage and retry archive.index.", async () => indexPage(await ops.readArchive("index"), args)),
    }),
    readRange: cmd({
      doc: "Read selected text by exact archive ref or ID. A full article uses archive.saveArticle Markdown with a title, optional subtitle and introduction. Chapter or slide selections omit the opening. Follow nextOffset with the same version and selection until hasMore is false.",
      effect: "read",
      args: rangeArgs,
      ret: s.object({
        id: s.text(),
        ref: s.text(),
        version: s.text(),
        part: rangePart,
        incomplete: s.optional(s.doc(s.boolean(), "The available body is a partial copy, even at the last page.")),
        content: s.string(MAX_RANGE_CHARS * 2),
        offset: s.int(),
        end: s.int(),
        hasMore: s.boolean(),
        nextOffset: s.optional(s.int()),
        chapter: s.optional(s.int()),
        page: s.optional(s.int()),
        lang: s.optional(s.string()),
        fromMs: s.optional(s.int()),
        toMs: s.optional(s.int()),
      }),
      errs: {
        invalid: "Invalid text selection.",
        conflict: "The item changed.",
        not_found: "Item or selection not found.",
        forbidden: "You can’t read this item.",
        unavailable: "The selected text is unavailable.",
      },
      run: (args) => guard("Run archive.index to check the item and retry.", () => readRange(ops, args)),
    }),
    list: cmd({
      doc: "List visible archive materials with full bodies. Prefer archive.index to discover items before reading.",
      effect: "read",
      args: s.object({
        ...materialFilters,
        includeHidden: s.optional(s.doc(s.boolean(), "Include hidden blocks visible to you")),
        limit: s.optional(s.doc(s.int(), "Maximum number of blocks to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        count: s.int(),
        channelId: s.optional(s.string()),
        blocks: s.array(blockSummarySchema),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        not_found: "Channel not found.",
      },
      run: (args) =>
        guard("Check local device storage and retry archive.list.", async () => {
          const snap = await ops.readArchive();
          const codes = blockCodeMap(snap);
          const matches = matchingBlocks(snap, args);
          if (!matches) return notFound("channel", "Run archive.channels to inspect channel IDs and short codes.", "Channel not found.");
          const { items: blocks, channelId } = matches;
          const page = paginateItems(blocks, args.limit, args.cursor, (b) => b.id);
          return {
            ok: true,
            data: {
              count: page.items.length,
              ...(channelId !== undefined ? { channelId } : {}),
              blocks: page.items.map((b) => serializeBlock(b, codes, snap)),
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    search: cmd({
      doc: "Search local materials and transcripts. Open href at the match, or pass ref and version to archive.readRange. For transcript lines use t as fromMs.",
      effect: "read",
      args: s.object({
        query: s.optional(s.doc(s.string(256), "Search query string")),
        channel: s.optional(s.doc(s.string(256), "Optional channel ID, short code, or slug to narrow search")),
        quick: s.optional(s.doc(s.boolean(), "Return available matches while missing transcripts load in the background")),
        limit: s.optional(s.doc(s.int(), "Positive maximum hits per section, default 100")),
        cursor: s.optional(s.doc(s.string(256), "Use nextCursor with the same search filters")),
      }),
      ret: s.object({
        query: s.string(),
        items: s.array(searchItem),
        lines: s.array(searchLine),
        syncing: s.boolean(),
        incomplete: s.doc(s.boolean(), "Some text is unavailable. Retry without quick after sync before concluding there are no matches."),
        hasMore: s.boolean(),
        nextCursor: s.optional(s.string()),
      }),
      errs: { invalid: "Invalid cursor or limit.", not_found: "Channel not found." },
      run: (args) =>
        guard("Check local storage and retry archive.search.", async () => {
          const limit = args.limit ?? 100;
          if (limit < 1) return invalid("limit", "Choose a positive limit.", "Use a positive limit or omit it.");
          const start = parseCursorOffset(args.cursor);
          const badCursor = () => invalid("cursor", "Invalid search cursor.", "Restart archive.search without a cursor.");
          if (start === undefined) return badCursor();
          const q = args.query?.trim() ?? "";
          const items: Infer<typeof searchItem>[] = [];
          const lines: Infer<typeof searchLine>[] = [];
          const snap = await ops.readArchive(args.quick || !q ? "index" : undefined);
          if (!q) return { ok: true, data: { query: q, items, lines, syncing: !!snap.syncing, incomplete: false, hasMore: false } };
          const filter = args.channel ? { channel: args.channel } : {};
          const missingChannel = () => notFound("channel", "Run archive.channels to list available channels.", "Channel not found.");
          const selection = matchingBlocks(snap, filter);
          if (!selection) return missingChannel();
          const denied = restrictedRecordings(snap);
          const missing = new Set<string>();
          for (const b of selection.items) {
            if ((b.kind === "audio" || b.kind === "deck") && b.take && !denied.has(b.take) && !snap.tapes.get(b.take)?.segs.length)
              missing.add(b.take);
          }
          if (args.quick && missing.size) ops.loadSearchTranscripts(missing);
          const view =
            !args.quick && missing.size
              ? await ops
                  .loadTapes([...missing])
                  .then(() => ops.readArchive("index"))
                  .catch(() => snap)
              : snap;
          const pool = view === snap ? selection : matchingBlocks(view, filter);
          if (!pool) return missingChannel();
          const restricted = view === snap ? denied : restrictedRecordings(view);
          const codes = blockCodeMap(view);
          const needle = q.toLowerCase();
          let incomplete = false;
          let itemCount = 0;
          let lineCount = 0;
          for (const b of pool.items) {
            let cached: Pick<Infer<typeof searchItem>, keyof typeof searchTarget> | undefined;
            const target = () =>
              (cached ??= {
                id: b.id,
                ref: b.ref,
                code: codes.get(b.id) ?? shortCodeOfId(b.id, codes),
                title: b.title,
                version: versionOf(b, view, restricted),
                href: blockHrefOf(view, b.id, undefined, undefined, codes),
              });
            const firstChanId = b.in[0]?.chan;
            const firstChan = firstChanId ? view.chans.get(firstChanId) : undefined;
            const descriptions = [b.body, b.desc, ...creatorTerms(b), ...catalogFields(b.catalog)];
            const fields = [b.title, ...descriptions, b.site, firstChan?.title ?? ""];
            if (b.incomplete) incomplete = true;
            const matches = fields.some((f) => f.toLowerCase().includes(needle));
            if (matches) itemCount++;
            if (matches && itemCount > start && items.length < limit) {
              const snippetSrc = descriptions.find((f) => f.toLowerCase().includes(needle)) ?? "";
              items.push({
                ...target(),
                kind: b.kind,
                ...(firstChan ? { channelId: firstChan.id, channelTitle: firstChan.title } : {}),
                ...(snippetSrc
                  ? { snippet: snippetSrc.slice(Math.max(0, snippetSrc.toLowerCase().indexOf(needle) - 40)).slice(0, 160) }
                  : {}),
              });
            }
            if ((b.kind === "audio" || b.kind === "deck") && b.take && !restricted.has(b.take)) {
              const tape = view.tapes.get(b.take);
              if (!tape) continue;
              if (tape.text && !tape.segs.length) incomplete = true;
              for (const seg of tape.segs) {
                if (!seg.text.toLowerCase().includes(needle)) continue;
                lineCount++;
                if (lineCount <= start || lines.length === limit) continue;
                const hit = target();
                lines.push({ ...hit, href: `${hit.href}?t=${seg.t / 1000}`, t: seg.t, text: seg.text });
              }
            }
          }
          const total = Math.max(itemCount, lineCount);
          if (start > 0 && start >= total) return badCursor();
          const hasMore = start + limit < total;
          return {
            ok: true,
            data: {
              query: q,
              items,
              lines,
              syncing: !!view.syncing,
              incomplete,
              hasMore,
              ...(hasMore ? { nextCursor: String(start + limit) } : {}),
            },
          };
        }),
    }),
    show: cmd({
      doc: "Inspect a block or channel by full ID, ref, short code, or title slug.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(), "Block or channel ID, ref, short code, or slug"),
        limit: s.optional(s.doc(s.int(), "Maximum number of items or comments to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        entity: s.oneOf("block", "channel"),
        block: s.optional(blockSummarySchema),
        channel: s.optional(channelSummarySchema),
        comments: s.optional(
          s.array(
            s.object({
              id: s.string(),
              by: s.string(),
              at: s.int(),
              text: s.string(),
            }),
            10_000,
          ),
        ),
        files: s.optional(
          s.array(
            s.object({
              file: s.string(),
              size: s.int(),
              type: s.string(),
              name: s.string(),
            }),
            1_000,
          ),
        ),
        items: s.optional(s.array(blockSummarySchema, 10_000)),
        tapeSegments: s.optional(s.int()),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        not_found: "Item not found",
        forbidden: "You can’t read this item.",
      },
      run: ({ id, limit, cursor }) =>
        guard<{
          readonly entity: "block" | "channel";
          readonly block?: ReturnType<typeof serializeBlock>;
          readonly channel?: ReturnType<typeof serializeChannel>;
          readonly comments?: readonly {
            readonly id: string;
            readonly by: string;
            readonly at: number;
            readonly text: string;
          }[];
          readonly files?: Block["files"];
          readonly items?: readonly ReturnType<typeof serializeBlock>[];
          readonly tapeSegments?: number;
          readonly nextCursor?: string;
        }>("Run archive.list to verify IDs and retry archive.show.", async () => {
          const snap = await ops.readArchive();
          const b = resolveBlock(id, snap);
          if (b) {
            if (!b.may.see) return cannotRead("id");
            const denied = restrictedRecordings(snap);
            const view =
              b.take && !denied.has(b.take) && !snap.tapes.get(b.take)?.segs.length
                ? await ops.readArchive({ take: b.take, lang: "" }).catch(() => snap)
                : snap;
            const current = view.blocks.get(b.id) ?? b;
            const codes = blockCodeMap(view);
            const allComments = (view.comments.get(current.id) ?? []).map((c) => ({
              id: c.id,
              by: c.by,
              at: c.at,
              text: c.body.text,
            }));
            const page = paginateItems(allComments, limit, cursor, (c) => c.id);
            const tape = current.take && !restrictedRecordings(view).has(current.take) ? view.tapes.get(current.take) : undefined;
            return {
              ok: true,
              data: {
                entity: "block" as const,
                block: serializeBlock(current, codes, view),
                comments: page.items,
                ...(current.files ? { files: current.files } : {}),
                ...(tape ? { tapeSegments: tape.segs.length } : {}),
                ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
              },
            };
          }
          const c = resolveChannel(id, snap);
          if (c) {
            const cCodes = channelCodeMap(snap);
            const bCodes = blockCodeMap(snap);
            const allItems = orderedChannelBlocks(snap, c);
            const page = paginateItems(allItems, limit, cursor, (x) => x.id);
            return {
              ok: true,
              data: {
                entity: "channel" as const,
                channel: serializeChannel(c, snap, cCodes),
                items: page.items.map((item) => serializeBlock(item, bCodes, snap)),
                ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
              },
            };
          }
          return notFound("id", "Run archive.channels or archive.list to inspect valid IDs and short codes.");
        }),
    }),
    parseIntake: cmd({
      doc: "Parse pasted text into deduplicated links and text items, checking duplicates against a channel.",
      effect: "read",
      args: s.object({
        text: s.doc(s.string(ARCHIVE_TEXT_LIMIT), "Raw pasted text containing URLs or text"),
        kind: s.optional(s.doc(s.oneOf(...ARCHIVE_TEXT_KINDS), "Keep the paste together, including inline URLs and line breaks.")),
        channel: s.optional(s.doc(s.string(256), "Optional channel ID or short code to check existing URLs against")),
        limit: s.optional(s.doc(s.int(), "Maximum number of parsed items to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        items: s.array(
          s.object({
            kind: s.oneOf("link", ...ARCHIVE_TEXT_KINDS),
            title: s.string(),
            url: s.optional(s.string()),
            body: s.optional(s.string(ARCHIVE_TEXT_LIMIT)),
            duplicate: s.boolean(),
          }),
        ),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        not_found: "Channel not found.",
      },
      run: ({ text, kind, channel, limit, cursor }) =>
        guard("Pass text to parse and retry archive.parseIntake.", async () => {
          const snap = await ops.readArchive();
          const existingUrls: string[] = [];
          if (channel !== undefined && channel.trim() !== "") {
            const c = resolveChannel(channel, snap);
            if (!c) return notFound("channel", "Run archive.channels to inspect valid channel IDs and short codes.", "Channel not found.");
            for (const b of orderedChannelBlocks(snap, c)) if (b.url) existingUrls.push(b.url);
          } else {
            for (const b of snap.blocks.values()) if (b.may.see && b.url) existingUrls.push(b.url);
          }
          const page = paginateItems(parseIntakeText(text, existingUrls, kind), limit, cursor);
          return {
            ok: true,
            data: {
              items: page.items,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    newChannel: cmd({
      doc: "Create a personal collection or, as a coordinator, a city collection.",
      effect: "write",
      args: withInteraction(
        s.object({
          ...collectionCreditFields,
          title: s.doc(s.text(80), "Channel title"),
          owner: s.optional(s.doc(s.text(128), "Your DID (default) or the current city DID for a city collection")),
          set: s.optional(s.doc(s.boolean(), "Create a collection set to which only coordinators can add items")),
        }),
        {
          action: "save",
          previewKind: "summary",
          submitLabel: "Create Collection",
          receiptRoute: "/archive/c/{code}",
          receiptLinkLabel: "Open Collection",
          fields: {
            title: { control: "text", maxLength: 80, label: "Title" },
            set: { control: "boolean", label: "Collection Set" },
            owner: { control: "hidden" },
            ...hiddenCollectionCredits,
          },
        },
      ),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        title: s.string(),
        kind: s.oneOf("channel", "set"),
      }),
      errs: {
        forbidden: "Only coordinators can change this.",
        invalid: "Enter a name.",
      },
      run: ({ title, set, owner, ...credits }) =>
        guard("Provide a non-empty channel title and check permissions, then retry archive.newChannel.", async () => {
          await ops.readArchive();
          if (!CreatorCredits.is(credits) || credits.translator) return invalidCredits();
          const id = await ops.newChannel(title, set === true, owner, archiveCreditsOf(credits));
          const snap = await ops.readArchive();
          const codes = channelCodeMap(snap);
          return {
            ok: true,
            data: {
              id,
              code: codes.get(id) ?? shortCodeOfId(id, codes),
              title: title.trim().slice(0, 80),
              kind: set === true ? ("set" as const) : ("channel" as const),
            },
          };
        }),
    }),
    addItem: cmd({
      doc: "Add text, a transcript, sign-up questions, a link, an image, a video, an audio recording, or a presentation (PDF, PPTX, PPT, or Keynote) to an archive channel. Use a link for Google Slides, Gamma, or iCloud Keynote.",
      effect: "write",
      args: withInteraction(
        s.object({
          channel: s.doc(s.text(256), "Destination channel ID, short code, slug, or title"),
          kind: s.doc(s.oneOf(...ARCHIVE_TEXT_KINDS, "link", "image", "video", "file", "audio"), "Material kind"),
          title: s.optional(s.doc(s.string(120), "Optional title")),
          body: s.optional(s.doc(s.string(ARCHIVE_TEXT_LIMIT), "Text, transcript, or sign-up questions")),
          url: s.optional(s.doc(s.string(2000), "HTTP(S) URL for link items")),
          desc: s.optional(s.doc(s.string(400), "Optional link description")),
          site: s.optional(s.doc(s.string(80), "Optional link site name")),
          tr: s.optional(s.doc(s.string(1000), "Optional translated summary")),
          tidy: s.optional(s.doc(TidyInput, "Catalog a public document, note, link or image, preserving manual titles and credits")),
          bytes: s.optional(
            s.doc(
              s.bytes(MAX_FILE_BYTES),
              "Raw bytes for image (including Canon CR3/CR2/CRW/HIF, HEIC, DNG/NEF/ARW, JPEG, PNG, WebP), video, or presentation file (PDF, PPTX, PPT, or Keynote)",
            ),
          ),
          type: s.optional(s.doc(s.string(120), "MIME type for bytes payload")),
          name: s.optional(s.doc(s.string(120), "Original filename")),
          w: s.optional(s.doc(s.int(), "Width in pixels")),
          h: s.optional(s.doc(s.int(), "Height in pixels")),
          dur: s.optional(s.doc(s.int(), "Duration in milliseconds")),
          pages: s.optional(s.doc(s.int(), "Presentation page count")),
          picture: s.optional(s.doc(pictureSchema, "Preview image bytes, MIME type and pixel dimensions")),
          previewPages: s.optional(
            s.doc(s.array(pictureSchema, PREVIEW_PAGES), "Leading slide images for a public PPTX, starting at page one"),
          ),
          from: s.optional(s.doc(s.array(s.string(600), 60), "Source block IDs, short codes or manuscript references (by~key)")),
          private: s.optional(s.doc(s.boolean(), "Mark item private to its author")),
          sharer: s.optional(s.doc(sharerSchema, "Legacy sharing attribution, independent of creator credits")),
          ...creatorFields,
        }),
        {
          action: "save",
          previewKind: "summary",
          submitLabel: "Save to Archive",
          receiptRoute: "/archive/b/{code}",
          receiptLinkLabel: "Open Item",
          fields: {
            title: { control: "text", maxLength: 120, label: "Title" },
            kind: { control: "text", label: "Type" },
            body: { control: "textarea", label: "Content" },
            url: { control: "text", maxLength: 2000, label: "Link" },
            desc: { control: "textarea", maxLength: 400, label: "Description" },
            private: { control: "boolean", label: "Private" },
            channel: { control: "hidden" },
            site: { control: "hidden" },
            tr: { control: "hidden" },
            tidy: { control: "hidden" },
            bytes: { control: "hidden" },
            type: { control: "hidden" },
            name: { control: "hidden" },
            w: { control: "hidden" },
            h: { control: "hidden" },
            dur: { control: "hidden" },
            pages: { control: "hidden" },
            picture: { control: "hidden" },
            previewPages: { control: "hidden" },
            from: { control: "hidden" },
            sharer: { control: "hidden" },
            ...hiddenCreatorFields,
          },
        },
      ),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        channelId: s.string(),
        kind: s.string(),
      }),
      errs: {
        forbidden: "You can’t add items here.",
        not_found: "Item not found",
        invalid: "Item fields are missing or malformed.",
      },
      run: (args) =>
        withChannel(
          args.channel,
          "Run archive.channels to inspect valid channel IDs or short codes.",
          "Verify channel permissions and item fields, then retry archive.addItem.",
          async (chan, snap) => {
            if (!CreatorCredits.is(args)) return invalidCredits();
            const resolvedFrom = args.from?.map((raw) => resolveBlock(raw, snap)?.id ?? raw);
            const item: ArcNewItem = {
              ...archiveCreditsOf(args),
              ...(args.tidy ? { tidy: args.tidy } : {}),
              kind: args.kind,
              ...(args.title !== undefined ? { title: args.title } : {}),
              ...(args.body !== undefined ? { body: args.body } : {}),
              ...(args.url !== undefined ? { url: args.url } : {}),
              ...(args.desc !== undefined ? { desc: args.desc } : {}),
              ...(args.site !== undefined ? { site: args.site } : {}),
              ...(args.tr !== undefined ? { tr: args.tr } : {}),
              ...(args.bytes !== undefined ? { bytes: args.bytes } : {}),
              ...(args.type !== undefined ? { type: args.type } : {}),
              ...(args.name !== undefined ? { name: args.name } : {}),
              ...(args.w !== undefined ? { w: args.w } : {}),
              ...(args.h !== undefined ? { h: args.h } : {}),
              ...(args.dur !== undefined ? { dur: args.dur } : {}),
              ...(args.pages !== undefined ? { pages: args.pages } : {}),
              ...(args.picture !== undefined ? { picture: args.picture } : {}),
              ...(args.previewPages !== undefined ? { previewPages: args.previewPages } : {}),
              ...(resolvedFrom !== undefined ? { from: resolvedFrom } : {}),
            };
            const id = await ops.addItem(chan.id, item, args.private === true, normalizeSharer(args.sharer));
            const after = await ops.readArchive("index");
            const codes = blockCodeMap(after);
            return {
              ok: true,
              data: {
                id,
                code: codes.get(id) ?? shortCodeOfId(id, codes),
                channelId: chan.id,
                kind: args.kind,
              },
            };
          },
        ),
    }),
    createReplay: cmd({
      doc: "Create or reuse a public Replay from an event’s existing recording and presentation, with optional slide turn timestamps.",
      effect: "write",
      args: replayArgs,
      ret: s.object({
        id: s.string(),
        code: s.string(),
        channelId: s.string(),
        href: s.string(),
        created: s.boolean(),
        pending: s.boolean(),
      }),
      errs: {
        invalid: "Check sources and timestamps.",
        forbidden: "You can’t add items here.",
        conflict: "An existing Replay or changed source needs review.",
        not_found: "Item not found",
      },
      run: (args) =>
        withChannel(args.channel, "Choose an event in Archive.", "Review current event materials and retry.", async (chan, snap) => {
          const slides = resolveBlock(args.slides, snap);
          const recording =
            resolveBlock(args.recording, snap) ??
            [...snap.blocks.values()].find((b) => b.kind === "audio" && b.take === args.recording && b.event === chan.id);
          const cover = args.cover ? resolveBlock(args.cover, snap) : undefined;
          if (!slides || !recording || (args.cover && !cover))
            return notFound("slides", "Select the public recording, slides and any photos again.", composeMissing);
          const result = await ops.composeArticle({
            channel: chan.id,
            slides: slides.id,
            recording: recording.id,
            ...(args.title ? { title: args.title } : {}),
            ...(cover ? { cover: cover.id } : {}),
            ...(args.expect ? { expect: args.expect } : {}),
          });
          if (args.flips && args.flips.length > 0 && args.end !== undefined) {
            await ops.saveFlips(result.id, args.flips, args.end);
          } else {
            await ops.alignReplayFlips?.(result.id);
          }
          const after = await ops.readArchive("index");
          const code = shortCodeOfId(result.id, blockCodeMap(after));
          return {
            ok: true,
            data: {
              id: result.id,
              code,
              channelId: chan.id,
              href: `/archive/b/${code}`,
              created: result.created,
              pending: result.pending,
            },
          };
        }),
    }),
    composeArticle: cmd({
      doc: "Create or reuse a public slide transcript from an event’s existing recording and presentation. Optionally add one edited article. A conflicting edition needs review. If pending, the device is still syncing.",
      effect: "write",
      confirm: true,
      args: withInteraction(compositionArgs, {
        action: "publish",
        previewKind: "editorial",
        submitLabel: "Save to Archive",
        receiptRoute: "{href}",
        receiptLinkLabel: "Open Article",
        editorial: {
          titleField: "title",
          bodyField: "markdown",
          langField: "lang",
          coverField: "cover",
        },
        fields: {
          title: { control: "text", maxLength: 120, label: "Title" },
          lang: { control: "text", maxLength: 35, label: "Language" },
          markdown: { control: "textarea", label: "Content" },
          channel: { control: "hidden" },
          slides: { control: "hidden" },
          recording: { control: "hidden" },
          cover: { control: "hidden" },
          captions: { control: "hidden" },
          expect: { control: "hidden" },
          ...hiddenCreatorFields,
        },
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        channelId: s.string(),
        href: s.string(),
        created: s.boolean(),
        pending: s.boolean(),
        articleCreated: s.boolean(),
        lang: s.string(),
        sections: s.int(),
      }),
      errs: {
        invalid: "Check sources, language and timestamps.",
        forbidden: "You can’t add items here.",
        conflict: "An existing article or changed source needs review.",
        not_found: "Item not found",
      },
      run: (args) =>
        withChannel(args.channel, "Choose an event in Archive.", "Review current event materials and retry.", async (chan, snap) => {
          const slides = resolveBlock(args.slides, snap);
          const recording =
            resolveBlock(args.recording, snap) ??
            [...snap.blocks.values()].find((b) => b.kind === "audio" && b.take === args.recording && b.event === chan.id);
          const cover = args.cover ? resolveBlock(args.cover, snap) : undefined;
          if (!slides || !recording || (args.cover && !cover))
            return notFound("slides", "Select the public recording, slides and any photos again.", composeMissing);
          if (!CreatorCredits.is(args)) return invalidCredits();
          const credits = archiveCreditsOf(args);
          if (Object.keys(credits).length && !args.markdown)
            return invalid("markdown", composeInvalid, "Only supply article credits with a manuscript.");
          const article = args.markdown !== undefined ? compileManuscript(args.markdown) : undefined;
          if (args.markdown !== undefined && !article)
            return invalid("markdown", composeInvalid, "Use the Markdown from archive.saveArticle.");
          const result = await ops.composeArticle({
            channel: chan.id,
            slides: slides.id,
            recording: recording.id,
            ...(args.title ? { title: args.title } : {}),
            ...(cover ? { cover: cover.id } : {}),
            ...(args.lang !== undefined ? { lang: args.lang } : {}),
            ...(article ? { article } : {}),
            ...(Object.keys(credits).length ? { credits } : {}),
            ...(args.captions ? { captions: args.captions } : {}),
            ...(args.expect ? { expect: args.expect } : {}),
          });
          if (!article) {
            await ops.alignReplayFlips?.(result.id);
          }
          const after = await ops.readArchive("index");
          const code = shortCodeOfId(result.id, blockCodeMap(after));
          const href = `/archive/b/${code}${result.lang ? `?article=${result.lang}` : ""}`;
          return { ok: true, data: { ...result, code, channelId: chan.id, href } };
        }),
    }),
    addDeck: cmd({
      doc: "Create a slide deck block (PDF, PPTX, PPT, or Keynote file with optional audio and page turns).",
      effect: "write",
      args: s.object({
        channel: s.doc(s.text(256), "Destination channel ID, short code, or slug"),
        title: s.doc(s.string(120), "Deck title"),
        bytes: s.doc(s.bytes(MAX_FILE_BYTES), "PDF, PPTX, PPT, or Keynote raw bytes"),
        type: s.doc(s.text(120), "Presentation file MIME type"),
        name: s.doc(s.text(120), "Original filename"),
        pages: s.doc(s.int(), "Slide page count"),
        picture: s.optional(s.doc(pictureSchema, "Preview image bytes, MIME type and pixel dimensions")),
        take: s.optional(s.doc(s.string(256), "Existing recording take ID")),
        audio: s.optional(
          s.doc(
            s.object({
              bytes: s.bytes(MAX_FILE_BYTES),
              mime: s.text(120),
              dur: s.int(),
              name: s.optional(s.string(120)),
            }),
            "Single recording with audio bytes, MIME type and duration in milliseconds",
          ),
        ),
        audioParts: s.optional(
          s.doc(
            s.array(
              s.object({
                bytes: s.bytes(MAX_FILE_BYTES),
                mime: s.text(120),
                dur: s.int(),
                lv: s.optional(s.string(3600)),
              }),
              200,
            ),
            "Up to 200 recording parts in playback order, each with duration in milliseconds",
          ),
        ),
        flips: s.optional(
          s.doc(s.array(flipSchema, 2000), "Up to 2,000 slide changes with millisecond offsets and one-based page numbers"),
        ),
        end: s.optional(s.doc(s.int(), "End of the slide timeline in milliseconds")),
        private: s.optional(s.doc(s.boolean(), "Make the deck visible only to its author")),
        from: s.optional(s.doc(s.array(s.string(600), 60), "Source block IDs, short codes or manuscript references (by~key)")),
        sharer: s.optional(s.doc(sharerSchema, "Legacy sharing attribution, independent of creator credits")),
        ...creatorFields,
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        channelId: s.string(),
      }),
      errs: {
        forbidden: "You can’t add items here.",
        not_found: "Item not found",
        invalid: "Deck file or audio payload is invalid.",
      },
      run: (args) =>
        withChannel(
          args.channel,
          "Run archive.channels to pick a destination channel that accepts files.",
          "Verify channel file permissions and deck bytes, then retry archive.addDeck.",
          async (chan, snap) => {
            if (!CreatorCredits.is(args)) return invalidCredits();
            const id = await ops.addDeck(
              chan.id,
              {
                ...archiveCreditsOf(args),
                ...(args.from ? { from: args.from.map((raw) => resolveBlock(raw, snap)?.id ?? raw) } : {}),
                title: args.title,
                bytes: args.bytes,
                type: args.type,
                name: args.name,
                pages: args.pages,
                ...(args.picture ? { picture: args.picture } : {}),
                ...(args.take ? { take: args.take } : {}),
                ...(args.audio ? { audio: args.audio } : {}),
                ...(args.audioParts ? { audioParts: args.audioParts } : {}),
                ...(args.flips ? { flips: args.flips } : {}),
                ...(args.end !== undefined ? { end: args.end } : {}),
              },
              args.private === true,
              normalizeSharer(args.sharer),
            );
            const after = await ops.readArchive("index");
            const codes = blockCodeMap(after);
            return {
              ok: true,
              data: {
                id,
                code: codes.get(id) ?? shortCodeOfId(id, codes),
                channelId: chan.id,
              },
            };
          },
        ),
    }),
    connect: cmd({
      doc: "Connect or disconnect a block or sub-channel in a destination channel.",
      effect: "write",
      args: s.object({
        channel: s.doc(s.text(256), "Destination channel ID, short code, or slug"),
        target: s.doc(s.text(256), "Target block or sub-channel ID, short code, or slug"),
        on: s.optional(s.doc(s.boolean(), "True to connect (default), false to disconnect")),
      }),
      ret: s.object({
        channelId: s.string(),
        targetId: s.string(),
        connected: s.boolean(),
      }),
      errs: {
        forbidden: "You can’t add items here.",
        not_found: "Item not found",
      },
      run: ({ channel, target, on }) =>
        withChannel(
          channel,
          "Run archive.channels to verify the destination channel ID or code.",
          "Check channel permissions and retry archive.connect.",
          async (chan, snap) => {
            const resolvedTarget = resolveBlock(target, snap)?.id ?? resolveChannel(target, snap)?.id;
            if (!resolvedTarget) return notFound("target", "Run archive.list or archive.channels to verify the target ID or code.");
            const flag = on !== false;
            await ops.connect(chan.id, resolvedTarget, flag);
            return {
              ok: true,
              data: {
                channelId: chan.id,
                targetId: resolvedTarget,
                connected: flag,
              },
            };
          },
        ),
    }),
    connectMany: cmd({
      doc: "Batch connect or disconnect multiple blocks or channels across destination channels.",
      effect: "write",
      args: s.object({
        channels: s.doc(s.array(s.text(256), 100), "Destination channel IDs, short codes, or slugs"),
        targets: s.doc(s.array(s.text(256), 200), "Target block or channel IDs, short codes, or slugs"),
        on: s.optional(s.doc(s.boolean(), "True to connect (default), false to disconnect")),
      }),
      ret: s.object({
        applied: s.int(),
        skipped: s.int(),
        pairs: s.array(s.object({ channelId: s.string(), targetId: s.string() })),
      }),
      errs: {
        forbidden: "You can’t add items here.",
        not_found: "Item not found",
        invalid: "Specify at least one channel and one target.",
      },
      run: ({ channels, targets, on }) =>
        guard("Check channel permissions and retry archive.connectMany.", async () => {
          const snap = await ops.readArchive();
          const flag = on !== false;
          if (channels.length === 0 || targets.length === 0) {
            return invalid(
              channels.length === 0 ? "channels" : "targets",
              "Specify at least one channel and one target.",
              "Pass non-empty channels and targets arrays and retry archive.connectMany.",
            );
          }
          const resolvedChans: Chan[] = [];
          for (const raw of channels) {
            const found = resolveChannel(raw, snap);
            if (!found) return notFound("channels", "Run archive.channels to confirm valid channel IDs and short codes.");
            resolvedChans.push(found);
          }
          const resolvedTargets: string[] = [];
          for (const raw of targets) {
            const foundId = resolveBlock(raw, snap)?.id ?? resolveChannel(raw, snap)?.id;
            if (!foundId) return notFound("targets", "Run archive.list or archive.channels to confirm valid target IDs and short codes.");
            resolvedTargets.push(foundId);
          }
          let applied = 0;
          let skipped = 0;
          const pairs: {
            readonly channelId: string;
            readonly targetId: string;
          }[] = [];
          for (const c of resolvedChans) {
            for (const tid of resolvedTargets) {
              const exists = snap.conns.has(`${c.id}|${tid}`);
              if ((flag && exists) || (!flag && !exists)) {
                skipped += 1;
                continue;
              }
              await ops.connect(c.id, tid, flag);
              applied += 1;
              pairs.push({ channelId: c.id, targetId: tid });
            }
          }
          return { ok: true, data: { applied, skipped, pairs } };
        }),
    }),
    remove: cmd({
      doc: "Remove, hide, restore, or privatize a block, or drop a topic channel.",
      effect: "write",
      args: withInteraction(
        s.object({
          id: s.doc(s.text(256), "Block or channel ID, ref, short code, or slug"),
          mode: s.optional(s.doc(s.oneOf("drop", "hide", "open", "mine"), "Block visibility state (default drop)")),
        }),
        {
          action: "cancel",
          previewKind: "summary",
          submitLabel: "Remove",
          fields: {
            id: { control: "text", maxLength: 256, label: "Record" },
            mode: {
              control: "slots",
              choiceLabels: { drop: "Remove", hide: "Hide", open: "Restore", mine: "Private" },
              label: "Visibility",
            },
          },
        },
      ),
      ret: s.object({
        entity: s.oneOf("block", "channel"),
        id: s.string(),
        mode: s.string(),
      }),
      errs: {
        forbidden: "You don’t have permission.",
        not_found: "Item not found",
      },
      run: ({ id, mode }) =>
        guard<{
          readonly entity: "block" | "channel";
          readonly id: string;
          readonly mode: string;
        }>("Verify author or curator permissions and retry archive.remove.", async () => {
          const snap = await ops.readArchive();
          const b = resolveBlock(id, snap);
          if (b) {
            const to: ArcMarkTo = mode ?? "drop";
            await ops.mark(b.id, to);
            return {
              ok: true,
              data: { entity: "block" as const, id: b.id, mode: to },
            };
          }
          const c = resolveChannel(id, snap);
          if (c) {
            await ops.dropChannel(c.id);
            return {
              ok: true,
              data: { entity: "channel" as const, id: c.id, mode: "drop" },
            };
          }
          return notFound("id", "Run archive.list or archive.channels to verify the ID or short code.");
        }),
    }),
    edit: cmd({
      doc: "Edit a block's title, body, cover, keywords, or sharer, or a channel's title, about text, or status.",
      effect: "write",
      args: withInteraction(
        s.object({
          kind: s.doc(s.oneOf("b", "c"), "Target kind: 'b' for block, 'c' for channel"),
          id: s.doc(s.text(256), "Target ID, ref, short code, or slug"),
          key: s.doc(s.oneOf("title", "body", "about", "status", "sharer", "keywords", "cover", "docRole"), "Field to update"),
          value: s.optional(s.doc(s.string(ARCHIVE_TEXT_LIMIT), "New string value for title, body, about, or status")),
          bytes: s.optional(s.doc(s.bytes(2 * 1024 * 1024), "Cover image bytes (JPEG, PNG, or WebP) when key='cover'")),
          type: s.optional(s.doc(s.string(120), "Optional cover image MIME type when key='cover'")),
          w: s.optional(s.doc(s.int(), "Optional cover width in pixels when key='cover'")),
          h: s.optional(s.doc(s.int(), "Optional cover height in pixels when key='cover'")),
          picture: s.optional(s.doc(pictureSchema, "Cover image payload when key='cover'")),
          clearCover: s.optional(s.doc(s.boolean(), "Clear custom cover when key='cover'")),
          keywords: s.optional(s.doc(s.array(s.text(60), 8), "Replace search keywords in all languages. An empty list clears them.")),
          sharerBy: s.optional(s.doc(s.string(128), "Resident sharer DID when key='sharer'")),
          sharerWho: s.optional(s.doc(s.string(80), "External sharer name when key='sharer'")),
          sharerUrl: s.optional(s.doc(s.string(2000), "External sharer URL when key='sharer'")),
          clearSharer: s.optional(s.doc(s.boolean(), "Clear sharer attribution when key='sharer'")),
        }),
        {
          action: "save",
          previewKind: "summary",
          submitLabel: "Save Changes",
          receiptRoute: "/archive",
          receiptLinkLabel: "Open Archive",
          fields: {
            key: { control: "text", label: "Field" },
            value: { control: "textarea", label: "Content" },
            keywords: { control: "tags", maxItems: 8, maxLength: 60, label: "Tags" },
            kind: { control: "hidden" },
            id: { control: "hidden" },
            bytes: { control: "hidden" },
            type: { control: "hidden" },
            w: { control: "hidden" },
            h: { control: "hidden" },
            picture: { control: "hidden" },
            clearCover: { control: "hidden" },
            sharerBy: { control: "hidden" },
            sharerWho: { control: "hidden" },
            sharerUrl: { control: "hidden" },
            clearSharer: { control: "hidden" },
          },
        },
      ),
      ret: s.object({
        kind: s.oneOf("b", "c"),
        id: s.string(),
        key: s.string(),
      }),
      errs: {
        forbidden: "Only the author can edit this.",
        not_found: "Item not found",
        invalid: "Field key or value is invalid.",
      },
      run: (args) =>
        guard("Verify author permissions and field values, then retry archive.edit.", async () => {
          const snap = await ops.readArchive();
          const resolvedId = args.kind === "c" ? resolveChannel(args.id, snap)?.id : resolveBlock(args.id, snap)?.id;
          if (!resolvedId) return notFound("id", "Run archive.list or archive.channels to check valid IDs.");
          if (args.kind === "c") {
            if (args.key !== "title" && args.key !== "about" && args.key !== "status") {
              return invalid(
                "key",
                "Channels only support editing title, about, or status.",
                "Pass --key title, about, or status and retry archive.edit.",
              );
            }
            if (args.key === "title" && (args.value ?? "").trim() === "") {
              return invalid("value", "Enter a name.", "Provide a non-empty channel title and retry archive.edit.");
            }
            if (args.key === "status" && args.value !== "open" && args.value !== "closed") {
              return invalid(
                "value",
                "Channel status must be open or closed.",
                "Pass --value open or --value closed and retry archive.edit.",
              );
            }
          } else if (args.key === "keywords") {
            if (!args.keywords || !snap.blocks.get(resolvedId)?.catalog)
              return invalid("keywords", "Choose an item with a catalog.", "Pass a list of up to eight keywords.");
          } else if (args.key === "cover") {
            const targetBlock = snap.blocks.get(resolvedId);
            if (
              !targetBlock ||
              (targetBlock.kind !== "video" &&
                targetBlock.kind !== "file" &&
                targetBlock.kind !== "deck" &&
                targetBlock.kind !== "recap" &&
                targetBlock.kind !== "article" &&
                targetBlock.kind !== "link")
            ) {
              return invalid(
                "key",
                "Covers can only be edited on video, file, deck, or link items.",
                "Choose a video, file, deck, or link block and retry archive.edit.",
              );
            }
            if (args.clearCover !== true && !args.picture && (!args.bytes || args.bytes.byteLength === 0)) {
              return invalid("bytes", "Can’t read this file.", "Pass --bytes @cover.jpg (or --picture) and retry archive.edit.");
            }
          } else if (args.key === "docRole") {
            const targetBlock = snap.blocks.get(resolvedId);
            if (targetBlock?.kind !== "file" || (args.value !== "slides" && args.value !== "file")) {
              return invalid("value", "Field key or value is invalid.", "Pass --value slides or --value file on a file item.");
            }
          } else if (args.key !== "title" && args.key !== "body" && args.key !== "sharer") {
            return invalid(
              "key",
              "Blocks only support editing title, body, cover, keywords, or sharer.",
              "Pass --key title, body, cover, keywords, or sharer and retry archive.edit.",
            );
          }
          const payload =
            args.key === "sharer"
              ? args.clearSharer === true
                ? null
                : normalizeSharer({
                    ...(args.sharerBy !== undefined ? { by: args.sharerBy } : {}),
                    ...(args.sharerWho !== undefined ? { who: args.sharerWho } : {}),
                    ...(args.sharerUrl !== undefined ? { url: args.sharerUrl } : {}),
                  })
              : args.key === "cover"
                ? args.clearCover === true
                  ? null
                  : (args.picture ?? {
                      bytes: args.bytes,
                      ...(args.type !== undefined ? { type: args.type } : {}),
                      ...(args.w !== undefined ? { w: args.w } : {}),
                      ...(args.h !== undefined ? { h: args.h } : {}),
                    })
                : (args.value ?? "");
          await ops.edit(args.kind, resolvedId, args.key, args.key === "keywords" ? args.keywords : payload);
          return {
            ok: true,
            data: { kind: args.kind, id: resolvedId, key: args.key },
          };
        }),
    }),
    comment: cmd({
      doc: "Post a comment on an archive block.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Block ID, ref, short code, or slug"),
        text: s.doc(s.text(2000), "Comment text"),
      }),
      ret: s.object({
        id: s.string(),
        commented: s.boolean(),
      }),
      errs: {
        forbidden: "You can’t comment here.",
        not_found: "Item not found",
        invalid: "Write something first.",
      },
      run: ({ id, text }) =>
        withBlock(
          id,
          "Run archive.list to verify the block ID or short code.",
          "Check resident permissions and comment text, then retry archive.comment.",
          async (b) => {
            await ops.comment(b.id, text);
            return { ok: true, data: { id: b.id, commented: true } };
          },
        ),
    }),
    autoCollect: cmd({
      doc: "Configure automatic event and tag collection rules on a topic channel.",
      effect: "write",
      args: s.object({
        channel: s.doc(s.text(256), "Topic channel ID, short code, or slug"),
        events: s.doc(s.array(s.string(256), 200), "Event channel IDs or short codes"),
        tags: s.doc(s.array(s.string(40), 20), "Event tags to auto-collect"),
      }),
      ret: s.object({
        channelId: s.string(),
        events: s.int(),
        tags: s.int(),
      }),
      errs: {
        forbidden: "You don’t have permission.",
        not_found: "Item not found",
      },
      run: ({ channel, events, tags }) =>
        withChannel(
          channel,
          "Run archive.channels to verify the topic channel ID.",
          "Verify topic ownership and retry archive.autoCollect.",
          async (chan, snap) => {
            const eventIds = events.map((raw) => resolveChannel(raw, snap)?.id ?? raw);
            await ops.autoCollect(chan.id, eventIds, tags);
            return {
              ok: true,
              data: {
                channelId: chan.id,
                events: eventIds.length,
                tags: tags.length,
              },
            };
          },
        ),
    }),
    reorder: cmd({
      doc: "Move an item before another item (or to the end) inside a channel.",
      effect: "write",
      args: s.object({
        channel: s.doc(s.text(256), "Channel ID, short code, or slug"),
        id: s.doc(s.text(256), "Item ID or short code to move"),
        before: s.optional(s.doc(s.string(256), "Target item ID to place before (omit to place last)")),
      }),
      ret: s.object({
        channelId: s.string(),
        id: s.string(),
      }),
      errs: {
        forbidden: "You don’t have permission.",
        not_found: "Item not found",
      },
      run: ({ channel, id, before }) =>
        withChannel(
          channel,
          "Run archive.channels to verify the channel ID.",
          "Verify channel order permissions and item membership, then retry archive.reorder.",
          async (chan, snap) => {
            const resolvedItem = resolveBlock(id, snap)?.id ?? resolveChannel(id, snap)?.id;
            if (!resolvedItem) return notFound("id", "Run archive.list to verify the item ID or short code inside this channel.");
            let resolvedBefore: string | null = null;
            if (before !== undefined && before.trim() !== "") {
              const targetBefore = resolveBlock(before, snap)?.id ?? resolveChannel(before, snap)?.id;
              if (!targetBefore) return notFound("before", "Run archive.list to verify the target item ID or short code.");
              resolvedBefore = targetBefore;
            }
            await ops.reorder(chan.id, resolvedItem, resolvedBefore);
            return { ok: true, data: { channelId: chan.id, id: resolvedItem } };
          },
        ),
    }),
    saveFlips: cmd({
      doc: "Save slide turn timestamps for a slide deck block.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Deck block ID or short code"),
        flips: s.doc(s.array(flipSchema, 2000), "Ordered slide turn timestamps"),
        end: s.doc(s.int(), "Total recording duration in milliseconds"),
      }),
      ret: s.object({
        id: s.string(),
        count: s.int(),
      }),
      errs: {
        forbidden: "You don’t have permission.",
        not_found: "Item not found",
        invalid: "Invalid page turns.",
      },
      run: ({ id, flips, end }) =>
        withBlock(
          id,
          "Run archive.list --kind deck to inspect deck block IDs.",
          "Verify flip timestamps and deck permissions, then retry archive.saveFlips.",
          async (b) => {
            await ops.saveFlips(b.id, flips, end);
            return { ok: true, data: { id: b.id, count: flips.length } };
          },
        ),
    }),
    setCredits: cmd({
      doc: "Update credits on a material, manuscript or collection. Creator and creditText replace the byline together. Omitted agent, contributor and translator lists are kept.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(800), "Material or collection ID, full reference, or short code"),
        collection: s.optional(s.doc(s.boolean(), "Target an Archive collection instead of a material")),
        remove: s.optional(
          s.doc(s.array(s.oneOf("creator", "creditText", "contributor", "translator", "agent"), 5), "Remove only these credit fields"),
        ),
        articleLanguage: s.optional(s.doc(s.string(35), "Target a manuscript by language. An empty string selects the original.")),
        ...creatorFields,
        clear: s.optional(s.doc(s.boolean(), "Clear all credits and the credit note on this work")),
      }),
      ret: s.object({ id: s.string() }),
      errs: {
        forbidden: "You don’t have permission.",
        not_found: "Item not found",
        invalid: "Choose creators or clear the credits.",
      },
      run: ({ id, collection, articleLanguage: lang, remove, clear, ...patch }) =>
        guard("Check permissions and retry archive.setCredits.", async () => {
          const edited = !!(patch.creator || patch.creditText || patch.contributor || patch.translator || patch.agent || remove?.length);
          if (edited === (clear === true) || remove?.some((key) => patch[key] !== undefined)) {
            return invalid("creator", "Choose credits or clear them.", "Pass credits, remove individual fields, or use clear by itself.");
          }
          const snap = await ops.readArchive();
          if (collection) {
            if (patch.translator || remove?.includes("translator"))
              return invalid("translator", "Choose a work.", "Credit translators on individual works.");
            if (lang !== undefined) return invalid("articleLanguage", "Choose a material.", "Omit articleLanguage for collections.");
            const c = resolveChannel(id, snap);
            if (!c || c.kind === "event") return notFound("id", "Run archive.channels to select a collection.");
            const credits = clear ? {} : revisedCredits(c, patch, remove);
            if (!CreatorCredits.is(credits)) return invalidCredits();
            await ops.setCollectionCredits(c.id, archiveCreditsOf(credits));
            return { ok: true, data: { id: c.id } };
          }
          const b = resolveBlock(id, snap);
          if (!b) return notFound("id", "Run archive.list to select a material.");
          if (!b.may.see) return cannotRead("id");
          const current = lang === undefined ? b : pairedArticleBlockOf(snap.blocks, b)?.articleCredits?.get(lang);
          if (!current) return notFound("articleLanguage", "Run archive.show to find the exact manuscript language.");
          const fill = lang === undefined && b.may.addCreator && !b.may.share;
          if (fill && (patch.agent || patch.contributor || patch.translator || remove?.length))
            return errOutcome("forbidden", "You can only add missing creators.", "Ask the owner to update other credits.");
          const credits = clear ? {} : revisedCredits(fill ? undefined : current, patch, remove);
          if (!CreatorCredits.is(credits)) return invalidCredits();
          await ops.setCredits(b.id, archiveCreditsOf(credits), lang);
          return { ok: true, data: { id: b.id } };
        }),
    }),
    saveArticle: cmd({
      doc: "Save a complete language edition of a Recap, Article or deck manuscript in Markdown.",
      effect: "write",
      args: withInteraction(
        s.object({
          id: s.doc(s.text(256), "Recap, article or deck block ID or short code"),
          lang: s.doc(s.string(35), "Language code (empty string for original language)"),
          ...creatorFields,
          markdown: s.doc(
            s.text(400_000),
            "`# Title`, an optional `### Subtitle` of up to 160 characters, the full introduction, then chapters such as `## Chapter title @12:30 #4` (time and slide). Inside a chapter, `### ` starts a subheading. Use `[12:40]` for times, `- ` for points, `1. ` for steps, `> ` for quotes and `![caption](slide:4)` for slides.",
          ),
        }),
        {
          action: "save",
          previewKind: "editorial",
          submitLabel: "Save Article",
          receiptRoute: "/archive",
          receiptLinkLabel: "Open Archive",
          editorial: {
            bodyField: "markdown",
            langField: "lang",
          },
          fields: {
            id: { control: "hidden" },
            lang: { control: "text", maxLength: 35, label: "Language" },
            markdown: { control: "textarea", label: "Content" },
            ...hiddenCreatorFields,
          },
        },
      ),
      ret: s.object({
        id: s.string(),
        lang: s.string(),
        sections: s.int(),
      }),
      errs: {
        forbidden: "You don’t have permission.",
        not_found: "Item not found",
        invalid: "The article is not ready to be stored.",
      },
      run: ({ id, lang, markdown, ...credits }) =>
        withBlock(
          id,
          "Run archive.index to find the Recap, article or deck ID.",
          "Verify editing permissions, then retry archive.saveArticle.",
          async (b, snap) => {
            const article = compileManuscript(markdown);
            const durMs = Math.max(b.dur, snap.tapes.get(b.take)?.dur ?? 0);
            const standalone = b.kind === "article" && !b.deckRef && !b.event;
            const problems = manuscriptProblems(article, { pages: b.pages ?? 0, durMs, standalone });
            if (!article || problems.length > 0) {
              return fail(new Error(problems.join(" ")), "Correct the Markdown and retry archive.saveArticle.", {
                code: "invalid",
                retryable: false,
                field: "markdown",
              });
            }
            let holder = pairedArticleBlockOf(snap.blocks, b);
            const language = lang === "" ? "" : translationLang(lang);
            if (holder && (!holder.articles || holder.articles.size === 0) && holder.articleCredits?.size) {
              await ops.loadTapes([holder.id]);
              const refreshed = await ops.readArchive("index");
              holder = pairedArticleBlockOf(refreshed.blocks, b);
            }
            const next = revisedCredits(holder?.articleCredits?.get(language), credits);
            if (!CreatorCredits.is(next)) return invalidCredits();
            const priorManuscript =
              holder?.articles?.get(language) ??
              holder?.articles?.get("en") ??
              holder?.articles?.get("") ??
              (holder?.articles ? [...holder.articles.values()][0] : undefined);
            const edited = restoreFigureMetadata(article, priorManuscript);
            await ops.saveArticle(b.id, lang, edited, archiveCreditsOf(next));
            return { ok: true, data: { id: b.id, lang, sections: article.sections.length } };
          },
        ),
    }),
    ...archiveDeliverableDefs(ops),
    publishArticle: cmd({
      doc: "Publish or update a standalone original Article language edition in place with deduplicated figure and cover attachments.",
      effect: "write",
      args: withInteraction(
        s.object({
          work: s.doc(s.text(120), "Stable work identifier (for example article-civic-notes)"),
          lang: s.optional(s.doc(s.string(35), "BCP 47 language tag (defaults to en)")),
          title: s.optional(s.doc(s.string(200), "Optional explicit edition title")),
          subtitle: s.optional(s.doc(s.string(160), "Optional edition subtitle")),
          about: s.optional(s.doc(s.string(1000), "Optional edition summary override")),
          manuscript: s.optional(s.doc(s.string(400_000), "Lossless Manuscript JSON string")),
          markdown: s.optional(s.doc(s.string(400_000), "Alternative Markdown manuscript body")),
          figures: s.optional(
            s.doc(
              s.array(
                s.object({
                  photo: s.optional(s.string(200)),
                  cid: s.optional(s.string(200)),
                  bytes: s.optional(s.bytes(MAX_FILE_BYTES)),
                  type: s.optional(s.string(120)),
                  title: s.optional(s.string(200)),
                  w: s.optional(s.int()),
                  h: s.optional(s.int()),
                }),
                60,
              ),
              "Inline figure attachments deduplicated by content CID",
            ),
          ),
          cover: s.optional(
            s.doc(
              s.object({
                cid: s.optional(s.string(200)),
                bytes: s.optional(s.bytes(MAX_FILE_BYTES)),
                type: s.optional(s.string(120)),
                w: s.optional(s.int()),
                h: s.optional(s.int()),
              }),
              "Optional cover image attachment",
            ),
          ),
          channel: s.optional(s.doc(s.string(512), "Optional personal or city collection ID or code")),
          ...creatorFields,
        }),
        {
          action: "publish",
          previewKind: "editorial",
          submitLabel: "Save to Archive",
          receiptRoute: "{href}",
          receiptLinkLabel: "Open Article",
          editorial: {
            titleField: "title",
            subtitleField: "subtitle",
            bodyField: "markdown",
            langField: "lang",
            figuresField: "figures",
            coverField: "cover",
          },
          fields: {
            work: { control: "hidden" },
            lang: { control: "text", maxLength: 35, label: "Language" },
            title: { control: "text", maxLength: 200, label: "Title" },
            subtitle: { control: "text", maxLength: 160, label: "Subtitle" },
            about: { control: "textarea", maxLength: 1000, label: "Summary" },
            manuscript: { control: "hidden" },
            markdown: { control: "textarea", label: "Content" },
            figures: { control: "hidden" },
            cover: { control: "hidden" },
            channel: { control: "hidden" },
            ...hiddenCreatorFields,
          },
        },
      ),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        work: s.string(),
        lang: s.string(),
        file: s.string(),
        created: s.boolean(),
        pending: s.boolean(),
        delivery: articleDelivery,
        publishedAt: s.int(),
        updatedAt: s.int(),
        sections: s.int(),
        href: s.string(),
      }),
      errs: {
        forbidden: "You don’t have permission.",
        not_found: "Item not found",
        invalid: "The article is not ready to be stored.",
        conflict: composeConflict,
      },
      run: ({ work, lang, title, subtitle, about, manuscript: rawJson, markdown, figures, cover, channel, ...credits }) =>
        guard("Correct the article input and retry archive.publishArticle.", async () => {
          if (!ops.publishArticle) {
            return errOutcome("unavailable", "Archive publishing is unavailable.", "Retry archive.publishArticle.");
          }
          await ops.readArchive("index");
          const cleanWork = work.trim().replace(/^work:/, "");
          if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,119}$/.test(cleanWork)) {
            return errOutcome("invalid", "Enter a valid article work ID.", "Pass a stable work ID like article-my-post.", "work");
          }
          if (!rawJson && !markdown) {
            return errOutcome(
              "invalid",
              "Provide manuscript JSON or Markdown.",
              "Pass manuscript or markdown to archive.publishArticle.",
              "manuscript",
            );
          }
          let parsed: Manuscript | undefined;
          if (rawJson) {
            let decoded: unknown;
            try {
              decoded = JSON.parse(rawJson);
            } catch {
              return errOutcome("invalid", "Manuscript JSON is malformed.", "Pass valid Manuscript JSON.", "manuscript");
            }
            const candidate =
              decoded && typeof decoded === "object" && !Array.isArray(decoded)
                ? {
                    ...(decoded as Record<string, unknown>),
                    ...(title ? { title } : {}),
                    ...(subtitle ? { subtitle } : {}),
                  }
                : decoded;
            const hasBareSlides = cleanManuscript(candidate)?.sections.some((section) =>
              section.paragraphs.some((p) => p.kind === "figure" && p.slide && !p.cid),
            );
            if (hasBareSlides)
              return errOutcome(
                "invalid",
                "Attach an image for every slide.",
                "Pass each rendered image in figures and reference it by photo or CID.",
                "figures",
              );
            parsed = cleanManuscript(candidate, 0);
          } else if (markdown) {
            parsed = compileManuscript(markdown);
          }
          const problems = manuscriptProblems(parsed, { pages: 0, durMs: 0, standalone: true });
          if (!parsed || problems.length > 0) {
            return fail(
              new Error(problems[0] ?? "The article has no readable section."),
              "Fix the article structure and retry archive.publishArticle.",
              {
                code: "invalid",
                retryable: false,
                field: rawJson ? "manuscript" : "markdown",
              },
            );
          }
          if (!CreatorCredits.is(credits)) return invalidCredits();
          const language = !lang || lang.trim() === "" ? "en" : translationLang(lang.trim());
          const out = await ops.publishArticle({
            work: cleanWork,
            lang: language,
            ...(title !== undefined ? { title } : {}),
            ...(subtitle !== undefined ? { subtitle } : {}),
            ...(about !== undefined ? { about } : {}),
            manuscript: parsed,
            ...(figures !== undefined ? { figures } : {}),
            ...(cover !== undefined ? { cover } : {}),
            ...(channel !== undefined ? { channel } : {}),
            ...archiveCreditsOf(credits),
          });
          const snap = await ops.readArchive("index");
          const code = shortCodeOfId(out.id, recordCodeMap([...snap.blocks.keys()]));
          return {
            ok: true,
            data: {
              ...out,
              code,
              href: `/archive/b/${code}?article=${encodeURIComponent(out.lang)}`,
            },
          };
        }),
    }),
    materials: cmd({
      doc: "Inspect one public event’s recordings, slides, original pictures and existing articles. Use the returned Archive link to prepare a private draft.",
      effect: "read",
      args: s.object({
        event: s.doc(s.text(600), "Exact event reference from events.list, Archive event ID, or Archive event slug"),
        limit: s.optional(s.doc(s.int(), "Maximum number of event materials to return")),
        cursor: s.optional(s.doc(s.string(256), "Continue from nextCursor for this event")),
      }),
      ret: s.object({
        event: s.string(),
        title: s.string(),
        href: s.string(),
        count: s.int(),
        nextCursor: s.optional(s.string()),
        items: s.array(
          s.object({
            kind: s.string(),
            title: s.string(),
            href: s.string(),
            ref: s.string(),
            updated: s.int(),
            recording: s.optional(s.string()),
            audio: s.optional(s.boolean()),
            transcript: s.optional(s.boolean()),
            breaks: s.optional(s.array(s.object({ startMs: s.int(), endMs: s.int() }))),
            hasArticle: s.boolean(),
            incomplete: s.boolean(),
          }),
        ),
      }),
      errs: { not_found: "Event not found." },
      run: (args) =>
        guard("Run archive.channels to find this event.", async () => {
          const snap = await ops.readArchive("index");
          const key = args.event.trim();
          const channel = resolveChannel(key, snap);
          if (
            !channel?.ev ||
            channel.kind !== "event" ||
            channel.ev.state === "cancelled" ||
            channel.ev.review !== "ok" ||
            (channel.ev.scope && channel.ev.scope !== "public") ||
            (channel.ref !== key && channel.id !== key && !eventMatsHref(snap, channel).endsWith(`/${key}`))
          )
            return notFound("event", "Use an exact public event reference or Archive slug.", "Event not found.");
          const blocks = eventBlocks(snap, channel).items.filter((b) => !b.archived && !b.private);
          const codes = blockCodeMap(snap);
          const page = paginateItems(blocks, args.limit, args.cursor, (b) => b.id);
          return {
            ok: true,
            data: {
              event: channel.ref,
              title: channel.title,
              href: eventMatsHref(snap, channel),
              count: blocks.length,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
              items: page.items.map((b) => {
                const tape = b.take ? snap.tapes.get(b.take) : undefined;
                const breaks = tape ? recordingBreaks(tape.parts) : [];
                return {
                  kind: materialKind(b),
                  title: b.title,
                  href: blockHrefOf(snap, b.id, undefined, undefined, codes),
                  ref: b.ref,
                  updated: b.at,
                  ...(b.take ? { recording: b.take } : {}),
                  hasArticle: hasArticle(b),
                  ...(tape ? { audio: !!tape.parts.length, transcript: !!(tape.text || tape.segs.length), breaks } : {}),
                  incomplete: b.incomplete === true || b.reel?.state === "recording" || breaks.length > 0,
                };
              }),
            },
          };
        }),
    }),
    recordings: cmd({
      doc: "List and search archive recordings by own name, linked event, date, or transcript text.",
      effect: "read",
      args: s.object({
        channel: s.optional(s.doc(s.string(256), "Optional event or topic channel ID, short code, or slug")),
        onlyChannel: s.optional(s.doc(s.boolean(), "Restrict results strictly to the specified channel")),
        day: s.optional(s.doc(s.string(16), "Optional YYYY-MM-DD wall-clock date filter")),
        query: s.optional(s.doc(s.string(256), "Search query matching recording name, event title, or transcript lines")),
        includeShort: s.optional(s.doc(s.boolean(), "Include short clips under 1 minute")),
        limit: s.optional(s.doc(s.int(), "Maximum number of recordings to return (default 50)")),
        cursor: s.optional(s.doc(s.string(128), "Pagination cursor from a previous recordings call")),
      }),
      ret: s.object({
        count: s.int(),
        shortHidden: s.int(),
        nextCursor: s.optional(s.string()),
        items: s.array(
          s.object({
            takeId: s.string(),
            blockId: s.string(),
            code: s.string(),
            href: s.string(),
            ownName: s.string(),
            eventId: s.string(),
            eventTitle: s.string(),
            dayKey: s.string(),
            startClock: s.string(),
            at: s.int(),
            dur: s.int(),
            short: s.boolean(),
            segments: s.int(),
            wordCount: s.int(),
            matchCount: s.int(),
            preview: s.optional(s.object({ t: s.int(), text: s.string(), matched: s.boolean() })),
          }),
        ),
      }),
      errs: {
        not_found: "Channel not found.",
      },
      run: (args) =>
        guard("Check local device storage and retry archive.recordings.", async () => {
          await ops.loadTapes().catch(() => undefined);
          const snap = await ops.readArchive();
          let channelId = "";
          if (args.channel !== undefined && args.channel.trim() !== "") {
            const chan = resolveChannel(args.channel, snap);
            if (!chan)
              return notFound("channel", "Run archive.channels to inspect valid channel IDs and short codes.", "Channel not found.");
            channelId = chan.id;
          }
          const res = queryRecordingOptions(snap, {
            ...(channelId ? { channel: channelId } : {}),
            ...(args.onlyChannel === true ? { onlyChannel: true } : {}),
            ...(args.day ? { day: args.day.trim() } : {}),
            ...(args.query ? { query: args.query } : {}),
            ...(args.includeShort === true ? { includeShort: true } : {}),
          });
          const codes = blockCodeMap(snap);
          const startIdx = args.cursor ? Math.max(0, res.items.findIndex((x) => x.takeId === args.cursor) + 1) : 0;
          const cap = args.limit !== undefined ? Math.max(1, Math.min(200, Math.trunc(args.limit))) : 50;
          const page = res.items.slice(startIdx, startIdx + cap);
          const next = startIdx + cap < res.items.length ? page.at(-1)?.takeId : undefined;
          return {
            ok: true,
            data: {
              count: page.length,
              shortHidden: res.shortHidden,
              ...(next !== undefined ? { nextCursor: next } : {}),
              items: page.map((item) => ({
                takeId: item.takeId,
                blockId: item.blockId,
                href: blockHrefOf(snap, item.blockId, undefined, undefined, codes),
                code: codes.get(item.blockId) ?? shortCodeOfId(item.blockId, codes),
                ownName: item.ownName,
                eventId: item.eventId,
                eventTitle: item.eventTitle,
                dayKey: item.dayKey,
                startClock: item.startClock,
                at: item.at,
                dur: item.dur,
                short: item.short,
                segments: item.segs.length,
                wordCount: item.wordCount,
                matchCount: item.matchCount,
                ...(item.preview ? { preview: item.preview } : {}),
              })),
            },
          };
        }),
    }),
    exportTranscript: cmd({
      doc: "Export a recording or deck transcript as plain text, SRT, or WebVTT.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(256), "Audio/deck block ID or short code, or recording take ID"),
        format: s.optional(s.doc(s.oneOf("txt", "srt", "vtt"), "Output format (default txt)")),
        lang: s.optional(s.doc(s.string(35), "Optional translated language code")),
      }),
      ret: s.object({
        takeId: s.string(),
        format: s.oneOf("txt", "srt", "vtt"),
        filename: s.string(),
        mime: s.string(),
        content: s.string(MAX_FILE_BYTES),
        segments: s.int(),
      }),
      errs: {
        not_found: "Recording or transcript not found.",
        forbidden: "You can’t read this item.",
        unavailable: "The selected language is missing or incomplete.",
      },
      run: ({ id, format, lang }) =>
        guard("Verify the recording ID and retry archive.exportTranscript.", async () => {
          const snap = await ops.readArchive("index");
          const block = resolveBlock(id, snap);
          const takeId = block?.take || id.trim();
          if (block?.may.see === false || restrictedRecordings(snap).has(takeId)) return cannotRead("id");
          const language = translationLang(lang?.trim() ?? "");
          const fresh = await ops.readArchive({
            take: takeId,
            lang: language,
            ...(block?.kind === "deck" ? { articleRef: (pairedArticleBlockOf(snap.blocks, block) ?? block).ref } : {}),
          });
          const current = block && fresh.blocks.get(block.id);
          const currentArt = current ? (pairedArticleBlockOf(fresh.blocks, current) ?? current) : undefined;
          if (
            fresh.me !== snap.me ||
            fresh.here?.id !== snap.here?.id ||
            restrictedRecordings(fresh).has(takeId) ||
            (block && (!current?.may.see || current.take !== block.take))
          )
            return cannotRead("id");
          const original = fresh.tapes.get(takeId);
          const tape = current ? readingTape(current, original, currentArt) : original;
          if (!tape) return notFound("id", "Run archive.list --kind audio to inspect recordings with transcripts.");
          const fmt = format ?? "txt";
          const exported = formatTranscriptExport(tape, current?.title || "transcript", fmt, language);
          if (!exported)
            return errOutcome(
              "unavailable",
              "The selected language is missing or incomplete.",
              "Complete this translation in Archive and try again.",
              "lang",
            );
          return {
            ok: true,
            data: {
              takeId,
              format: fmt,
              filename: exported.filename,
              mime: exported.mime,
              content: exported.content,
              segments: tape.segs.length,
            },
          };
        }),
    }),
    compareTranscript: cmd({
      doc: "Compare your current transcript with the previous version saved on this device, by recording time.",
      effect: "read",
      args: s.object({
        takeId: s.doc(s.text(256), "Recording take ID or audio/deck block ID"),
        limit: s.optional(s.doc(s.int(), "Maximum changes to return, up to 32")),
        cursor: s.optional(s.doc(s.string(40), "Next cursor from the previous page")),
      }),
      ret: s.object({
        previous: s.int(),
        current: s.int(),
        changed: s.int(),
        items: s.array(s.object({ t: s.int(), before: s.string(), after: s.string() }), 32),
        nextCursor: s.optional(s.string()),
      }),
      run: ({ takeId, limit, cursor }) =>
        guard("Choose your own recording with a previous transcript on this device.", async () => {
          const snap = await ops.readArchive("index");
          const block = resolveBlock(takeId, snap);
          const id = block?.take || takeId.trim();
          if (block?.may.see === false || restrictedRecordings(snap).has(id)) return cannotRead("takeId");
          const { previous, current } = await ops.transcriptVersions(id);
          const changes = transcriptChanges(previous, current);
          const page = paginateItems(changes, Math.min(32, Math.max(1, limit ?? 5)), cursor);
          return { ok: true, data: { previous: previous.segs.length, current: current.segs.length, changed: changes.length, ...page } };
        }),
    }),
    importTranscript: cmd({
      doc: "Import SRT or WebVTT timed captions into a recording take.",
      effect: "write",
      args: s.object({
        takeId: s.doc(s.text(256), "Recording take ID or audio/deck block ID"),
        captions: s.doc(s.text(500_000), "SRT or WebVTT caption text"),
      }),
      ret: s.object({
        takeId: s.string(),
        segments: s.int(),
      }),
      errs: {
        forbidden: "You don’t have permission.",
        not_found: "Item not found",
        invalid: "This file has no timed captions. Choose an SRT or WebVTT file.",
      },
      run: ({ takeId, captions }) =>
        guard("Pass valid SRT or WebVTT captions for your own recording take and retry archive.importTranscript.", async () => {
          const snap = await ops.readArchive();
          const resolvedTake = resolveBlock(takeId, snap)?.take || takeId.trim();
          const segments = await ops.importTranscript(resolvedTake, captions);
          return { ok: true, data: { takeId: resolvedTake, segments } };
        }),
    }),
    transcribe: cmd({
      doc: "Transcribe a recording you own. By default an existing transcript is left unchanged.",
      effect: "write",
      args: s.object({
        takeId: s.doc(s.text(256), "Recording take ID or audio/deck block ID"),
        mode: s.optional(
          s.doc(
            s.oneOf("fill", "retry", "replace", "restore"),
            "Fill gaps of at least one minute once per version, explicitly retry checked gaps, replace the whole transcript, or restore the previous transcript on this device.",
          ),
        ),
      }),
      ret: s.object({
        takeId: s.string(),
        done: s.boolean(),
      }),
      errs: {
        forbidden: "You don’t have permission.",
        not_found: "Item not found",
      },
      run: ({ takeId, mode }) =>
        guard("Check the recording, mode and transcription service before retrying archive.transcribe.", async () => {
          const snap = await ops.readArchive();
          const resolvedTake = resolveBlock(takeId, snap)?.take || takeId.trim();
          await ops.transcribeTake(resolvedTake, mode);
          return { ok: true, data: { takeId: resolvedTake, done: true } };
        }),
    }),
    translate: cmd({
      doc: "Generate a timed recording transcript or edited deck article in the requested language using the city AI service.",
      effect: "write",
      args: s.object({
        takeId: s.doc(s.text(256), "Recording take ID or audio/deck block ID"),
        lang: s.doc(s.text(35), "Target BCP-47 language code"),
        sourceLang: s.optional(s.doc(s.string(35), "Source article language code (empty string for the original edition)")),
        part: s.optional(
          s.doc(s.oneOf("transcript", "article"), "Translate the timed transcript by default, or the edited article for a deck block ID."),
        ),
      }),
      ret: s.object({
        takeId: s.string(),
        lang: s.string(),
        done: s.int(),
        total: s.int(),
      }),
      errs: {
        not_found: "Item not found",
        unavailable: "Sync this item before retrying.",
      },
      run: ({ takeId, lang, part, sourceLang }, env) =>
        guard("Check city AI service availability and retry archive.translate.", async () => {
          const snap = await ops.readArchive("index");
          const block = resolveBlock(takeId, snap);
          if (block && (!block.may.see || block.private || block.waiting || block.state !== "open")) return cannotRead("takeId");
          if (part === "article" && block?.kind !== "deck" && block?.kind !== "recap" && block?.kind !== "article")
            return invalid("takeId", "Select a recap, article, or deck.", "Run archive.list --kind recap.");
          if (sourceLang !== undefined && part !== "article")
            return invalid("sourceLang", "Only articles have source editions.", "Omit sourceLang for transcripts.");
          const target = translationLang(lang);
          let source = sourceLang === undefined ? undefined : translationLang(sourceLang);
          const artBlock = part === "article" && block ? pairedArticleBlockOf(snap.blocks, block) : undefined;
          if (part === "article" && block) {
            if (!artBlock) return notFound("takeId", "Save an article before translating it.");
            if (manuscriptStatus(artBlock, target, snap.here?.id) !== "published") {
              if (block.archived || artBlock.archived) return cannotRead("takeId");
              for (const code of manuscriptKeys(artBlock, snap.here?.id, source)) {
                const fresh = await ops.readArchive({ deck: artBlock.ref, lang: code });
                const live = fresh.blocks.get(block.id);
                const liveArt = live ? pairedArticleBlockOf(fresh.blocks, live) : undefined;
                if (
                  fresh.me !== snap.me ||
                  fresh.here?.id !== snap.here?.id ||
                  !live?.may.see ||
                  live.private ||
                  live.waiting ||
                  live.state !== "open" ||
                  !liveArt?.may.see ||
                  liveArt.private ||
                  liveArt.waiting ||
                  liveArt.state !== "open"
                )
                  return cannotRead("takeId");
                if (live.revision !== block.revision || liveArt.revision !== artBlock.revision)
                  return errOutcome("conflict", "The item changed.", "Reopen the deck and try again.");
                const article = liveArt.articles?.get(code);
                if (manuscriptStatus(liveArt, target, fresh.here?.id) === "pending")
                  return errOutcome("unavailable", "The selected text is unavailable.", "Sync this item before retrying.", "lang");
                if (source !== undefined) {
                  if (!article || !isManuscript(article) || (code !== source && manuscriptLang(liveArt, code, fresh.here?.id) !== source))
                    return errOutcome("unavailable", "The selected text is unavailable.", "Sync this item before retrying.", "sourceLang");
                  source = code;
                  break;
                }
                if (article && isManuscript(article) && manuscriptLang(liveArt, code, fresh.here?.id)) break;
              }
            }
          }
          const resolvedTake = part === "article" && block ? block.id : block?.take || takeId.trim();
          const res = await ops.translateTake(resolvedTake, lang, env?.signal, part, source);
          return {
            ok: true,
            data: {
              takeId: resolvedTake,
              lang,
              done: res.done,
              total: res.total,
            },
          };
        }),
    }),
    card: cmd({
      doc: "Fetch link metadata card (title, description, site) via the city link service.",
      effect: "read",
      args: s.object({
        url: s.doc(s.text(2000), "HTTP(S) URL to inspect"),
      }),
      ret: s.object({
        found: s.boolean(),
        title: s.optional(s.string()),
        desc: s.optional(s.string()),
        site: s.optional(s.string()),
        image: s.optional(s.string()),
      }),
      run: ({ url }) =>
        guard("Check link service connectivity and retry archive.card.", async () => {
          await ops.readArchive();
          const got = await ops.card(url);
          const data: {
            readonly found: boolean;
            readonly title?: string;
            readonly desc?: string;
            readonly site?: string;
            readonly image?: string;
          } = got
            ? {
                found: true,
                ...(got.title !== undefined ? { title: got.title } : {}),
                ...(got.desc !== undefined ? { desc: got.desc } : {}),
                ...(got.site !== undefined ? { site: got.site } : {}),
                ...(got.image !== undefined ? { image: got.image } : {}),
              }
            : { found: false };
          return { ok: true, data };
        }),
    }),
    fillCard: cmd({
      doc: "Enrich an existing link block with metadata from the city link service.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Link block ID or short code"),
      }),
      ret: s.object({
        id: s.string(),
        filled: s.boolean(),
      }),
      errs: {
        forbidden: "Sign in first.",
        not_found: "Item not found",
      },
      run: ({ id }) =>
        guard("Check link service availability and retry archive.fillCard.", async () => {
          const snap = await ops.readArchive();
          if (snap.me === "") return errOutcome("forbidden", "Sign in first.", "Unlock an identity and retry archive.fillCard.");
          const b = resolveBlock(id, snap);
          if (!b) return notFound("id", "Run archive.list --kind link to inspect link block IDs.");
          await ops.fillCard(b.id);
          return { ok: true, data: { id: b.id, filled: true } };
        }),
    }),
    readFile: cmd({
      doc: "Read raw file bytes stored in the archive by CID.",
      effect: "read",
      args: s.object({
        cid: s.doc(s.text(200), "Content identifier (CID)"),
      }),
      ret: s.object({
        cid: s.string(),
        bytes: s.bytes(MAX_FILE_BYTES),
        byteLength: s.int(),
      }),
      errs: {
        not_found: "File not found in local or host storage.",
      },
      run: ({ cid }) =>
        guard("Verify the file CID and retry archive.readFile.", async () => {
          const bytes = await ops.readFile(cid);
          if (!bytes) return notFound("cid", "Verify the CID is cached locally or reachable on the city host.", "File not found.");
          return {
            ok: true,
            data: { cid, bytes, byteLength: bytes.byteLength },
          };
        }),
    }),
    setPref: cmd({
      doc: "Update local archive preferences (space view, AI tidy flag, or translation language).",
      effect: "write",
      args: s.object({
        space: s.optional(s.doc(s.oneOf("me", "city"), "Default space filter")),
        tidy: s.optional(s.doc(s.boolean(), "Enable AI intake tidying")),
        tr: s.optional(s.doc(s.string(35), "Preferred translation language")),
      }),
      ret: s.object({
        updated: s.boolean(),
      }),
      run: ({ space, tidy, tr }) =>
        guard("Check local device storage and retry archive.setPref.", async () => {
          await ops.readArchive();
          if (space !== undefined) await ops.setPref("space", space);
          if (tidy !== undefined) await ops.setPref("tidy", tidy);
          if (tr !== undefined) await ops.setPref("tr", tr);
          return { ok: true, data: { updated: true } };
        }),
    }),
    design: cmd({
      doc: "Invoke the archive AI design helper (tidy, align, or summary payload).",
      effect: "write",
      args: s.object({
        payload: s.doc(s.object({}), "Structured design assistant request payload"),
      }),
      ret: s.object({
        result: s.optional(s.doc(anyDefinedSchema, "Structured or text AI design output")),
      }),
      run: ({ payload }) =>
        guard("Check city AI service availability and retry archive.design.", async () => {
          await ops.readArchive();
          const result = await ops.design(payload);
          return { ok: true, data: { result } };
        }),
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type ArchiveCommands = ReturnType<typeof archiveCommands>;
