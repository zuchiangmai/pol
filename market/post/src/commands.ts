import {
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type DeckChapter,
  defineCommands,
  recordCodeMap,
  resolveRecordSlug,
  s,
  shortCodeOfId,
  type TapeQuote,
} from "@pol/app-kit";
import type {
  AccountOwner,
  ArticleBlock,
  ConnectPlatformInput,
  CreateDeckDraftInput,
  DeckSlideAttachment,
  DraftFormat,
  DraftTarget,
  EventDraftInput,
  InsFrame,
  InsTheme,
  MaterialPrefs,
  MediaAttachment,
  MediaOrigin,
  PlatformStatus,
  PostDraft,
  PostSnapshot,
  PublishOutcome,
  RecordManualPublishInput,
  ReplyEntry,
  SetAccountGrantInput,
  SocialGrantRole,
  SocialPlatform,
  ThreadSegment,
} from "./model.ts";

interface PostDraftSummary {
  readonly id: string;
  readonly code: string;
  readonly text: string;
  readonly segmentCount: number;
  readonly targets: readonly DraftTarget[];
  readonly pinned: boolean;
  readonly scheduledAt?: number;
  readonly updatedAt: number;
}

interface PostNoteSummary {
  readonly key: string;
  readonly code: string;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  readonly text: string;
  readonly receiptCount: number;
}

interface PostListOutput {
  readonly me?: string;
  readonly drafts: readonly PostDraftSummary[];
  readonly posted: readonly PostNoteSummary[];
  readonly slotTimes: readonly string[];
}

interface PostAccountsOutput {
  readonly me?: string;
  readonly aiAvailable: boolean;
  readonly platforms: readonly {
    readonly platform: SocialPlatform;
    readonly available: boolean;
    readonly connected: boolean;
    readonly broken: boolean;
    readonly queued: number;
    readonly accounts: readonly {
      readonly id: string;
      readonly handle: string;
      readonly name: string;
      readonly owner: AccountOwner;
      readonly holder?: string;
      readonly shared?: boolean;
      readonly broken: boolean;
    }[];
  }[];
}

interface PostCommandOps {
  readStudio(): Promise<PostSnapshot>;
  createDraft(initialText?: string | readonly string[], scheduledAt?: number, targets?: readonly DraftTarget[]): Promise<string>;
  saveDraft(draft: PostDraft): Promise<void>;
  duplicateDraft(draftId: string): Promise<string>;
  deleteDraft(draftId: string): Promise<void>;
  togglePinDraft(draftId: string): Promise<void>;
  setSlotTimes(times: readonly string[]): Promise<void>;
  uploadMedia(
    bytes: Uint8Array,
    mime: string,
    alt?: string,
    opts?: {
      readonly origin?: MediaOrigin;
      readonly fromRef?: string;
      readonly posterCid?: string;
      readonly posterMime?: string;
      readonly durationMs?: number;
      readonly width?: number;
      readonly height?: number;
      readonly size?: number;
    },
  ): Promise<MediaAttachment>;
  publishDraft(input: { readonly draftId: string; readonly insSlides?: readonly MediaAttachment[] }): Promise<PublishOutcome>;
  scheduleDraft(input: {
    readonly draftId: string;
    readonly runAt: number;
    readonly insSlides?: readonly MediaAttachment[];
  }): Promise<{ readonly sentCount: number; readonly errors: readonly string[] }>;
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
  loadDeckChapters?(itemId: string, preferredLang?: string): Promise<readonly DeckChapter[]>;
  createDraftFromDeck?(input: CreateDeckDraftInput): Promise<string>;
  stageDraftMedia?(draftId: string): Promise<Readonly<Record<string, string>>>;
  recordManualPublish?(input: RecordManualPublishInput): Promise<string>;
  readMaterialFile?(cid: string): Promise<Uint8Array | undefined>;
}

const SLOT_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const platformSchema = s.oneOf("x", "ins", "fb", "threads", "bsky", "farcaster");
const ownerSchema = s.oneOf("me", "city", "delegated");
const roleSchema = s.oneOf("coordinator", "curator");
const insThemeSchema = s.oneOf("paper", "noir", "sand", "emerald");
const insFrameSchema = s.oneOf("matte", "crop");
const mediaOriginSchema = s.oneOf("archive", "pod", "local");

const mediaVariantSchema = s.object({
  cid: s.string(200),
  mime: s.string(80),
});

const mediaAttachmentSchema = s.object({
  cid: s.string(200),
  mime: s.string(80),
  alt: s.optional(s.string(1000)),
  origin: s.optional(mediaOriginSchema),
  fromRef: s.optional(s.string(256)),
  posterCid: s.optional(s.string(200)),
  posterMime: s.optional(s.string(80)),
  durationMs: s.optional(s.number()),
  width: s.optional(s.number()),
  height: s.optional(s.number()),
  size: s.optional(s.number()),
  originalCid: s.optional(s.string(200)),
  originalMime: s.optional(s.string(80)),
  variants: s.optional(s.record(mediaVariantSchema)),
});

const segmentSchema = s.object({
  id: s.string(120),
  text: s.string(5000),
  media: s.array(mediaAttachmentSchema, 20),
});

const draftFormatSchema = s.oneOf("short", "article");

const articleBlockSchema = s.object({
  id: s.string(120),
  kind: s.oneOf("heading", "paragraph", "quote", "image"),
  text: s.optional(s.string(5000)),
  media: s.optional(mediaAttachmentSchema),
  caption: s.optional(s.string(400)),
  slide: s.optional(s.int()),
  timeLabel: s.optional(s.string(32)),
});

const deckSlideAttachmentSchema = s.object({
  page: s.int(),
  media: mediaAttachmentSchema,
});

const deckChapterSchema = s.object({
  index: s.int(),
  slide: s.int(),
  timeMs: s.int(),
  timeLabel: s.string(),
  heading: s.string(),
  paragraphs: s.array(s.string()),
  quote: s.optional(s.string()),
});

const targetSchema = s.object({
  platform: platformSchema,
  owner: ownerSchema,
  holder: s.optional(s.string(256)),
  account: s.string(200),
});

const outcomeSchema = s.object({
  platform: platformSchema,
  owner: ownerSchema,
  holder: s.optional(s.string(256)),
  account: s.string(200),
  state: s.oneOf("undelivered", "missed", "failed", "partial"),
  error: s.optional(s.string(500)),
  sent: s.optional(s.int()),
  total: s.optional(s.int()),
  lastId: s.optional(s.string(200)),
});

