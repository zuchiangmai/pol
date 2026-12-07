import {
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  defineCommands,
  recordCodeMap,
  resolveRecordSlug,
  s,
  shortCodeOfId,
} from "@pol/app-kit";
import type { ArcArticle, ArcCard, ArcFlip, Archive, ArcKind, ArcMarkTo, ArcNewItem, ArcSharer, Block, Chan } from "./model.ts";
import { formatTranscriptExport, orderedChannelBlocks, type ParsedIntakeEntry, parseIntakeText, wallKindOf } from "./query.ts";

interface ChannelSummary {
  readonly id: string;
  readonly code: string;
  readonly ref: string;
  readonly kind: Chan["kind"];
  readonly title: string;
  readonly about: string;
  readonly status: Chan["status"];
  readonly by: string;
  readonly updated: number;
  readonly itemCount: number;
  readonly ordered: boolean;
  readonly pending: boolean;
}

interface BlockSummary {
  readonly id: string;
  readonly code: string;
  readonly ref: string;
  readonly kind: ArcKind;
  readonly wallKind: string;
  readonly title: string;
  readonly body: string;
  readonly url: string;
  readonly pic?: string;
  readonly desc: string;
  readonly site: string;
  readonly by: string;
  readonly at: number;
  readonly state: Block["state"];
  readonly private: boolean;
  readonly pending: boolean;
  readonly take?: string;
  readonly dur: number;
  readonly pages?: number;
  readonly channels: readonly string[];
}

interface ArchiveChannelsOutput {
  readonly count: number;
  readonly channels: readonly ChannelSummary[];
}

interface ArchiveListOutput {
  readonly count: number;
  readonly channelId?: string;
  readonly blocks: readonly BlockSummary[];
}

interface ArchiveSearchHit {
  readonly id: string;
  readonly code: string;
  readonly kind: ArcKind;
  readonly title: string;
  readonly channelId?: string;
  readonly channelTitle?: string;
  readonly snippet?: string;
}

interface ArchiveLineHit {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly t: number;
  readonly text: string;
}

interface ArchiveSearchOutput {
  readonly query: string;
  readonly items: readonly ArchiveSearchHit[];
  readonly lines: readonly ArchiveLineHit[];
}

interface ArchiveShowOutput {
  readonly entity: "block" | "channel";
  readonly block?: BlockSummary;
  readonly channel?: ChannelSummary;
  readonly comments?: readonly { readonly id: string; readonly by: string; readonly at: number; readonly text: string }[];
  readonly files?: readonly { readonly file: string; readonly size: number; readonly type: string; readonly name: string }[];
  readonly items?: readonly BlockSummary[];
  readonly tapeSegments?: number;
}

interface ArchiveConnectManyOutput {
  readonly applied: number;
  readonly skipped: number;
  readonly pairs: readonly { readonly channelId: string; readonly targetId: string }[];
}

interface ArchiveExportTranscriptOutput {
  readonly takeId: string;
  readonly format: "txt" | "srt" | "vtt";
  readonly filename: string;
  readonly mime: string;
  readonly content: string;
  readonly segments: number;
}

interface ArchiveDeckInput {
  readonly title: string;
  readonly bytes: Uint8Array;
  readonly type: string;
  readonly name: string;
  readonly pages: number;
  readonly picture?: { readonly bytes: Uint8Array; readonly type: string; readonly w: number; readonly h: number };
  readonly take?: string;
  readonly audio?: { readonly bytes: Uint8Array; readonly mime: string; readonly dur: number; readonly name?: string };
  readonly flips?: readonly ArcFlip[];
  readonly end?: number;
}

interface ArchiveCommandOps {
  readArchive(): Promise<Archive>;
  setPref(key: "space" | "tidy" | "tr", value: string | boolean): Promise<void>;
  newChannel(title: string, set?: boolean): Promise<string>;
  addItem(chanId: string, item: ArcNewItem, priv?: boolean, sharer?: ArcSharer | null): Promise<string>;
  addDeck(chanId: string, deck: ArchiveDeckInput, priv?: boolean, sharer?: ArcSharer | null): Promise<string>;
  connect(chanId: string, targetId: string, on: boolean): Promise<void>;
  autoCollect(chanId: string, events: readonly string[], tags: readonly string[]): Promise<void>;
  reorder(chanId: string, id: string, before: string | null): Promise<void>;
  edit(kind: "b" | "c", id: string, key: string, value: unknown): Promise<void>;
  dropChannel(id: string): Promise<void>;
  comment(id: string, text: string): Promise<void>;
  mark(id: string, to: ArcMarkTo): Promise<void>;
  saveFlips(blockId: string, flips: readonly ArcFlip[], end: number): Promise<void>;
  saveArticle(blockId: string, lang: string, article: ArcArticle): Promise<void>;
  translateTake(
    takeId: string,
    lang: string,
    onProgress?: (done: number, total: number) => void,
    stop?: AbortSignal,
  ): Promise<{ readonly done: number; readonly total: number }>;
  transcribeTake(takeId: string): Promise<void>;
  importTranscript(takeId: string, captions: string): Promise<number>;
  fillCard(id: string): Promise<void>;
  card(url: string): Promise<ArcCard | null>;
  readFile(cid: string): Promise<Uint8Array | undefined>;
  loadTapes(takeIds?: readonly string[]): Promise<void>;
  loadReports(reportIds?: readonly string[]): Promise<void>;
  design(payload: unknown): Promise<unknown>;
}

const MAX_FILE_BYTES = 50 * 1024 * 1024;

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
  id: s.string(),
  code: s.string(),
  ref: s.string(),
  kind: s.oneOf("channel", "set", "event"),
  title: s.string(),
  about: s.string(),
  status: s.oneOf("open", "closed", "event"),
  by: s.string(),
  updated: s.int(),
  itemCount: s.int(),
  ordered: s.boolean(),
  pending: s.boolean(),
});

