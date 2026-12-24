import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type CommandConfirm,
  type CommandEffect,
  type CommandEnv,
  type CreatorCredits,
  creatorFields,
  defineCommands,
  type NextStepResolver,
  paginateEventItems as paginateItems,
  RECAP_SUBTITLE_MAX,
  recordCodeMap,
  resolveRecordSlug,
  type Schema,
  s,
  shortCodeOfId,
  type TapeQuote,
  withInteraction,
} from "@pol/app-kit";
import {
  type AdoptPostDeliverableInput,
  type AdoptPostDeliverableResult,
  adoptedPostDeliverable,
  adoptPostDeliverable,
  adoptPostDeliverableArgs,
  type InspectPostDeliverableInput,
  type InspectPostDeliverableResult,
  inspectedPostDeliverable,
  inspectPostDeliverable,
  inspectPostDeliverableArgs,
  type PostDeliverableCtx,
} from "./adopt.ts";
import { draftHasArticleContent } from "./article.ts";
import { ARTICLE_TARGET_ERROR, isRecapDraft, supportsDraft } from "./bridge-pairs.ts";
import { eligibleEditions, prepareEditions, targetEntities } from "./edition-lock.ts";
import type {
  AccountOwner,
  ConnectPlatformInput,
  CreateDeckDraftInput,
  DraftTarget,
  EventDraftInput,
  MaterialPrefs,
  MediaAttachment,
  MediaOrigin,
  PlatformStatus,
  PostDeckChapter,
  PostDraft,
  PostRelations,
  PostSnapshot,
  PublishOutcome,
  RecordManualPublishInput,
  ReplyEntry,
  SetAccountGrantInput,
  SocialPlatform,
  UpsertExternalReceiptInput,
} from "./model.ts";
import { ARTICLE_BLOCK_LIMIT, isImportableArticleMaterial, relationsOf, resolvedMaterialWorkKind, updatedCredits } from "./model.ts";
import { draftCommand, draftReceipt, type XDraftReceipt, type XDraftRequest } from "./x-draft.ts";

const relationFields = {
  ...creatorFields,
  event: s.optional(s.doc(s.string(600), "Reference to the event linked to this post. On update, pass an empty string to unlink.")),
  from: s.optional(s.doc(s.array(s.string(600), 40), "Up to 40 source material references")),
};

const hiddenRelationFields = {
  creator: { control: "hidden" },
  contributor: { control: "hidden" },
  agent: { control: "hidden" },
  creditText: { control: "hidden" },
  translator: { control: "hidden" },
  event: { control: "hidden" },
  from: { control: "hidden" },
} as const;