function fail(
  err: unknown,
  nextStep: string,
  overrides?: { readonly code?: ActionErrorCode; readonly field?: string },
): ActionOutcome<never> {
  const base = actionErrorOf(err);
  const rawMsg = err instanceof Error ? err.message : "";
  const messageKey = base.messageKey === "Something went wrong here." && rawMsg ? rawMsg : base.messageKey;
  return {
    ok: false,
    error: {
      ...base,
      messageKey,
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
      messageKey: "Couldn’t find this draft.",
      nextStep: "Run post.list to inspect draft codes and IDs.",
    },
  };
}

function resolveDraft(target: string, drafts: readonly PostDraft[], codes: ReadonlyMap<string, string>): PostDraft | undefined {
  const trimmed = target.trim();
  if (!trimmed) return undefined;
  return resolveRecordSlug(trimmed, drafts, (d) => d.id, undefined, codes);
}

function summarizeDraft(draft: PostDraft, codes: ReadonlyMap<string, string>): PostDraftSummary {
  const articlePreview =
    draft.format === "article"
      ? [draft.title?.trim(), draft.lead?.trim(), ...(draft.blocks ?? []).map((b) => b.text?.trim())].filter(Boolean).join("\n\n")
      : "";
  return {
    id: draft.id,
    code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes),
    text: (
      articlePreview ||
      draft.segments
        .map((seg) => seg.text.trim())
        .filter(Boolean)
        .join("\n\n")
    ).slice(0, 500),
    segmentCount: draft.format === "article" ? Math.max(1, draft.blocks?.length ?? 1) : draft.segments.length,
    targets: draft.targets,
    pinned: draft.pinned,
    ...(draft.scheduledAt !== undefined ? { scheduledAt: draft.scheduledAt } : {}),
    updatedAt: draft.updatedAt,
  };
}

function serializePlatform(p: PlatformStatus) {
  return {
    platform: p.platform,
    available: p.available,
    connected: p.connected,
    broken: p.broken,
    queued: p.queued,
    accounts: p.accounts.map((a) => ({
      id: a.id,
      handle: a.handle,
      name: a.name,
      owner: a.owner,
      ...(a.holder ? { holder: a.holder } : {}),
      ...(a.shared ? { shared: true } : {}),
      broken: a.broken,
    })),
  };
}

interface PostCommandArgs {
  readonly list: { readonly scheduledOnly?: boolean; readonly limit?: number };
  readonly show: { readonly id: string };
  readonly accounts: { readonly platform?: SocialPlatform };
  readonly create: {
    readonly text?: string;
    readonly segments?: readonly string[];
    readonly scheduledAt?: number;
    readonly targets?: readonly DraftTarget[];
  };
  readonly update: {
    readonly id: string;
    readonly format?: DraftFormat;
    readonly title?: string;
    readonly lead?: string;
    readonly blocks?: readonly ArticleBlock[];
    readonly segments?: readonly ThreadSegment[];
    readonly targets?: readonly DraftTarget[];
    readonly channel?: string;
    readonly insDark?: boolean;
    readonly insTheme?: InsTheme;
    readonly insCover?: boolean;
    readonly insFrame?: InsFrame;
    readonly xNumbered?: boolean;
    readonly caption?: string;
    readonly tag?: string;
    readonly pinned?: boolean;
    readonly scheduledAt?: number;
    readonly event?: string;
    readonly from?: readonly string[];
    readonly outcomes?: PostDraft["outcomes"];
    readonly submitted?: boolean;
    readonly withdrawn?: boolean;
  };
  readonly duplicate: { readonly id: string };
  readonly togglePin: { readonly id: string };
  readonly remove: { readonly id: string };
  readonly uploadMedia: {
    readonly bytes: Uint8Array;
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
  };
  readonly publish: { readonly id: string; readonly insSlides?: readonly MediaAttachment[] };
  readonly schedule: { readonly id: string; readonly runAt: number; readonly insSlides?: readonly MediaAttachment[] };
  readonly unschedule: { readonly id: string };
  readonly takeDown: { readonly id: string };
  readonly setSlotTimes: { readonly times: readonly string[] };
  readonly refreshConnections: Readonly<Record<string, never>>;
  readonly startAuth: { readonly platform: SocialPlatform; readonly owner?: AccountOwner; readonly returnTo?: string };
  readonly connect: {
    readonly platform: SocialPlatform;
    readonly kind: string;
    readonly owner?: AccountOwner;
    readonly handle?: string;
    readonly secret?: string;
    readonly pds?: string;
    readonly fid?: string;
    readonly apiKey?: string;
  };
  readonly disconnect: { readonly platform: SocialPlatform; readonly owner?: AccountOwner; readonly id?: string; readonly holder?: string };
  readonly setGrant: {
    readonly platform: SocialPlatform;
    readonly owner: AccountOwner;
    readonly account: string;
    readonly handle?: string;
    readonly name?: string;
    readonly shared: boolean;
    readonly members: readonly string[];
    readonly roles: readonly SocialGrantRole[];
  };
  readonly revokeGrant: {
    readonly platform: SocialPlatform;
    readonly owner: AccountOwner;
    readonly id: string;
    readonly holder?: string;
    readonly handle?: string;
    readonly name?: string;
  };
  readonly refreshReplies: { readonly force?: boolean };
  readonly sendReply: {
    readonly uid: string;
    readonly text: string;
    readonly platform?: SocialPlatform;
    readonly id?: string;
    readonly postId?: string;
    readonly owner?: AccountOwner;
    readonly holder?: string;
    readonly account?: string;
  };
  readonly markRepliesSeen: { readonly uids: readonly string[] };
  readonly polish: { readonly text: string; readonly mode: "polish" | "continue" };
  readonly loadTapeQuotes: { readonly itemId: string };
  readonly updateMaterialPrefs: { readonly autoCredit?: boolean };
  readonly createFromRefs: { readonly refs: readonly string[]; readonly eventRef?: string };
  readonly createEventDraft: {
    readonly event: string;
    readonly kind: "promote" | "recap";
    readonly refs?: readonly string[];
    readonly link?: string;
  };
  readonly splitText: { readonly title: string; readonly text: string };
  readonly loadDeckChapters: { readonly itemId: string; readonly preferredLang?: string };
  readonly createFromDeck: {
    readonly itemId: string;
    readonly format: DraftFormat;
    readonly slides?: readonly DeckSlideAttachment[];
    readonly slideTexts?: Readonly<Record<string, string>>;
    readonly targets?: readonly DraftTarget[];
    readonly preferredLang?: string;
  };
  readonly stageMedia: { readonly id: string };
  readonly recordManualPublish: {
    readonly id: string;
    readonly platform: SocialPlatform;
    readonly url: string;
    readonly handle?: string;
    readonly owner?: AccountOwner;
  };
  readonly readFile: { readonly cid: string };
}