const blockSummarySchema = s.object({
  id: s.string(),
  code: s.string(),
  ref: s.string(),
  kind: s.oneOf("text", "link", "image", "video", "file", "audio", "deck", "report"),
  wallKind: s.string(),
  title: s.string(),
  body: s.string(),
  url: s.string(),
  pic: s.optional(s.string()),
  desc: s.string(),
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

interface ArchiveCommandArgs {
  readonly channels: {
    readonly kind?: "channel" | "set" | "event";
    readonly query?: string;
    readonly by?: string;
    readonly limit?: number;
  };
  readonly list: {
    readonly channel?: string;
    readonly kind?: ArcKind | "minutes";
    readonly by?: string;
    readonly query?: string;
    readonly includeHidden?: boolean;
    readonly limit?: number;
  };
  readonly search: {
    readonly query?: string;
    readonly channel?: string;
    readonly limit?: number;
  };
  readonly show: {
    readonly id: string;
  };
  readonly parseIntake: {
    readonly text: string;
    readonly channel?: string;
  };
  readonly newChannel: {
    readonly title: string;
    readonly set?: boolean;
  };
  readonly addItem: {
    readonly channel: string;
    readonly kind: "text" | "link" | "image" | "video" | "file";
    readonly title?: string;
    readonly body?: string;
    readonly url?: string;
    readonly desc?: string;
    readonly site?: string;
    readonly tr?: string;
    readonly bytes?: Uint8Array;
    readonly type?: string;
    readonly name?: string;
    readonly w?: number;
    readonly h?: number;
    readonly dur?: number;
    readonly pages?: number;
    readonly picture?: { readonly bytes: Uint8Array; readonly type: string; readonly w: number; readonly h: number };
    readonly from?: readonly string[];
    readonly private?: boolean;
    readonly sharer?: { readonly by?: string; readonly who?: string; readonly url?: string };
  };
  readonly addDeck: {
    readonly channel: string;
    readonly title: string;
    readonly bytes: Uint8Array;
    readonly type: string;
    readonly name: string;
    readonly pages: number;
    readonly picture?: { readonly bytes: Uint8Array; readonly type: string; readonly w: number; readonly h: number };
    readonly take?: string;
    readonly audio?: { readonly bytes: Uint8Array; readonly mime: string; readonly dur: number; readonly name?: string };
    readonly flips?: readonly ArcFlip[];
    readonly end?: number;
    readonly private?: boolean;
    readonly sharer?: { readonly by?: string; readonly who?: string; readonly url?: string };
  };
  readonly connect: {
    readonly channel: string;
    readonly target: string;
    readonly on?: boolean;
  };
  readonly connectMany: {
    readonly channels: readonly string[];
    readonly targets: readonly string[];
    readonly on?: boolean;
  };
  readonly remove: {
    readonly id: string;
    readonly mode?: ArcMarkTo;
  };
  readonly edit: {
    readonly kind: "b" | "c";
    readonly id: string;
    readonly key: "title" | "body" | "about" | "status" | "sharer";
    readonly value?: string;
    readonly sharerBy?: string;
    readonly sharerWho?: string;
    readonly sharerUrl?: string;
    readonly clearSharer?: boolean;
  };
  readonly comment: {
    readonly id: string;
    readonly text: string;
  };
  readonly autoCollect: {
    readonly channel: string;
    readonly events: readonly string[];
    readonly tags: readonly string[];
  };
  readonly reorder: {
    readonly channel: string;
    readonly id: string;
    readonly before?: string;
  };
  readonly saveFlips: {
    readonly id: string;
    readonly flips: readonly ArcFlip[];
    readonly end: number;
  };
  readonly saveArticle: {
    readonly id: string;
    readonly lang: string;
    readonly sections: ArcArticle["sections"];
  };
  readonly exportTranscript: {
    readonly id: string;
    readonly format?: "txt" | "srt" | "vtt";
    readonly lang?: string;
  };
  readonly importTranscript: {
    readonly takeId: string;
    readonly captions: string;
  };
  readonly transcribe: {
    readonly takeId: string;
  };
  readonly translate: {
    readonly takeId: string;
    readonly lang: string;
  };
  readonly card: {
    readonly url: string;
  };
  readonly fillCard: {
    readonly id: string;
  };
  readonly readFile: {
    readonly cid: string;
  };
  readonly setPref: {
    readonly space?: "me" | "city";
    readonly tidy?: boolean;
    readonly tr?: string;
  };
  readonly design: {
    readonly payload: Readonly<Record<string, unknown>>;
  };
}

interface ArchiveCommandRet {
  readonly channels: ArchiveChannelsOutput;
  readonly list: ArchiveListOutput;
  readonly search: ArchiveSearchOutput;
  readonly show: ArchiveShowOutput;
  readonly parseIntake: { readonly items: readonly ParsedIntakeEntry[] };
  readonly newChannel: { readonly id: string; readonly code: string; readonly title: string; readonly kind: "channel" | "set" };
  readonly addItem: { readonly id: string; readonly code: string; readonly channelId: string; readonly kind: string };
  readonly addDeck: { readonly id: string; readonly code: string; readonly channelId: string };
  readonly connect: { readonly channelId: string; readonly targetId: string; readonly connected: boolean };
  readonly connectMany: ArchiveConnectManyOutput;
  readonly remove: { readonly entity: "block" | "channel"; readonly id: string; readonly mode: string };
  readonly edit: { readonly kind: "b" | "c"; readonly id: string; readonly key: string };
  readonly comment: { readonly id: string; readonly commented: boolean };
  readonly autoCollect: { readonly channelId: string; readonly events: number; readonly tags: number };
  readonly reorder: { readonly channelId: string; readonly id: string };
  readonly saveFlips: { readonly id: string; readonly count: number };
  readonly saveArticle: { readonly id: string; readonly lang: string; readonly sections: number };
  readonly exportTranscript: ArchiveExportTranscriptOutput;
  readonly importTranscript: { readonly takeId: string; readonly segments: number };
  readonly transcribe: { readonly takeId: string; readonly done: boolean };
  readonly translate: { readonly takeId: string; readonly lang: string; readonly done: number; readonly total: number };
  readonly card: { readonly found: boolean; readonly title?: string; readonly desc?: string; readonly site?: string };
  readonly fillCard: { readonly id: string; readonly filled: boolean };
  readonly readFile: { readonly cid: string; readonly bytes: Uint8Array; readonly byteLength: number };
  readonly setPref: { readonly updated: boolean };
  readonly design: { readonly result: unknown };
}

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
  "Write something first.",
  "Enter a name.",
  "Enter a valid link, like https://example.com.",
  "Can’t read this file.",
  "This file is over the 50 MB limit.",
  "Only images, videos, PDF and PPTX are supported.",
  "Audio file is invalid or exceeds the 50 MB limit.",
  "Invalid page turns.",
  "This file has no timed captions. Choose an SRT or WebVTT file.",
  "This recording has no audio to transcribe.",
  "No speech was heard in this recording.",
  "The content isn’t in the right format.",
]);