interface PostCommandOps {
  saveXDraft?(input: XDraftRequest): Promise<XDraftReceipt>;
  readStudio(): Promise<PostSnapshot>;
  matchesRecap?(draft: PostDraft, job: string, version: string): boolean;
  createDraft(
    initialText?: string | readonly string[],
    scheduledAt?: number,
    targets?: readonly DraftTarget[],
    relations?: PostRelations,
    media?: MediaAttachment,
    format?: "short" | "article",
  ): Promise<string>;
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
  setCredits(key: string, credits: CreatorCredits): Promise<void>;
  refreshConnections(): Promise<void>;
  syncRecaps(
    job?: string,
    edition?: string,
    wait?: boolean,
    decision?: { choice: "keep" | "apply"; base: string },
  ): Promise<{ draftId?: string }>;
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
  polishSegment(text: string, mode: "polish" | "continue" | "article"): Promise<string>;
  polishArticle?(draftId: string): Promise<PostDraft>;
  loadTapeQuotes(itemId: string): Promise<readonly TapeQuote[]>;
  updateMaterialPrefs(patch: Partial<MaterialPrefs>): Promise<void>;
  createDraftFromRefs(refs: readonly string[], eventRef?: string): Promise<string>;
  createEventDraft(input: EventDraftInput): Promise<string>;
  splitTextToSegments(title: string, text: string): Promise<readonly string[]>;
  loadDeckChapters?(itemId: string, preferredLang?: string): Promise<readonly PostDeckChapter[]>;
  createDraftFromDeck?(input: CreateDeckDraftInput): Promise<string>;
  stageDraftMedia?(draftId: string): Promise<Readonly<Record<string, string>>>;
  recordManualPublish?(input: RecordManualPublishInput): Promise<string>;
  upsertExternalReceipt?(input: UpsertExternalReceiptInput): Promise<{ readonly noteKey: string; readonly receiptCount: number }>;
  readMaterialFile?(cid: string): Promise<Uint8Array | undefined>;
  pushXArticleDraft?(
    draftId: string,
    target?: DraftTarget,
  ): Promise<{ readonly id: string; readonly url: string; readonly handle?: string }>;
  inspectDeliverable?(args: InspectPostDeliverableInput): ActionOutcome<InspectPostDeliverableResult>;
  adoptDeliverable?(args: AdoptPostDeliverableInput): Promise<ActionOutcome<AdoptPostDeliverableResult>>;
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
  fromRef: s.optional(s.string(600)),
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
const editionFields = {
  format: s.optional(draftFormatSchema),
  workKind: s.optional(s.oneOf("replay", "recap", "article", "transcript", "text")),
  lang: s.optional(s.doc(s.string(35), "Language of the saved draft, when known")),
  title: s.optional(s.string()),
};
const recapCheck = {
  recapJob: s.optional(s.doc(s.text(160), "Require the current personal delivery job and its recapVersion, with no unresolved revision")),
  recapVersion: s.optional(s.doc(s.text(64), "Source recap ID paired with recapJob")),
};

const articleBlockSchema = s.object({
  id: s.string(120),
  kind: s.oneOf("heading", "paragraph", "quote", "image", "divider"),
  text: s.optional(s.string(25_000)),
  html: s.optional(s.string(25_000)),
  level: s.optional(s.int()),
  media: s.optional(mediaAttachmentSchema),
  cover: s.optional(s.boolean()),
  gallery: s.optional(s.array(mediaAttachmentSchema, 4)),
  width: s.optional(s.oneOf("column", "wide")),
  caption: s.optional(s.string(400)),
  cite: s.optional(s.string(200)),
  slide: s.optional(s.int()),
  timeLabel: s.optional(s.string(32)),
});

const deckSlideAttachmentSchema = s.object({
  page: s.int(),
  media: mediaAttachmentSchema,
});

const deckChapterSchema = s.object({
  articleRef: s.optional(s.text(600)),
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

const savedDraftFields = {
  editionSource: s.optional(s.string(600)),
  transcriptSlides: s.optional(s.int()),
  ...editionFields,
  subtitle: s.optional(s.string(RECAP_SUBTITLE_MAX)),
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
  outcomes: s.optional(s.array(outcomeSchema)),
  submitted: s.optional(s.boolean()),
  withdrawn: s.optional(s.boolean()),
  ...relationFields,
};

const targetEditionSchema = s.object({
  platform: platformSchema,
  owner: ownerSchema,
  holder: s.optional(s.text(256)),
  account: s.text(200),
  handle: s.optional(s.text(256)),
  draftId: s.text(128),
  lang: s.text(35),
  updatedAt: s.int(),
});

type ErrorMapper = (err: unknown) => { readonly code?: ActionErrorCode; readonly field?: string } | undefined;

function fail(err: unknown, nextStep: string, overrides?: { readonly code?: ActionErrorCode; readonly field?: string }): ErrOutcome {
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

function notFoundDraft(): ErrOutcome {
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

function delegatedDenied(messageKey: string, nextStep: string): ErrOutcome {
  return { ok: false, error: { code: "forbidden", field: "owner", retryable: false, messageKey, nextStep } };
}

function unsupportedTarget(draft: PostDraft, snap?: PostSnapshot): ErrOutcome | undefined {
  const materials = snap ? [...(snap.archiveMaterials ?? []), ...(snap.privateMaterials ?? [])] : undefined;
  if (draft.targets.every((target) => supportsDraft(draft, target.platform, materials))) return;
  return {
    ok: false,
    error: {
      code: "invalid",
      field: "targets",
      messageKey: ARTICLE_TARGET_ERROR,
      retryable: false,
      nextStep: "Select an article destination in ZuPost or choose an X account for direct publication.",
    },
  };
}

function resolveDraft(target: string, drafts: readonly PostDraft[], codes: ReadonlyMap<string, string>): PostDraft | undefined {
  const trimmed = target.trim();
  return trimmed ? resolveRecordSlug(trimmed, drafts, (d) => d.id, undefined, codes) : undefined;
}

function preview(text: string, query: string): string {
  if (!query) return text.slice(0, 500);
  const at = text.toLowerCase().indexOf(query);
  if (at < 0) return "";
  const start = Math.max(0, at - 48);
  return text.slice(start, start + 500);
}

function draftEdition(draft: PostDraft) {
  const workKind = draft.workKind ?? (draft.lang && isRecapDraft(draft) ? "recap" : undefined);
  return {
    ...(draft.format ? { format: draft.format } : {}),
    ...(workKind ? { workKind } : {}),
    ...(draft.lang ? { lang: draft.lang } : {}),
    ...(draft.title ? { title: draft.title } : {}),
  };
}

function summarizeDraft(draft: PostDraft, codes: ReadonlyMap<string, string>, query = "") {
  const articlePreview =
    draft.format === "article"
      ? [draft.title?.trim(), draft.subtitle?.trim(), draft.lead?.trim(), ...(draft.blocks ?? []).map((b) => b.text?.trim())]
          .filter(Boolean)
          .join("\n\n")
      : "";
  return {
    id: draft.id,
    code: codes.get(draft.id) ?? shortCodeOfId(draft.id, codes),
    ...draftEdition(draft),
    text: preview(
      articlePreview ||
        draft.segments
          .map((seg) => seg.text.trim())
          .filter(Boolean)
          .join("\n\n"),
      query,
    ),
    segmentCount: draft.format === "article" ? Math.max(1, draft.blocks?.length ?? 1) : draft.segments.length,
    targets: draft.targets,
    pinned: draft.pinned,
    ...(draft.scheduledAt !== undefined ? { scheduledAt: draft.scheduledAt } : {}),
    updatedAt: draft.updatedAt,
    ...relationsOf(draft),
  };
}

function serializePlatform(p: PlatformStatus, snap: PostSnapshot) {
  return {
    platform: p.platform,
    available: p.available,
    known: p.known,
    ...(p.trouble ? { trouble: p.trouble } : {}),
    connected: p.connected,
    broken: p.broken,
    queued: p.queued,
    accounts: p.accounts.map((a) => ({
      id: a.id,
      handle: a.handle,
      name: a.name,
      owner: a.owner,
      entityIds: targetEntities(snap, { platform: a.platform, owner: a.owner, account: a.id, ...(a.holder ? { holder: a.holder } : {}) }),
      ...(a.holder ? { holder: a.holder } : {}),
      ...(a.shared ? { shared: true } : {}),
      broken: a.broken,
    })),
  };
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

export const settingsCommands = ["accounts", "setSlotTimes", "updateMaterialPrefs"] as const satisfies readonly (keyof ReturnType<
  typeof postCommands
>)[];

function postDeliverableDefs(ops: {
  readonly inspectDeliverable?: (input: InspectPostDeliverableInput) => ActionOutcome<InspectPostDeliverableResult>;
  readonly adoptDeliverable?: (input: AdoptPostDeliverableInput) => Promise<ActionOutcome<AdoptPostDeliverableResult>>;
  readonly getCtx?: () => PostDeliverableCtx;
}) {
  return {
    inspectDeliverable: cmd({
      doc: "Inspect an Assistant deliverable before saving it as a Post draft or city note.",
      effect: "read",
      args: inspectPostDeliverableArgs,
      ret: inspectedPostDeliverable,
      run: async (args: InspectPostDeliverableInput) =>
        ops.inspectDeliverable ? ops.inspectDeliverable(args) : inspectPostDeliverable(args),
    }),
    adoptDeliverable: cmd({
      doc: "Save an Assistant deliverable as a local Post draft or signed post/note record.",
      effect: "write",
      args: adoptPostDeliverableArgs,
      ret: adoptedPostDeliverable,
      async run(args: AdoptPostDeliverableInput) {
        if (ops.adoptDeliverable) return ops.adoptDeliverable(args);
        if (ops.getCtx) return adoptPostDeliverable(ops.getCtx(), args);
        return {
          ok: false,
          error: {
            code: "unavailable",
            retryable: true,
            messageKey: "Post studio is unavailable.",
            nextStep: "Open Post studio and retry post.adoptDeliverable.",
          },
        };
      },
    }),
  };
}

export function postDeliverableCommands(ops: Parameters<typeof postDeliverableDefs>[0]) {
  const defs = postDeliverableDefs(ops);
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export function postCommands(ops: PostCommandOps) {
  const guard = async <T>(nextStep: string, fn: () => Promise<ActionOutcome<T>>, classify?: ErrorMapper): Promise<ActionOutcome<T>> => {
    try {
      return await fn();
    } catch (err) {
      return fail(err, nextStep, classify?.(err));
    }
  };

  const withDraft = <T>(
    rawId: string,
    nextStep: string,
    fn: (draft: PostDraft, code: string, snap: PostSnapshot) => Promise<ActionOutcome<T>>,
    classify?: ErrorMapper,
  ): Promise<ActionOutcome<T>> =>
    guard(
      nextStep,
      async () => {
        const snap = await ops.readStudio();
        const codes = recordCodeMap(snap.drafts.map((d) => d.id));
        const draft = resolveDraft(rawId, snap.drafts, codes);
        if (!draft) return notFoundDraft();
        return fn(draft, codes.get(draft.id) ?? shortCodeOfId(draft.id, codes), snap);
      },
      classify,
    );

  const withPublication = <T>(
    id: string,
    save: (key: string) => Promise<void>,
    result: (key: string, code: string) => T,
  ): Promise<ActionOutcome<T>> =>
    guard("Verify the published note key via post.list.", async () => {
      const snap = await ops.readStudio();
      const codes = recordCodeMap(snap.posted.map((n) => n.key));
      const note = resolveRecordSlug(id.trim(), snap.posted, (n) => n.key, undefined, codes);
      if (!note || !snap.me || note.by !== snap.me) {
        return {
          ok: false,
          error: {
            code: note ? "forbidden" : "not_found",
            field: "id",
            retryable: false,
            messageKey: note ? "You can only change your own published notes." : "Published note not found.",
            nextStep: "Sign in as the publisher and run post.list to check the note key.",
          },
        };
      }
      await save(note.key);
      return { ok: true, data: result(note.key, codes.get(note.key) ?? shortCodeOfId(note.key, codes)) };
    });

  const created = async (id: string): Promise<{ readonly id: string; readonly code: string }> => {
    const snap = await ops.readStudio();
    const codes = recordCodeMap(snap.drafts.map((d) => d.id));
    return { id, code: codes.get(id) ?? shortCodeOfId(id, codes) };
  };

  const defs = {
    list: cmd({
      doc: "List local drafts by edition, published receipts and scheduling slots. Use post.show to inspect a draft.",
      effect: "read",
      args: s.object({
        query: s.optional(s.doc(s.string(256), "Filter by draft or published post text")),
        scheduledOnly: s.optional(s.doc(s.boolean(), "Only include scheduled drafts")),
        limit: s.optional(s.doc(s.int(), "Maximum number of drafts and published posts to return")),
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        me: s.optional(s.string()),
        drafts: s.array(
          s.object({
            id: s.string(),
            code: s.string(),
            ...editionFields,
            text: s.string(),
            ...relationFields,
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
            ...relationFields,
            receiptCount: s.int(),
          }),
        ),
        slotTimes: s.array(s.string()),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check local device storage and retry post.list.", async () => {
          const snap = await ops.readStudio();
          const draftCodes = recordCodeMap(snap.drafts.map((d) => d.id));
          const noteCodes = recordCodeMap(snap.posted.map((n) => n.key));
          const rawDrafts = args.scheduledOnly ? snap.drafts.filter((d) => d.scheduledAt !== undefined) : snap.drafts;
          const query = args.query?.trim().toLowerCase() ?? "";
          const allDrafts = rawDrafts.map((d) => summarizeDraft(d, draftCodes, query)).filter((d) => !query || d.text);
          const allPosted = snap.posted
            .map((n) => ({
              key: n.key,
              code: noteCodes.get(n.key) ?? shortCodeOfId(n.key, noteCodes),
              by: n.by,
              at: n.at,
              pending: n.pending,
              text: preview(n.segments.join("\n\n"), query),
              receiptCount: n.receipts.length,
              ...relationsOf(n),
            }))
            .filter((n) => !query || n.text);
          const win = multiPageWindow([allDrafts.length, allPosted.length], args.limit, args.cursor);
          return {
            ok: true,
            data: {
              ...(snap.me ? { me: snap.me } : {}),
              drafts: win.active ? allDrafts.slice(win.start, win.end) : allDrafts,
              posted: win.active ? allPosted.slice(win.start, win.end) : allPosted,
              slotTimes: snap.slotTimes,
              ...(win.nextCursor !== undefined ? { nextCursor: win.nextCursor } : {}),
            },
          };
        }),
    }),
    prepareEditions: cmd({
      doc: "Check one saved edition per connected account. Use post.show for editionIds and updatedAt, and post.accounts for identities. Returns draft snapshots for ZuPost review without writing, scheduling or publishing.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(128), "Source draft ID or short code"),
        updatedAt: s.doc(s.int(), "Source revision from post.show"),
        entityId: s.optional(s.doc(s.text(600), "Publishing identity for accounts shared across workspaces")),
        limit: s.optional(s.doc(s.int(), "Maximum number of saved drafts per page. Each draft includes all its account assignments.")),
        cursor: CURSOR_ARG,
        targetEditions: s.doc(
          s.array(targetEditionSchema, 32),
          "One entry per selected target. Use each edition’s exact ID, language (und if unknown) and updatedAt. Leave empty when choosing browser accounts in ZuPost.",
        ),
      }),
      ret: s.object({
        entityId: s.optional(s.string()),
        owner: s.optional(ownerSchema),
        editionIds: s.array(s.string()),
        targetEditions: s.array(targetEditionSchema),
        drafts: s.array(s.object({ id: s.string(), ...savedDraftFields })),
        nextCursor: s.optional(s.string()),
      }),
      errs: { not_found: "Couldn’t find this draft.", invalid: "Review the accounts and saved editions." },
      run: (args) =>
        withDraft(
          args.id,
          "Run post.show and post.accounts to review the current versions and accounts.",
          async (draft, _code, snap) => {
            const plan = prepareEditions(draft, snap, args);
            const page = paginateItems(plan.drafts, args.limit, args.cursor, (d) => d.id);
            const editionIds = page.items.map((d) => d.id);
            return {
              ok: true,
              data: {
                ...plan,
                drafts: page.items,
                editionIds,
                targetEditions: plan.targetEditions.filter((target) => editionIds.includes(target.draftId)),
                ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
              },
            };
          },
          () => ({ code: "invalid", field: "targetEditions" }),
        ),
    }),
    show: cmd({
      doc: "Inspect a local draft by ID or short code, including ordered article blocks, images and targets. This does not reopen platform drafts.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(128), "Draft short code or ID"),
        ...recapCheck,
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        ...recapCheck,
        ...savedDraftFields,
        editionIds: s.optional(s.array(s.string())),
        nextCursor: s.optional(s.string()),
      }),
      errs: { not_found: "Couldn’t find this draft." },
      run: ({ id, limit, cursor, recapJob, recapVersion }) =>
        withDraft(id, "Run post.list to inspect draft IDs, then retry post.show.", async (draft, code, snap) => {
          if (
            (recapJob !== undefined || recapVersion !== undefined) &&
            (!recapJob || !recapVersion || id !== draft.id || !ops.matchesRecap?.(draft, recapJob, recapVersion))
          )
            return notFoundDraft();
          const lengths = [
            draft.segments.length,
            draft.targets.length,
            ...(draft.blocks ? [draft.blocks.length] : []),
            ...(draft.from ? [draft.from.length] : []),
          ];
          const win = multiPageWindow(lengths, limit, cursor);
          return {
            ok: true,
            data: {
              ...draft,
              ...draftEdition(draft),
              ...(draft.format === "article" ? { editionIds: eligibleEditions(draft, snap).map((d) => d.id) } : {}),
              ...(recapJob && recapVersion ? { recapJob, recapVersion } : {}),
              code,
              ...(win.active
                ? {
                    segments: draft.segments.slice(win.start, win.end),
                    targets: draft.targets.slice(win.start, win.end),
                    ...(draft.blocks ? { blocks: draft.blocks.slice(win.start, win.end) } : {}),
                    ...(draft.from ? { from: draft.from.slice(win.start, win.end) } : {}),
                  }
                : {}),
              ...(win.nextCursor !== undefined ? { nextCursor: win.nextCursor } : {}),
            },
          };
        }),
    }),
    accounts: cmd({
      doc: "Inspect Post service accounts and AI availability. ZuPost browser sessions are separate. Check known and trouble before choosing a target.",
      effect: "read",
      args: s.object({
        platform: s.optional(s.doc(platformSchema, "Show only accounts on this platform")),
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        me: s.optional(s.string()),
        aiAvailable: s.boolean(),
        platforms: s.array(
          s.object({
            platform: platformSchema,
            available: s.boolean(),
            known: s.doc(s.boolean(), "A connection check succeeded at least once"),
            trouble: s.optional(s.doc(s.string(), "The latest check failed. Account details may be stale.")),
            connected: s.boolean(),
            broken: s.boolean(),
            queued: s.int(),
            accounts: s.array(
              s.object({
                id: s.string(),
                handle: s.string(),
                name: s.string(),
                owner: ownerSchema,
                entityIds: s.array(s.string()),
                holder: s.optional(s.string()),
                shared: s.optional(s.boolean()),
                broken: s.boolean(),
              }),
            ),
          }),
        ),
        nextCursor: s.optional(s.string()),
      }),
      run: ({ platform, limit, cursor }) =>
        guard("Check local device state and retry post.accounts.", async () => {
          const snap = await ops.readStudio();
          const list = (platform ? snap.platforms.filter((p) => p.platform === platform) : snap.platforms).map((p) =>
            serializePlatform(p, snap),
          );
          const page = paginateItems(list, limit === undefined ? undefined : Math.max(1, limit), cursor, (p) => p.platform);
          return {
            ok: true,
            data: {
              ...(snap.me ? { me: snap.me } : {}),
              aiAvailable: snap.aiAvailable,
              platforms: page.items,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    create: cmd({
      doc: "Create a new multi-platform post draft.",
      effect: "write",
      args: withInteraction(
        s.object({
          media: s.optional(s.doc(mediaAttachmentSchema, "A stored attachment for the first segment.")),
          format: s.optional(s.doc(draftFormatSchema, "Choose a short post or an article")),
          ...relationFields,
          text: s.optional(s.doc(s.string(5000), "Initial post text, up to 5,000 characters. Ignored when segments are supplied.")),
          segments: s.optional(s.doc(s.array(s.string(5000), 25), "Up to 25 thread entries in order, each up to 5,000 characters")),
          scheduledAt: s.optional(s.doc(s.int(), "Planned publication time as a Unix timestamp in milliseconds")),
          targets: s.optional(
            s.doc(s.array(targetSchema, 32), "Up to 32 publishing targets with platform, owner, account ID and optional holder DID"),
          ),
        }),
        {
          action: "save",
          previewKind: "editorial",
          submitLabel: "Save Draft",
          receiptRoute: "/post?draft={id}",
          receiptLinkLabel: "Open in Post",
          editorial: {
            bodyField: "text",
          },
          fields: {
            text: { control: "textarea", maxLength: 5000, label: "Text" },
            format: { control: "slots", choiceLabels: { short: "Short Post", article: "Article" }, label: "Format" },
            scheduledAt: { control: "datetime", label: "Schedule" },
            segments: { control: "hidden" },
            targets: { control: "hidden" },
            media: { control: "hidden" },
            ...hiddenRelationFields,
          },
        },
      ),
      ret: s.object({ id: s.string(), code: s.string() }),
      run: (args) =>
        guard("Check local device storage and retry post.create.", async () => {
          await ops.readStudio();
          const relations = { ...relationsOf(args), ...updatedCredits({}, args) };
          const id = await ops.createDraft(
            args.segments ?? args.text ?? "",
            args.scheduledAt,
            args.targets,
            relations,
            args.media,
            args.format,
          );
          return { ok: true, data: await created(id) };
        }),
    }),
    update: cmd({
      doc: "Update text segments, targets, or formatting fields on an existing post draft.",
      effect: "write",
      args: withInteraction(
        s.object({
          id: s.doc(s.text(128), "Draft short code or ID"),
          format: s.optional(s.doc(draftFormatSchema, "Use short for a thread or article for a long-form post")),
          editionSource: s.optional(s.doc(s.text(600), "Source work reference of an imported article. Must match from and lang.")),
          lang: s.optional(s.doc(s.text(35), "Exact language of this source edition, as listed in Archive")),
          title: s.optional(s.doc(s.string(300), "Article title, up to 300 characters")),
          subtitle: s.optional(s.doc(s.string(RECAP_SUBTITLE_MAX), "Short article subtitle, separate from the opening paragraph")),
          lead: s.optional(s.doc(s.string(2000), "Article introduction, up to 2,000 characters")),
          blocks: s.optional(
            s.doc(
              s.array(articleBlockSchema, ARTICLE_BLOCK_LIMIT),
              `Up to ${ARTICLE_BLOCK_LIMIT} article blocks in order, each with an ID and a content type`,
            ),
          ),
          segments: s.optional(s.doc(s.array(segmentSchema, 25), "Up to 25 thread entries, each with an ID, text and a media list")),
          targets: s.optional(
            s.doc(s.array(targetSchema, 32), "Up to 32 publishing targets with platform, owner, account ID and optional holder DID"),
          ),
          channel: s.optional(s.doc(s.string(80), "Farcaster channel identifier, up to 80 characters")),
          insDark: s.optional(s.doc(s.boolean(), "Use a dark Instagram slide background")),
          insTheme: s.optional(s.doc(insThemeSchema, "Color theme for Instagram slides")),
          insCover: s.optional(s.doc(s.boolean(), "Include a cover slide in the Instagram carousel")),
          insFrame: s.optional(s.doc(insFrameSchema, "Use matte to fit images inside a frame or crop to fill the slide")),
          xNumbered: s.optional(s.doc(s.boolean(), "Number the posts in the X thread")),
          caption: s.optional(s.doc(s.string(5000), "Custom Instagram caption, up to 5,000 characters")),
          tag: s.optional(s.doc(s.string(80), "Draft label, up to 80 characters")),
          pinned: s.optional(s.doc(s.boolean(), "Pin the draft in the draft list")),
          scheduledAt: s.optional(s.doc(s.int(), "Planned publication time as a Unix timestamp in milliseconds")),
          ...relationFields,
          clearCredits: s.optional(s.doc(s.boolean(), "Clear all previous credits before applying the supplied credits")),
          outcomes: s.optional(
            s.doc(s.array(outcomeSchema, 32), "Up to 32 per-account delivery results with state and optional error or progress"),
          ),
          submitted: s.optional(s.doc(s.boolean(), "Mark the scheduled draft as submitted for delivery")),
          withdrawn: s.optional(s.doc(s.boolean(), "Mark the draft as withdrawn from scheduled delivery")),
        }),
        {
          action: "save",
          previewKind: "editorial",
          submitLabel: "Save Draft",
          receiptRoute: "/post?draft={id}",
          receiptLinkLabel: "Open in Post",
          editorial: {
            titleField: "title",
            subtitleField: "subtitle",
            bodyField: "lead",
            langField: "lang",
          },
          fields: {
            title: { control: "text", maxLength: 300, label: "Title" },
            subtitle: { control: "text", maxLength: RECAP_SUBTITLE_MAX, label: "Subtitle" },
            lead: { control: "textarea", maxLength: 2000, label: "Summary" },
            lang: { control: "text", maxLength: 35, label: "Language" },
            caption: { control: "textarea", maxLength: 5000, label: "Caption" },
            id: { control: "hidden" },
            format: { control: "hidden" },
            editionSource: { control: "hidden" },
            blocks: { control: "hidden" },
            segments: { control: "hidden" },
            targets: { control: "hidden" },
            channel: { control: "hidden" },
            insDark: { control: "hidden" },
            insTheme: { control: "hidden" },
            insCover: { control: "hidden" },
            insFrame: { control: "hidden" },
            xNumbered: { control: "hidden" },
            tag: { control: "hidden" },
            pinned: { control: "hidden" },
            scheduledAt: { control: "hidden" },
            clearCredits: { control: "hidden" },
            outcomes: { control: "hidden" },
            submitted: { control: "hidden" },
            withdrawn: { control: "hidden" },
            ...hiddenRelationFields,
          },
        },
      ),
      ret: s.object({ id: s.string(), code: s.string(), updated: s.boolean() }),
      errs: { not_found: "Couldn’t find this draft." },
      run: (args) =>
        withDraft(args.id, "Run post.list to verify the draft ID, then retry post.update.", async (existing, code, snap) => {
          let importedEdition: { lang?: string; editionSource?: string; workKind?: "article" | "recap" } = {};
          if (args.editionSource !== undefined || args.lang !== undefined) {
            const fromList = args.from ?? existing.from ?? [];
            const targetSource = args.editionSource ?? existing.editionSource;
            const targetLang = (args.lang ?? existing.lang)?.trim() ?? "";
            const validLang = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(targetLang);
            const sourceChanged = Boolean(existing.editionSource && targetSource !== existing.editionSource);
            if (!targetSource || !validLang || sourceChanged || !fromList.includes(targetSource)) {
              return fail(
                new Error("Check the source and language of the imported article."),
                "Choose an available edition from Archive.",
                { code: "invalid", field: "editionSource" },
              );
            }
            const item = [...(snap.archiveMaterials ?? []), ...(snap.privateMaterials ?? [])].find((m) => m.ref === targetSource);
            const entry = (item?.article?.articles ?? item?.deck?.articles ?? []).find((e) => e.lang.trim() === targetLang);
            const siblingDraft = targetSource === existing.id || snap.drafts.some((d) => d.id === targetSource);
            if (item && isImportableArticleMaterial(item) && (args.format ?? existing.format) === "article") {
              importedEdition = {
                lang: entry ? entry.lang.trim() : targetLang,
                editionSource: item.ref,
                workKind: resolvedMaterialWorkKind(item) === "article" ? "article" : "recap",
              };
            } else if (!item && siblingDraft) {
              importedEdition = {
                lang: targetLang,
                editionSource: targetSource,
              };
            } else {
              return fail(
                new Error("Check the source and language of the imported article."),
                "Choose an available edition from Archive.",
                { code: "invalid", field: "editionSource" },
              );
            }
          }
          const {
            creator: _creator,
            creditText: _creditText,
            contributor: _contributor,
            translator: _translator,
            agent: _agent,
            ...withoutCredits
          } = existing;
          const next: PostDraft = {
            ...withoutCredits,
            ...importedEdition,
            ...updatedCredits(args.clearCredits ? {} : existing, args),
            ...(args.format !== undefined ? { format: args.format } : {}),
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.subtitle !== undefined ? { subtitle: args.subtitle } : {}),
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
          return { ok: true, data: { id: existing.id, code, updated: true } };
        }),
    }),
    duplicate: cmd({
      doc: "Duplicate an existing post draft into a fresh unscheduled copy.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string() }),
      errs: { not_found: "Couldn’t find this draft." },
      run: ({ id }) =>
        withDraft(id, "Run post.list to inspect draft IDs, then retry post.duplicate.", async (draft) => ({
          ok: true,
          data: await created(await ops.duplicateDraft(draft.id)),
        })),
    }),
    togglePin: cmd({
      doc: "Pin or unpin a post draft at the top of the local draft list.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string(), pinned: s.boolean() }),
      errs: { not_found: "Couldn’t find this draft." },
      run: ({ id }) =>
        withDraft(id, "Run post.list to inspect draft IDs, then retry post.togglePin.", async (draft, code) => {
          await ops.togglePinDraft(draft.id);
          return { ok: true, data: { id: draft.id, code, pinned: !draft.pinned } };
        }),
    }),
    remove: cmd({
      doc: "Delete a local post draft by short code or ID.",
      effect: "write",
      confirm: true,
      args: s.object({ id: s.doc(s.text(128), "Draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string(), removed: s.boolean() }),
      errs: { not_found: "Couldn’t find this draft." },
      run: ({ id }) =>
        withDraft(id, "Run post.list to inspect draft IDs, then retry post.remove.", async (draft, code) => {
          await ops.deleteDraft(draft.id);
          return { ok: true, data: { id: draft.id, code, removed: true } };
        }),
    }),
    uploadMedia: cmd({
      doc: "Store raw image, audio or video bytes in local device storage and return a media attachment reference.",
      effect: "write",
      args: s.object({
        bytes: s.doc(s.bytes(64 * 1024 * 1024), "Raw image, audio or video bytes"),
        mime: s.doc(s.text(80), "Media MIME type (image/*, audio/* or video/*)"),
        alt: s.optional(s.doc(s.string(1000), "Accessible description of the media, up to 1,000 characters")),
        origin: s.optional(s.doc(mediaOriginSchema, "Source of the media file, from Archive, the personal Pod or this device")),
        fromRef: s.optional(s.doc(s.string(256), "Source material reference for the attachment")),
        posterCid: s.optional(s.doc(s.string(200), "CID of the video preview image")),
        posterMime: s.optional(s.doc(s.string(80), "MIME type of the video preview image")),
        durationMs: s.optional(s.doc(s.number(), "Playback duration in milliseconds")),
        width: s.optional(s.doc(s.number(), "Media width in pixels")),
        height: s.optional(s.doc(s.number(), "Media height in pixels")),
        size: s.optional(s.doc(s.number(), "Media file size in bytes")),
      }),
      ret: mediaAttachmentSchema,
      run: (args) =>
        guard("Ensure media MIME is image/*, audio/* or video/* within size limits and retry post.uploadMedia.", async () => {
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
          return { ok: true, data: await ops.uploadMedia(args.bytes, args.mime, args.alt, opts) };
        }),
    }),
    publish: cmd({
      doc: "Publish a draft immediately across its selected social targets and sign a local city receipt.",
      effect: "write",
      args: withInteraction(
        s.object({
          id: s.doc(s.text(128), "Draft short code or ID"),
          insSlides: s.optional(
            s.doc(s.array(mediaAttachmentSchema, 20), "Up to 20 rendered Instagram slide attachments in carousel order"),
          ),
        }),
        {
          action: "publish",
          previewKind: "summary",
          submitLabel: "Publish Post",
          receiptRoute: "/post",
          receiptLinkLabel: "Open in Post",
          fields: {
            id: { control: "text", maxLength: 128, label: "Draft" },
            insSlides: { control: "hidden" },
          },
        },
      ),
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
      run: ({ id, insSlides }) =>
        withDraft(
          id,
          "Check draft content, target accounts, and network connection, then retry post.publish.",
          async (draft, _code, snap) => {
            const invalid = unsupportedTarget(draft, snap);
            if (invalid) return invalid;
            if (!draftHasArticleContent(draft)) {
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
            return { ok: true, data: await ops.publishDraft({ draftId: draft.id, ...(insSlides ? { insSlides } : {}) }) };
          },
          (err) => {
            const msg = err instanceof Error ? err.message : "";
            return msg.includes("Write something") ||
              msg.includes("Choose at least one") ||
              msg.includes("unschedule") ||
              msg.includes("character limit")
              ? { code: "invalid" }
              : undefined;
          },
        ),
    }),
    schedule: cmd({
      doc: "Schedule a draft for future delivery across its selected social targets.",
      effect: "write",
      args: withInteraction(
        s.object({
          id: s.doc(s.text(128), "Draft short code or ID"),
          runAt: s.doc(s.int(), "Future publish timestamp in milliseconds"),
          insSlides: s.optional(
            s.doc(s.array(mediaAttachmentSchema, 20), "Up to 20 rendered Instagram slide attachments in carousel order"),
          ),
        }),
        {
          action: "publish",
          previewKind: "summary",
          submitLabel: "Schedule Post",
          receiptRoute: "/post?draft={id}",
          receiptLinkLabel: "Open in Post",
          fields: {
            id: { control: "text", maxLength: 128, label: "Draft" },
            runAt: { control: "datetime", label: "Schedule" },
            insSlides: { control: "hidden" },
          },
        },
      ),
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
      run: ({ id, runAt, insSlides }) =>
        withDraft(
          id,
          "Verify draft content, target accounts, and future timestamp, then retry post.schedule.",
          async (draft, code, snap) => {
            const invalid = unsupportedTarget(draft, snap);
            if (invalid) return invalid;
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
            return { ok: true, data: { id: draft.id, code, ...res } };
          },
          (err) => {
            const msg = err instanceof Error ? err.message : "";
            return msg.includes("Write something") ||
              msg.includes("Choose a time") ||
              msg.includes("Choose at least one") ||
              msg.includes("character limit")
              ? { code: "invalid" }
              : undefined;
          },
        ),
    }),
    unschedule: cmd({
      doc: "Cancel a scheduled draft and return it to unscheduled status.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Draft short code or ID") }),
      ret: s.object({ id: s.string(), code: s.string(), unscheduled: s.boolean() }),
      errs: { not_found: "Couldn’t find this draft." },
      run: ({ id }) =>
        withDraft(id, "Run post.list --scheduled-only to inspect scheduled drafts, then retry.", async (draft, code) => {
          await ops.unscheduleDraft(draft.id);
          return { ok: true, data: { id: draft.id, code, unscheduled: true } };
        }),
    }),
    setCredits: cmd({
      doc: "Replace all credits on your published post without sending a new post. Omit all credit fields to clear them.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(256), "Published post key or short code"), ...creatorFields }),
      ret: s.object({ key: s.string(), code: s.string(), ...creatorFields }),
      run: (args) => {
        return withPublication(
          args.id,
          (key) => ops.setCredits(key, updatedCredits({}, args)),
          (key, code) => ({ key, code, ...updatedCredits({}, args) }),
        );
      },
    }),
    takeDown: cmd({
      doc: "Withdraw a published post receipt from the local city log.",
      effect: "write",
      confirm: true,
      args: withInteraction(s.object({ id: s.doc(s.text(256), "Published post key or short code") }), {
        action: "cancel",
        previewKind: "summary",
        submitLabel: "Withdraw Post",
        fields: {
          id: { control: "text", maxLength: 256, label: "Post" },
        },
      }),
      ret: s.object({ key: s.string(), code: s.string(), removed: s.boolean() }),
      errs: {
        not_found: "Published note not found.",
        forbidden: "You can only withdraw your own published notes.",
      },
      run: ({ id }) =>
        withPublication(
          id,
          (key) => ops.takeDownNote(key),
          (key, code) => ({ key, code, removed: true }),
        ),
    }),
    setSlotTimes: cmd({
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
        return guard(
          "Pass valid HH:MM times and retry post.setSlotTimes.",
          async () => {
            await ops.setSlotTimes(cleaned);
            return { ok: true, data: { times: cleaned } };
          },
          () => ({ code: "invalid", field: "times" }),
        );
      },
    }),
    syncRecaps: cmd({
      doc: "Check for completed personal and authorized city event recaps in the background. Return the requested local draft if available, preserving edits and deletions.",
      effect: "write",
      args: s.object({
        job: s.optional(s.doc(s.text(160), "Completed event recap job to open")),
        wait: s.optional(s.doc(s.boolean(), "Wait for the selected draft and its original pictures to be read back on this device")),
        decision: s.optional(
          s.doc(
            s.object({ choice: s.oneOf("keep", "apply"), base: s.text(64) }),
            "Resolve a conflicting revision after comparing both drafts, using the current base hash",
          ),
        ),
        edition: s.optional(s.doc(s.string(35), "Open a specific language edition (e.g. en, zh-Hans)")),
      }),
      ret: s.object({ draftId: s.optional(s.text(128)) }),
      run: (args) =>
        guard("Check city host connectivity and retry post.syncRecaps.", async () => ({
          ok: true,
          data: await ops.syncRecaps(args.job, args.edition, args.wait, args.decision),
        })),
    }),
    refreshConnections: cmd({
      doc: "Refresh social platform connection states and reconcile scheduled queues and receipts.",
      effect: "write",
      ret: s.object({ refreshed: s.boolean() }),
      run: () =>
        guard("Check city host connectivity and retry post.refreshConnections.", async () => {
          await ops.refreshConnections();
          return { ok: true, data: { refreshed: true } };
        }),
    }),
    startAuth: cmd({
      doc: "Start an OAuth or external sign-in flow for a social platform.",
      effect: "write",
      args: s.object({
        platform: s.doc(platformSchema, "Social platform for this account"),
        owner: s.optional(s.doc(ownerSchema, "Account owner. Use me for a personal account or city for a city account.")),
        returnTo: s.optional(s.doc(s.string(256), "Path to open after sign-in. Defaults to /post.")),
      }),
      ret: s.object({ kind: s.string(), url: s.optional(s.string()) }),
      errs: {
        forbidden: "Only the account holder can connect or disconnect this account.",
        unavailable: "This platform isn’t connected yet.",
      },
      async run({ platform, owner, returnTo }) {
        if (owner === "delegated") {
          return delegatedDenied(
            "Only the account holder can connect or disconnect this account.",
            "Choose personal (me) or city owner instead of delegated.",
          );
        }
        return guard("Ensure the platform publishing service is enabled on the city host.", async () => ({
          ok: true,
          data: await ops.startPlatformAuth(platform, owner, returnTo),
        }));
      },
    }),
    connect: cmd({
      doc: "Connect a social platform account using credentials or a signer key.",
      effect: "write",
      args: s.object({
        platform: s.doc(platformSchema, "Social platform for this account"),
        kind: s.doc(s.text(40), "Connection method. Use password for Bluesky or signer for Farcaster."),
        owner: s.optional(s.doc(ownerSchema, "Account owner. Use me for a personal account or city for a city account.")),
        handle: s.optional(s.doc(s.string(200), "Platform account handle")),
        secret: s.optional(s.doc(s.string(500), "App password or signer credential for the selected platform")),
        pds: s.optional(s.doc(s.string(500), "Bluesky personal data server URL")),
        fid: s.optional(s.doc(s.string(64), "Farcaster user ID")),
        apiKey: s.optional(s.doc(s.string(500), "Neynar API key for Farcaster")),
      }),
      ret: s.object({ platform: platformSchema, connected: s.boolean() }),
      errs: {
        forbidden: "Only the account holder can connect or disconnect this account.",
        unavailable: "This platform isn’t connected yet.",
      },
      async run({ platform, ...input }) {
        if (input.owner === "delegated") {
          return delegatedDenied(
            "Only the account holder can connect or disconnect this account.",
            "Choose personal (me) or city owner instead of delegated.",
          );
        }
        return guard("Verify credentials and platform availability, then retry post.connect.", async () => {
          await ops.connectPlatform(platform, input);
          return { ok: true, data: { platform, connected: true } };
        });
      },
    }),
    disconnect: cmd({
      doc: "Disconnect a personal or city social account from this device and host.",
      effect: "write",
      confirm: true,
      args: s.object({
        platform: s.doc(platformSchema, "Social platform for this account"),
        owner: s.optional(s.doc(ownerSchema, "Account owner. Use me for a personal account or city for a city account.")),
        id: s.optional(s.doc(s.string(200), "Connected account ID from post.accounts. Include owner to select this account.")),
        holder: s.optional(s.doc(s.string(256), "DID of the account holder")),
      }),
      ret: s.object({ platform: platformSchema, disconnected: s.boolean() }),
      errs: { forbidden: "Only the account holder can connect or disconnect this account." },
      async run({ platform, owner, id, holder }) {
        if (owner === "delegated") {
          return delegatedDenied(
            "Only the account holder can connect or disconnect this account.",
            "Disconnect only personal or city-owned accounts.",
          );
        }
        return guard("Check platform status via post.accounts and retry post.disconnect.", async () => {
          await ops.disconnectPlatform(platform, owner && id ? { owner, id, ...(holder ? { holder } : {}) } : undefined);
          return { ok: true, data: { platform, disconnected: true } };
        });
      },
    }),
    setGrant: cmd({
      doc: "Share or update delegated publishing permissions for a connected social account.",
      effect: "write",
      args: s.object({
        platform: s.doc(platformSchema, "Social platform for this account"),
        owner: s.doc(ownerSchema, "Account owner. Use me for a personal account or city for a city account."),
        account: s.doc(s.text(200), "Connected platform account ID"),
        handle: s.optional(s.doc(s.string(200), "Platform account handle")),
        name: s.optional(s.doc(s.string(500), "Display name of the connected account")),
        shared: s.doc(s.boolean(), "Enable or disable publishing by the selected team members and roles"),
        members: s.doc(s.array(s.string(256), 100), "Up to 100 member DIDs to grant publishing access"),
        roles: s.doc(s.array(roleSchema, 10), "City roles allowed to publish. Choose coordinator or curator."),
      }),
      ret: s.object({ platform: platformSchema, account: s.string(), shared: s.boolean() }),
      errs: {
        forbidden: "Only the account holder can change team sharing.",
        invalid: "Enter a valid DID, such as did:zu:...",
      },
      async run(args) {
        if (args.owner === "delegated") {
          return delegatedDenied("Only the account holder can change team sharing.", "Update sharing from the account holder identity.");
        }
        return guard(
          "Verify account ownership, DIDs, and roles, then retry post.setGrant.",
          async () => {
            await ops.setAccountGrant(args);
            return { ok: true, data: { platform: args.platform, account: args.account, shared: args.shared } };
          },
          (err) => {
            const msg = err instanceof Error ? err.message : "";
            if (msg.includes("coordinator") || msg.includes("holder") || msg.includes("Sign in")) return { code: "forbidden" };
            if (msg.includes("DID") || msg.includes("Select")) return { code: "invalid" };
            return undefined;
          },
        );
      },
    }),
    revokeGrant: cmd({
      doc: "Revoke delegated team publishing access for a connected social account.",
      effect: "write",
      confirm: true,
      args: s.object({
        platform: s.doc(platformSchema, "Social platform for this account"),
        owner: s.doc(ownerSchema, "Account owner. Use me for a personal account or city for a city account."),
        id: s.doc(s.text(200), "Connected account ID whose team access should be revoked"),
        holder: s.optional(s.doc(s.string(256), "DID of the account holder")),
        handle: s.optional(s.doc(s.string(200), "Platform account handle")),
        name: s.optional(s.doc(s.string(500), "Display name of the connected account")),
      }),
      ret: s.object({ platform: platformSchema, id: s.string(), revoked: s.boolean() }),
      errs: { forbidden: "Only the account holder can change team sharing." },
      async run(args) {
        if (args.owner === "delegated") {
          return delegatedDenied("Only the account holder can change team sharing.", "Revoke sharing from the account holder identity.");
        }
        return guard(
          "Verify account ownership and retry post.revokeGrant.",
          async () => {
            await ops.revokeAccountGrant(args);
            return { ok: true, data: { platform: args.platform, id: args.id, revoked: true } };
          },
          (err) => {
            const msg = err instanceof Error ? err.message : "";
            return msg.includes("coordinator") || msg.includes("holder") || msg.includes("Sign in") ? { code: "forbidden" } : undefined;
          },
        );
      },
    }),
    refreshReplies: cmd({
      doc: "Fetch recent replies from all connected social platform accounts.",
      effect: "write",
      args: s.object({ force: s.optional(s.doc(s.boolean(), "Refresh replies immediately even if they were fetched recently")) }),
      ret: s.object({ count: s.int() }),
      run: ({ force }) =>
        guard("Check platform connections and retry post.refreshReplies.", async () => {
          await ops.refreshReplies(force !== undefined ? { force } : undefined);
          return { ok: true, data: { count: (await ops.readStudio()).replies.length } };
        }),
    }),
    sendReply: cmd({
      doc: "Send a reply to an incoming social post comment by reply UID.",
      effect: "write",
      args: s.object({
        uid: s.doc(s.text(256), "Reply entry UID"),
        text: s.doc(s.string(5000), "Reply body text"),
        platform: s.optional(s.doc(platformSchema, "Original platform, required with id if the reply UID is missing locally")),
        id: s.optional(s.doc(s.string(200), "Platform comment ID to use if the reply UID is missing locally")),
        postId: s.optional(s.doc(s.string(200), "Original platform post ID to use if the reply UID is missing locally")),
        owner: s.optional(s.doc(ownerSchema, "Personal, city or delegated ownership of the replying account")),
        holder: s.optional(s.doc(s.string(256), "DID of the account holder")),
        account: s.optional(s.doc(s.string(200), "Connected platform account ID")),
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
        return guard("Check platform connection and retry post.sendReply.", async () => {
          const snap = await ops.readStudio();
          const entry: ReplyEntry | undefined =
            snap.replies.find((r) => r.uid === args.uid) ??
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
        });
      },
    }),
    markRepliesSeen: cmd({
      doc: "Mark one or more incoming social replies as read locally.",
      effect: "write",
      args: s.object({ uids: s.doc(s.array(s.string(256), 500), "Up to 500 reply UIDs to mark as seen") }),
      ret: s.object({ count: s.int() }),
      run: ({ uids }) =>
        guard("Check local storage and retry post.markRepliesSeen.", async () => {
          await ops.markRepliesSeen(uids);
          return { ok: true, data: { count: uids.length } };
        }),
    }),
    polish: cmd({
      doc: "Polish or continue a post segment using the city AI service.",
      effect: "write",
      args: s.object({
        text: s.doc(s.string(20_000), "Source text for the writing assistant, up to 20,000 characters"),
        mode: s.doc(s.oneOf("polish", "continue", "article"), "Polish the text, continue it or turn it into an article"),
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
        return guard("Verify svc.ai availability and retry post.polish.", async () => {
          if (!(await ops.readStudio()).aiAvailable) {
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
          return { ok: true, data: { text: await ops.polishSegment(text, mode) } };
        });
      },
    }),
    polishArticle: cmd({
      doc: "Synthesize and polish an article draft into a publication-ready editorial article via the city writing agent.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(160), "Draft ID"),
      }),
      ret: s.object({
        id: s.string(),
        title: s.string(),
        blockCount: s.int(),
      }),
      run: ({ id }) =>
        guard("Verify svc.agent or svc.ai availability and retry post.polishArticle.", async () => {
          const snap = await ops.readStudio();
          if (!snap.aiAvailable) {
            return {
              ok: false,
              error: {
                code: "unavailable",
                retryable: false,
                messageKey: "AI isn’t turned on in this city.",
                nextStep: "Enable svc.agent or svc.ai on the city host before calling post.polishArticle.",
              },
            };
          }
          if (!ops.polishArticle) {
            return {
              ok: false,
              error: {
                code: "unavailable",
                retryable: false,
                messageKey: "AI isn’t turned on in this city.",
                nextStep: "Upgrade the Post app to use post.polishArticle.",
              },
            };
          }
          const updated = await ops.polishArticle(id);
          return {
            ok: true,
            data: {
              id: updated.id,
              title: updated.title ?? "",
              blockCount: updated.blocks?.length ?? 0,
            },
          };
        }),
    }),
    loadTapeQuotes: cmd({
      doc: "Extract timestamped transcript quotes from an archived audio material item.",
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
      run: ({ itemId, limit, cursor }) =>
        guard("Verify material item ID and retry post.loadTapeQuotes.", async () => {
          await ops.readStudio();
          const page = paginateItems(await ops.loadTapeQuotes(itemId), limit === undefined ? undefined : Math.max(1, limit), cursor);
          return {
            ok: true,
            data: {
              itemId,
              quotes: page.items,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    updateMaterialPrefs: cmd({
      doc: "Update local archive material attribution preferences.",
      effect: "write",
      args: s.object({ autoCredit: s.optional(s.doc(s.boolean(), "Automatically credit source material when composing a post")) }),
      ret: s.object({ autoCredit: s.boolean() }),
      run: (args) =>
        guard("Check local storage and retry post.updateMaterialPrefs.", async () => {
          await ops.readStudio();
          await ops.updateMaterialPrefs(args);
          return { ok: true, data: { autoCredit: (await ops.readStudio()).materialPrefs?.autoCredit ?? true } };
        }),
    }),
    createFromRefs: cmd({
      doc: "Create a post draft pre-populated from one or more archive or private material references.",
      effect: "write",
      args: s.object({
        refs: s.doc(s.array(s.string(256), 40), "Up to 40 material references to include in the draft"),
        eventRef: s.optional(s.doc(s.string(256), "Event reference to associate with the draft")),
      }),
      ret: s.object({ id: s.string(), code: s.string() }),
      run: ({ refs, eventRef }) =>
        guard("Verify material references and retry post.createFromRefs.", async () => {
          await ops.readStudio();
          return { ok: true, data: await created(await ops.createDraftFromRefs(refs, eventRef)) };
        }),
    }),
    createEventDraft: cmd({
      doc: "Create or open a promote or recap post draft for an event.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(256), "Event record ref"),
        kind: s.doc(s.oneOf("promote", "recap"), "Use promote for an event announcement or recap for a post-event recap thread"),
        refs: s.optional(s.doc(s.array(s.string(256), 40), "Up to 40 material references to include in the draft")),
        link: s.optional(s.doc(s.string(500), "Event URL to include in the draft, up to 500 characters")),
      }),
      ret: s.object({ id: s.string(), code: s.string() }),
      errs: { not_found: "This event hasn’t turned on Post." },
      run: (args) =>
        guard(
          "Ensure the event exists on this device and retry post.createEventDraft.",
          async () => ({ ok: true, data: await created(await ops.createEventDraft(args)) }),
          () => ({ code: "not_found", field: "event" }),
        ),
    }),
    splitText: cmd({
      doc: "Split a longer text or title/body into social-sized thread segments.",
      effect: "write",
      args: s.object({
        title: s.doc(s.string(200), "Title for the source text, up to 200 characters"),
        text: s.doc(s.string(20_000), "Source text to split into thread entries, up to 20,000 characters"),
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
        return guard("Pass valid text and retry post.splitText.", async () => ({
          ok: true,
          data: { segments: await ops.splitTextToSegments(title, text) },
        }));
      },
    }),
    loadDeckChapters: cmd({
      doc: "Extract slide-aligned chapters and quotes from an Archive Replay, Recap, or Article material item.",
      effect: "read",
      args: s.object({
        itemId: s.doc(s.text(256), "Archive Replay, Recap, or Article item ID"),
        preferredLang: s.optional(s.doc(s.string(40), "Preferred language tag for the chapters")),
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        itemId: s.string(),
        chapters: s.array(deckChapterSchema),
        nextCursor: s.optional(s.string()),
      }),
      run: ({ itemId, preferredLang, limit, cursor }) =>
        guard("Verify material item ID and retry post.loadDeckChapters.", async () => {
          const allChapters = ops.loadDeckChapters ? await ops.loadDeckChapters(itemId, preferredLang) : [];
          const page = paginateItems(allChapters, limit === undefined ? undefined : Math.max(1, limit), cursor);
          return {
            ok: true,
            data: {
              itemId,
              chapters: page.items,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    createFromDeck: cmd({
      doc: "Import an Archive Recap or Article as a local draft. Recaps always use article format. Check the saved edition with post.show.",
      effect: "write",
      args: s.object({
        itemId: s.doc(s.text(256), "Archive Recap or Article item ID"),
        format: s.doc(draftFormatSchema, "Use short for a thread or article for a long-form post"),
        slides: s.optional(s.doc(s.array(deckSlideAttachmentSchema, 60), "Up to 60 slide attachments with page numbers and media")),
        slideTexts: s.optional(
          s.doc(s.record(s.string(5000)), "Slide text keyed by one-based page number, up to 5,000 characters per page"),
        ),
        targets: s.optional(
          s.doc(s.array(targetSchema, 32), "Up to 32 publishing targets with platform, owner, account ID and optional holder DID"),
        ),
        preferredLang: s.optional(s.doc(s.string(40), "Preferred language tag. A different edition may be used if unavailable.")),
        exactLang: s.optional(
          s.doc(s.boolean(), "Require the selected manuscript in this language. Do not fall back to another translation."),
        ),
      }),
      ret: s.object({ id: s.string(), code: s.string() }),
      run: (args) =>
        guard("Verify Recap or Article material ID and retry post.createFromDeck.", async () => {
          await ops.readStudio();
          const numericSlideTexts: Record<number, string> = {};
          if (args.slideTexts) {
            for (const [k, v] of Object.entries(args.slideTexts)) {
              const page = Number.parseInt(k, 10);
              if (Number.isFinite(page) && page > 0 && typeof v === "string") numericSlideTexts[page] = v;
            }
          }
          const id = ops.createDraftFromDeck
            ? await ops.createDraftFromDeck({
                itemId: args.itemId,
                format: args.format,
                ...(args.slides ? { slides: args.slides } : {}),
                ...(Object.keys(numericSlideTexts).length > 0 ? { slideTexts: numericSlideTexts } : {}),
                ...(args.targets ? { targets: args.targets } : {}),
                ...(args.preferredLang ? { preferredLang: args.preferredLang } : {}),
                ...(args.exactLang ? { exactLang: true } : {}),
              })
            : await ops.createDraftFromRefs([args.itemId]);
          return { ok: true, data: await created(id) };
        }),
    }),
    stageMedia: cmd({
      doc: "Stage all images in a draft onto the city social media endpoint for rich-HTML clipboard paste.",
      effect: "write",
      args: s.object({ id: s.doc(s.text(128), "Draft short code or ID") }),
      ret: s.object({ id: s.string(), urls: s.record(s.string()) }),
      errs: { not_found: "Couldn’t find this draft." },
      run: ({ id }) =>
        withDraft(id, "Run post.list to verify draft ID, then retry post.stageMedia.", async (draft) => ({
          ok: true,
          data: { id: draft.id, urls: ops.stageDraftMedia ? await ops.stageDraftMedia(draft.id) : {} },
        })),
    }),
    recordManualPublish: cmd({
      doc: "Record a signed post/note receipt after pasting an article or post directly on an external platform.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Draft short code or ID"),
        platform: s.doc(platformSchema, "Platform where the draft was published manually"),
        url: s.doc(s.string(2000), "HTTPS URL of the published post, up to 2,000 characters"),
        handle: s.optional(s.doc(s.string(200), "Platform account handle")),
        owner: s.optional(s.doc(ownerSchema, "Personal, city or delegated ownership of the publishing account")),
      }),
      ret: s.object({ key: s.string() }),
      errs: { not_found: "Couldn’t find this draft." },
      run: (args) =>
        withDraft(args.id, "Verify draft ID and URL, then retry post.recordManualPublish.", async (draft) => ({
          ok: true,
          data: {
            key: ops.recordManualPublish
              ? await ops.recordManualPublish({
                  draftId: draft.id,
                  platform: args.platform,
                  url: args.url,
                  ...(args.handle ? { handle: args.handle } : {}),
                  ...(args.owner ? { owner: args.owner } : {}),
                })
              : draft.id,
          },
        })),
    }),
    upsertReceipt: cmd({
      doc: "Append or update an external channel receipt on a unified post/note without deleting the active draft prematurely.",
      effect: "write",
      args: s.object({
        viewerDid: s.optional(s.doc(s.string(256), "Expected viewer DID for this receipt")),
        cityDid: s.optional(s.doc(s.string(256), "Expected city DID for this receipt")),
        draftId: s.optional(s.doc(s.text(128), "Local draft ID associated with this receipt")),
        noteKey: s.optional(s.doc(s.string(200), "Key of the published post record to create or update with this receipt")),
        platform: s.doc(s.string(32), "Channel ID, up to 32 lowercase letters, digits or hyphens starting with a letter"),
        url: s.doc(s.string(2000), "HTTPS URL of the published post, up to 2,000 characters"),
        handle: s.optional(s.doc(s.string(200), "Platform account handle")),
        owner: s.optional(s.doc(ownerSchema, "Personal, city or delegated ownership of the publishing account. Defaults to me.")),
        title: s.optional(s.doc(s.string(300), "Published post title, up to 300 characters")),
        text: s.optional(s.doc(s.string(20_000), "Published post text, up to 20,000 characters")),
        segments: s.optional(s.doc(s.array(s.string(5000), 25), "Up to 25 published thread entries, each up to 5,000 characters")),
        media: s.optional(s.doc(s.array(mediaAttachmentSchema, 20), "Up to 20 media attachments from the published post")),
        ...relationFields,
        archiveDraft: s.optional(s.doc(s.boolean(), "Remove the local draft after saving the publication receipt")),
      }),
      ret: s.object({ noteKey: s.string(), receiptCount: s.int() }),
      run: (args) =>
        guard("Verify channel ID and URL, then retry post.upsertReceipt.", async () => {
          if (!ops.upsertExternalReceipt) {
            return fail(new Error("External receipt upsert is unavailable."), "Update Post studio and retry post.upsertReceipt.");
          }
          const data = await ops.upsertExternalReceipt({
            ...(args.viewerDid !== undefined ? { viewerDid: args.viewerDid } : {}),
            ...(args.cityDid !== undefined ? { cityDid: args.cityDid } : {}),
            ...(args.draftId ? { draftId: args.draftId } : {}),
            ...(args.noteKey ? { noteKey: args.noteKey } : {}),
            platform: args.platform,
            url: args.url,
            ...(args.handle ? { handle: args.handle } : {}),
            ...(args.owner ? { owner: args.owner } : {}),
            ...(args.title ? { title: args.title } : {}),
            ...(args.text ? { text: args.text } : {}),
            ...(args.segments ? { segments: args.segments } : {}),
            ...(args.media ? { media: args.media } : {}),
            ...relationsOf(args),
            ...(args.archiveDraft !== undefined ? { archiveDraft: args.archiveDraft } : {}),
          });
          return { ok: true, data };
        }),
    }),
    readFile: cmd({
      doc: "Read raw bytes of an archive or local file blob by CID.",
      effect: "read",
      args: s.object({ cid: s.doc(s.text(200), "Blob CID") }),
      ret: s.object({ cid: s.string(), bytes: s.optional(s.bytes(64 * 1024 * 1024)) }),
      run: ({ cid }) =>
        guard("Verify blob CID and retry post.readFile.", async () => {
          const bytes = ops.readMaterialFile ? await ops.readMaterialFile(cid) : undefined;
          const data: { readonly cid: string; readonly bytes?: Uint8Array } = { cid, ...(bytes ? { bytes } : {}) };
          return { ok: true, data };
        }),
    }),
    saveXDraft: cmd({
      doc: "Save a supplied article to X Drafts without publishing. Reuse the source ID for retries. Reopen the returned URL to verify the draft.",
      effect: "write",
      args: draftCommand,
      ret: draftReceipt,
      run: (input) =>
        guard("Check X Drafts in the selected account before retrying with the same source ID.", async () => {
          if (!ops.saveXDraft || !draftCommand.is(input)) throw new Error("Check the article and its X account.");
          return { ok: true, data: await ops.saveXDraft(input) };
        }),
    }),
    pushXDraft: cmd({
      doc: "Save a local article to X Drafts via the X API without publishing. Reopen the returned URL to verify the draft and images.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(128), "Draft short code or ID"),
        target: s.optional(s.doc(targetSchema, "X account to receive the draft, with platform, owner, account ID and optional holder DID")),
      }),
      ret: s.object({
        id: s.string(),
        url: s.string(),
        handle: s.optional(s.string()),
      }),
      errs: { not_found: "Couldn’t find this draft." },
      run: ({ id, target }) =>
        withDraft(id, "Check the selected account and its X Drafts before retrying post.pushXDraft.", async (draft) => {
          if (!ops.pushXArticleDraft) {
            return fail(new Error("X Articles draft push is unavailable."), "Update Post studio and retry post.pushXDraft.");
          }
          const data: { readonly id: string; readonly url: string; readonly handle?: string } = await ops.pushXArticleDraft(
            draft.id,
            target,
          );
          return { ok: true, data };
        }),
    }),
    ...postDeliverableDefs(ops),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type PostCommands = ReturnType<typeof postCommands>;