interface PostCommandRet {
  readonly list: PostListOutput;
  readonly show: PostDraft & { readonly code: string };
  readonly accounts: PostAccountsOutput;
  readonly create: { readonly id: string; readonly code: string };
  readonly update: { readonly id: string; readonly code: string; readonly updated: boolean };
  readonly duplicate: { readonly id: string; readonly code: string };
  readonly togglePin: { readonly id: string; readonly code: string; readonly pinned: boolean };
  readonly remove: { readonly id: string; readonly code: string; readonly removed: boolean };
  readonly uploadMedia: MediaAttachment;
  readonly publish: PublishOutcome;
  readonly schedule: { readonly id: string; readonly code: string; readonly sentCount: number; readonly errors: readonly string[] };
  readonly unschedule: { readonly id: string; readonly code: string; readonly unscheduled: boolean };
  readonly takeDown: { readonly key: string; readonly code: string; readonly removed: boolean };
  readonly setSlotTimes: { readonly times: readonly string[] };
  readonly refreshConnections: { readonly refreshed: boolean };
  readonly startAuth: { readonly kind: string; readonly url?: string };
  readonly connect: { readonly platform: SocialPlatform; readonly connected: boolean };
  readonly disconnect: { readonly platform: SocialPlatform; readonly disconnected: boolean };
  readonly setGrant: { readonly platform: SocialPlatform; readonly account: string; readonly shared: boolean };
  readonly revokeGrant: { readonly platform: SocialPlatform; readonly id: string; readonly revoked: boolean };
  readonly refreshReplies: { readonly count: number };
  readonly sendReply: { readonly uid: string; readonly sent: boolean };
  readonly markRepliesSeen: { readonly count: number };
  readonly polish: { readonly text: string };
  readonly loadTapeQuotes: { readonly itemId: string; readonly quotes: readonly TapeQuote[] };
  readonly updateMaterialPrefs: { readonly autoCredit: boolean };
  readonly createFromRefs: { readonly id: string; readonly code: string };
  readonly createEventDraft: { readonly id: string; readonly code: string };
  readonly splitText: { readonly segments: readonly string[] };
  readonly loadDeckChapters: { readonly itemId: string; readonly chapters: readonly DeckChapter[] };
  readonly createFromDeck: { readonly id: string; readonly code: string };
  readonly stageMedia: { readonly id: string; readonly urls: Readonly<Record<string, string>> };
  readonly recordManualPublish: { readonly key: string };
  readonly readFile: { readonly cid: string; readonly bytes?: Uint8Array };
}