const CONFLICT_MESSAGES = new Set<string>(["This recording already has a transcript."]);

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
  overrides?: { readonly code?: ActionErrorCode; readonly retryable?: boolean; readonly field?: string },
): ActionOutcome<never> {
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

function channelCodeMap(snap: Archive): ReadonlyMap<string, string> {
  return recordCodeMap([...snap.chans.keys()]);
}

function blockCodeMap(snap: Archive): ReadonlyMap<string, string> {
  return recordCodeMap([...snap.blocks.keys()]);
}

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

function serializeChannel(c: Chan, snap: Archive, codes: ReadonlyMap<string, string>): ChannelSummary {
  const code = codes.get(c.id) ?? shortCodeOfId(c.id, codes);
  const itemCount = orderedChannelBlocks(snap, c).length;
  return {
    id: c.id,
    code,
    ref: c.ref,
    kind: c.kind,
    title: c.title,
    about: c.about,
    status: c.status,
    by: c.by,
    updated: c.updated,
    itemCount,
    ordered: c.ordered === true,
    pending: c.pending,
  };
}

function serializeBlock(b: Block, codes: ReadonlyMap<string, string>): BlockSummary {
  const code = codes.get(b.id) ?? shortCodeOfId(b.id, codes);
  return {
    id: b.id,
    code,
    ref: b.ref,
    kind: b.kind,
    wallKind: wallKindOf(b),
    title: b.title,
    body: b.body,
    url: b.url,
    ...(b.pic !== "" ? { pic: b.pic } : {}),
    desc: b.desc,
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

function normalizeSharer(raw: { readonly by?: string; readonly who?: string; readonly url?: string } | undefined): ArcSharer | null {
  if (!raw) return null;
  if (raw.by !== undefined && raw.by.trim() !== "") return { by: raw.by.trim() };
  if (raw.who !== undefined && raw.who.trim() !== "") {
    return { who: raw.who.trim(), ...(raw.url !== undefined && raw.url.trim() !== "" ? { url: raw.url.trim() } : {}) };
  }
  return null;
}

export function archiveCommands(ops: ArchiveCommandOps) {
  return defineCommands<ArchiveCommandArgs, ArchiveCommandRet>({
    channels: {
      doc: "List archive channels, collections, and event shelves from local state.",
      effect: "read",
      args: s.object({
        kind: s.optional(s.doc(s.oneOf("channel", "set", "event"), "Filter by channel kind")),
        query: s.optional(s.doc(s.string(256), "Filter channels by title or description")),
        by: s.optional(s.doc(s.string(128), "Filter channels by creator DID")),
        limit: s.optional(s.doc(s.int(), "Maximum number of channels to return")),
      }),
      ret: s.object({
        count: s.int(),
        channels: s.array(channelSummarySchema),
      }),
      async run(args): Promise<ActionOutcome<ArchiveChannelsOutput>> {
        try {
          const snap = await ops.readArchive();
          const codes = channelCodeMap(snap);
          let list = [...snap.chans.values()];
          if (args.kind !== undefined) list = list.filter((c) => c.kind === args.kind);
          if (args.by !== undefined && args.by.trim() !== "") {
            const author = args.by.trim();
            list = list.filter((c) => c.by === author);
          }
          if (args.query !== undefined && args.query.trim() !== "") {
            const needle = args.query.trim().toLowerCase();
            list = list.filter((c) => c.title.toLowerCase().includes(needle) || c.about.toLowerCase().includes(needle));
          }
          list.sort((a, b) => b.updated - a.updated || (a.id < b.id ? -1 : 1));
          if (args.limit !== undefined) list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          return {
            ok: true,
            data: {
              count: list.length,
              channels: list.map((c) => serializeChannel(c, snap, codes)),
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry archive.channels.");
        }
      },
    },
    list: {
      doc: "List visible archive materials, optionally scoped to a channel and ranked by wall priority.",
      effect: "read",
      args: s.object({
        channel: s.optional(s.doc(s.string(256), "Channel ID, short code, slug, or title")),
        kind: s.optional(
          s.doc(s.oneOf("text", "link", "image", "video", "file", "audio", "deck", "report", "minutes"), "Filter by material kind"),
        ),
        by: s.optional(s.doc(s.string(128), "Filter by author or sharer DID")),
        query: s.optional(s.doc(s.string(256), "Filter by title, body, URL, or site")),
        includeHidden: s.optional(s.doc(s.boolean(), "Include hidden blocks visible to you")),
        limit: s.optional(s.doc(s.int(), "Maximum number of blocks to return")),
      }),
      ret: s.object({
        count: s.int(),
        channelId: s.optional(s.string()),
        blocks: s.array(blockSummarySchema),
      }),
      errs: {
        not_found: "Channel not found.",
      },
      async run(args): Promise<ActionOutcome<ArchiveListOutput>> {
        try {
          const snap = await ops.readArchive();
          const codes = blockCodeMap(snap);
          let blocks: Block[];
          let channelId: string | undefined;
          if (args.channel !== undefined && args.channel.trim() !== "") {
            const chan = resolveChannel(args.channel, snap);
            if (!chan) {
              return {
                ok: false,
                error: {
                  code: "not_found",
                  field: "channel",
                  retryable: false,
                  messageKey: "Channel not found.",
                  nextStep: "Run archive.channels to inspect channel IDs and short codes.",
                },
              };
            }
            channelId = chan.id;
            blocks = orderedChannelBlocks(snap, chan, args.includeHidden === true);
          } else {
            blocks = [...snap.blocks.values()]
              .filter((b) => args.includeHidden === true || b.may.see)
              .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
          }
          if (args.kind !== undefined) {
            blocks = blocks.filter((b) => (args.kind === "minutes" ? wallKindOf(b) === "minutes" : b.kind === args.kind));
          }
          if (args.by !== undefined && args.by.trim() !== "") {
            const who = args.by.trim();
            blocks = blocks.filter((b) => (b.sharer && "by" in b.sharer ? b.sharer.by === who : b.by === who));
          }
          if (args.query !== undefined && args.query.trim() !== "") {
            const needle = args.query.trim().toLowerCase();
            blocks = blocks.filter((b) => [b.title, b.body, b.url, b.desc, b.site].some((text) => text.toLowerCase().includes(needle)));
          }
          if (args.limit !== undefined) blocks = blocks.slice(0, Math.max(0, Math.trunc(args.limit)));
          return {
            ok: true,
            data: {
              count: blocks.length,
              ...(channelId !== undefined ? { channelId } : {}),
              blocks: blocks.map((b) => serializeBlock(b, codes)),
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry archive.list.");
        }
      },
    },
    search: {
      doc: "Search archive materials and recording transcripts locally.",
      effect: "read",
      args: s.object({
        query: s.optional(s.doc(s.string(256), "Search query string")),
        channel: s.optional(s.doc(s.string(256), "Optional channel ID, short code, or slug to narrow search")),
        limit: s.optional(s.doc(s.int(), "Maximum hits per section")),
      }),
      ret: s.object({
        query: s.string(),
        items: s.array(
          s.object({
            id: s.string(),
            code: s.string(),
            kind: s.oneOf("text", "link", "image", "video", "file", "audio", "deck", "report"),
            title: s.string(),
            channelId: s.optional(s.string()),
            channelTitle: s.optional(s.string()),
            snippet: s.optional(s.string()),
          }),
        ),
        lines: s.array(
          s.object({
            id: s.string(),
            code: s.string(),
            title: s.string(),
            t: s.int(),
            text: s.string(),
          }),
        ),
      }),
      async run(args): Promise<ActionOutcome<ArchiveSearchOutput>> {
        try {
          const snap = await ops.readArchive();
          const q = (args.query ?? "").trim();
          if (q === "") return { ok: true, data: { query: "", items: [], lines: [] } };
          const needle = q.toLowerCase();
          const codes = blockCodeMap(snap);
          let pool: Block[];
          if (args.channel !== undefined && args.channel.trim() !== "") {
            const chan = resolveChannel(args.channel, snap);
            if (!chan) {
              return {
                ok: false,
                error: {
                  code: "not_found",
                  field: "channel",
                  retryable: false,
                  messageKey: "Channel not found.",
                  nextStep: "Run archive.channels to list available channels.",
                },
              };
            }
            pool = orderedChannelBlocks(snap, chan);
          } else {
            pool = [...snap.blocks.values()].filter((b) => b.may.see).sort((a, b) => b.at - a.at);
          }
          const items: ArchiveSearchHit[] = [];
          const lines: ArchiveLineHit[] = [];
          const cap = args.limit !== undefined ? Math.max(0, Math.trunc(args.limit)) : 100;
          for (const b of pool) {
            const code = codes.get(b.id) ?? shortCodeOfId(b.id, codes);
            const firstChanId = b.in[0]?.chan;
            const firstChan = firstChanId ? snap.chans.get(firstChanId) : undefined;
            const fields = [b.title, b.body, b.desc, b.site, firstChan?.title ?? ""];
            if (items.length < cap && fields.some((f) => f.toLowerCase().includes(needle))) {
              const snippetSrc = b.body.toLowerCase().includes(needle) ? b.body : b.desc.toLowerCase().includes(needle) ? b.desc : "";
              items.push({
                id: b.id,
                code,
                kind: b.kind,
                title: b.title,
                ...(firstChan ? { channelId: firstChan.id, channelTitle: firstChan.title } : {}),
                ...(snippetSrc ? { snippet: snippetSrc.slice(0, 160) } : {}),
              });
            }
            if ((b.kind === "audio" || b.kind === "deck") && b.take && lines.length < cap) {
              const tape = snap.tapes.get(b.take);
              if (tape) {
                for (const seg of tape.segs) {
                  if (lines.length >= cap) break;
                  if (seg.text.toLowerCase().includes(needle)) {
                    lines.push({ id: b.id, code, title: b.title, t: seg.t, text: seg.text });
                  }
                }
              }
            }
          }
          return { ok: true, data: { query: q, items, lines } };
        } catch (err) {
          return fail(err, "Check local storage and retry archive.search.");
        }
      },
    },
    show: {
      doc: "Inspect a block or channel by full ID, ref, short code, or title slug.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(256), "Block or channel ID, ref, short code, or slug"),
      }),
      errs: {
        not_found: "Item not found",
      },
      async run({ id }): Promise<ActionOutcome<ArchiveShowOutput>> {
        try {
          const snap = await ops.readArchive();
          const b = resolveBlock(id, snap);
          if (b) {
            const codes = blockCodeMap(snap);
            const comments = (snap.comments.get(b.id) ?? []).map((c) => ({
              id: c.id,
              by: c.by,
              at: c.at,
              text: c.body.text,
            }));
            const tape = b.take ? snap.tapes.get(b.take) : undefined;
            return {
              ok: true,
              data: {
                entity: "block",
                block: serializeBlock(b, codes),
                comments,
                ...(b.files ? { files: b.files } : {}),
                ...(tape ? { tapeSegments: tape.segs.length } : {}),
              },
            };
          }
          const c = resolveChannel(id, snap);
          if (c) {
            const cCodes = channelCodeMap(snap);
            const bCodes = blockCodeMap(snap);
            return {
              ok: true,
              data: {
                entity: "channel",
                channel: serializeChannel(c, snap, cCodes),
                items: orderedChannelBlocks(snap, c).map((item) => serializeBlock(item, bCodes)),
              },
            };
          }
          return {
            ok: false,
            error: {
              code: "not_found",
              field: "id",
              retryable: false,
              messageKey: "Item not found",
              nextStep: "Run archive.channels or archive.list to inspect valid IDs and short codes.",
            },
          };
        } catch (err) {
          return fail(err, "Run archive.list to verify IDs and retry archive.show.");
        }
      },
    },
    parseIntake: {
      doc: "Parse pasted text into deduplicated links and notes, checking duplicates against a channel.",
      effect: "read",
      args: s.object({
        text: s.doc(s.string(100_000), "Raw pasted text containing URLs and/or notes"),
        channel: s.optional(s.doc(s.string(256), "Optional channel ID or short code to check existing URLs against")),
      }),
      ret: s.object({
        items: s.array(
          s.object({
            kind: s.oneOf("link", "text"),
            title: s.string(),
            url: s.optional(s.string()),
            body: s.optional(s.string()),
            duplicate: s.boolean(),
          }),
        ),
      }),
      errs: {
        not_found: "Channel not found.",
      },
      async run({ text, channel }): Promise<ActionOutcome<{ readonly items: readonly ParsedIntakeEntry[] }>> {
        try {
          const snap = await ops.readArchive();
          const existingUrls: string[] = [];
          if (channel !== undefined && channel.trim() !== "") {
            const c = resolveChannel(channel, snap);
            if (!c) {
              return {
                ok: false,
                error: {
                  code: "not_found",
                  field: "channel",
                  retryable: false,
                  messageKey: "Channel not found.",
                  nextStep: "Run archive.channels to inspect valid channel IDs and short codes.",
                },
              };
            }
            for (const b of orderedChannelBlocks(snap, c)) if (b.url) existingUrls.push(b.url);
          } else {
            for (const b of snap.blocks.values()) if (b.may.see && b.url) existingUrls.push(b.url);
          }
          return { ok: true, data: { items: parseIntakeText(text, existingUrls) } };
        } catch (err) {
          return fail(err, "Pass text to parse and retry archive.parseIntake.");
        }
      },
    },
    newChannel: {
      doc: "Create a new topic channel or coordinator collection set in the city archive.",
      effect: "write",
      args: s.object({
        title: s.doc(s.text(80), "Channel title"),
        set: s.optional(s.doc(s.boolean(), "Create a coordinator collection set instead of an open topic")),
      }),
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
      async run({ title, set }): Promise<ActionOutcome<ArchiveCommandRet["newChannel"]>> {
        try {
          await ops.readArchive();
          const id = await ops.newChannel(title, set === true);
          const snap = await ops.readArchive();
          const codes = channelCodeMap(snap);
          return {
            ok: true,
            data: {
              id,
              code: codes.get(id) ?? shortCodeOfId(id, codes),
              title: title.trim().slice(0, 80),
              kind: set === true ? "set" : "channel",
            },
          };
        } catch (err) {
          return fail(err, "Provide a non-empty channel title and check permissions, then retry archive.newChannel.");
        }
      },
    },
    addItem: {
      doc: "Add a text note, link, image, video, or PDF/PPTX file to an archive channel.",
      effect: "write",
      args: s.object({
        channel: s.doc(s.text(256), "Destination channel ID, short code, slug, or title"),
        kind: s.doc(s.oneOf("text", "link", "image", "video", "file"), "Material kind"),
        title: s.optional(s.doc(s.string(120), "Optional title")),
        body: s.optional(s.doc(s.string(20_000), "Body text for note items")),
        url: s.optional(s.doc(s.string(2000), "HTTP(S) URL for link items")),
        desc: s.optional(s.doc(s.string(400), "Optional link description")),
        site: s.optional(s.doc(s.string(80), "Optional link site name")),
        tr: s.optional(s.doc(s.string(1000), "Optional translated summary")),
        bytes: s.optional(s.doc(s.bytes(MAX_FILE_BYTES), "Raw bytes for video or document file")),
        type: s.optional(s.doc(s.string(120), "MIME type for bytes payload")),
        name: s.optional(s.doc(s.string(120), "Original filename")),
        w: s.optional(s.doc(s.int(), "Width in pixels")),
        h: s.optional(s.doc(s.int(), "Height in pixels")),
        dur: s.optional(s.doc(s.int(), "Duration in milliseconds")),
        pages: s.optional(s.doc(s.int(), "Page count for PDF/PPTX files")),
        picture: s.optional(pictureSchema),
        from: s.optional(s.doc(s.array(s.string(256), 60), "Source block IDs or short codes")),
        private: s.optional(s.doc(s.boolean(), "Mark item private to its author")),
        sharer: s.optional(sharerSchema),
      }),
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
      async run(args): Promise<ActionOutcome<ArchiveCommandRet["addItem"]>> {
        try {
          const snap = await ops.readArchive();
          const chan = resolveChannel(args.channel, snap);
          if (!chan) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "channel",
                retryable: false,
                messageKey: "Item not found",
                nextStep: "Run archive.channels to inspect valid channel IDs or short codes.",
              },
            };
          }
          const resolvedFrom = args.from?.map((raw) => resolveBlock(raw, snap)?.id ?? raw);
          const item: ArcNewItem = {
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
            ...(resolvedFrom !== undefined ? { from: resolvedFrom } : {}),
          };
          const id = await ops.addItem(chan.id, item, args.private === true, normalizeSharer(args.sharer));
          const after = await ops.readArchive();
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
        } catch (err) {
          return fail(err, "Verify channel permissions and item fields, then retry archive.addItem.");
        }
      },
    },
    addDeck: {
      doc: "Create a slide deck block (PDF/PPTX bytes, optional audio bytes, and optional page turns).",
      effect: "write",
      args: s.object({
        channel: s.doc(s.text(256), "Destination channel ID, short code, or slug"),
        title: s.doc(s.string(120), "Deck title"),
        bytes: s.doc(s.bytes(MAX_FILE_BYTES), "PDF or PPTX raw bytes"),
        type: s.doc(s.text(120), "MIME type (application/pdf or PPTX)"),
        name: s.doc(s.text(120), "Original filename"),
        pages: s.doc(s.int(), "Slide page count"),
        picture: s.optional(pictureSchema),
        take: s.optional(s.doc(s.string(256), "Existing recording take ID")),
        audio: s.optional(
          s.object({
            bytes: s.bytes(MAX_FILE_BYTES),
            mime: s.text(120),
            dur: s.int(),
            name: s.optional(s.string(120)),
          }),
        ),
        flips: s.optional(s.array(flipSchema, 2000)),
        end: s.optional(s.int()),
        private: s.optional(s.boolean()),
        sharer: s.optional(sharerSchema),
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
      async run(args): Promise<ActionOutcome<ArchiveCommandRet["addDeck"]>> {
        try {
          const snap = await ops.readArchive();
          const chan = resolveChannel(args.channel, snap);
          if (!chan) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "channel",
                retryable: false,
                messageKey: "Item not found",
                nextStep: "Run archive.channels to pick a destination channel that accepts files.",
              },
            };
          }
          const id = await ops.addDeck(
            chan.id,
            {
              title: args.title,
              bytes: args.bytes,
              type: args.type,
              name: args.name,
              pages: args.pages,
              ...(args.picture ? { picture: args.picture } : {}),
              ...(args.take ? { take: args.take } : {}),
              ...(args.audio ? { audio: args.audio } : {}),
              ...(args.flips ? { flips: args.flips } : {}),
              ...(args.end !== undefined ? { end: args.end } : {}),
            },
            args.private === true,
            normalizeSharer(args.sharer),
          );
          const after = await ops.readArchive();
          const codes = blockCodeMap(after);
          return { ok: true, data: { id, code: codes.get(id) ?? shortCodeOfId(id, codes), channelId: chan.id } };
        } catch (err) {
          return fail(err, "Verify channel file permissions and deck bytes, then retry archive.addDeck.");
        }
      },
    },
    connect: {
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
      async run({ channel, target, on }): Promise<ActionOutcome<ArchiveCommandRet["connect"]>> {
        try {
          const snap = await ops.readArchive();
          const chan = resolveChannel(channel, snap);
          if (!chan) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "channel",
                retryable: false,
                messageKey: "Item not found",
                nextStep: "Run archive.channels to verify the destination channel ID or code.",
              },
            };
          }
          const resolvedTarget = resolveBlock(target, snap)?.id ?? resolveChannel(target, snap)?.id;
          if (!resolvedTarget) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: "Item not found",
                nextStep: "Run archive.list or archive.channels to verify the target ID or code.",
              },
            };
          }
          const flag = on !== false;
          await ops.connect(chan.id, resolvedTarget, flag);
          return { ok: true, data: { channelId: chan.id, targetId: resolvedTarget, connected: flag } };
        } catch (err) {
          return fail(err, "Check channel permissions and retry archive.connect.");
        }
      },
    },
    connectMany: {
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
      async run({ channels, targets, on }): Promise<ActionOutcome<ArchiveConnectManyOutput>> {
        try {
          const snap = await ops.readArchive();
          const flag = on !== false;
          if (channels.length === 0 || targets.length === 0) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: channels.length === 0 ? "channels" : "targets",
                retryable: false,
                messageKey: "Specify at least one channel and one target.",
                nextStep: "Pass non-empty channels and targets arrays and retry archive.connectMany.",
              },
            };
          }
          const resolvedChans: Chan[] = [];
          for (const raw of channels) {
            const found = resolveChannel(raw, snap);
            if (!found) {
              return {
                ok: false,
                error: {
                  code: "not_found",
                  field: "channels",
                  retryable: false,
                  messageKey: "Item not found",
                  nextStep: "Run archive.channels to confirm valid channel IDs and short codes.",
                },
              };
            }
            resolvedChans.push(found);
          }
          const resolvedTargets: string[] = [];
          for (const raw of targets) {
            const foundId = resolveBlock(raw, snap)?.id ?? resolveChannel(raw, snap)?.id;
            if (!foundId) {
              return {
                ok: false,
                error: {
                  code: "not_found",
                  field: "targets",
                  retryable: false,
                  messageKey: "Item not found",
                  nextStep: "Run archive.list or archive.channels to confirm valid target IDs and short codes.",
                },
              };
            }
            resolvedTargets.push(foundId);
          }
          let applied = 0;
          let skipped = 0;
          const pairs: { readonly channelId: string; readonly targetId: string }[] = [];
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
        } catch (err) {
          return fail(err, "Check channel permissions and retry archive.connectMany.");
        }
      },
    },
    remove: {
      doc: "Remove, hide, restore, or privatize a block, or drop a topic channel.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Block or channel ID, ref, short code, or slug"),
        mode: s.optional(s.doc(s.oneOf("drop", "hide", "open", "mine"), "Block visibility state (default drop)")),
      }),
      ret: s.object({
        entity: s.oneOf("block", "channel"),
        id: s.string(),
        mode: s.string(),
      }),
      errs: {
        forbidden: "You don’t have permission.",
        not_found: "Item not found",
      },
      async run({ id, mode }): Promise<ActionOutcome<ArchiveCommandRet["remove"]>> {
        try {
          const snap = await ops.readArchive();
          const b = resolveBlock(id, snap);
          if (b) {
            const to: ArcMarkTo = mode ?? "drop";
            await ops.mark(b.id, to);
            return { ok: true, data: { entity: "block", id: b.id, mode: to } };
          }
          const c = resolveChannel(id, snap);
          if (c) {
            await ops.dropChannel(c.id);
            return { ok: true, data: { entity: "channel", id: c.id, mode: "drop" } };
          }
          return {
            ok: false,
            error: {
              code: "not_found",
              field: "id",
              retryable: false,
              messageKey: "Item not found",
              nextStep: "Run archive.list or archive.channels to verify the ID or short code.",
            },
          };
        } catch (err) {
          return fail(err, "Verify author or curator permissions and retry archive.remove.");
        }
      },
    },
    edit: {
      doc: "Edit a block's title, body, or sharer, or a channel's title, about text, or status.",
      effect: "write",
      args: s.object({
        kind: s.doc(s.oneOf("b", "c"), "Target kind: 'b' for block, 'c' for channel"),
        id: s.doc(s.text(256), "Target ID, ref, short code, or slug"),
        key: s.doc(s.oneOf("title", "body", "about", "status", "sharer"), "Field to update"),
        value: s.optional(s.doc(s.string(20_000), "New string value for title, body, about, or status")),
        sharerBy: s.optional(s.doc(s.string(128), "Resident sharer DID when key='sharer'")),
        sharerWho: s.optional(s.doc(s.string(80), "External sharer name when key='sharer'")),
        sharerUrl: s.optional(s.doc(s.string(2000), "External sharer URL when key='sharer'")),
        clearSharer: s.optional(s.doc(s.boolean(), "Clear sharer attribution when key='sharer'")),
      }),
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
      async run(args): Promise<ActionOutcome<ArchiveCommandRet["edit"]>> {
        try {
          const snap = await ops.readArchive();
          const resolvedId = args.kind === "c" ? resolveChannel(args.id, snap)?.id : resolveBlock(args.id, snap)?.id;
          if (!resolvedId) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Item not found",
                nextStep: "Run archive.list or archive.channels to check valid IDs.",
              },
            };
          }
          if (args.kind === "c") {
            if (args.key !== "title" && args.key !== "about" && args.key !== "status") {
              return {
                ok: false,
                error: {
                  code: "invalid",
                  field: "key",
                  retryable: false,
                  messageKey: "Channels only support editing title, about, or status.",
                  nextStep: "Pass --key title, about, or status and retry archive.edit.",
                },
              };
            }
            if (args.key === "title" && (args.value ?? "").trim() === "") {
              return {
                ok: false,
                error: {
                  code: "invalid",
                  field: "value",
                  retryable: false,
                  messageKey: "Enter a name.",
                  nextStep: "Provide a non-empty channel title and retry archive.edit.",
                },
              };
            }
            if (args.key === "status" && args.value !== "open" && args.value !== "closed") {
              return {
                ok: false,
                error: {
                  code: "invalid",
                  field: "value",
                  retryable: false,
                  messageKey: "Channel status must be open or closed.",
                  nextStep: "Pass --value open or --value closed and retry archive.edit.",
                },
              };
            }
          } else if (args.key !== "title" && args.key !== "body" && args.key !== "sharer") {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "key",
                retryable: false,
                messageKey: "Blocks only support editing title, body, or sharer.",
                nextStep: "Pass --key title, body, or sharer and retry archive.edit.",
              },
            };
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
              : (args.value ?? "");
          await ops.edit(args.kind, resolvedId, args.key, payload);
          return { ok: true, data: { kind: args.kind, id: resolvedId, key: args.key } };
        } catch (err) {
          return fail(err, "Verify author permissions and field values, then retry archive.edit.");
        }
      },
    },
    comment: {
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
      async run({ id, text }): Promise<ActionOutcome<ArchiveCommandRet["comment"]>> {
        try {
          const snap = await ops.readArchive();
          const b = resolveBlock(id, snap);
          if (!b) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Item not found",
                nextStep: "Run archive.list to verify the block ID or short code.",
              },
            };
          }
          await ops.comment(b.id, text);
          return { ok: true, data: { id: b.id, commented: true } };
        } catch (err) {
          return fail(err, "Check resident permissions and comment text, then retry archive.comment.");
        }
      },
    },
    autoCollect: {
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
      async run({ channel, events, tags }): Promise<ActionOutcome<ArchiveCommandRet["autoCollect"]>> {
        try {
          const snap = await ops.readArchive();
          const chan = resolveChannel(channel, snap);
          if (!chan) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "channel",
                retryable: false,
                messageKey: "Item not found",
                nextStep: "Run archive.channels to verify the topic channel ID.",
              },
            };
          }
          const eventIds = events.map((raw) => resolveChannel(raw, snap)?.id ?? raw);
          await ops.autoCollect(chan.id, eventIds, tags);
          return { ok: true, data: { channelId: chan.id, events: eventIds.length, tags: tags.length } };
        } catch (err) {
          return fail(err, "Verify topic ownership and retry archive.autoCollect.");
        }
      },
    },
    reorder: {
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
      async run({ channel, id, before }): Promise<ActionOutcome<ArchiveCommandRet["reorder"]>> {
        try {
          const snap = await ops.readArchive();
          const chan = resolveChannel(channel, snap);
          if (!chan) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "channel",
                retryable: false,
                messageKey: "Item not found",
                nextStep: "Run archive.channels to verify the channel ID.",
              },
            };
          }
          const resolvedItem = resolveBlock(id, snap)?.id ?? resolveChannel(id, snap)?.id;
          if (!resolvedItem) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Item not found",
                nextStep: "Run archive.list to verify the item ID or short code inside this channel.",
              },
            };
          }
          let resolvedBefore: string | null = null;
          if (before !== undefined && before.trim() !== "") {
            const targetBefore = resolveBlock(before, snap)?.id ?? resolveChannel(before, snap)?.id;
            if (!targetBefore) {
              return {
                ok: false,
                error: {
                  code: "not_found",
                  field: "before",
                  retryable: false,
                  messageKey: "Item not found",
                  nextStep: "Run archive.list to verify the target item ID or short code.",
                },
              };
            }
            resolvedBefore = targetBefore;
          }
          await ops.reorder(chan.id, resolvedItem, resolvedBefore);
          return { ok: true, data: { channelId: chan.id, id: resolvedItem } };
        } catch (err) {
          return fail(err, "Verify channel order permissions and item membership, then retry archive.reorder.");
        }
      },
    },
    saveFlips: {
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
      async run({ id, flips, end }): Promise<ActionOutcome<ArchiveCommandRet["saveFlips"]>> {
        try {
          const snap = await ops.readArchive();
          const b = resolveBlock(id, snap);
          if (!b) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Item not found",
                nextStep: "Run archive.list --kind deck to inspect deck block IDs.",
              },
            };
          }
          await ops.saveFlips(b.id, flips, end);
          return { ok: true, data: { id: b.id, count: flips.length } };
        } catch (err) {
          return fail(err, "Verify flip timestamps and deck permissions, then retry archive.saveFlips.");
        }
      },
    },
    saveArticle: {
      doc: "Save an edited slide-synced transcript article for a deck block.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Deck block ID or short code"),
        lang: s.doc(s.string(35), "Language code (empty string for original language)"),
        sections: s.doc(
          s.array(
            s.object({
              slide: s.int(),
              t: s.int(),
              paragraphs: s.array(s.object({ t: s.int(), text: s.string(20_000) }), 500),
            }),
            500,
          ),
          "Structured article sections",
        ),
      }),
      ret: s.object({
        id: s.string(),
        lang: s.string(),
        sections: s.int(),
      }),
      errs: {
        forbidden: "You don’t have permission.",
        not_found: "Item not found",
        invalid: "Article sections are invalid.",
      },
      async run({ id, lang, sections }): Promise<ActionOutcome<ArchiveCommandRet["saveArticle"]>> {
        try {
          const snap = await ops.readArchive();
          const b = resolveBlock(id, snap);
          if (!b) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Item not found",
                nextStep: "Run archive.list --kind deck to inspect deck block IDs.",
              },
            };
          }
          await ops.saveArticle(b.id, lang, { sections });
          return { ok: true, data: { id: b.id, lang, sections: sections.length } };
        } catch (err) {
          if (err instanceof Error && err.message === "Couldn’t generate. Try again.") {
            return fail(err, "Pass non-empty article sections with valid slide numbers and retry archive.saveArticle.", {
              code: "invalid",
              retryable: false,
              field: "sections",
            });
          }
          return fail(err, "Verify deck permissions and article sections, then retry archive.saveArticle.");
        }
      },
    },
    exportTranscript: {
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
        content: s.string(),
        segments: s.int(),
      }),
      errs: {
        not_found: "Recording or transcript not found.",
      },
      async run({ id, format, lang }): Promise<ActionOutcome<ArchiveExportTranscriptOutput>> {
        try {
          const snap = await ops.readArchive();
          const block = resolveBlock(id, snap);
          const takeId = block?.take || id.trim();
          const tape = snap.tapes.get(takeId);
          if (!tape) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Item not found",
                nextStep: "Run archive.list --kind audio to inspect recordings with transcripts.",
              },
            };
          }
          const fmt = format ?? "txt";
          const exported = formatTranscriptExport(tape, block?.title || "transcript", fmt, lang);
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
        } catch (err) {
          return fail(err, "Verify the recording ID and retry archive.exportTranscript.");
        }
      },
    },
    importTranscript: {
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
      async run({ takeId, captions }): Promise<ActionOutcome<ArchiveCommandRet["importTranscript"]>> {
        try {
          const snap = await ops.readArchive();
          const resolvedTake = resolveBlock(takeId, snap)?.take || takeId.trim();
          const segments = await ops.importTranscript(resolvedTake, captions);
          return { ok: true, data: { takeId: resolvedTake, segments } };
        } catch (err) {
          return fail(err, "Pass valid SRT or WebVTT captions for your own recording take and retry archive.importTranscript.");
        }
      },
    },
    transcribe: {
      doc: "Trigger speech-to-text transcription for a recording take.",
      effect: "write",
      args: s.object({
        takeId: s.doc(s.text(256), "Recording take ID or audio/deck block ID"),
      }),
      ret: s.object({
        takeId: s.string(),
        done: s.boolean(),
      }),
      errs: {
        forbidden: "You don’t have permission.",
        not_found: "Item not found",
      },
      async run({ takeId }): Promise<ActionOutcome<ArchiveCommandRet["transcribe"]>> {
        try {
          const snap = await ops.readArchive();
          const resolvedTake = resolveBlock(takeId, snap)?.take || takeId.trim();
          await ops.transcribeTake(resolvedTake);
          return { ok: true, data: { takeId: resolvedTake, done: true } };
        } catch (err) {
          return fail(err, "Check city transcription service availability and retry archive.transcribe.");
        }
      },
    },
    translate: {
      doc: "Translate a recording transcript into the requested language using the city AI service.",
      effect: "write",
      args: s.object({
        takeId: s.doc(s.text(256), "Recording take ID or audio/deck block ID"),
        lang: s.doc(s.text(35), "Target BCP-47 language code"),
      }),
      ret: s.object({
        takeId: s.string(),
        lang: s.string(),
        done: s.int(),
        total: s.int(),
      }),
      errs: {
        not_found: "Item not found",
      },
      async run({ takeId, lang }, env): Promise<ActionOutcome<ArchiveCommandRet["translate"]>> {
        try {
          const snap = await ops.readArchive();
          const resolvedTake = resolveBlock(takeId, snap)?.take || takeId.trim();
          const res = await ops.translateTake(resolvedTake, lang, undefined, env?.signal);
          return { ok: true, data: { takeId: resolvedTake, lang, done: res.done, total: res.total } };
        } catch (err) {
          return fail(err, "Check city AI service availability and retry archive.translate.");
        }
      },
    },
    card: {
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
      }),
      async run({ url }): Promise<ActionOutcome<ArchiveCommandRet["card"]>> {
        try {
          await ops.readArchive();
          const got = await ops.card(url);
          if (!got) return { ok: true, data: { found: false } };
          return {
            ok: true,
            data: {
              found: true,
              ...(got.title !== undefined ? { title: got.title } : {}),
              ...(got.desc !== undefined ? { desc: got.desc } : {}),
              ...(got.site !== undefined ? { site: got.site } : {}),
            },
          };
        } catch (err) {
          return fail(err, "Check link service connectivity and retry archive.card.");
        }
      },
    },
    fillCard: {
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
      async run({ id }): Promise<ActionOutcome<ArchiveCommandRet["fillCard"]>> {
        try {
          const snap = await ops.readArchive();
          if (snap.me === "") {
            return {
              ok: false,
              error: {
                code: "forbidden",
                retryable: false,
                messageKey: "Sign in first.",
                nextStep: "Unlock an identity and retry archive.fillCard.",
              },
            };
          }
          const b = resolveBlock(id, snap);
          if (!b) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Item not found",
                nextStep: "Run archive.list --kind link to inspect link block IDs.",
              },
            };
          }
          await ops.fillCard(b.id);
          return { ok: true, data: { id: b.id, filled: true } };
        } catch (err) {
          return fail(err, "Check link service availability and retry archive.fillCard.");
        }
      },
    },
    readFile: {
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
      async run({ cid }): Promise<ActionOutcome<ArchiveCommandRet["readFile"]>> {
        try {
          await ops.readArchive();
          const bytes = await ops.readFile(cid);
          if (!bytes) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "cid",
                retryable: false,
                messageKey: "File not found.",
                nextStep: "Verify the CID is cached locally or reachable on the city host.",
              },
            };
          }
          return { ok: true, data: { cid, bytes, byteLength: bytes.byteLength } };
        } catch (err) {
          return fail(err, "Verify the file CID and retry archive.readFile.");
        }
      },
    },
    setPref: {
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
      async run({ space, tidy, tr }): Promise<ActionOutcome<ArchiveCommandRet["setPref"]>> {
        try {
          await ops.readArchive();
          if (space !== undefined) await ops.setPref("space", space);
          if (tidy !== undefined) await ops.setPref("tidy", tidy);
          if (tr !== undefined) await ops.setPref("tr", tr);
          return { ok: true, data: { updated: true } };
        } catch (err) {
          return fail(err, "Check local device storage and retry archive.setPref.");
        }
      },
    },
    design: {
      doc: "Invoke the archive AI design helper (tidy, article, align, or summary payload).",
      effect: "write",
      args: s.object({
        payload: s.doc(s.object({}), "Structured design assistant request payload"),
      }),
      async run({ payload }): Promise<ActionOutcome<ArchiveCommandRet["design"]>> {
        try {
          await ops.readArchive();
          const result = await ops.design(payload);
          return { ok: true, data: { result } };
        } catch (err) {
          return fail(err, "Check city AI service availability and retry archive.design.");
        }
      },
    },
  });
}

export type ArchiveCommands = ReturnType<typeof archiveCommands>;