export function postCommands(ops: PostCommandOps) {
  return defineCommands<PostCommandArgs, PostCommandRet>({
    list: {
      doc: "List local post drafts, published post receipts, and scheduling slot times.",
      effect: "read",
      args: s.object({
        scheduledOnly: s.optional(s.doc(s.boolean(), "Only include scheduled drafts")),
        limit: s.optional(s.doc(s.int(), "Maximum number of drafts and published notes to return")),
      }),
      ret: s.object({
        me: s.optional(s.string()),
        drafts: s.array(
          s.object({
            id: s.string(),
            code: s.string(),
            text: s.string(),
            segmentCount: s.int(),
            targets: s.array(targetSchema),
            pinned: s.boolean(),
            scheduledAt: s.optional(s.int()),
            updatedAt: s.int(),
          }),
        ),
        posted: s.array(
          s.object({
            key: s.string(),
            code: s.string(),
            by: s.string(),
            at: s.int(),
            pending: s.boolean(),
            text: s.string(),
            receiptCount: s.int(),
          }),
        ),
        slotTimes: s.array(s.string()),
      }),
      async run(args) {
        try {
          const snap = await ops.readStudio();
          const draftCodes = recordCodeMap(snap.drafts.map((d) => d.id));
          const noteCodes = recordCodeMap(snap.posted.map((n) => n.key));
          let drafts = args.scheduledOnly ? snap.drafts.filter((d) => d.scheduledAt !== undefined) : snap.drafts;
          let posted = snap.posted;
          if (args.limit !== undefined) {
            const cap = Math.max(0, Math.trunc(args.limit));
            drafts = drafts.slice(0, cap);
            posted = posted.slice(0, cap);
          }
          return {
            ok: true,
            data: {
              ...(snap.me ? { me: snap.me } : {}),
              drafts: drafts.map((d) => summarizeDraft(d, draftCodes)),
              posted: posted.map((n) => ({
                key: n.key,
                code: noteCodes.get(n.key) ?? shortCodeOfId(n.key, noteCodes),
                by: n.by,
                at: n.at,
                pending: n.pending,
                text: n.segments.join("\n\n").slice(0, 500),
                receiptCount: n.receipts.length,
              })),
              slotTimes: snap.slotTimes,
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry post.list.");
        }
      },
    },
    show: {
      doc: "Inspect one post draft by short code or ID.",
      effect: "read",
      args: s.object({ id: s.doc(s.text(128), "Draft short code or ID") }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        format: s.optional(draftFormatSchema),
        title: s.optional(s.string()),
        lead: s.optional(s.string()),
        blocks: s.optional(s.array(articleBlockSchema)),
        segments: s.array(segmentSchema),
        targets: s.array(targetSchema),
        channel: s.string(),
        insDark: s.boolean(),
        insTheme: insThemeSchema,
        insCover: s.boolean(),
        insFrame: insFrameSchema,
        xNumbered: s.boolean(),
        caption: s.string(),
        tag: s.string(),
        pinned: s.boolean(),
        updatedAt: s.int(),
        scheduledAt: s.optional(s.int()),
        event: s.optional(s.string()),
        from: s.optional(s.array(s.string())),
      }),
      errs: { not_found: "Couldn’t find this draft." },
      async run({ id }) {
        try {
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          const draft = resolveDraft(id, snap.drafts, codes);
          if (!draft) return notFoundDraft();
          return { ok: true, data: { ...draft, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes) } };
        } catch (err) {
          return fail(err, "Run post.list to inspect draft IDs, then retry post.show.");
        }
      },
    },
    accounts: {
      doc: "Inspect connected social publishing platforms, personal/city/delegated accounts, and AI availability.",
      effect: "read",
      args: s.object({ platform: s.optional(platformSchema) }),
      ret: s.object({
        me: s.optional(s.string()),
        aiAvailable: s.boolean(),
        platforms: s.array(
          s.object({
            platform: platformSchema,
            available: s.boolean(),
            connected: s.boolean(),
            broken: s.boolean(),
            queued: s.int(),
            accounts: s.array(
              s.object({
                id: s.string(),
                handle: s.string(),
                name: s.string(),
                owner: ownerSchema,
                holder: s.optional(s.string()),
                shared: s.optional(s.boolean()),
                broken: s.boolean(),
              }),
            ),
          }),
        ),
      }),
      async run({ platform }) {
        try {
          const snap = await ops.readStudio();
          const list = platform ? snap.platforms.filter((p) => p.platform === platform) : snap.platforms;
          return {
            ok: true,
            data: {
              ...(snap.me ? { me: snap.me } : {}),
              aiAvailable: snap.aiAvailable,
              platforms: list.map(serializePlatform),
            },
          };
        } catch (err) {
          return fail(err, "Check local device state and retry post.accounts.");
        }
      },
    },
    create: {
      doc: "Create a new multi-platform post draft.",
      effect: "write",
      args: s.object({
        text: s.optional(s.string(5000)),
        segments: s.optional(s.array(s.string(5000), 25)),
        scheduledAt: s.optional(s.int()),
        targets: s.optional(s.array(targetSchema, 32)),
      }),
      ret: s.object({ id: s.string(), code: s.string() }),
      async run(args) {
        try {
          await ops.readStudio();
          const initial = args.segments !== undefined ? args.segments : (args.text ?? "");
          const id = await ops.createDraft(initial, args.scheduledAt, args.targets);
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          return { ok: true, data: { id, code: codes.get(id) ?? shortCodeOfId(id, codes) } };
        } catch (err) {
          return fail(err, "Check local device storage and retry post.create.");
        }
      },
    },
    update: {
      doc: "Update text segments, targets, or formatting fields on an existing post draft.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Draft short code or ID"),
        format: s.optional(draftFormatSchema),
        title: s.optional(s.string(300)),
        lead: s.optional(s.string(1000)),
        blocks: s.optional(s.array(articleBlockSchema, 120)),
        segments: s.optional(s.array(segmentSchema, 25)),
        targets: s.optional(s.array(targetSchema, 32)),
        channel: s.optional(s.string(80)),
        insDark: s.optional(s.boolean()),
        insTheme: s.optional(insThemeSchema),
        insCover: s.optional(s.boolean()),
        insFrame: s.optional(insFrameSchema),
        xNumbered: s.optional(s.boolean()),
        caption: s.optional(s.string(5000)),
        tag: s.optional(s.string(80)),
        pinned: s.optional(s.boolean()),
        scheduledAt: s.optional(s.int()),
        event: s.optional(s.string(256)),
        from: s.optional(s.array(s.string(256), 40)),
        outcomes: s.optional(s.array(outcomeSchema, 32)),
        submitted: s.optional(s.boolean()),
        withdrawn: s.optional(s.boolean()),
      }),
      ret: s.object({ id: s.string(), code: s.string(), updated: s.boolean() }),
      errs: { not_found: "Couldn’t find this draft." },
      async run(args) {
        try {
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          const existing = resolveDraft(args.id, snap.drafts, codes);
          if (!existing) return notFoundDraft();
          const next: PostDraft = {
            ...existing,
            ...(args.format !== undefined ? { format: args.format } : {}),
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.lead !== undefined ? { lead: args.lead } : {}),
            ...(args.blocks !== undefined ? { blocks: args.blocks } : {}),
            ...(args.segments !== undefined ? { segments: args.segments } : {}),
            ...(args.targets !== undefined ? { targets: args.targets } : {}),
            ...(args.channel !== undefined ? { channel: args.channel } : {}),
            ...(args.insDark !== undefined ? { insDark: args.insDark } : {}),
            ...(args.insTheme !== undefined ? { insTheme: args.insTheme } : {}),
            ...(args.insCover !== undefined ? { insCover: args.insCover } : {}),
            ...(args.insFrame !== undefined ? { insFrame: args.insFrame } : {}),
            ...(args.xNumbered !== undefined ? { xNumbered: args.xNumbered } : {}),
            ...(args.caption !== undefined ? { caption: args.caption } : {}),
            ...(args.tag !== undefined ? { tag: args.tag } : {}),
            ...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
            ...(args.scheduledAt !== undefined ? { scheduledAt: args.scheduledAt } : {}),
            ...(args.event !== undefined ? { event: args.event } : {}),
            ...(args.from !== undefined ? { from: args.from } : {}),
            ...(args.outcomes !== undefined ? { outcomes: args.outcomes } : {}),
            ...(args.submitted !== undefined ? { submitted: args.submitted } : {}),
            ...(args.withdrawn !== undefined ? { withdrawn: args.withdrawn } : {}),
          };
          await ops.saveDraft(next);
          return { ok: true, data: { id: existing.id, code: codes.get(existing.id) ?? shortCodeOfId(existing.id, codes), updated: true } };
        } catch (err) {
          return fail(err, "Run post.list to verify the draft ID, then retry post.update.");
        }
      },
    },
    duplicate: {
      doc: "Duplicate an existing post draft into a fresh unscheduled copy.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string() }),
      errs: { not_found: "Couldn’t find this draft." },
      async run({ id }) {
        try {
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          const draft = resolveDraft(id, snap.drafts, codes);
          if (!draft) return notFoundDraft();
          const copyId = await ops.duplicateDraft(draft.id);
          const nextSnap = await ops.readStudio();
          const nextCodes = recordCodeMap(nextSnap.drafts.map((d) => d.id));
          return { ok: true, data: { id: copyId, code: nextCodes.get(copyId) ?? shortCodeOfId(copyId, nextCodes) } };
        } catch (err) {
          return fail(err, "Run post.list to inspect draft IDs, then retry post.duplicate.");
        }
      },
    },
    togglePin: {
      doc: "Pin or unpin a post draft at the top of the local draft list.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string(), pinned: s.boolean() }),
      errs: { not_found: "Couldn’t find this draft." },
      async run({ id }) {
        try {
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          const draft = resolveDraft(id, snap.drafts, codes);
          if (!draft) return notFoundDraft();
          await ops.togglePinDraft(draft.id);
          return {
            ok: true,
            data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes), pinned: !draft.pinned },
          };
        } catch (err) {
          return fail(err, "Run post.list to inspect draft IDs, then retry post.togglePin.");
        }
      },
    },
    remove: {
      doc: "Delete a local post draft by short code or ID.",
      effect: "write",
      confirm: true,
      args: s.object({ id: s.doc(s.text(128), "Draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string(), removed: s.boolean() }),
      errs: { not_found: "Couldn’t find this draft." },
      async run({ id }) {
        try {
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          const draft = resolveDraft(id, snap.drafts, codes);
          if (!draft) return notFoundDraft();
          const code = codes.get(draft.id) ?? shortCodeOfId(draft.id, codes);
          await ops.deleteDraft(draft.id);
          return { ok: true, data: { id: draft.id, code, removed: true } };
        } catch (err) {
          return fail(err, "Run post.list to inspect draft IDs, then retry post.remove.");
        }
      },
    },
    uploadMedia: {
      doc: "Store raw image or video bytes in local device storage and return a media attachment reference.",
      effect: "write",
      args: s.object({
        bytes: s.doc(s.bytes(64 * 1024 * 1024), "Raw image or video bytes"),
        mime: s.doc(s.text(80), "Media MIME type (image/* or video/*)"),
        alt: s.optional(s.string(1000)),
        origin: s.optional(mediaOriginSchema),
        fromRef: s.optional(s.string(256)),
        posterCid: s.optional(s.string(200)),
        posterMime: s.optional(s.string(80)),
        durationMs: s.optional(s.number()),
        width: s.optional(s.number()),
        height: s.optional(s.number()),
        size: s.optional(s.number()),
      }),
      ret: mediaAttachmentSchema,
      async run(args) {
        try {
          const opts = {
            ...(args.origin !== undefined ? { origin: args.origin } : {}),
            ...(args.fromRef !== undefined ? { fromRef: args.fromRef } : {}),
            ...(args.posterCid !== undefined ? { posterCid: args.posterCid } : {}),
            ...(args.posterMime !== undefined ? { posterMime: args.posterMime } : {}),
            ...(args.durationMs !== undefined ? { durationMs: args.durationMs } : {}),
            ...(args.width !== undefined ? { width: args.width } : {}),
            ...(args.height !== undefined ? { height: args.height } : {}),
            ...(args.size !== undefined ? { size: args.size } : {}),
          };
          const uploaded = await ops.uploadMedia(args.bytes, args.mime, args.alt, opts);
          return { ok: true, data: uploaded };
        } catch (err) {
          return fail(err, "Ensure media MIME is image/* or video/* within size limits and retry post.uploadMedia.");
        }
      },
    },
    publish: {
      doc: "Publish a draft immediately across its selected social targets and sign a local city receipt.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Draft short code or ID"),
        insSlides: s.optional(s.array(mediaAttachmentSchema, 20)),
      }),
      ret: s.object({
        sentCount: s.int(),
        errors: s.array(s.string()),
        results: s.array(
          s.object({
            platform: platformSchema,
            label: s.string(),
            ok: s.boolean(),
            url: s.optional(s.string()),
            error: s.optional(s.string()),
          }),
        ),
      }),
      errs: {
        not_found: "Couldn’t find this draft.",
        invalid: "Write something first.",
      },
      async run({ id, insSlides }) {
        try {
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          const draft = resolveDraft(id, snap.drafts, codes);
          if (!draft) return notFoundDraft();
          const hasContent = draft.segments.some((seg) => seg.text.trim().length > 0 || seg.media.length > 0);
          if (!hasContent) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "id",
                retryable: false,
                messageKey: "Write something first.",
                nextStep: "Add text or media with post.update before publishing.",
              },
            };
          }
          const outcome = await ops.publishDraft({ draftId: draft.id, ...(insSlides ? { insSlides } : {}) });
          return { ok: true, data: outcome };
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          const isInvalid =
            msg.includes("Write something") ||
            msg.includes("Choose at least one") ||
            msg.includes("unschedule") ||
            msg.includes("character limit");
          return fail(
            err,
            "Check draft content, target accounts, and network connection, then retry post.publish.",
            isInvalid ? { code: "invalid" } : undefined,
          );
        }
      },
    },
    schedule: {
      doc: "Schedule a draft for future delivery across its selected social targets.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Draft short code or ID"),
        runAt: s.doc(s.int(), "Future publish timestamp in milliseconds"),
        insSlides: s.optional(s.array(mediaAttachmentSchema, 20)),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        sentCount: s.int(),
        errors: s.array(s.string()),
      }),
      errs: {
        not_found: "Couldn’t find this draft.",
        invalid: "Choose a time in the future.",
      },
      async run({ id, runAt, insSlides }) {
        try {
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          const draft = resolveDraft(id, snap.drafts, codes);
          if (!draft) return notFoundDraft();
          if (runAt <= snap.now) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "runAt",
                retryable: false,
                messageKey: "Choose a time in the future.",
                nextStep: "Pass a --run-at timestamp greater than the current clock time.",
              },
            };
          }
          const res = await ops.scheduleDraft({ draftId: draft.id, runAt, ...(insSlides ? { insSlides } : {}) });
          return {
            ok: true,
            data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes), ...res },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          const isInvalid =
            msg.includes("Write something") ||
            msg.includes("Choose a time") ||
            msg.includes("Choose at least one") ||
            msg.includes("character limit");
          return fail(
            err,
            "Verify draft content, target accounts, and future timestamp, then retry post.schedule.",
            isInvalid ? { code: "invalid" } : undefined,
          );
        }
      },
    },
    unschedule: {
      doc: "Cancel a scheduled draft and return it to unscheduled status.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string(), unscheduled: s.boolean() }),
      errs: { not_found: "Couldn’t find this draft." },
      async run({ id }) {
        try {
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          const draft = resolveDraft(id, snap.drafts, codes);
          if (!draft) return notFoundDraft();
          await ops.unscheduleDraft(draft.id);
          return {
            ok: true,
            data: { id: draft.id, code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes), unscheduled: true },
          };
        } catch (err) {
          return fail(err, "Run post.list --scheduled-only to inspect scheduled drafts, then retry.");
        }
      },
    },
    takeDown: {
      doc: "Withdraw a published post receipt from the local city log.",
      effect: "write",
      confirm: true,
      args: s.object({ id: s.doc(s.text(256), "Published note key or short code") }),
      ret: s.object({ key: s.string(), code: s.string(), removed: s.boolean() }),
      errs: {
        not_found: "Published note not found.",
        forbidden: "You can only withdraw your own published notes.",
      },
      async run({ id }) {
        try {
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.posted.map((n) => n.key));
          const note = resolveRecordSlug(id.trim(), snap.posted, (n) => n.key, undefined, codes);
          if (!note) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Published note not found.",
                nextStep: "Run post.list to inspect published note keys and codes.",
              },
            };
          }
          if (snap.me && note.by !== snap.me) {
            return {
              ok: false,
              error: {
                code: "forbidden",
                field: "id",
                retryable: false,
                messageKey: "You can only withdraw your own published notes.",
                nextStep: "Sign in as the author of this note before withdrawing it.",
              },
            };
          }
          const code = codes.get(note.key) ?? shortCodeOfId(note.key, codes);
          await ops.takeDownNote(note.key);
          return { ok: true, data: { key: note.key, code, removed: true } };
        } catch (err) {
          return fail(err, "Verify note key via post.list and retry post.takeDown.");
        }
      },
    },
    setSlotTimes: {
      doc: "Set daily queue scheduling slot times in HH:MM format.",
      effect: "write",
      args: s.object({ times: s.doc(s.array(s.string(16), 24), "List of HH:MM times") }),
      ret: s.object({ times: s.array(s.string()) }),
      errs: { invalid: "Enter each time as HH:MM, like 12:00." },
      async run({ times }) {
        const cleaned = [...new Set(times.map((t) => t.trim()).filter((t) => SLOT_TIME.test(t)))].sort();
        if (cleaned.length === 0) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "times",
              retryable: false,
              messageKey: "Enter each time as HH:MM, like 12:00.",
              nextStep: "Pass at least one 24-hour HH:MM time such as 12:00 or 17:00.",
            },
          };
        }
        try {
          await ops.setSlotTimes(cleaned);
          return { ok: true, data: { times: cleaned } };
        } catch (err) {
          return fail(err, "Pass valid HH:MM times and retry post.setSlotTimes.", { code: "invalid", field: "times" });
        }
      },
    },
    refreshConnections: {
      doc: "Refresh social platform connection states and reconcile scheduled queues and receipts.",
      effect: "write",
      args: s.object({}),
      ret: s.object({ refreshed: s.boolean() }),
      async run() {
        try {
          await ops.refreshConnections();
          return { ok: true, data: { refreshed: true } };
        } catch (err) {
          return fail(err, "Check city host connectivity and retry post.refreshConnections.");
        }
      },
    },
    startAuth: {
      doc: "Start an OAuth or external sign-in flow for a social platform.",
      effect: "write",
      args: s.object({
        platform: platformSchema,
        owner: s.optional(ownerSchema),
        returnTo: s.optional(s.string(256)),
      }),
      ret: s.object({ kind: s.string(), url: s.optional(s.string()) }),
      errs: {
        forbidden: "Only the account holder can connect or disconnect this account.",
        unavailable: "This platform isn’t connected yet.",
      },
      async run({ platform, owner, returnTo }) {
        if (owner === "delegated") {
          return {
            ok: false,
            error: {
              code: "forbidden",
              field: "owner",
              retryable: false,
              messageKey: "Only the account holder can connect or disconnect this account.",
              nextStep: "Choose personal (me) or city owner instead of delegated.",
            },
          };
        }
        try {
          const res = await ops.startPlatformAuth(platform, owner, returnTo);
          return { ok: true, data: res };
        } catch (err) {
          return fail(err, "Ensure the platform publishing service is enabled on the city host.");
        }
      },
    },
    connect: {
      doc: "Connect a social platform account using credentials or a signer key.",
      effect: "write",
      args: s.object({
        platform: platformSchema,
        kind: s.text(40),
        owner: s.optional(ownerSchema),
        handle: s.optional(s.string(200)),
        secret: s.optional(s.string(500)),
        pds: s.optional(s.string(500)),
        fid: s.optional(s.string(64)),
        apiKey: s.optional(s.string(500)),
      }),
      ret: s.object({ platform: platformSchema, connected: s.boolean() }),
      errs: {
        forbidden: "Only the account holder can connect or disconnect this account.",
        unavailable: "This platform isn’t connected yet.",
      },
      async run({ platform, ...input }) {
        if (input.owner === "delegated") {
          return {
            ok: false,
            error: {
              code: "forbidden",
              field: "owner",
              retryable: false,
              messageKey: "Only the account holder can connect or disconnect this account.",
              nextStep: "Choose personal (me) or city owner instead of delegated.",
            },
          };
        }
        try {
          await ops.connectPlatform(platform, input);
          return { ok: true, data: { platform, connected: true } };
        } catch (err) {
          return fail(err, "Verify credentials and platform availability, then retry post.connect.");
        }
      },
    },
    disconnect: {
      doc: "Disconnect a personal or city social account from this device and host.",
      effect: "write",
      confirm: true,
      args: s.object({
        platform: platformSchema,
        owner: s.optional(ownerSchema),
        id: s.optional(s.string(200)),
        holder: s.optional(s.string(256)),
      }),
      ret: s.object({ platform: platformSchema, disconnected: s.boolean() }),
      errs: { forbidden: "Only the account holder can connect or disconnect this account." },
      async run({ platform, owner, id, holder }) {
        if (owner === "delegated") {
          return {
            ok: false,
            error: {
              code: "forbidden",
              field: "owner",
              retryable: false,
              messageKey: "Only the account holder can connect or disconnect this account.",
              nextStep: "Disconnect only personal or city-owned accounts.",
            },
          };
        }
        try {
          const account = owner && id ? { owner, id, ...(holder ? { holder } : {}) } : undefined;
          await ops.disconnectPlatform(platform, account);
          return { ok: true, data: { platform, disconnected: true } };
        } catch (err) {
          return fail(err, "Check platform status via post.accounts and retry post.disconnect.");
        }
      },
    },
    setGrant: {
      doc: "Share or update delegated publishing permissions for a connected social account.",
      effect: "write",
      args: s.object({
        platform: platformSchema,
        owner: ownerSchema,
        account: s.text(200),
        handle: s.optional(s.string(200)),
        name: s.optional(s.string(500)),
        shared: s.boolean(),
        members: s.array(s.string(256), 100),
        roles: s.array(roleSchema, 10),
      }),
      ret: s.object({ platform: platformSchema, account: s.string(), shared: s.boolean() }),
      errs: {
        forbidden: "Only the account holder can change team sharing.",
        invalid: "Enter a valid DID, such as did:zu:...",
      },
      async run(args) {
        if (args.owner === "delegated") {
          return {
            ok: false,
            error: {
              code: "forbidden",
              field: "owner",
              retryable: false,
              messageKey: "Only the account holder can change team sharing.",
              nextStep: "Update sharing from the account holder identity.",
            },
          };
        }
        try {
          await ops.setAccountGrant(args);
          return { ok: true, data: { platform: args.platform, account: args.account, shared: args.shared } };
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          const code: ActionErrorCode | undefined =
            msg.includes("coordinator") || msg.includes("holder") || msg.includes("Sign in")
              ? "forbidden"
              : msg.includes("DID") || msg.includes("Select")
                ? "invalid"
                : undefined;
          return fail(err, "Verify account ownership, DIDs, and roles, then retry post.setGrant.", code ? { code } : undefined);
        }
      },
    },
    revokeGrant: {
      doc: "Revoke delegated team publishing access for a connected social account.",
      effect: "write",
      confirm: true,
      args: s.object({
        platform: platformSchema,
        owner: ownerSchema,
        id: s.text(200),
        holder: s.optional(s.string(256)),
        handle: s.optional(s.string(200)),
        name: s.optional(s.string(500)),
      }),
      ret: s.object({ platform: platformSchema, id: s.string(), revoked: s.boolean() }),
      errs: { forbidden: "Only the account holder can change team sharing." },
      async run(args) {
        if (args.owner === "delegated") {
          return {
            ok: false,
            error: {
              code: "forbidden",
              field: "owner",
              retryable: false,
              messageKey: "Only the account holder can change team sharing.",
              nextStep: "Revoke sharing from the account holder identity.",
            },
          };
        }
        try {
          await ops.revokeAccountGrant(args);
          return { ok: true, data: { platform: args.platform, id: args.id, revoked: true } };
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          const code: ActionErrorCode | undefined =
            msg.includes("coordinator") || msg.includes("holder") || msg.includes("Sign in") ? "forbidden" : undefined;
          return fail(err, "Verify account ownership and retry post.revokeGrant.", code ? { code } : undefined);
        }
      },
    },
    refreshReplies: {
      doc: "Fetch recent replies from all connected social platform accounts.",
      effect: "write",
      args: s.object({ force: s.optional(s.boolean()) }),
      ret: s.object({ count: s.int() }),
      async run({ force }) {
        try {
          await ops.refreshReplies(force !== undefined ? { force } : undefined);
          const snap = await ops.readStudio();
          return { ok: true, data: { count: snap.replies.length } };
        } catch (err) {
          return fail(err, "Check platform connections and retry post.refreshReplies.");
        }
      },
    },
    sendReply: {
      doc: "Send a reply to an incoming social post comment by reply UID.",
      effect: "write",
      args: s.object({
        uid: s.doc(s.text(256), "Reply entry UID"),
        text: s.doc(s.string(5000), "Reply body text"),
        platform: s.optional(platformSchema),
        id: s.optional(s.string(200)),
        postId: s.optional(s.string(200)),
        owner: s.optional(ownerSchema),
        holder: s.optional(s.string(256)),
        account: s.optional(s.string(200)),
      }),
      ret: s.object({ uid: s.string(), sent: s.boolean() }),
      errs: {
        invalid: "Write a reply first.",
        not_found: "Reply entry not found.",
      },
      async run(args) {
        const trimmed = args.text.trim();
        if (!trimmed) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "text",
              retryable: false,
              messageKey: "Write a reply first.",
              nextStep: "Pass non-empty --text for the reply.",
            },
          };
        }
        try {
          const snap = await ops.readStudio();
          const found = snap.replies.find((r) => r.uid === args.uid);
          const entry: ReplyEntry | undefined =
            found ??
            (args.platform && args.id
              ? {
                  uid: args.uid,
                  platform: args.platform,
                  id: args.id,
                  postId: args.postId ?? "",
                  authorName: "",
                  authorHandle: "",
                  text: "",
                  at: snap.now,
                  ...(args.owner ? { owner: args.owner } : {}),
                  ...(args.holder ? { holder: args.holder } : {}),
                  ...(args.account ? { account: args.account } : {}),
                }
              : undefined);
          if (!entry) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "uid",
                retryable: false,
                messageKey: "Reply entry not found.",
                nextStep: "Run post.refreshReplies and pass a valid reply UID.",
              },
            };
          }
          await ops.sendReply(entry, trimmed);
          return { ok: true, data: { uid: entry.uid, sent: true } };
        } catch (err) {
          return fail(err, "Check platform connection and retry post.sendReply.");
        }
      },
    },
    markRepliesSeen: {
      doc: "Mark one or more incoming social replies as read locally.",
      effect: "write",
      args: s.object({ uids: s.array(s.string(256), 500) }),
      ret: s.object({ count: s.int() }),
      async run({ uids }) {
        try {
          await ops.markRepliesSeen(uids);
          return { ok: true, data: { count: uids.length } };
        } catch (err) {
          return fail(err, "Check local storage and retry post.markRepliesSeen.");
        }
      },
    },
    polish: {
      doc: "Polish or continue a post segment using the city AI service.",
      effect: "write",
      args: s.object({
        text: s.string(5000),
        mode: s.oneOf("polish", "continue"),
      }),
      ret: s.object({ text: s.string() }),
      errs: {
        invalid: "Write something first.",
        unavailable: "AI isn’t turned on in this city.",
      },
      async run({ text, mode }) {
        if (!text.trim()) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "text",
              retryable: false,
              messageKey: "Write something first.",
              nextStep: "Pass non-empty --text to polish or continue.",
            },
          };
        }
        try {
          const snap = await ops.readStudio();
          if (!snap.aiAvailable) {
            return {
              ok: false,
              error: {
                code: "unavailable",
                retryable: false,
                messageKey: "AI isn’t turned on in this city.",
                nextStep: "Enable svc.ai on the city host before calling post.polish.",
              },
            };
          }
          const out = await ops.polishSegment(text, mode);
          return { ok: true, data: { text: out } };
        } catch (err) {
          return fail(err, "Verify svc.ai availability and retry post.polish.");
        }
      },
    },
    loadTapeQuotes: {
      doc: "Extract timestamped transcript quotes from an archived audio material item.",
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
          const quotes = await ops.loadTapeQuotes(itemId);
          return { ok: true, data: { itemId, quotes } };
        } catch (err) {
          return fail(err, "Verify material item ID and retry post.loadTapeQuotes.");
        }
      },
    },
    updateMaterialPrefs: {
      doc: "Update local archive material attribution preferences.",
      effect: "write",
      args: s.object({ autoCredit: s.optional(s.boolean()) }),
      ret: s.object({ autoCredit: s.boolean() }),
      async run(args) {
        try {
          await ops.readStudio();
          await ops.updateMaterialPrefs(args);
          const snap = await ops.readStudio();
          return { ok: true, data: { autoCredit: snap.materialPrefs?.autoCredit ?? true } };
        } catch (err) {
          return fail(err, "Check local storage and retry post.updateMaterialPrefs.");
        }
      },
    },
    createFromRefs: {
      doc: "Create a post draft pre-populated from one or more archive or private material references.",
      effect: "write",
      args: s.object({
        refs: s.array(s.string(256), 40),
        eventRef: s.optional(s.string(256)),
      }),
      ret: s.object({ id: s.string(), code: s.string() }),
      async run({ refs, eventRef }) {
        try {
          await ops.readStudio();
          const id = await ops.createDraftFromRefs(refs, eventRef);
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          return { ok: true, data: { id, code: codes.get(id) ?? shortCodeOfId(id, codes) } };
        } catch (err) {
          return fail(err, "Verify material references and retry post.createFromRefs.");
        }
      },
    },
    createEventDraft: {
      doc: "Create or open a promote or recap post draft for an event.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event record ref"),
        kind: s.oneOf("promote", "recap"),
        refs: s.optional(s.array(s.string(256), 40)),
        link: s.optional(s.string(500)),
      }),
      ret: s.object({ id: s.string(), code: s.string() }),
      errs: { not_found: "This event hasn’t turned on Post." },
      async run(args) {
        try {
          const id = await ops.createEventDraft(args);
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          return { ok: true, data: { id, code: codes.get(id) ?? shortCodeOfId(id, codes) } };
        } catch (err) {
          return fail(err, "Ensure the event exists on this device and retry post.createEventDraft.", {
            code: "not_found",
            field: "event",
          });
        }
      },
    },
    splitText: {
      doc: "Split a longer note or title/body into social-sized thread segments.",
      effect: "write",
      args: s.object({
        title: s.string(200),
        text: s.string(20_000),
      }),
      ret: s.object({ segments: s.array(s.string()) }),
      errs: { invalid: "Choose an item that has text." },
      async run({ title, text }) {
        if (!text.trim()) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "text",
              retryable: false,
              messageKey: "Choose an item that has text.",
              nextStep: "Pass non-empty --text to split into thread segments.",
            },
          };
        }
        try {
          const segments = await ops.splitTextToSegments(title, text);
          return { ok: true, data: { segments } };
        } catch (err) {
          return fail(err, "Pass valid text and retry post.splitText.");
        }
      },
    },
    loadDeckChapters: {
      doc: "Extract slide-aligned chapters and quotes from an Archive Illustrated Deck material item.",
      effect: "read",
      args: s.object({
        itemId: s.doc(s.text(256), "Archive Illustrated Deck item ID"),
        preferredLang: s.optional(s.string(40)),
      }),
      ret: s.object({
        itemId: s.string(),
        chapters: s.array(deckChapterSchema),
      }),
      async run({ itemId, preferredLang }) {
        try {
          await ops.readStudio();
          const chapters = ops.loadDeckChapters ? await ops.loadDeckChapters(itemId, preferredLang) : [];
          return { ok: true, data: { itemId, chapters } };
        } catch (err) {
          return fail(err, "Verify deck item ID and retry post.loadDeckChapters.");
        }
      },
    },
    createFromDeck: {
      doc: "Convert an Archive Illustrated Deck into a structured long-form article or thread draft.",
      effect: "write",
      args: s.object({
        itemId: s.doc(s.text(256), "Archive Illustrated Deck item ID"),
        format: draftFormatSchema,
        slides: s.optional(s.array(deckSlideAttachmentSchema, 60)),
        slideTexts: s.optional(s.record(s.string(5000))),
        targets: s.optional(s.array(targetSchema, 32)),
        preferredLang: s.optional(s.string(40)),
      }),
      ret: s.object({ id: s.string(), code: s.string() }),
      async run(args) {
        try {
          await ops.readStudio();
          const numericSlideTexts: Record<number, string> = {};
          if (args.slideTexts) {
            for (const [k, v] of Object.entries(args.slideTexts)) {
              const page = Number.parseInt(k, 10);
              if (Number.isFinite(page) && page > 0 && typeof v === "string") {
                numericSlideTexts[page] = v;
              }
            }
          }
          if (!ops.createDraftFromDeck) {
            const id = await ops.createDraftFromRefs([args.itemId]);
            const snap = await ops.readStudio();
            const codes = recordCodeMap(snap.drafts.map((d) => d.id));
            return { ok: true, data: { id, code: codes.get(id) ?? shortCodeOfId(id, codes) } };
          }
          const id = await ops.createDraftFromDeck({
            itemId: args.itemId,
            format: args.format,
            ...(args.slides ? { slides: args.slides } : {}),
            ...(Object.keys(numericSlideTexts).length > 0 ? { slideTexts: numericSlideTexts } : {}),
            ...(args.targets ? { targets: args.targets } : {}),
            ...(args.preferredLang ? { preferredLang: args.preferredLang } : {}),
          });
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          return { ok: true, data: { id, code: codes.get(id) ?? shortCodeOfId(id, codes) } };
        } catch (err) {
          return fail(err, "Verify Illustrated Deck material ID and retry post.createFromDeck.");
        }
      },
    },
    stageMedia: {
      doc: "Stage all images in a draft onto the city social media endpoint for rich-HTML clipboard paste.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Draft short code or ID"),
      }),
      ret: s.object({
        id: s.string(),
        urls: s.record(s.string()),
      }),
      errs: { not_found: "Couldn’t find this draft." },
      async run({ id }) {
        try {
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          const draft = resolveDraft(id, snap.drafts, codes);
          if (!draft) return notFoundDraft();
          const urls = ops.stageDraftMedia ? await ops.stageDraftMedia(draft.id) : {};
          return { ok: true, data: { id: draft.id, urls } };
        } catch (err) {
          return fail(err, "Run post.list to verify draft ID, then retry post.stageMedia.");
        }
      },
    },
    recordManualPublish: {
      doc: "Record a signed post/note receipt after pasting an article or post directly on an external platform.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Draft short code or ID"),
        platform: platformSchema,
        url: s.string(2000),
        handle: s.optional(s.string(200)),
        owner: s.optional(ownerSchema),
      }),
      ret: s.object({ key: s.string() }),
      errs: { not_found: "Couldn’t find this draft." },
      async run(args) {
        try {
          const snap = await ops.readStudio();
          const codes = recordCodeMap(snap.drafts.map((d) => d.id));
          const draft = resolveDraft(args.id, snap.drafts, codes);
          if (!draft) return notFoundDraft();
          const key = ops.recordManualPublish
            ? await ops.recordManualPublish({
                draftId: draft.id,
                platform: args.platform,
                url: args.url,
                ...(args.handle ? { handle: args.handle } : {}),
                ...(args.owner ? { owner: args.owner } : {}),
              })
            : draft.id;
          return { ok: true, data: { key } };
        } catch (err) {
          return fail(err, "Verify draft ID and URL, then retry post.recordManualPublish.");
        }
      },
    },
    readFile: {
      doc: "Read raw bytes of an archive or local file blob by CID.",
      effect: "read",
      args: s.object({ cid: s.doc(s.text(200), "Blob CID") }),
      ret: s.object({ cid: s.string(), bytes: s.optional(s.bytes(64 * 1024 * 1024)) }),
      async run({ cid }) {
        try {
          const bytes = ops.readMaterialFile ? await ops.readMaterialFile(cid) : undefined;
          return { ok: true, data: { cid, ...(bytes ? { bytes } : {}) } };
        } catch (err) {
          return fail(err, "Verify blob CID and retry post.readFile.");
        }
      },
    },
  });
}

export type PostCommands = ReturnType<typeof postCommands>;
