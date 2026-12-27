import {
  type AppContext,
  buildDeckChapters,
  type CreatorCredits,
  calendarFromHeld,
  cell,
  classifyCreatorRole,
  classifyServiceFailure,
  createServiceClient,
  type DeckArticleContent,
  type DeckChapter,
  type DomainCalendarSnap,
  derive,
  domainCalendarOf,
  domainCalendarReady,
  eventDraftTag,
  extractCameraPhotoJpeg,
  type HeldRecord,
  localReady,
  newKey,
  type PAGE_SERVICES,
  probeImageMeta,
  readTranscript,
  ref,
  refusal,
  resolveCityDid,
  type SharedServiceClient,
  safeUrl,
  sameData,
  v02FromHeld,
} from "@pol/app-kit";
import type { SocialService } from "@pol/contract/app";
import {
  grantKey,
  resolveSocialEntities,
  SOCIAL_GRANT_ROLES,
  SOCIAL_PLATFORMS,
  type SocialGrantRole,
  type SocialPlatform,
} from "@pol/contract/svc/social";
import { type AccountBody, AccountTable, accountKey, reconcileAccounts, withRecordedAccounts } from "./accounts.ts";
import { adoptPostDeliverable, inspectPostDeliverable } from "./adopt.ts";
import {
  articleToLongPostText,
  articleToPlatformPosts,
  articleToThreadSegments,
  articleToXArticlePayload,
  buildItemSlidesMap,
  buildMaterialPhotosMap,
  deckChaptersToArticle,
  draftHasArticleContent,
  EDITORIAL_ARTICLE_PROMPT_RUBRIC,
  type EditorialCandidateMedia,
  editionLead,
  manuscriptToArticle,
  normalizePolishedArticleDeliverable,
  paragraphMarkdown,
  readPostDeckArticle,
  threadSegmentsToArticle,
} from "./article.ts";
import { ARTICLE_TARGET_ERROR, isRecapDraft, recapEdition, supportsDraft } from "./bridge-pairs.ts";
import { receiptContext, serializeReceiptWrites } from "./bridge-receipts.ts";
import { postCommands } from "./commands.ts";
import { extractTapeQuotes, postMaterialsUnit } from "./materials.ts";
import {
  type AccountOwner,
  type ArticleBlock,
  accountOf,
  articleParts,
  type CreateDeckDraftInput,
  creditsOf,
  DEFAULT_MATERIAL_PREFS,
  DEFAULT_SLOTS,
  type DraftTarget,
  type EventDraftInput,
  type ExternalReceipt,
  editionCredits,
  isImportableArticleMaterial,
  isVideoMime,
  type MaterialItem,
  type MaterialPrefs,
  type MediaAttachment,
  materialEvent,
  mediaForPlatform,
  type PlatformStatus,
  type PostDraft,
  type PostEventRow,
  type PostEvents,
  type PostModel,
  type PostSnapshot,
  type PublishResult,
  publicationRelations,
  RECEIPT_CHANNEL_PATTERN,
  type RecordManualPublishInput,
  type ReplyEntry,
  relationsOf,
  replyWaiting,
  resolvedMaterialWorkKind,
  type SocialAccount,
  type TapeQuote,
  type TargetOutcome,
  type ThreadSegment,
  targetKey,
  type UpsertExternalReceiptInput,
  updatedCredits,
} from "./model.ts";
import {
  cleanDraft,
  DraftStore,
  hydrateDraft,
  hydrateReplyCache,
  MaterialPrefsStore,
  normalizeMaterialPrefs,
  ReplyCacheStore,
  SlotStore,
  splitTextDeterministic,
  storedDraft,
  storedReplyCache,
} from "./pod-store.ts";
import { archivedPublication } from "./publication.ts";
import {
  clearOldDeliveries,
  matchesPersonalRecap,
  readyForFill,
  recapInbox,
  recapReceipts,
  visibleDrafts,
  visibleRecordings,
  visibleRevisions,
} from "./recap-inbox.ts";
import {
  Grants,
  Notes,
  noteKeyOf,
  postEventsUnit,
  postNoteKeysUnit,
  postNotesUnit,
  resolveSocialGrants,
  socialEntitiesUnit,
  socialGrantsUnit,
} from "./units.ts";
import { MAX_POST_IMAGE_BYTES, MAX_POST_VIDEO_BYTES, SOCIAL_UPLOAD_CHUNK_BYTES, validateDraftVideo } from "./video.ts";
import { draftCommand, exactXAccount, prepareXDraft, type XDraftReceipt, type XDraftRequest } from "./x-draft.ts";
import { formatXPosts, measureXPost } from "./x-text.ts";

type PostRequired = (typeof PAGE_SERVICES)[number] | "data" | "files" | "pod";
type PostOptional =
  | "svc.x"
  | "svc.ins"
  | "svc.fb"
  | "svc.threads"
  | "svc.bsky"
  | "svc.farcaster"
  | "svc.ai"
  | "svc.demos"
  | "domain.services"
  | "domain.events";
export type PostCtx = AppContext<PostRequired, PostOptional>;

const SLOT_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function digestHex(raw: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function publishIdempotencyKey(
  draftId: string,
  target: DraftTarget,
  skip: number,
  replyToId: string | undefined,
  extras: Record<string, string>,
  posts: readonly { readonly text: string; readonly media?: readonly { readonly cid: string; readonly alt?: string }[] }[],
  article?: unknown,
): string {
  const payload = JSON.stringify([
    draftId,
    targetKey(target),
    skip,
    replyToId ?? "",
    extras,
    posts,
    ...(article !== undefined ? [article] : []),
  ]);
  const safeDraft = draftId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 48);
  return `pub-${digestHex(payload)}-${safeDraft}`.slice(0, 128);
}

function replyIdempotencyKey(entry: ReplyEntry, text: string): string {
  const payload = JSON.stringify([
    entry.platform,
    entry.owner ?? "me",
    entry.holder ?? "",
    entry.account ?? "",
    entry.id,
    entry.postId ?? "",
    entry.repliedAt ?? 0,
    text,
  ]);
  const safeId = entry.id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 48);
  return `rep-${digestHex(payload)}-${safeId}`.slice(0, 128);
}

function troubleOf(err: unknown): string {
  const failure = classifyServiceFailure(err);
  if (failure.word) return failure.word;
  if (failure.kind === "auth_expired") return "auth";
  if (failure.kind === "preflight_offline") return "offline";
  return "broken";
}

const CITY_AI_QUOTA = "This city’s AI allowance for this period is used up. Turn on personal AI in Settings to use your own key.";

function isAiQuotaFailure(err: unknown): boolean {
  const failure = classifyServiceFailure(err);
  return isAiQuotaText(failure.message);
}

function isAiQuotaText(text: string | undefined): boolean {
  if (!text) return false;
  return /allowance for this period is used up|usage limit/i.test(text);
}

function personalAiOptedIn(ctx: PostCtx): boolean {
  return ctx["domain.services"]?.getSnapshot().active.ai === "personal-ai";
}

const LATE_ASKS = 15;
const X_DRAFT_LATE_ASKS = 4;
const STAGE_MEDIA_CONCURRENCY = 4;

async function askSameSendAgainWhenLate<T>(ask: () => Promise<T>, maxAsks = LATE_ASKS): Promise<T> {
  for (let asked = 1; ; asked += 1) {
    try {
      return await ask();
    } catch (err) {
      const failure = classifyServiceFailure(err, { dispatched: true });
      if (failure.word !== "timeout" || !failure.retryable || asked >= maxAsks) throw err;
    }
  }
}

function defaultTargets(platforms: readonly PlatformStatus[]): DraftTarget[] {
  const out: DraftTarget[] = [];
  for (const p of platforms) {
    const first = p.accounts.find((a) => a.owner === "me");
    if (first && !first.broken) out.push({ platform: p.platform, owner: "me", account: first.id });
  }
  return out;
}

const PLATFORM_LABEL: Readonly<Record<SocialPlatform, string>> = {
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  threads: "Threads",
  bsky: "Bluesky",
  farcaster: "Farcaster",
};

function accountLabel(platform: SocialPlatform, account: SocialAccount | undefined): string {
  return account?.handle ? `${PLATFORM_LABEL[platform]} @${account.handle}` : PLATFORM_LABEL[platform];
}

const DID_PATTERN = /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/;

function accountArgs(target: DraftTarget, account: SocialAccount | undefined): { owner?: string; holder?: string; account?: string } {
  const id = account?.id ?? target.account;
  const holder = target.owner === "delegated" ? (target.holder ?? account?.holder) : undefined;
  return {
    ...(target.owner !== "me" ? { owner: target.owner } : {}),
    ...(holder ? { holder } : {}),
    ...(id ? { account: id } : {}),
  };
}

function ownerFrom(raw: string | undefined): AccountOwner {
  if (raw === "city" || raw === "delegated") return raw;
  return "me";
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function serviceDetailMessage(err: unknown): string {
  const trouble = troubleOf(err);
  const detail = err && typeof err === "object" && "detail" in err && typeof err.detail === "string" ? err.detail.trim() : "";
  if (detail && (trouble === "refused" || trouble === "bad" || trouble === "auth")) {
    return detail.replace(/^[a-z0-9_.-]+\/[a-z0-9_.-]+\s+answered\s+\d+\s*:\s*/i, "");
  }
  return messageOf(err);
}

function sharedEvent(materials: readonly MaterialItem[]): string | undefined {
  const events = new Set(materials.map(materialEvent).filter(Boolean));
  return events.size === 1 ? [...events][0] : undefined;
}

export function receiptKey(jobId: string): string {
  return `sched-${jobId.replace(/[^A-Za-z0-9._:~-]/g, "_")}`.slice(0, 200);
}

interface ReadJob {
  readonly platform: SocialPlatform;
  readonly id: string;
  readonly runAt: number;
  readonly status: string;
  readonly error?: string;
  readonly account?: string;
  readonly owner: AccountOwner;
  readonly holder?: string;
  readonly handle?: string;
  readonly items: readonly { readonly id: string; readonly url: string }[];
  readonly posts?: readonly { readonly text: string; readonly media?: readonly { cid: string; mime: string; alt?: string }[] }[];
}

interface WithdrawnJob {
  readonly status: string;
}

const FINISHED: ReadonlySet<string> = new Set(["sent", "partial", "failed"]);

export function withdrawStep(jobs: readonly WithdrawnJob[]): "again" | "done" {
  return jobs.some((j) => !FINISHED.has(j.status)) ? "again" : "done";
}

interface SocialPost {
  text: string;
  media?: { cid: string; mime: string; alt?: string }[];
}

function pinDraft(draft: PostDraft, platforms: readonly PlatformStatus[]): PostDraft {
  const pin = <T extends DraftTarget>(t: T): T => {
    if (t.account && (t.owner !== "delegated" || t.holder)) return t;
    const account = accountOf(platforms, t);
    if (!account) return t;
    return {
      ...t,
      account: account.id,
      ...(account.owner === "delegated" && account.holder ? { holder: account.holder } : {}),
    };
  };
  return {
    ...draft,
    targets: draft.targets.map(pin),
    ...(draft.outcomes ? { outcomes: draft.outcomes.map(pin) } : {}),
  };
}

function sameOutcome(a: TargetOutcome | undefined, b: TargetOutcome | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.state === b.state && a.error === b.error && a.sent === b.sent && a.total === b.total && a.lastId === b.lastId;
}

function freshDraftId(now: number, seed: string, drafts: readonly PostDraft[]): string {
  const used = new Set(drafts.map((d) => d.id));
  let at = now;
  while (used.has(newKey(at, seed))) at++;
  return newKey(at, seed);
}

function defaultDraft(now: number, platforms: readonly PlatformStatus[], drafts: readonly PostDraft[] = []): PostDraft {
  return {
    id: freshDraftId(now, "draft", drafts),
    segments: [{ id: newKey(now, "seg1"), text: "", media: [] }],
    targets: defaultTargets(platforms),
    channel: "zuzalu",
    insDark: false,
    insTheme: "paper",
    insCover: true,
    insFrame: "matte",
    xNumbered: false,
    caption: "",
    tag: "",
    pinned: false,
    updatedAt: now,
  };
}

const EVENT_MATERIALS_MAX = 8;

const eventDraftId = (kind: EventDraftInput["kind"], event: string): string => `ev-${kind}-${eventDraftTag(event)}`;

function zonedStamp(ms: number, tz: string): string | undefined {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    return undefined;
  }
  const parts = format.formatToParts(ms);
  const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

function stampOf(ms: number, tz: string | undefined, zoneMinutes: number): string {
  return (tz ? zonedStamp(ms, tz) : undefined) ?? new Date(ms + zoneMinutes * 60_000).toISOString().slice(0, 16).replace("T", " ");
}

function sameEventRow(a: PostEventRow, b: PostEventRow): boolean {
  return (
    a.title === b.title &&
    a.start === b.start &&
    a.end === b.end &&
    a.place === b.place &&
    a.tz === b.tz &&
    a.cancelled === b.cancelled &&
    a.materials.length === b.materials.length &&
    a.materials.every((m, i) => b.materials[i] === m)
  );
}

function isBlankDraft(d: PostDraft): boolean {
  if (
    d.pinned ||
    d.submitted ||
    d.withdrawn ||
    d.outcomes?.length ||
    d.caption ||
    d.tag ||
    d.title ||
    d.subtitle ||
    d.lead ||
    d.editionSource ||
    d.lang
  )
    return false;
  if (d.scheduledAt !== undefined || d.creator || d.creditText || d.contributor || d.translator || d.agent || d.event || d.from?.length)
    return false;
  if (d.format === "article") return !draftHasArticleContent(d);
  return d.segments.length === 1 && (d.segments[0]?.text.trim().length ?? 0) === 0 && (d.segments[0]?.media.length ?? 0) === 0;
}

function sortDrafts(list: readonly PostDraft[]): PostDraft[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}

interface LocalState {
  readonly drafts: readonly PostDraft[];
  readonly recaps: Awaited<ReturnType<typeof recapReceipts>>;
  readonly slotTimes: readonly string[];
  readonly materialPrefs: MaterialPrefs;
  readonly tapeQuotes: Readonly<Record<string, readonly TapeQuote[]>>;
  readonly platforms: readonly PlatformStatus[];
  readonly aiAvailable: boolean;
  readonly replies: readonly ReplyEntry[];
  readonly loadingReplies: boolean;
  readonly repliesSyncedAt?: number;
  readonly replyErrors: Readonly<Record<string, string>>;
}

export function postStudio(ctx: PostCtx, afterEdit?: () => void): PostModel {
  const initialCity = ctx.city.now().did;
  const sharedCalendar = domainCalendarOf(ctx["domain.events"]);
  const calendarSource = sharedCalendar ?? cell<DomainCalendarSnap>({ ready: true, happenings: [] });
  const notesSlice = ctx.projections.register(postNotesUnit(initialCity));
  const noteKeysSlice = ctx.projections.register(postNoteKeysUnit(initialCity));
  const materialsSlice = ctx.projections.register(postMaterialsUnit(initialCity, sharedCalendar === undefined));
  const grantsSlice = ctx.projections.register(socialGrantsUnit(initialCity));
  const entitiesSlice = ctx.projections.register(socialEntitiesUnit(initialCity));
  const eventsSlice = sharedCalendar ? undefined : ctx.projections.register(postEventsUnit(initialCity));
  const fallbackEventsHeld = eventsSlice ?? cell<readonly HeldRecord[]>([]);
  const fallbackEventsStatus = eventsSlice?.status ?? cell({ ready: true });
  void ctx.city.refresh().catch(() => {});

  const aiClient = createServiceClient(ctx, "svc.ai");
  const agentClient = createServiceClient(ctx, "svc.demos");
  const socialClients: { readonly [P in SocialPlatform]: SharedServiceClient<`svc.${P}`> } = {
    x: createServiceClient(ctx, "svc.x"),
    ins: createServiceClient(ctx, "svc.ins"),
    fb: createServiceClient(ctx, "svc.fb"),
    threads: createServiceClient(ctx, "svc.threads"),
    bsky: createServiceClient(ctx, "svc.bsky"),
    farcaster: createServiceClient(ctx, "svc.farcaster"),
  };
  const socialOf = (platform: SocialPlatform): SocialService | undefined => socialClients[platform].bridge();

  const authKindOf = (platform: SocialPlatform): string =>
    platform === "bsky" ? "password" : platform === "farcaster" ? "signer" : "oauth";

  const initialPlatforms = (): PlatformStatus[] =>
    SOCIAL_PLATFORMS.map((platform) => ({
      platform,
      available: socialOf(platform) !== undefined,
      known: false,
      connected: false,
      broken: false,
      authKind: authKindOf(platform),
      queued: 0,
      accounts: [],
    }));

  const localCell = cell<LocalState>({
    drafts: [],
    recaps: new Map(),
    slotTimes: [...DEFAULT_SLOTS],
    materialPrefs: DEFAULT_MATERIAL_PREFS,
    tapeQuotes: {},
    platforms: initialPlatforms(),
    aiAvailable: agentClient.status().ready || aiClient.status().ready,
    replies: [],
    loadingReplies: false,
    replyErrors: {},
  });

  let alive = true;
  let repliesInflight: Promise<void> | undefined;
  ctx.effect(
    () => () => {
      alive = false;
    },
    "post.studio",
  );

  const updateLocal = (patch: Partial<LocalState>): void => {
    if (!alive) return;
    localCell.set({ ...localCell.getSnapshot(), ...patch });
  };

  const accountRows = AccountTable.live(ctx.pod);
  ctx.effect(() => () => accountRows.dispose(), "post.accounts");
  const rowsNow = (): AccountBody[] => accountRows.getSnapshot().map((r) => r.body);
  const cityNow = (): string => ctx.city.now().did ?? "";
  const platformsNow = (): PlatformStatus[] => withRecordedAccounts(localCell.getSnapshot().platforms, rowsNow(), cityNow());
  const allMaterialsNow = (): readonly MaterialItem[] => {
    const resolved = materialsSlice.getSnapshot().resolve(ctx.city.now(), sharedCalendar?.getSnapshot());
    return [...resolved.archiveMaterials, ...resolved.ownPrivateMaterials];
  };
  const isDraftRecap = (draft: Pick<PostDraft, "id" | "workKind" | "format" | "from">): boolean => isRecapDraft(draft, allMaterialsNow());

  const settleAccounts = async (platform: SocialPlatform, hostOwn: readonly SocialAccount[]): Promise<ReadonlySet<string>> => {
    const gone = new Set<string>();
    const city = cityNow();
    if (!city) return gone;
    await accountRows.ready();
    const existingIds = new Set(
      rowsNow()
        .filter((r) => r.city === city && r.platform === platform)
        .map((r) => r.id),
    );
    const plan = reconcileAccounts(rowsNow(), city, platform, hostOwn, ctx.clock.now());
    for (const body of plan.put) await AccountTable.put(ctx.pod, { key: accountKey(city, platform, body.id), body });
    for (const key of plan.remove) await AccountTable.remove(ctx.pod, { key });
    const svc = socialOf(platform);
    for (const id of plan.logout) {
      if (!svc) break;
      const told = await svc.call("logout", { account: id }).then(
        () => true,
        () => false,
      );
      if (!told) continue;
      gone.add(id);
      await AccountTable.remove(ctx.pod, { key: accountKey(city, platform, id) });
    }
    const newlyConnected = plan.put.find((b) => !existingIds.has(b.id) && !b.lost && !b.leaving && !gone.has(b.id));
    if (newlyConnected) {
      await loaded;
      if (alive) {
        const added: DraftTarget = { platform, owner: "me", account: newlyConnected.id };
        for (const d of localCell.getSnapshot().drafts) {
          if (
            !isDraftRecap(d) &&
            !recapEdition(d).edition &&
            !recapEdition(d).lang &&
            d.scheduledAt === undefined &&
            !d.targets.some((tg) => tg.platform === platform)
          ) {
            await putDraft({ ...d, targets: [...d.targets, added] });
          }
        }
      }
    }
    return gone;
  };

  const loadLocal = async (): Promise<void> => {
    const [storedDrafts, storedSlots, storedPrefs, storedReplies, recaps] = await Promise.all([
      DraftStore.list(ctx.data),
      SlotStore.list(ctx.data),
      MaterialPrefsStore.list(ctx.data),
      ReplyCacheStore.list(ctx.data),
      recapReceipts(ctx.data),
    ]);
    if (!alive) return;
    const { removed, cleared } = await clearOldDeliveries(ctx, recaps, storedDrafts);
    if (!alive) return;
    for (const id of cleared) recaps.delete(id);
    let drafts = sortDrafts(storedDrafts.filter(({ key }) => !removed.has(key)).map((d) => hydrateDraft(d.value)));
    if (drafts.length === 0) {
      const seed = defaultDraft(ctx.clock.now(), platformsNow());
      await DraftStore.put(ctx.data, seed.id, storedDraft(seed));
      if (!alive) return;
      drafts = [seed];
    }
    const prefs = storedSlots.find((s) => s.key === "prefs")?.value;
    const slotTimes = prefs && prefs.times.length > 0 ? prefs.times : [...DEFAULT_SLOTS];
    const matPrefs = normalizeMaterialPrefs(storedPrefs.find((p) => p.key === "mat-prefs")?.value);
    const cachedReplies = hydrateReplyCache(storedReplies.find((r) => r.key === "reply-cache")?.value);
    const cur = localCell.getSnapshot();
    updateLocal({
      drafts,
      recaps,
      slotTimes,
      materialPrefs: matPrefs,
      ...(cur.replies.length === 0 && cachedReplies.items.length > 0 ? { replies: cachedReplies.items } : {}),
      ...(cur.repliesSyncedAt === undefined && cachedReplies.syncedAt !== undefined ? { repliesSyncedAt: cachedReplies.syncedAt } : {}),
    });
  };

  const readPlatform = async (platform: SocialPlatform): Promise<PlatformStatus> => {
    const svc = socialOf(platform);
    const off: PlatformStatus = {
      platform,
      available: svc !== undefined,
      known: false,
      connected: false,
      broken: false,
      authKind: authKindOf(platform),
      queued: 0,
      accounts: [],
    };
    if (!svc) return off;
    try {
      const res = await svc.call("state", {});
      const accounts: SocialAccount[] = res.accounts
        ? res.accounts.map((a) => {
            const owner = ownerFrom(a.owner);
            return {
              platform,
              id: a.id,
              handle: a.handle,
              name: a.name,
              ...(a.avatar ? { avatar: a.avatar } : {}),
              owner,
              ...(owner === "delegated" && a.holder ? { holder: a.holder } : {}),
              broken: a.broken,
            };
          })
        : res.on && res.account
          ? [
              {
                platform,
                id: res.account.id,
                handle: res.account.handle,
                name: res.account.name,
                ...(res.account.avatar ? { avatar: res.account.avatar } : {}),
                owner: "me",
                broken: res.broken,
              },
            ]
          : [];
      const status: PlatformStatus = {
        platform,
        available: true,
        known: true,
        connected: res.on,
        broken: res.broken,
        authKind: res.authKind,
        queued: Number(res.queued),
        ...(res.account?.handle ? { handle: res.account.handle } : {}),
        ...(res.account?.name ? { name: res.account.name } : {}),
        ...(res.account?.avatar ? { avatar: res.account.avatar } : {}),
        accounts,
      };
      const gone = await settleAccounts(
        platform,
        accounts.filter((a) => a.owner === "me"),
      ).catch(() => new Set<string>());
      return gone.size === 0 ? status : { ...status, accounts: accounts.filter((a) => a.owner !== "me" || !gone.has(a.id)) };
    } catch (err) {
      const was = localCell.getSnapshot().platforms.find((p) => p.platform === platform);
      return { ...(was?.known && was.available ? was : off), trouble: troubleOf(err) };
    }
  };

  const loaded = loadLocal().catch((error: unknown) => {
    if (alive) throw error;
  });
  const receiveRecaps = recapInbox(ctx, {
    active: () => alive,
    agent: () => agentClient.bridge(),
    ready: loaded,
    seed: (at) => defaultDraft(at, []),
    drafts: () => localCell.getSnapshot().drafts,
    receipts: () => localCell.getSnapshot().recaps,
    accept: (fresh, receipt) => {
      const { drafts, recaps } = localCell.getSnapshot();
      updateLocal({
        drafts: fresh.length ? sortDrafts([...fresh, ...drafts.filter((d) => !fresh.some((next) => next.id === d.id))]) : drafts,
        recaps: new Map(recaps).set(receipt.recap, receipt),
      });
      if (fresh.length) afterEdit?.();
    },
  });
  const syncRecaps: typeof receiveRecaps = async (...args) => {
    await loaded;
    const before = localCell.getSnapshot();
    if (alive && !args[0]) {
      const { me, did } = ctx.city.now();
      const stored = await DraftStore.list(ctx.data);
      if (!alive || ctx.city.now().me !== me || ctx.city.now().did !== did) return {};
      const { removed, cleared } = await clearOldDeliveries(ctx, before.recaps, stored);
      const direct = (id: string) => /^demos-[0-9a-f]{32}$/.test(id);
      const imported = new Map(stored.filter(({ key, value }) => direct(key) && value.id === key).map(({ key, value }) => [key, value]));
      const updated = new Map<string, PostDraft>();
      for (const d of before.drafts) {
        if (!direct(d.id)) continue;
        const row = imported.get(d.id);
        if (!row) {
          removed.add(d.id);
          continue;
        }
        imported.delete(d.id);
        const hydrated = hydrateDraft(row);
        if (hydrated.updatedAt >= d.updatedAt && !sameData(storedDraft(d), storedDraft(hydrated))) {
          updated.set(d.id, hydrated);
        }
      }
      if (
        alive &&
        ctx.city.now().me === me &&
        ctx.city.now().did === did &&
        (removed.size || cleared.size || imported.size || updated.size)
      ) {
        const current = localCell.getSnapshot();
        const recaps = new Map(current.recaps);
        for (const id of cleared) if (recaps.get(id) === before.recaps.get(id)) recaps.delete(id);
        const prevById = new Map(before.drafts.map((d) => [d.id, d]));
        let drafts = current.drafts
          .filter((d) => !removed.has(d.id) || prevById.get(d.id) !== d)
          .map((d) => {
            const next = updated.get(d.id);
            return next && prevById.get(d.id) === d ? next : d;
          });
        for (const d of current.drafts) imported.delete(d.id);
        if (imported.size || updated.size) {
          drafts = sortDrafts([...drafts, ...[...imported.values()].map((d) => hydrateDraft(d))]);
        }
        updateLocal({ drafts, recaps });
      }
    }
    return receiveRecaps(...args);
  };
  let reading: Promise<void> = Promise.resolve();

  const readQueues = async (): Promise<Map<SocialPlatform, ReadJob[]>> => {
    const out = new Map<SocialPlatform, ReadJob[]>();
    for (const platform of SOCIAL_PLATFORMS) {
      const svc = socialOf(platform);
      if (!svc) continue;
      try {
        const res = await svc.call("queue", {});
        out.set(
          platform,
          res.jobs.map((j) => {
            const owner = ownerFrom(j.owner);
            return {
              platform,
              id: j.id,
              runAt: Number(j.runAt),
              status: j.status,
              ...(j.error ? { error: j.error } : {}),
              ...(j.account ? { account: j.account } : {}),
              owner,
              ...(owner === "delegated" && j.holder ? { holder: j.holder } : {}),
              ...(j.handle ? { handle: j.handle } : {}),
              items: j.items ? j.items.map((x) => ({ id: x.id, url: x.url })) : j.url ? [{ id: j.url, url: j.url }] : [],
              ...(j.posts
                ? {
                    posts: j.posts.map((p) => ({
                      text: p.text,
                      ...(p.media ? { media: p.media.map((m) => ({ cid: m.cid, mime: m.mime, ...(m.alt ? { alt: m.alt } : {}) })) } : {}),
                    })),
                  }
                : {}),
            };
          }),
        );
      } catch {}
    }
    return out;
  };

  const signReceipt = serializeReceiptWrites();

  const writeReceipts = async (city: string, me: string, jobsBy: ReadonlyMap<SocialPlatform, readonly ReadJob[]>): Promise<void> => {
    const order = (j: ReadJob): string => `${SOCIAL_PLATFORMS.indexOf(j.platform)}|${j.owner}|${j.holder ?? ""}|${j.account ?? ""}`;
    const byId = new Map<string, ReadJob[]>();
    for (const jobs of jobsBy.values()) {
      for (const j of jobs) {
        if ((j.status !== "sent" && j.status !== "partial") || j.items.length === 0) continue;
        byId.set(j.id, [...(byId.get(j.id) ?? []), j]);
      }
    }
    for (const [id, list] of [...byId].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const jobs = [...list].sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
      const receipts: ExternalReceipt[] = jobs.slice(0, 10).map((j) => ({
        platform: j.platform,
        id: j.items[0]?.id ?? "",
        url: j.items[0]?.url ?? "",
        ...(j.handle ? { handle: j.handle } : {}),
        owner: j.owner,
        ...(j.owner === "delegated" && j.holder ? { holder: j.holder } : {}),
      }));
      const key = receiptKey(id);
      if (noteKeysSlice.getSnapshot()[noteKeyOf(me, key)] === "removed") continue;
      const held = notesSlice.getSnapshot().find((n) => n.key === key && n.by === me);
      const at = Math.min(...jobs.map((j) => j.runAt));
      const draft = localCell.getSnapshot().drafts.find((d) => d.id === id && d.scheduledAt === at && d.submitted === true);
      const relations = draft && (!held || held.at === at) ? publicationRelations(draft) : relationsOf(held ?? {});
      const signedAt = at + (Object.keys(relations).length > 0 ? 1 : 0);
      for (const receipt of held?.receipts ?? []) {
        if (receipts.length >= 30) break;
        if (!receipts.some((r) => r.platform === receipt.platform && (r.id === receipt.id || r.url === receipt.url)))
          receipts.push(receipt);
      }
      const want = new Set(receipts.map((r) => `${r.platform}|${r.id}`));
      if (
        held &&
        sameData(relationsOf(held), relations) &&
        held.receipts.length === want.size &&
        held.receipts.every((r) => want.has(`${r.platform}|${r.id}`))
      )
        continue;
      const source = [...jobs].sort((a, b) => Number(a.platform === "ins") - Number(b.platform === "ins")).find((j) => j.posts);
      const posts = source?.posts ?? [];
      const segments = posts.slice(0, 25).map((p) => p.text.slice(0, 5000));
      const rawMedia = [
        ...new Map(
          posts.flatMap((p) => p.media ?? []).map((m) => [m.cid, { cid: m.cid, mime: m.mime, ...(m.alt ? { alt: m.alt } : {}) }]),
        ).values(),
      ].slice(0, 20);
      const media = await withNoteBlobs(rawMedia);
      if (ctx.city.now().did !== city || ctx.city.now().me !== me) return;
      await Notes.put(ctx.store, {
        to: city,
        key,
        at: held ? Math.max(held.at + 1, signedAt) : signedAt,
        body: {
          ...relations,
          text: segments
            .map((x) => x.trim())
            .filter(Boolean)
            .join("\n\n")
            .slice(0, 20_000),
          segments,
          ...(media.length > 0 ? { media } : {}),
          receipts,
        },
      });
    }
  };

  const withdrawAgain = async (draft: PostDraft, jobsBy: ReadonlyMap<SocialPlatform, readonly ReadJob[]>): Promise<void> => {
    let left = false;
    for (const platform of new Set(draft.targets.map((t) => t.platform))) {
      const jobs = jobsBy.get(platform);
      const svc = socialOf(platform);
      if (!jobs || !svc) {
        left = true;
        continue;
      }
      if (withdrawStep(jobs.filter((j) => j.id === draft.id)) === "done") continue;
      try {
        await svc.call("unschedule", { id: draft.id });
      } catch {
        left = true;
      }
    }
    if (left || !alive) return;
    const current = localCell.getSnapshot().drafts.find((d) => d.id === draft.id);
    if (!current?.withdrawn) return;
    const { withdrawn: _, ...rest } = current;
    await putDraft(rest);
  };

  const reconcileDrafts = async (jobsBy: ReadonlyMap<SocialPlatform, readonly ReadJob[]>): Promise<void> => {
    const now = ctx.clock.now();
    for (const held of localCell.getSnapshot().drafts) {
      if (held.withdrawn === true && held.scheduledAt === undefined) {
        await withdrawAgain(held, jobsBy);
        continue;
      }
      if (held.scheduledAt === undefined || held.targets.length === 0) continue;
      const runAt = held.scheduledAt;
      const platforms = platformsNow();
      const draft = pinDraft(held, platforms);
      const submitted =
        held.submitted === true ||
        (held.submitted === undefined && (held.outcomes ?? []).some((o) => o.state === "undelivered" || o.state === "missed"));
      const before = new Map((draft.outcomes ?? []).map((o) => [targetKey(o), o]));
      const remaining: DraftTarget[] = [];
      const outcomes: TargetOutcome[] = [];
      let changed = draft.targets.some(
        (t, i) => t.account !== held.targets[i]?.account || (t.holder ?? "") !== (held.targets[i]?.holder ?? ""),
      );
      for (const target of draft.targets) {
        const jobs = jobsBy.get(target.platform);
        const prev = before.get(targetKey(target));
        if (!jobs) {
          remaining.push(target);
          if (prev) outcomes.push(prev);
          continue;
        }
        const account = accountOf(platforms, target);
        const holder = target.owner === "delegated" ? (target.holder ?? account?.holder) : undefined;
        const job = jobs.find(
          (j) =>
            j.id === draft.id &&
            j.owner === target.owner &&
            (target.owner !== "delegated" || !holder || !j.holder || j.holder === holder) &&
            (j.account ? j.account === target.account : true),
        );
        let next: TargetOutcome | undefined;
        if (job?.status === "sent" && job.items.length > 0) {
          changed = true;
          continue;
        }
        const base = {
          platform: target.platform,
          owner: target.owner,
          ...(holder ? { holder } : {}),
          account: target.account,
        };
        if (job?.status === "partial") {
          const lastSentId = job.items.at(-1)?.id ?? prev?.lastId;
          next = {
            ...base,
            state: "partial",
            sent: job.items.length,
            ...(job.posts ? { total: job.posts.length } : {}),
            ...(lastSentId ? { lastId: lastSentId } : {}),
            ...(job.error ? { error: job.error } : {}),
          };
        } else if (job?.status === "failed") {
          next = { ...base, state: "failed", ...(job.error ? { error: job.error } : {}) };
        } else if (job?.status === "sent") {
          next = prev;
        } else if (job && job.runAt !== runAt && runAt > now && submitted) {
          next = await submitOne(draft, target, account, runAt, undefined);
        } else if (job) {
          next = undefined;
        } else if (prev?.state === "partial" || prev?.state === "failed") {
          next = prev;
        } else if (!submitted) {
          next = prev;
        } else if (runAt > now) {
          next = await submitOne(draft, target, account, runAt, undefined);
        } else {
          next = { ...base, state: "missed" };
        }
        remaining.push(target);
        if (next) outcomes.push(next);
        if (!sameOutcome(prev, next)) changed = true;
      }
      if (!alive) return;
      if (remaining.length === 0) {
        await removeDraftLocal(draft.id);
      } else if (changed) {
        const current = localCell.getSnapshot().drafts.find((d) => d.id === draft.id);
        if (!current) continue;
        await putDraft({ ...current, targets: remaining, outcomes });
      }
    }
  };

  const readBack = async (): Promise<void> => {
    await loaded;
    if (!alive) return;
    const jobsBy = await readQueues();
    if (!alive || jobsBy.size === 0) return;
    const view = ctx.city.now();
    if (view.did && view.me) {
      await Promise.all([localReady(notesSlice), localReady(noteKeysSlice)]).catch(() => {});
      const { did, me } = view;
      await signReceipt(() => writeReceipts(did, me, jobsBy));
    }
    await reconcileDrafts(jobsBy);
  };

  const readBackOnce = (): Promise<void> => {
    reading = reading.catch(() => {}).then(readBack);
    return reading;
  };

  const readings = new Map<SocialPlatform, number>();
  const readPlatforms = async (list: readonly SocialPlatform[]): Promise<void> => {
    const asked = new Map<SocialPlatform, number>();
    for (const platform of list) {
      const n = (readings.get(platform) ?? 0) + 1;
      readings.set(platform, n);
      asked.set(platform, n);
    }
    const read = new Map<SocialPlatform, PlatformStatus>();
    await Promise.all(
      list.map(async (platform) => {
        const status = await readPlatform(platform);
        if (readings.get(platform) === asked.get(platform)) read.set(platform, status);
      }),
    );
    if (read.size === 0) return;
    updateLocal({ platforms: localCell.getSnapshot().platforms.map((p) => read.get(p.platform) ?? p) });
  };

  const refreshConnections = async (): Promise<void> => {
    void syncRecaps().catch(() => {});
    await readPlatforms(SOCIAL_PLATFORMS);
    await readBackOnce();
  };

  void refreshConnections();

  ctx.effect(() => {
    const syncAi = (): void => {
      const nextAi = agentClient.status().ready || aiClient.status().ready;
      if (localCell.getSnapshot().aiAvailable !== nextAi) {
        updateLocal({ aiAvailable: nextAi });
      }
    };
    let prevAgentKey = `${agentClient.status().ready}:${agentClient.status().scope}`;
    const stops: (() => void)[] = [
      aiClient.source.subscribe(syncAi),
      agentClient.source.subscribe(() => {
        const st = agentClient.status();
        const nextKey = `${st.ready}:${st.scope}`;
        if (nextKey !== prevAgentKey) {
          prevAgentKey = nextKey;
          if (st.ready) void syncRecaps().catch(() => {});
        }
        syncAi();
      }),
    ];
    for (const platform of SOCIAL_PLATFORMS) {
      let prevKey = `${socialClients[platform].status().ready}:${socialClients[platform].status().scope}`;
      stops.push(
        socialClients[platform].source.subscribe(() => {
          const st = socialClients[platform].status();
          const nextKey = `${st.ready}:${st.scope}`;
          if (nextKey === prevKey) return;
          prevKey = nextKey;
          void readPlatforms([platform])
            .then(() => (socialOf(platform) ? readBackOnce() : undefined))
            .catch(() => {});
        }),
      );
    }
    return () => {
      for (const stop of stops) stop();
    };
  }, "post.services");

  const studio = derive(
    [notesSlice, materialsSlice, grantsSlice, ctx.city.source, localCell, accountRows, calendarSource, entitiesSlice],
    (allNotes, matFold, rawGrants, cityView, loc, rows, cal, rawEntities): PostSnapshot => {
      const me = cityView.me;
      const city = cityView.did ?? "";
      const posted = me ? allNotes.filter((n) => n.by === me) : allNotes;
      const now = ctx.clock.now();
      const resolved = matFold.resolve(cityView, sharedCalendar ? cal : undefined);
      const grants = resolveSocialGrants(rawGrants, cityView);
      const sharedKeys = new Set(grants.map((g) => `${g.platform}\u0000${g.holder}\u0000${g.account}`));
      const withShared = (list: readonly PlatformStatus[]): PlatformStatus[] =>
        list.map((p) => ({
          ...p,
          accounts: p.accounts.map((a) => {
            const holder = a.owner === "me" ? me : a.owner === "city" ? city : undefined;
            const shared = holder ? sharedKeys.has(`${p.platform}\u0000${holder}\u0000${a.id}`) : false;
            return shared ? { ...a, shared: true } : a;
          }),
        }));

      return {
        now,
        zoneMinutes: ctx.clock.zone(now),
        cityDid: city,
        me: me ?? null,
        aiAvailable: loc.aiAvailable,
        platforms: withShared(
          withRecordedAccounts(
            loc.platforms,
            rows.map((r) => r.body),
            city,
          ),
        ),
        slotTimes: loc.slotTimes,
        drafts: visibleDrafts(loc.drafts, loc.recaps, cityView),
        recordings: visibleRecordings(loc.recaps, cityView),
        readyForFill: readyForFill(loc.drafts, loc.recaps, cityView),
        revisions: visibleRevisions(loc.drafts, loc.recaps, cityView),
        posted,
        replies: loc.replies,
        loadingReplies: loc.loadingReplies,
        ...(loc.repliesSyncedAt !== undefined ? { repliesSyncedAt: loc.repliesSyncedAt } : {}),
        ...(Object.keys(loc.replyErrors).length > 0 ? { replyErrors: loc.replyErrors } : {}),
        channels: resolved.channels,
        archiveMaterials: resolved.archiveMaterials,
        privateMaterials: resolved.ownPrivateMaterials,
        materialPrefs: loc.materialPrefs,
        tapeQuotes: loc.tapeQuotes,
        residents: cityView.residents,
        ...(cityView.openSeats ? { openSeats: cityView.openSeats } : {}),
        ...(cityView.seatDids ? { seatDids: cityView.seatDids } : {}),
        holders: {
          coordinator: cityView.holders.coordinator,
          curator: cityView.holders.curator,
        },
        grants,
        entities: resolveSocialEntities(rawEntities, (did) => cityView.holders.coordinator.includes(did)),
      };
    },
  );

  const tile = derive([localCell], (loc) => {
    const queuedLocal = loc.drafts.filter((d) => d.scheduledAt !== undefined).length;
    const unreplied = loc.replies.filter(replyWaiting).length;
    return {
      waiting: unreplied,
      label: queuedLocal > 0 ? `${queuedLocal}` : "",
      unread: unreplied > 0,
    };
  });

  let lastEvents: PostEvents = { loaded: false, rows: new Map() };
  const events = derive(
    [fallbackEventsHeld, fallbackEventsStatus, materialsSlice, ctx.city.source, calendarSource],
    (held, status, matFold, cityView, cal) => {
      if (sharedCalendar ? !cal.ready : !status.ready) return lastEvents;
      const readable = new Map<string, string[]>();
      for (const m of matFold.resolve(cityView, sharedCalendar ? cal : undefined).archiveMaterials) {
        const sourceEvent = materialEvent(m);
        if (m.source !== "archive" || !sourceEvent) continue;
        const list = readable.get(sourceEvent) ?? [];
        list.push(m.ref);
        readable.set(sourceEvent, list);
      }
      const rows = new Map<string, PostEventRow>();
      const happenings = sharedCalendar ? cal.happenings : calendarFromHeld(held, cityView, v02FromHeld(held, cityView.did));
      for (const h of happenings) {
        const row: PostEventRow = {
          event: h.ref,
          title: h.body.title,
          start: h.body.start,
          end: h.body.end,
          place: h.body.place,
          ...(h.body.tz ? { tz: h.body.tz } : {}),
          cancelled: h.standing === "cancelled",
          materials: readable.get(h.ref) ?? [],
        };
        const was = lastEvents.rows.get(h.ref);
        rows.set(h.ref, was && sameEventRow(was, row) ? was : row);
      }
      const kept = lastEvents.loaded && rows.size === lastEvents.rows.size && [...rows].every(([k, v]) => lastEvents.rows.get(k) === v);
      if (!kept) lastEvents = { loaded: true, rows };
      return lastEvents;
    },
  );

  const putDraft = async (draft: PostDraft): Promise<void> => {
    const previous = localCell.getSnapshot().drafts.find((d) => d.id === draft.id);
    const cleaned = cleanDraft(draft, Math.max(ctx.clock.now(), (previous?.updatedAt ?? -1) + 1));
    const rest = localCell.getSnapshot().drafts.filter((d) => d.id !== cleaned.id);
    updateLocal({ drafts: sortDrafts([cleaned, ...rest]) });
    await DraftStore.put(ctx.data, cleaned.id, storedDraft(cleaned));
    if (cleaned.id.startsWith("recap-")) afterEdit?.();
  };

  const removeDraftLocal = async (draftId: string): Promise<void> => {
    let next = localCell.getSnapshot().drafts.filter((d) => d.id !== draftId);
    let freshSeed: PostDraft | undefined;
    if (next.length === 0) {
      freshSeed = defaultDraft(ctx.clock.now(), platformsNow());
      next = [freshSeed];
    }
    updateLocal({ drafts: sortDrafts(next) });
    await ctx.data.remove("post/draft", draftId);
    if (draftId.startsWith("recap-")) afterEdit?.();
    if (freshSeed) {
      await DraftStore.put(ctx.data, freshSeed.id, storedDraft(freshSeed));
    }
  };

  const contentOf = (draft: PostDraft): ThreadSegment[] => {
    const recap = isDraftRecap(draft);
    if (draft.format === "article" || recap) {
      if (!draftHasArticleContent({ ...draft, format: "article" })) return [];
      if (recap || recapEdition(draft).edition || recapEdition(draft).lang) return [{ id: draft.id, ...articleToLongPostText(draft) }];
      const built = articleToThreadSegments(draft, draft.updatedAt || ctx.clock.now());
      return built.filter((s) => s.text.trim().length > 0 || s.media.length > 0);
    }
    return draft.segments.filter((s) => s.text.trim().length > 0 || s.media.length > 0);
  };

  const postsFor = (draft: PostDraft, platform: SocialPlatform, insSlides: readonly MediaAttachment[] | undefined): SocialPost[] => {
    if (!supportsDraft(draft, platform, allMaterialsNow())) throw refusal(ARTICLE_TARGET_ERROR);
    if (draft.format === "article" || isDraftRecap(draft)) {
      const long = articleToLongPostText(draft);
      const caption = (draft.caption.trim() || long.text).slice(0, 2200);
      if (platform === "ins" && insSlides && insSlides.length > 0) {
        return [{ text: caption, media: insSlides.map((m) => ({ cid: m.cid, mime: m.mime, ...(m.alt ? { alt: m.alt } : {}) })) }];
      }
      return articleToPlatformPosts(draft, platform).map((p) => ({
        text: p.text,
        ...(p.media ? { media: p.media.map((m) => ({ cid: m.cid, mime: m.mime, ...(m.alt ? { alt: m.alt } : {}) })) } : {}),
      }));
    }
    const segments = contentOf(draft);
    const xTexts = formatXPosts({ texts: segments.map((s) => s.text), numbered: draft.xNumbered });
    const caption = draft.caption.trim() || segments.map((s) => s.text).join("\n\n");
    if (platform === "ins" && insSlides && insSlides.length > 0) {
      return [{ text: caption, media: insSlides.map((m) => ({ cid: m.cid, mime: m.mime, ...(m.alt ? { alt: m.alt } : {}) })) }];
    }
    return segments.map((s, idx) => ({
      text: platform === "x" ? (xTexts[idx] ?? s.text) : s.text,
      ...(s.media.length > 0
        ? {
            media: s.media.map((m) => {
              const resolved = mediaForPlatform(m, platform);
              return { cid: resolved.cid, mime: resolved.mime, ...(m.alt ? { alt: m.alt } : {}) };
            }),
          }
        : {}),
    }));
  };

  const extrasFor = (draft: PostDraft, platform: SocialPlatform): { channel?: string; caption?: string } => {
    const caption =
      draft.caption.trim() ||
      (draft.format === "article"
        ? articleToLongPostText(draft).text.slice(0, 2200)
        : contentOf(draft)
            .map((s) => s.text)
            .join("\n\n"));
    return {
      ...(platform === "farcaster" && draft.channel ? { channel: draft.channel } : {}),
      ...(platform === "ins" ? { caption } : {}),
    };
  };

  const dropAccountless = async (draft: PostDraft): Promise<void> => {
    for (const platform of new Set(draft.targets.map((t) => t.platform))) {
      const svc = socialOf(platform);
      if (!svc) continue;
      try {
        const res = await svc.call("queue", {});
        if (res.jobs.some((j) => j.id === draft.id && !j.account && j.status === "queued")) {
          await svc.call("unschedule", { id: draft.id });
        }
      } catch {}
    }
  };

  const withNoteBlobs = async <T extends { readonly cid: string; readonly mime: string }>(items: readonly T[]) =>
    Promise.all(
      items.map(async (m) => {
        if ((await ctx.files.state(m.cid).catch(() => "absent")) === "absent") return m;
        const bytes = await ctx.files.read(m.cid).catch(() => undefined);
        if (!bytes) return m;
        const kept = await ctx.files.put(bytes, m.mime).catch(() => undefined);
        return kept ? { ...m, blob: kept.ref } : m;
      }),
    );

  const stagePostsMedia = async (
    svc: SocialService,
    platform: SocialPlatform,
    posts: readonly SocialPost[],
    staged: Map<SocialPlatform, Set<string>>,
    draftGuard?: { readonly id: string; readonly check: () => void },
  ): Promise<void> => {
    let sent = staged.get(platform);
    if (!sent) {
      sent = new Set<string>();
      staged.set(platform, sent);
    }
    const pendingItems: { readonly cid: string; readonly mime: string }[] = [];
    const seenBatch = new Set<string>();
    for (const p of posts) {
      for (const m of p.media ?? []) {
        if (!m.cid || sent.has(m.cid) || seenBatch.has(m.cid)) continue;
        seenBatch.add(m.cid);
        pendingItems.push({ cid: m.cid, mime: m.mime });
      }
    }
    if (pendingItems.length === 0) return;

    let nextIdx = 0;
    const workers = Array.from({ length: Math.min(STAGE_MEDIA_CONCURRENCY, pendingItems.length) }, async () => {
      for (;;) {
        const m = pendingItems[nextIdx];
        nextIdx += 1;
        if (!m) break;
        draftGuard?.check();
        try {
          const existing = await svc.call("upload", { cid: m.cid, mime: m.mime });
          if (existing.cid === m.cid) {
            sent.add(m.cid);
            continue;
          }
        } catch (err) {
          const word = classifyServiceFailure(err, { dispatched: true }).word;
          const isFileErr = (err as { name?: unknown })?.name === "FileError";
          if (word && !isFileErr && word !== "not-found" && word !== "none") {
            const detail = typeof (err as { detail?: unknown })?.detail === "string" ? (err as { detail: string }).detail : "";
            if (!(word === "bad" && detail.includes("input.bytes"))) throw err;
          }
        }
        draftGuard?.check();
        const fileState = await ctx.files.state(m.cid).catch(() => "absent" as const);
        if (fileState === "absent") {
          sent.add(m.cid);
          continue;
        }
        const bytes = await ctx.files.read(m.cid).catch(() => undefined);
        if (!bytes) continue;
        const isVideo = isVideoMime(m.mime);
        const maxBytes = isVideo ? MAX_POST_VIDEO_BYTES : MAX_POST_IMAGE_BYTES;
        if (bytes.byteLength > maxBytes) {
          throw refusal(isVideo ? "Short video cannot exceed 50 MB" : "Each image must be 5 MB or smaller.");
        }
        if (bytes.byteLength <= SOCIAL_UPLOAD_CHUNK_BYTES) {
          await askSameSendAgainWhenLate(() => {
            draftGuard?.check();
            return svc.call("upload", { bytes, mime: m.mime, ...(draftGuard ? { cid: m.cid } : {}) });
          }, 2);
        } else {
          const uploadId = `up-${digestHex(`${draftGuard?.id ?? platform}:${m.cid}:${bytes.byteLength}`)}`;
          for (let offset = 0; offset < bytes.byteLength; offset += SOCIAL_UPLOAD_CHUNK_BYTES) {
            const end = Math.min(bytes.byteLength, offset + SOCIAL_UPLOAD_CHUNK_BYTES);
            await askSameSendAgainWhenLate(() => {
              draftGuard?.check();
              return svc.call("upload", {
                bytes: bytes.subarray(offset, end),
                ...(draftGuard ? { cid: m.cid } : {}),
                mime: m.mime,
                uploadId,
                offset,
                total: bytes.byteLength,
                done: end >= bytes.byteLength,
              });
            }, 2);
          }
        }
        sent.add(m.cid);
      }
    });
    await Promise.all(workers);
  };

  const assertXWithinLimit = (draft: PostDraft): void => {
    if (draft.format === "article" || isDraftRecap(draft)) {
      const longText = articleToLongPostText(draft).text;
      if (longText.length > 100_000) {
        throw refusal("Article exceeds X’s 100,000-character limit.");
      }
      return;
    }
    const xPosts = postsFor(draft, "x", undefined);
    for (let i = 0; i < xPosts.length; i++) {
      const metrics = measureXPost(xPosts[i]?.text ?? "");
      if (metrics.over) {
        throw refusal("Post {n} is over X’s character limit ({weight}/280).", {
          n: i + 1,
          used: metrics.cjkUsed,
          weight: metrics.weighted,
        });
      }
    }
  };

  const assertVideoWithinLimits = (draft: PostDraft, platforms: readonly SocialPlatform[]): void => {
    const issues = validateDraftVideo(draft, platforms);
    const first = issues[0];
    if (first) throw refusal(first.message);
  };

  const submitOne = async (
    draft: PostDraft,
    target: DraftTarget,
    account: SocialAccount | undefined,
    runAt: number,
    insSlides: readonly MediaAttachment[] | undefined,
    staged?: Map<SocialPlatform, Set<string>>,
  ): Promise<TargetOutcome | undefined> => {
    const holder = target.owner === "delegated" ? (target.holder ?? account?.holder) : undefined;
    const base = {
      platform: target.platform,
      owner: target.owner,
      ...(holder ? { holder } : {}),
      account: account?.id ?? target.account,
    };
    const svc = socialOf(target.platform);
    if (!svc || !account || account.broken) return { ...base, state: "undelivered" };
    try {
      const recap = isDraftRecap(draft);
      if (recap && target.platform === "x" && draft.format !== "article") {
        throw refusal("Recaps can only be published as an article.");
      }
      const posts = postsFor(draft, target.platform, insSlides);
      const xArticle = (draft.format === "article" || recap) && target.platform === "x" ? articleToXArticlePayload(draft) : undefined;
      const stageTarget = staged ?? new Map();
      await stagePostsMedia(svc, target.platform, posts, stageTarget);
      if (xArticle && xArticle.media.length > 0) {
        await stagePostsMedia(svc, target.platform, [{ text: "", media: [...xArticle.media] }], stageTarget);
      }
      await svc.call("schedule", {
        id: draft.id,
        runAt: Math.round(runAt),
        posts,
        ...(xArticle ? { article: xArticle.article } : {}),
        ...extrasFor(draft, target.platform),
        ...accountArgs(target, account),
      });
      return undefined;
    } catch (err) {
      return { ...base, state: "undelivered", error: messageOf(err).slice(0, 500) };
    }
  };

  const readQuotesInternal = async (itemId: string): Promise<readonly TapeQuote[]> => {
    const cached = localCell.getSnapshot().tapeQuotes[itemId];
    if (cached && cached.length > 0) return cached;
    const resolved = materialsSlice.getSnapshot().resolve(ctx.city.now(), sharedCalendar?.getSnapshot());
    const take = resolved.takesByItemId.get(itemId);
    if (!take) return [];
    let transcript: ReturnType<typeof readTranscript>;
    if (take.body.text?.file) {
      const bytes = await ctx.files.read(take.body.text.file);
      if (bytes) transcript = readTranscript(bytes);
    }
    const quotes = extractTapeQuotes(take, transcript);
    updateLocal({ tapeQuotes: { ...localCell.getSnapshot().tapeQuotes, [itemId]: quotes } });
    return quotes;
  };

  const readDeckChaptersInternal = async (
    itemId: string,
    preferredLang?: string,
    slideTexts?: ReadonlyMap<number, string>,
    allowLegacySplitDeckRef = false,
  ): Promise<{
    readonly item: MaterialItem | undefined;
    readonly pool: readonly MaterialItem[];
    readonly chapters: readonly DeckChapter[];
    readonly article?: DeckArticleContent;
    readonly chosenLang?: string;
    readonly chosenCredits?: CreatorCredits;
    readonly articleRef?: string;
  }> => {
    const resolved = materialsSlice.getSnapshot().resolve(ctx.city.now(), sharedCalendar?.getSnapshot());
    const pool = [...resolved.archiveMaterials, ...resolved.ownPrivateMaterials];
    const item = pool.find((m) => m.id === itemId || m.ref === itemId);
    if (!item) return { item: undefined, pool, chapters: [] };
    const parentDeck =
      item.article?.deckRef !== undefined ? pool.find((m) => m.ref === item.article?.deckRef && m.deck !== undefined) : undefined;
    const take = resolved.takesByItemId.get(item.id) ?? (parentDeck ? resolved.takesByItemId.get(parentDeck.id) : undefined);
    const legacySplitRecap =
      allowLegacySplitDeckRef && item.deck !== undefined
        ? pool.find((m) => m.ref === `deck:${item.ref}` && m.article !== undefined)
        : undefined;
    const articleList = isImportableArticleMaterial(item)
      ? (item.article?.articles ?? item.deck?.articles ?? [])
      : (legacySplitRecap?.article?.articles ?? []);
    let article: DeckArticleContent | undefined;
    let articleRef: string | undefined;
    let chosenLang: string | undefined;
    let chosenCredits: CreatorCredits | undefined;
    if (articleList.length > 0) {
      const want = preferredLang?.trim() ?? "";
      const chosen =
        articleList.find((a) => a.lang === want) ??
        (want ? articleList.find((a) => a.lang.split("-")[0] === want.split("-")[0]) : undefined) ??
        articleList.find((a) => a.lang === "") ??
        articleList[0];
      if (chosen) {
        const bytes = await ctx.files.read(chosen.cid).catch(() => undefined);
        if (bytes) article = readPostDeckArticle(bytes);
        chosenLang = chosen.lang.trim() || article?.lang.trim();
        chosenCredits = editionCredits(chosen, item);
        if (article && chosen.by && chosen.key) articleRef = ref(chosen.by, chosen.key);
      }
    }
    let transcript: ReturnType<typeof readTranscript>;
    if (take?.body.text?.file) {
      const bytes = await ctx.files.read(take.body.text.file).catch(() => undefined);
      if (bytes) transcript = readTranscript(bytes);
    }
    const flips = item.deck?.flips ?? parentDeck?.deck?.flips;
    const flipEnd = item.deck?.flipEnd ?? parentDeck?.deck?.flipEnd;
    const about = editionLead(item, article, articleList.length);
    const chapters = buildDeckChapters({
      title: article?.title || item.title,
      ...(about ? { about } : {}),
      pages: item.deck?.pages ?? item.article?.pages ?? parentDeck?.deck?.pages ?? 1,
      ...(article ? { article } : {}),
      ...(flips ? { flips } : {}),
      ...(flipEnd !== undefined ? { flipEnd } : {}),
      ...(take ? { take } : {}),
      ...(transcript ? { transcript } : {}),
      ...(slideTexts ? { slideTexts } : {}),
    });
    return {
      item,
      pool,
      chapters,
      ...(article ? { article } : {}),
      ...(chosenLang ? { chosenLang } : {}),
      ...(chosenCredits ? { chosenCredits } : {}),
      ...(articleRef ? { articleRef } : {}),
    };
  };

  const buildArticleFromMaterial = (opts: {
    readonly item: MaterialItem;
    readonly pool: readonly MaterialItem[];
    readonly chapters: readonly DeckChapter[];
    readonly hydratedArticle?: DeckArticleContent;
    readonly explicitSlides?: ReadonlyMap<number, MediaAttachment>;
    readonly now: number;
  }): {
    readonly title: string;
    readonly subtitle?: string;
    readonly lead: string;
    readonly blocks: ArticleBlock[];
    readonly usedFromRefs: readonly string[];
  } => {
    const { item, pool, chapters, hydratedArticle, explicitSlides, now } = opts;
    const event = materialEvent(item);
    const slidesByPage = buildItemSlidesMap(item, explicitSlides, pool);
    const photosByKey = buildMaterialPhotosMap(pool, event);
    const coverCid = item.article?.cover?.cid ?? item.posterCid ?? item.cid;
    const coverMime = item.article?.cover?.type ?? item.posterMime ?? item.mime ?? "image/jpeg";
    const coverMedia: MediaAttachment | undefined =
      coverCid && coverMime.toLowerCase().startsWith("image/")
        ? {
            cid: coverCid,
            mime: coverMime,
            alt: hydratedArticle?.title || item.title,
            origin: item.source === "private" ? "pod" : "archive",
            fromRef: item.ref,
          }
        : undefined;
    const fallbackLead = editionLead(item, hydratedArticle);
    if (hydratedArticle?.manuscript) {
      const itemFrom = item.from ?? item.article?.from ?? [];
      const linkedCoverPhoto =
        coverCid !== undefined
          ? [...photosByKey.values()].find((a) => a.cid === coverCid && a.fromRef !== undefined && itemFrom.includes(a.fromRef))
          : undefined;
      const explicitCoverMedia =
        linkedCoverPhoto ??
        (item.article?.cover?.cid && item.article.cover.type.toLowerCase().startsWith("image/") && !item.article.deckRef
          ? {
              cid: item.article.cover.cid,
              mime: item.article.cover.type,
              origin: item.source === "private" ? "pod" : ("archive" as const),
              fromRef: item.ref,
            }
          : undefined);
      return manuscriptToArticle({
        title: hydratedArticle.title || item.title,
        ...(fallbackLead ? { fallbackLead } : {}),
        manuscript: hydratedArticle.manuscript,
        slidesByPage,
        photosByKey,
        ...(explicitCoverMedia ? { explicitCoverMedia } : {}),
        ...(coverMedia ? { fallbackSlide1Media: coverMedia } : {}),
        now,
      });
    }
    const fallback = deckChaptersToArticle({
      title: hydratedArticle?.title || item.title,
      lead: fallbackLead,
      chapters,
      slidesByPage,
      ...(coverMedia ? { coverMedia } : {}),
      now,
    });
    return { ...fallback, ...(hydratedArticle?.subtitle ? { subtitle: hydratedArticle.subtitle } : {}), usedFromRefs: [] };
  };

  const segmentsFrom = async (matched: readonly MaterialItem[], now: number) => {
    const segments: ThreadSegment[] = [];
    const sources = new Set(matched.map((item) => item.ref));
    for (let i = 0; i < matched.length; i++) {
      const item = matched[i];
      if (!item) continue;
      if (isImportableArticleMaterial(item) && !item.publication) {
        const { pool, chapters, article: hydratedArticle, articleRef } = await readDeckChaptersInternal(item.id);
        if (articleRef) sources.add(articleRef);
        if (item.article?.deckRef) sources.add(item.article.deckRef);
        const art = buildArticleFromMaterial({
          item,
          pool,
          chapters,
          ...(hydratedArticle ? { hydratedArticle } : {}),
          now: now + i * 30,
        });
        for (const r of art.usedFromRefs) sources.add(r);
        const deckSegs = articleToThreadSegments({ ...art, segments: [] }, now + i * 30 + 10);
        segments.push(...deckSegs);
        continue;
      }
      if (item.kind === "audio") {
        const quotes = await readQuotesInternal(item.id);
        const top = quotes[0];
        const text = top ? `「${top.text}」 — ${top.speaker}（${item.title} ${top.timeLabel}）` : `${item.title}\n${item.excerpt}`;
        segments.push({
          id: newKey(now + i + 1, `mseg${i}`),
          text,
          media: [],
        });
        continue;
      }

      if (item.kind === "text" && matched.length === 1 && item.fullText && item.fullText.length > 140) {
        const parts = splitTextDeterministic(item.title, item.fullText);
        for (let k = 0; k < parts.length; k++) {
          segments.push({
            id: newKey(now + k + 1, `tseg${k}`),
            text: parts[k] ?? "",
            media: [],
          });
        }
        continue;
      }

      const baseText =
        item.kind === "link" && item.url
          ? `${item.title}\n${item.url}`
          : item.kind === "text"
            ? item.fullText?.slice(0, 260) || item.excerpt || item.title
            : item.excerpt || item.title;

      segments.push({
        id: newKey(now + i + 1, `mseg${i}`),
        text: baseText.trim(),
        media: item.cid
          ? [
              {
                cid: item.cid,
                mime: item.mime ?? (item.kind === "video" ? "video/mp4" : "image/jpeg"),
                alt: item.title,
                origin: item.source === "private" ? "pod" : "archive",
                fromRef: item.ref,
                ...(item.posterCid ? { posterCid: item.posterCid, ...(item.posterMime ? { posterMime: item.posterMime } : {}) } : {}),
                ...(item.durationMs !== undefined ? { durationMs: item.durationMs } : {}),
                ...(item.width !== undefined ? { width: item.width } : {}),
                ...(item.height !== undefined ? { height: item.height } : {}),
                ...(item.size !== undefined ? { size: item.size } : {}),
              },
            ]
          : [],
      });
    }
    return { segments, from: [...sources].slice(0, 40) };
  };

  const readStudio = async (): Promise<PostSnapshot> => {
    await Promise.all([
      loaded,
      accountRows.ready().catch(() => undefined),
      localReady(notesSlice).catch(() => undefined),
      localReady(noteKeysSlice).catch(() => undefined),
      localReady(materialsSlice).catch(() => undefined),
      localReady(grantsSlice).catch(() => undefined),
      localReady(entitiesSlice).catch(() => undefined),
      eventsSlice
        ? localReady(eventsSlice).catch(() => undefined)
        : sharedCalendar
          ? domainCalendarReady(sharedCalendar).catch(() => undefined)
          : Promise.resolve(),
    ]);
    return studio.getSnapshot();
  };

  const saveXDraft = async (input: XDraftRequest): Promise<XDraftReceipt> => {
    await loaded;
    const assertTarget = () => {
      const viewer = ctx.city.now();
      if (!alive || !viewer.did || viewer.did !== input.cityDid || !viewer.me || viewer.me !== input.viewerDid) {
        throw refusal("The viewer or city changed. Reopen Post and retry.");
      }
      return exactXAccount(platformsNow(), input.target, input.expectedHandle);
    };
    const account = assertTarget();
    const svc = socialClients.x.bridge();
    if (!svc) throw refusal("X service is offline.");
    const { article, media } = await prepareXDraft(input.article, async (bytes, mime) => {
      assertTarget();
      return ctx.files.put(bytes, mime);
    });
    assertTarget();
    const id = `xdraft-${digestHex(JSON.stringify([input.cityDid, input.sourceId, account.id]))}`;
    if (media.length) await stagePostsMedia(svc, "x", [{ text: "", media }], new Map(), { id, check: assertTarget });
    try {
      const res = await askSameSendAgainWhenLate(() => {
        assertTarget();
        return svc.call("savedraft", {
          id,
          article,
          ...accountArgs(input.target, account),
          account: account.id,
        });
      }, X_DRAFT_LATE_ASKS);
      assertTarget();
      const remote = res.items[0];
      if (res.items.length !== 1 || !remote || !/^[1-9]\d*$/.test(remote.id)) {
        throw refusal("Check X Drafts before trying again. The save was not confirmed.");
      }
      return { id: remote.id, url: `https://x.com/compose/articles/edit/${remote.id}`, handle: account.handle, account: account.id };
    } catch (err) {
      const trouble = troubleOf(err);
      const detail = serviceDetailMessage(err);
      if (detail !== messageOf(err) && (trouble === "refused" || trouble === "bad" || trouble === "auth")) {
        throw refusal(detail);
      }
      throw err;
    }
  };

  const commands = postCommands({
    saveXDraft,
    readStudio,
    matchesRecap(draft, job, version) {
      const { drafts, recaps } = localCell.getSnapshot();
      return alive && drafts.includes(draft) && matchesPersonalRecap(draft, recaps, ctx.city.now(), job, version);
    },
    async createDraft(initial = "", scheduledAt, targets, relations = {}, media, format) {
      await loaded;
      const snap = localCell.getSnapshot();
      const rawTexts = typeof initial === "string" ? [initial] : [...initial];
      const hasInitialContent = rawTexts.some((t) => t.trim().length > 0);
      if (media && format === "article") throw refusal("Use an article block for this attachment.");
      if (!media && !hasInitialContent && scheduledAt === undefined) {
        const desired = new Set((targets ?? defaultTargets(platformsNow())).map(targetKey));
        const existingBlank = snap.drafts.find(
          (d) =>
            isBlankDraft(d) &&
            (d.format ?? "short") === (format ?? "short") &&
            d.targets.length === desired.size &&
            d.targets.every((t) => desired.has(targetKey(t))),
        );
        if (existingBlank && Object.keys(relations).length === 0) return existingBlank.id;
      }
      const now = ctx.clock.now();
      const segments: ThreadSegment[] = (rawTexts.length > 0 ? rawTexts : [""]).slice(0, 25).map((text, idx) => ({
        id: newKey(now + idx, `seg${idx + 1}`),
        text: text.slice(0, 5000),
        media: media && idx === 0 ? [media] : [],
      }));
      const draft: PostDraft = {
        ...defaultDraft(now, platformsNow(), localCell.getSnapshot().drafts),
        ...relations,
        segments,
        ...(format === "article" ? { format, blocks: [] } : {}),
        ...(targets ? { targets: [...targets] } : {}),
        ...(scheduledAt !== undefined ? { scheduledAt: Math.round(scheduledAt), submitted: false } : {}),
      };
      await putDraft(draft);
      return draft.id;
    },

    async saveDraft(draft) {
      await loaded;
      const existing = localCell.getSnapshot().drafts.find((d) => d.id === draft.id);
      const recap = (existing !== undefined && isDraftRecap(existing)) || isDraftRecap(draft);
      if (recap) {
        if (draft.format === "short") {
          throw refusal("Recaps can only be published as an article.");
        }
        const convertedBlocks =
          draft.blocks && draft.blocks.length > 0
            ? draft.blocks
            : existing?.blocks && existing.blocks.length > 0
              ? existing.blocks
              : threadSegmentsToArticle(draft, ctx.clock.now()).blocks;
        const preserveLegacyEdition = /^recap-[0-9a-fA-F]+(?:-|$)/.test(draft.id) && !draft.workKind && !existing?.workKind;
        await putDraft({
          ...draft,
          ...(preserveLegacyEdition
            ? {}
            : { workKind: draft.workKind === "transcript" || existing?.workKind === "transcript" ? "transcript" : "recap" }),
          format: "article",
          blocks: convertedBlocks,
          segments: [],
        });
        return;
      }
      await putDraft(draft);
    },

    async duplicateDraft(draftId) {
      await loaded;
      const found = localCell.getSnapshot().drafts.find((d) => d.id === draftId);
      if (!found) throw new Error("Couldn’t find this draft.");
      const now = ctx.clock.now();
      const copy: PostDraft = {
        ...found,
        id: freshDraftId(now, "copy", localCell.getSnapshot().drafts),
        segments: found.segments.map((seg, i) => ({
          id: newKey(now + i + 1, `cseg${i}`),
          text: seg.text,
          media: seg.media,
        })),
        pinned: false,
        updatedAt: now,
      };
      const { scheduledAt: _, outcomes: __, submitted: ___, ...unscheduledCopy } = copy;
      await putDraft(unscheduledCopy);
      return unscheduledCopy.id;
    },

    async deleteDraft(draftId) {
      await loaded;
      await removeDraftLocal(draftId);
    },

    async togglePinDraft(draftId) {
      await loaded;
      const found = localCell.getSnapshot().drafts.find((d) => d.id === draftId);
      if (!found) throw new Error("Couldn’t find this draft.");
      await putDraft({ ...found, pinned: !found.pinned });
    },

    async setSlotTimes(times) {
      await loaded;
      const cleaned = [...new Set(times.map((t) => t.trim()).filter((t) => SLOT_TIME.test(t)))].sort();
      if (cleaned.length === 0) throw new Error("Enter each time as HH:MM, like 12:00.");
      await SlotStore.put(ctx.data, "prefs", { times: cleaned });
      updateLocal({ slotTimes: cleaned });
    },

    async uploadMedia(rawBytes, rawMime, alt, opts) {
      const extracted = !rawMime.startsWith("video/") ? extractCameraPhotoJpeg(rawBytes) : undefined;
      const bytes = extracted ? extracted.bytes : rawBytes;
      const mime = extracted ? extracted.type : rawMime;
      const probed = !mime.startsWith("video/") ? (extracted ?? probeImageMeta(bytes)) : undefined;
      const kept = await ctx.files.put(bytes, mime);
      const origin = opts?.origin ?? "local";
      const fromRef = opts?.fromRef;
      return {
        cid: kept.cid,
        mime: kept.type,
        ...(alt ? { alt: alt.slice(0, 1000) } : {}),
        origin,
        ...(fromRef ? { fromRef } : {}),
        ...(opts?.posterCid ? { posterCid: opts.posterCid, ...(opts.posterMime ? { posterMime: opts.posterMime } : {}) } : {}),
        ...(opts?.durationMs !== undefined ? { durationMs: opts.durationMs } : {}),
        ...(opts?.width !== undefined ? { width: opts.width } : probed?.w ? { width: probed.w } : {}),
        ...(opts?.height !== undefined ? { height: opts.height } : probed?.h ? { height: probed.h } : {}),
        size: extracted ? bytes.byteLength : (opts?.size ?? bytes.byteLength),
      };
    },

    async publishDraft({ draftId, insSlides }) {
      await loaded;
      const snap = localCell.getSnapshot();
      const found = snap.drafts.find((d) => d.id === draftId);
      if (!found) throw new Error("Couldn’t find this draft.");
      const draft = pinDraft(found, platformsNow());
      const nonEmptySegments = contentOf(draft);
      if (nonEmptySegments.length === 0) throw new Error("Write something first.");

      const scheduled = draft.scheduledAt !== undefined && draft.submitted !== false;
      const before = new Map((draft.outcomes ?? []).map((o) => [targetKey(o), o]));
      const wanted = draft.targets.filter((tg) => !scheduled || before.has(targetKey(tg)));
      const usable = (tg: DraftTarget): boolean => {
        const account = accountOf(platformsNow(), tg);
        return account !== undefined && !account.broken;
      };
      const chosen = wanted.filter(usable);
      const skipped = wanted.filter((tg) => !usable(tg));
      if (wanted.length === 0) {
        throw new Error(
          scheduled && before.size === 0
            ? "This draft is scheduled. To send it now, unschedule it first."
            : "Choose at least one destination.",
        );
      }
      const ordered = [...chosen].sort((a, b) => SOCIAL_PLATFORMS.indexOf(a.platform) - SOCIAL_PLATFORMS.indexOf(b.platform));
      if (ordered.some((tg) => tg.platform === "x")) assertXWithinLimit(draft);
      assertVideoWithinLimits(
        draft,
        ordered.map((tg) => tg.platform),
      );

      const now = ctx.clock.now();
      const city = ctx.city.now().did;
      const noteKey = newKey(now, nonEmptySegments[0]?.text.slice(0, 16) ?? "post");

      const receipts: ExternalReceipt[] = [];
      const errors: string[] = [];
      const results: PublishResult[] = [];
      const done = new Set<string>();
      const outcomes = new Map(before);
      const staged = new Map<SocialPlatform, Set<string>>();
      let sentCount = 0;

      for (const target of ordered) {
        const account = accountOf(platformsNow(), target);
        const key = targetKey(target);
        const label = accountLabel(target.platform, account);
        const prev = before.get(key);
        const svc = socialOf(target.platform);
        if (!svc) {
          errors.push(`${label}: offline`);
          results.push({ platform: target.platform, label, ok: false, error: "offline" });
          continue;
        }
        const all = postsFor(draft, target.platform, insSlides);
        const skip = prev?.state === "partial" ? Math.min(prev.sent ?? 0, all.length) : 0;
        const posts = all.slice(skip);
        if (posts.length === 0) {
          done.add(key);
          outcomes.delete(key);
          continue;
        }
        try {
          const recap = isDraftRecap(draft);
          if (recap && target.platform === "x" && (draft.format !== "article" || skip > 0)) {
            throw refusal("Recaps can only be published as an article.");
          }
          const xArticle =
            (draft.format === "article" || recap) && target.platform === "x" && skip === 0 ? articleToXArticlePayload(draft) : undefined;
          await stagePostsMedia(svc, target.platform, posts, staged);
          if (xArticle && xArticle.media.length > 0) {
            await stagePostsMedia(svc, target.platform, [{ text: "", media: [...xArticle.media] }], staged);
          }
          const replyToId = prev?.state === "partial" && prev.lastId ? prev.lastId : undefined;
          const extras = extrasFor(draft, target.platform);
          const id = publishIdempotencyKey(draft.id, target, skip, replyToId, extras, posts, xArticle?.article);
          const res = await askSameSendAgainWhenLate(
            () =>
              svc.call("publish", {
                id,
                posts,
                ...(xArticle ? { article: xArticle.article } : {}),
                ...(replyToId ? { replyToId } : {}),
                ...extras,
                ...accountArgs(target, account),
              }),
            xArticle ? X_DRAFT_LATE_ASKS : LATE_ASKS,
          );
          const first = res.items[0];
          const targetHolder = target.owner === "delegated" ? (target.holder ?? account?.holder) : undefined;
          if (first) {
            receipts.push({
              platform: target.platform,
              id: first.id,
              url: first.url,
              ...(account?.handle ? { handle: account.handle } : {}),
              owner: target.owner,
              ...(targetHolder ? { holder: targetHolder } : {}),
            });
            sentCount += 1;
          }
          if (res.error) {
            errors.push(`${label}: ${res.error}`);
            results.push({
              platform: target.platform,
              label,
              ok: false,
              ...(first ? { url: first.url } : {}),
              error: res.error.slice(0, 500),
            });
            const lastSentId = res.items.at(-1)?.id ?? prev?.lastId;
            outcomes.set(key, {
              platform: target.platform,
              owner: target.owner,
              ...(targetHolder ? { holder: targetHolder } : {}),
              account: target.account,
              state: "partial",
              sent: skip + res.items.length,
              total: all.length,
              ...(lastSentId ? { lastId: lastSentId } : {}),
              error: res.error.slice(0, 500),
            });
          } else {
            results.push({ platform: target.platform, label, ok: true, ...(first ? { url: first.url } : {}) });
            done.add(key);
            outcomes.delete(key);
          }
        } catch (err) {
          const msg = serviceDetailMessage(err);
          const trouble = troubleOf(err);
          const errorVal = trouble === "offline" || trouble === "timeout" ? trouble : msg.slice(0, 500);
          const targetHolder = target.owner === "delegated" ? (target.holder ?? account?.holder) : undefined;
          errors.push(`${label}: ${msg}`);
          results.push({ platform: target.platform, label, ok: false, error: errorVal });
          if (prev) outcomes.set(key, { ...prev, error: msg.slice(0, 500) });
          else if (scheduled)
            outcomes.set(key, {
              platform: target.platform,
              owner: target.owner,
              ...(targetHolder ? { holder: targetHolder } : {}),
              account: target.account,
              state: "failed",
              error: msg.slice(0, 500),
            });
        }
      }

      for (const target of skipped) {
        const label = accountLabel(target.platform, accountOf(platformsNow(), target));
        errors.push(`${label}: account`);
        results.push({ platform: target.platform, label, ok: false, error: "account" });
      }

      const rawNoteMedia: MediaAttachment[] = [];
      const seenMediaCids = new Set<string>();
      const collectMedia = (m: MediaAttachment): void => {
        const resolvedList = ordered.map((tg) => mediaForPlatform(m, tg.platform));
        const first = resolvedList[0];
        const uniform = first !== undefined && resolvedList.every((r) => r.cid === first.cid);
        const normalized = uniform ? { ...m, cid: first.cid, mime: first.mime } : m;
        if (seenMediaCids.has(normalized.cid)) return;
        seenMediaCids.add(normalized.cid);
        rawNoteMedia.push(normalized);
      };
      if (draft.format === "article") {
        for (const m of articleToLongPostText(draft).media) collectMedia(m);
      }
      for (const s of nonEmptySegments) {
        for (const m of s.media) collectMedia(m);
      }
      const allMedia = await withNoteBlobs(rawNoteMedia.slice(0, 20));
      const fullText =
        draft.format === "article"
          ? articleToLongPostText(draft).text
          : nonEmptySegments
              .map((s) => s.text.trim())
              .filter(Boolean)
              .join("\n\n");
      const noteSegments = nonEmptySegments
        .map((s) => s.text.slice(0, 5000))
        .filter((t) => t.trim().length > 0)
        .slice(0, 25);
      if (noteSegments.length === 0) noteSegments.push(fullText.slice(0, 5000) || (draft.title ?? "Post").slice(0, 5000));

      if (city && receipts.length > 0) {
        await Notes.put(ctx.store, {
          to: city,
          key: noteKey,
          at: now,
          body: {
            text: fullText.slice(0, 20_000),
            segments: noteSegments,
            ...(allMedia.length > 0 ? { media: allMedia } : {}),
            receipts,
            ...publicationRelations(draft),
          },
        });
      }

      const remaining = draft.targets.filter((tg) => !done.has(targetKey(tg)));
      const nextOutcomes = [...outcomes.values()];
      const outcomesChanged = nextOutcomes.length !== before.size || nextOutcomes.some((o) => !sameOutcome(before.get(targetKey(o)), o));
      if (remaining.length === 0) {
        await removeDraftLocal(draft.id);
        void refreshConnections();
      } else if (done.size > 0 || outcomesChanged) {
        await putDraft({ ...draft, targets: remaining, outcomes: nextOutcomes });
        void refreshConnections();
      }
      return { sentCount, errors, results };
    },

    async scheduleDraft({ draftId, runAt, insSlides }) {
      await loaded;
      const snap = localCell.getSnapshot();
      const found = snap.drafts.find((d) => d.id === draftId);
      if (!found) throw new Error("Couldn’t find this draft.");
      const draft = pinDraft(found, platformsNow());
      if (contentOf(draft).length === 0) throw new Error("Write something first.");
      if (runAt <= ctx.clock.now()) throw new Error("Choose a time in the future.");

      const before = new Map((draft.outcomes ?? []).map((o) => [targetKey(o), o]));
      const pendingTargets = draft.targets.filter(
        (tg) => before.get(targetKey(tg))?.state !== "partial" && accountOf(platformsNow(), tg) !== undefined,
      );
      if (pendingTargets.some((tg) => tg.platform === "x")) assertXWithinLimit(draft);
      assertVideoWithinLimits(
        draft,
        pendingTargets.map((tg) => tg.platform),
      );

      const targets: DraftTarget[] = [];
      const outcomes: TargetOutcome[] = [];
      const errors: string[] = [];
      const staged = new Map<SocialPlatform, Set<string>>();
      let sentCount = 0;
      await dropAccountless(draft);
      for (const target of draft.targets) {
        const account = accountOf(platformsNow(), target);
        const prev = before.get(targetKey(target));
        if (prev?.state === "partial") {
          targets.push(target);
          outcomes.push(prev);
          continue;
        }
        if (!account) continue;
        const pinned: DraftTarget = {
          ...target,
          ...(target.owner === "delegated" && account.holder ? { holder: account.holder } : {}),
          account: account.id,
        };
        targets.push(pinned);
        const outcome = await submitOne(draft, pinned, account, runAt, insSlides, staged);
        if (outcome) {
          outcomes.push(outcome);
          const label = accountLabel(target.platform, account);
          errors.push(outcome.error ? `${label}: ${outcome.error}` : label);
        } else {
          sentCount += 1;
        }
      }
      if (targets.length === 0) throw new Error("Choose at least one destination.");

      const { withdrawn: _, ...kept } = draft;
      await putDraft({ ...kept, targets, outcomes, scheduledAt: Math.round(runAt), submitted: true });
      void refreshConnections();
      return { sentCount, errors };
    },

    async unscheduleDraft(draftId) {
      await loaded;
      const draft = localCell.getSnapshot().drafts.find((d) => d.id === draftId);
      if (!draft) throw new Error("Couldn’t find this draft.");
      let told = true;
      for (const platform of new Set(draft.targets.map((t) => t.platform))) {
        const svc = socialOf(platform);
        if (!svc) {
          told = false;
          continue;
        }
        await svc.call("unschedule", { id: draftId }).catch(() => {
          told = false;
        });
      }
      const { scheduledAt: _, outcomes, submitted, withdrawn: __, ...rest } = draft;
      const partial = (outcomes ?? []).filter((o) => o.state === "partial");
      const kept: PostDraft = partial.length > 0 ? { ...rest, outcomes: partial } : rest;
      await putDraft(told || submitted === false ? kept : { ...kept, withdrawn: true });
      void refreshConnections();
    },

    setCredits: (key, credits) =>
      signReceipt(async () => {
        const { did: to, me } = ctx.city.now();
        if (!me || !to) throw refusal("Sign in to update the credits.");
        const [note] = await Notes.list(ctx.store, { by: me, to, key });
        if (!note || note.by !== me || note.key !== key) throw refusal("Published note not found.");
        if (ctx.city.now().did !== to || ctx.city.now().me !== me) throw refusal("The viewer or city changed. Reopen Post and retry.");
        if (sameData(creditsOf(note.body), credits)) return;
        const {
          creator: _creator,
          creditText: _creditText,
          contributor: _contributor,
          translator: _translator,
          agent: _agent,
          ...body
        } = note.body;
        await Notes.put(ctx.store, { to, key, at: Math.max(ctx.clock.now(), note.at + 1), body: { ...body, ...credits } });
      }),

    takeDownNote: (key) =>
      signReceipt(async () => {
        const city = ctx.city.now().did;
        if (!city) return;
        await Notes.remove(ctx.store, { key, to: city });
      }),

    refreshConnections,
    syncRecaps,

    async startPlatformAuth(platform, owner, returnTo) {
      if (owner === "delegated") throw refusal("Only the account holder can connect or disconnect this account.");
      const svc = socialOf(platform);
      if (!svc) throw new Error("This platform isn’t connected yet.");
      const res = await svc.call("auth", { returnTo: returnTo || "/post", ...(owner === "city" ? { owner: "city" } : {}) });
      return { kind: res.kind, ...(res.url ? { url: res.url } : {}) };
    },

    async connectPlatform(platform, input) {
      if (input.owner === "delegated") throw refusal("Only the account holder can connect or disconnect this account.");
      const svc = socialOf(platform);
      if (!svc) throw new Error("This platform isn’t connected yet.");
      const res = await svc.call("login", {
        kind: input.kind,
        ...(input.owner === "city" ? { owner: "city" } : {}),
        ...(input.handle ? { handle: input.handle } : {}),
        ...(input.secret ? { secret: input.secret } : {}),
        ...(input.pds ? { pds: input.pds } : {}),
        ...(input.fid ? { fid: input.fid } : {}),
        ...(input.apiKey ? { apiKey: input.apiKey } : {}),
      });
      const city = cityNow();
      if (input.owner !== "city" && city) {
        const a = res.account;
        const body: AccountBody = {
          city,
          platform,
          id: a.id,
          handle: a.handle,
          name: a.name,
          ...(a.avatar ? { avatar: a.avatar } : {}),
          at: ctx.clock.now(),
        };
        await AccountTable.put(ctx.pod, { key: accountKey(city, platform, a.id), body });
      }
      await refreshConnections();
      if (input.owner === "city") return;
      const added: DraftTarget = { platform, owner: "me", account: res.account.id };
      for (const d of localCell.getSnapshot().drafts) {
        if (
          supportsDraft(d, platform, allMaterialsNow()) &&
          !isDraftRecap(d) &&
          !recapEdition(d).edition &&
          !recapEdition(d).lang &&
          d.scheduledAt === undefined &&
          !d.targets.some((tg) => tg.platform === platform)
        ) {
          await putDraft({ ...d, targets: [...d.targets, added] });
        }
      }
    },

    async disconnectPlatform(platform, account) {
      if (account?.owner === "delegated") throw refusal("Only the account holder can connect or disconnect this account.");
      const svc = socialOf(platform);
      const dropFromDrafts = async (owner: AccountOwner, id: string | undefined): Promise<void> => {
        for (const d of localCell.getSnapshot().drafts) {
          if (d.scheduledAt !== undefined) continue;
          const kept = d.targets.filter(
            (tg) => !(tg.platform === platform && tg.owner === owner && (id === undefined || tg.account === "" || tg.account === id)),
          );
          if (kept.length !== d.targets.length) await putDraft({ ...d, targets: kept });
        }
      };
      const revokeGrantFor = async (owner: "me" | "city", id: string): Promise<void> => {
        const cityView = ctx.city.now();
        const city = cityView.did;
        const holder = owner === "city" ? city : cityView.me;
        if (!city || !holder) return;
        const key = grantKey(platform, holder, id);
        const existing = grantsSlice.getSnapshot().find((g) => g.key === key && g.holder === holder);
        if (!existing) return;
        if (owner === "city") {
          if (!cityView.roles.includes("coordinator")) return;
          await Grants.put(ctx.store, {
            to: city,
            key,
            at: ctx.clock.now(),
            body: { platform, holder: city, account: id, shared: false, members: [], roles: [] },
          }).catch(() => {});
          return;
        }
        await Grants.remove(ctx.store, { key, to: city }).catch(() => {});
      };
      if (account?.owner === "city") {
        if (!svc) throw new Error("This platform isn’t connected yet.");
        await svc.call("logout", { owner: "city", account: account.id });
        await revokeGrantFor("city", account.id);
        await dropFromDrafts("city", account.id);
        await refreshConnections();
        return;
      }
      const city = cityNow();
      const leaving = rowsNow().filter(
        (r) => r.city === city && r.platform === platform && !r.leaving && (account === undefined || r.id === account.id),
      );
      for (const r of leaving) await AccountTable.put(ctx.pod, { key: accountKey(city, platform, r.id), body: { ...r, leaving: true } });
      for (const r of leaving) await revokeGrantFor("me", r.id);
      if (leaving.length === 0 && account?.id) await revokeGrantFor("me", account.id);
      await dropFromDrafts("me", account?.id);
      if (!svc) return;
      const told = await svc.call("logout", account ? { account: account.id } : {}).then(
        () => true,
        () => false,
      );
      if (told) for (const r of leaving) await AccountTable.remove(ctx.pod, { key: accountKey(city, platform, r.id) });
      void refreshConnections().catch(() => {});
    },

    async setAccountGrant(input) {
      if (input.owner === "delegated") throw refusal("Only the account holder can change team sharing.");
      const cityView = ctx.city.now();
      const city = cityView.did;
      const me = cityView.me;
      if (!city) throw refusal("Not joined to a city yet.");
      if (!me) throw refusal("Sign in to your city identity first.");
      if (input.owner === "city" && !cityView.roles.includes("coordinator")) {
        throw refusal("Only a city coordinator can change city account sharing.");
      }
      const holder = input.owner === "city" ? city : me;
      const account = input.account.trim();
      if (!account) throw refusal("Select an account to share.");

      const members: string[] = [];
      const seenMembers = new Set<string>();
      for (const raw of input.members) {
        const did = resolveCityDid(cityView, raw.trim());
        if (!did) continue;
        if (!DID_PATTERN.test(did) || did.length > 256) {
          throw refusal("Enter a valid DID, such as did:zu:...");
        }
        if (did === holder || seenMembers.has(did)) continue;
        seenMembers.add(did);
        members.push(did);
        if (members.length >= 100) break;
      }
      const roles: SocialGrantRole[] = [];
      for (const r of input.roles) {
        if ((SOCIAL_GRANT_ROLES as readonly string[]).includes(r) && !roles.includes(r)) roles.push(r);
      }
      if (input.shared && members.length === 0 && roles.length === 0) {
        throw refusal("Select at least one member or team role.");
      }
      const handle = input.handle?.trim().slice(0, 200);
      const accountName = input.name?.trim().slice(0, 500);
      await Grants.put(ctx.store, {
        to: city,
        key: grantKey(input.platform, holder, account),
        at: ctx.clock.now(),
        body: {
          platform: input.platform,
          holder,
          account,
          ...(handle ? { handle } : {}),
          ...(accountName ? { name: accountName } : {}),
          shared: input.shared,
          members: input.shared ? members : [],
          roles: input.shared ? roles : [],
        },
      });
    },

    async revokeAccountGrant(account) {
      if (account.owner === "delegated") throw refusal("Only the account holder can change team sharing.");
      const cityView = ctx.city.now();
      const city = cityView.did;
      const me = cityView.me;
      if (!city) throw refusal("Not joined to a city yet.");
      if (!me) throw refusal("Sign in to your city identity first.");
      if (account.owner === "city" && !cityView.roles.includes("coordinator")) {
        throw refusal("Only a city coordinator can change city account sharing.");
      }
      const holder = account.owner === "city" ? city : me;
      const key = grantKey(account.platform, holder, account.id);
      if (account.owner === "city") {
        await Grants.put(ctx.store, {
          to: city,
          key,
          at: ctx.clock.now(),
          body: {
            platform: account.platform,
            holder: city,
            account: account.id,
            ...(account.handle ? { handle: account.handle.slice(0, 200) } : {}),
            ...(account.name ? { name: account.name.slice(0, 500) } : {}),
            shared: false,
            members: [],
            roles: [],
          },
        });
        return;
      }
      const ownRecord = grantsSlice.getSnapshot().find((g) => g.key === key && g.by === me);
      if (ownRecord) {
        await Grants.remove(ctx.store, { key, to: city });
      }
    },

    async refreshReplies(opts) {
      const force = opts?.force === true;
      if (!force && repliesInflight) return repliesInflight;
      const run = (async (): Promise<void> => {
        updateLocal({ loadingReplies: true });
        try {
          const prevReplies = localCell.getSnapshot().replies;
          const prevByUid = new Map(prevReplies.map((r) => [r.uid, r]));
          const scopeKeyOf = (platform: SocialPlatform, account: SocialAccount | undefined): string =>
            account ? `${platform}:${account.owner}:${account.holder ?? ""}:${account.id}` : platform;
          const replyScopeOf = (r: ReplyEntry): string =>
            r.owner && r.account ? `${r.platform}:${r.owner}:${r.holder ?? ""}:${r.account}` : r.platform;

          interface FetchTarget {
            readonly platform: SocialPlatform;
            readonly svc: SocialService;
            readonly account: SocialAccount | undefined;
            readonly scopeKey: string;
            readonly label: string;
          }

          const targets: FetchTarget[] = [];
          for (const status of platformsNow()) {
            const platform = status.platform;
            const svc = socialOf(platform);
            if (!svc) continue;
            const accounts: (SocialAccount | undefined)[] =
              status.accounts.length > 0 ? status.accounts.filter((a) => !a.broken) : status.connected || !status.known ? [undefined] : [];
            for (const account of accounts) {
              targets.push({
                platform,
                svc,
                account,
                scopeKey: scopeKeyOf(platform, account),
                label: accountLabel(platform, account),
              });
            }
          }

          const results = await Promise.allSettled(
            targets.map(async (target) => {
              const res = await target.svc.call("replies", {
                limit: 25,
                ...(force ? { force: true } : {}),
                ...(target.account
                  ? accountArgs({ platform: target.platform, owner: target.account.owner, account: target.account.id }, target.account)
                  : {}),
              });
              return { target, res };
            }),
          );

          const merged: ReplyEntry[] = [];
          const errors: Record<string, string> = {};
          let maxSyncedAt = localCell.getSnapshot().repliesSyncedAt;

          for (let i = 0; i < targets.length; i += 1) {
            const target = targets[i];
            const result = results[i];
            if (!target || !result) continue;
            if (result.status === "fulfilled") {
              const { res } = result.value;
              const items = Array.isArray(res.items) ? res.items : [];
              for (const item of items) {
                const uid = target.account
                  ? `${target.platform}:${target.account.owner}:${target.account.holder ? `${target.account.holder}:` : ""}${target.account.id}:${item.id}`
                  : `${target.platform}:${item.id}`;
                const prev = prevByUid.get(uid);
                const repliedText = item.repliedText ?? prev?.repliedText;
                const repliedAt = item.repliedAt !== undefined ? Number(item.repliedAt) : prev?.repliedAt;
                const seenAt = prev?.seenAt;
                merged.push({
                  uid,
                  platform: target.platform,
                  ...(target.account
                    ? {
                        owner: target.account.owner,
                        ...(target.account.owner === "delegated" && target.account.holder ? { holder: target.account.holder } : {}),
                        account: target.account.id,
                      }
                    : {}),
                  id: item.id,
                  postId: item.postId,
                  authorName: item.authorName,
                  authorHandle: item.authorHandle,
                  text: item.text,
                  at: Number(item.at),
                  ...(item.url ? { url: item.url } : {}),
                  ...(repliedText !== undefined ? { repliedText } : {}),
                  ...(repliedAt !== undefined ? { repliedAt } : {}),
                  ...(seenAt !== undefined ? { seenAt } : {}),
                });
              }
              if (res.syncedAt !== undefined) {
                const s = Number(res.syncedAt);
                if (maxSyncedAt === undefined || s > maxSyncedAt) maxSyncedAt = s;
              }
              if (res.error) errors[target.label] = res.error;
            } else {
              for (const kept of prevReplies) {
                if (replyScopeOf(kept) === target.scopeKey) merged.push(kept);
              }
              const word = troubleOf(result.reason);
              if (word !== "refused" || target.account !== undefined) {
                errors[target.label] = messageOf(result.reason);
              }
            }
          }

          merged.sort((a, b) => b.at - a.at || (a.uid < b.uid ? 1 : a.uid > b.uid ? -1 : 0));
          updateLocal({
            replies: merged,
            loadingReplies: false,
            ...(maxSyncedAt !== undefined ? { repliesSyncedAt: maxSyncedAt } : {}),
            replyErrors: errors,
          });
          await ReplyCacheStore.put(ctx.data, "reply-cache", storedReplyCache(merged, maxSyncedAt)).catch(() => {});
        } finally {
          updateLocal({ loadingReplies: false });
        }
      })();
      repliesInflight = run;
      try {
        await run;
      } finally {
        if (repliesInflight === run) repliesInflight = undefined;
      }
    },

    async sendReply(entry, text) {
      const trimmed = text.trim();
      if (!trimmed) throw new Error("Write a reply first.");
      const svc = socialOf(entry.platform);
      if (!svc) throw new Error("This platform isn’t connected yet.");
      const id = replyIdempotencyKey(entry, trimmed);
      await askSameSendAgainWhenLate(() =>
        svc.call("reply", {
          id,
          replyToId: entry.id,
          ...(entry.postId ? { postId: entry.postId } : {}),
          text: trimmed,
          ...accountArgs(
            {
              platform: entry.platform,
              owner: entry.owner ?? "me",
              ...(entry.holder ? { holder: entry.holder } : {}),
              account: entry.account ?? "",
            },
            undefined,
          ),
        }),
      );
      const at = ctx.clock.now();
      const updated = localCell.getSnapshot().replies.map((r) => (r.uid === entry.uid ? { ...r, repliedText: trimmed, repliedAt: at } : r));
      updateLocal({ replies: updated });
      await ReplyCacheStore.put(ctx.data, "reply-cache", storedReplyCache(updated, localCell.getSnapshot().repliesSyncedAt)).catch(
        () => {},
      );
    },

    async markRepliesSeen(uids) {
      const wanted = new Set(uids);
      const at = ctx.clock.now();
      let changed = false;
      const updated = localCell.getSnapshot().replies.map((r) => {
        if (!wanted.has(r.uid) || r.seenAt !== undefined) return r;
        changed = true;
        return { ...r, seenAt: at };
      });
      if (!changed) return;
      updateLocal({ replies: updated });
      await ReplyCacheStore.put(ctx.data, "reply-cache", storedReplyCache(updated, localCell.getSnapshot().repliesSyncedAt)).catch(
        () => {},
      );
    },

    async polishSegment(text, mode) {
      const ai = aiClient.bridge();
      const agent = agentClient.bridge();
      if (!ai && !agent) throw new Error("AI isn’t turned on in this city.");
      const trimmed = text.trim();
      if (!trimmed) throw new Error("Write something first.");
      const prompt =
        mode === "article"
          ? `Rewrite the following spoken talk transcript section into clean, publication-ready article prose in its original language. Preserve the speaker's core arguments, concrete examples, and measurements, remove stage filler, audience greetings, and transcription glitches, and separate paragraphs with a blank line. Do not add markdown fences or commentary:\n\n${trimmed.slice(0, 12_000)}`
          : mode === "polish"
            ? `Polish the following social media post in its original language. Preserve its meaning and keep a restrained, measured tone within 260 Latin characters (or 130 CJK characters). Output only the rewritten post text:\n\n${trimmed}`
            : `Write the next segment of a social media thread continuing directly from the text below, in the same language as the input. Keep a natural, restrained tone within 260 Latin characters (or 130 CJK characters). Output only the continuation text:\n\n${trimmed}`;
      if (ai) {
        const res = await ai.call("chat", { messages: [{ role: "user", content: prompt }] });
        return res.text.trim();
      }
      if (!agent) throw new Error("AI isn’t turned on in this city.");
      const extractBotText = (messages: readonly { readonly role: string; readonly blocksJson: string }[]): string => {
        for (let i = messages.length - 1; i >= 0; i--) {
          const m = messages[i];
          if (m?.role !== "bot") continue;
          try {
            const blocks = JSON.parse(m.blocksJson) as readonly { readonly kind?: string; readonly text?: string }[];
            const texts = blocks.filter((b) => b.kind === "text" && typeof b.text === "string").map((b) => b.text ?? "");
            if (texts.length > 0) return texts.join("\n").trim();
          } catch {}
        }
        return "";
      };
      const sent = await agent.call("threads-send", { text: prompt });
      for (let attempt = 0; attempt < 120; attempt++) {
        const snap = await agent.call("threads-get", { threadId: sent.threadId, limit: 1 });
        if (snap.thread.state === "idle") return extractBotText(snap.messages);
        if (snap.thread.state === "failed" || snap.thread.state === "stopped") break;
        if (snap.thread.state === "waiting_input") {
          await agent.call("threads-stop", { threadId: sent.threadId }).catch(() => {});
          break;
        }
        if (ctx.clock.pause) await ctx.clock.pause(350);
        else await Promise.resolve();
      }
      throw new Error("Couldn’t finish. Try again.");
    },

    async polishArticle(draftId) {
      await Promise.all([
        loaded,
        localReady(materialsSlice).catch(() => undefined),
        eventsSlice
          ? localReady(eventsSlice).catch(() => undefined)
          : sharedCalendar
            ? domainCalendarReady(sharedCalendar).catch(() => undefined)
            : Promise.resolve(),
      ]);
      const agent = agentClient.bridge();
      const ai = aiClient.bridge();
      if (!agent && !ai) throw new Error("AI isn’t turned on in this city.");
      const found = localCell.getSnapshot().drafts.find((d) => d.id === draftId);
      if (!found) throw new Error("Couldn’t find this draft.");
      if (!draftHasArticleContent(found)) throw new Error("Write something first.");

      const now = ctx.clock.now();
      const converted =
        found.blocks && found.blocks.length > 0
          ? { title: (found.title ?? "").trim(), lead: (found.lead ?? "").trim(), blocks: found.blocks }
          : threadSegmentsToArticle(found, now);

      const cityView = ctx.city.now();
      const resolvedMats = materialsSlice.getSnapshot().resolve(cityView, sharedCalendar?.getSnapshot());
      const allPool: readonly MaterialItem[] = [...resolvedMats.archiveMaterials, ...resolvedMats.ownPrivateMaterials];
      const fromSet = new Set(found.from ?? []);
      const linkedMaterials = allPool.filter((m) => fromSet.has(m.ref) || fromSet.has(m.id));
      const eventRef = found.event ?? sharedEvent(linkedMaterials);
      const eventRow = eventRef ? events.getSnapshot().rows.get(eventRef) : undefined;
      const siblingEventPhotos = eventRef
        ? resolvedMats.archiveMaterials.filter((m) => materialEvent(m) === eventRef && m.kind === "image" && m.cid)
        : [];

      const candidates: EditorialCandidateMedia[] = [];
      const seenCandidateCids = new Set<string>();
      const pushCandidate = (cand: EditorialCandidateMedia): void => {
        if (!cand.media.cid || seenCandidateCids.has(cand.media.cid)) return;
        seenCandidateCids.add(cand.media.cid);
        candidates.push(cand);
      };

      for (const photo of siblingEventPhotos) {
        if (!photo.cid) continue;
        pushCandidate({
          role: "photo",
          label: photo.title || "Event stage photo",
          media: {
            cid: photo.cid,
            mime: photo.mime ?? "image/jpeg",
            alt: photo.title,
            origin: "archive",
            fromRef: photo.ref,
          },
        });
      }
      for (const blk of converted.blocks) {
        if (blk.kind === "image" && blk.media) {
          pushCandidate({
            role: blk.slide !== undefined ? "slide" : "figure",
            ...(blk.slide !== undefined ? { slide: blk.slide } : {}),
            label: blk.caption || blk.media.alt || (blk.slide !== undefined ? `Slide ${blk.slide}` : "Figure"),
            media: blk.media,
          });
        }
        for (const gm of blk.gallery ?? []) {
          pushCandidate({
            role: "figure",
            label: gm.alt || "Gallery figure",
            media: gm,
          });
        }
      }
      for (const seg of found.segments) {
        for (const m of seg.media) {
          pushCandidate({ role: "figure", label: m.alt || "Segment figure", media: m });
        }
      }

      const transcriptChunks: string[] = [];
      for (const mat of linkedMaterials) {
        const take = resolvedMats.takesByItemId.get(mat.id);
        if (take?.body.text?.file) {
          const bytes = await ctx.files.read(take.body.text.file).catch(() => undefined);
          const parsedTranscript = bytes ? readTranscript(bytes) : undefined;
          if (parsedTranscript && parsedTranscript.segs.length > 0) {
            const formattedSegs = parsedTranscript.segs
              .map((s) => `${s.sp ? `[${s.sp}] ` : ""}${s.text.trim()}`)
              .filter(Boolean)
              .join("\n");
            if (formattedSegs) transcriptChunks.push(`### Full Diarized Transcript (${mat.title})\n${formattedSegs}`);
          }
        }
      }

      const recap = found.workKind === "recap" || (!found.workKind && isDraftRecap(found));
      const draftLines: string[] = [];
      if (recap) {
        const speakers = found.creator
          ?.filter((p) => classifyCreatorRole(p.roleName) === "speaker")
          .map((p) => p.name)
          .filter(Boolean);
        if (speakers?.length) draftLines.push("Speaker credits: " + speakers.join(", "));
      }
      if (converted.title) draftLines.push(`Draft Title: ${converted.title}`);
      if (found.subtitle) draftLines.push(`Draft Subtitle: ${found.subtitle}`);
      if (converted.lead) draftLines.push(`Draft Lead: ${converted.lead}`);
      if (eventRow) {
        const when = stampOf(eventRow.start, eventRow.tz, ctx.clock.zone(eventRow.start));
        draftLines.push(`Event Title: ${eventRow.title}`);
        draftLines.push(`Event Date & Time: ${when}`);
        if (eventRow.place) draftLines.push(`Event Venue: ${eventRow.place}`);
      }
      for (const mat of linkedMaterials) {
        const creators = mat.creator
          ?.map((p) => p.name)
          .filter(Boolean)
          .join(", ");
        if (creators) draftLines.push(`Source creators: ${creators}`);
        if (mat.channelTitle) draftLines.push(`Series / Collection: ${mat.channelTitle}`);
        if (mat.excerpt) draftLines.push(`Material Summary: ${mat.excerpt}`);
        if (mat.fullText) transcriptChunks.push(`### Source Text (${mat.title})\n${mat.fullText}`);
      }
      if (candidates.length > 0) {
        draftLines.push(
          `Candidate Media Assets (reference exact \`cid\` or \`slide\` in image blocks; retain the existing cover and relevant inline figures):\n${candidates
            .map(
              (c) =>
                `- role=${c.role}${c.slide !== undefined ? ` slide=${c.slide}` : ""} cid=${c.media.cid} mime=${c.media.mime}${c.label ? ` label=${JSON.stringify(c.label)}` : ""}`,
            )
            .join("\n")}`,
        );
      }

      const { cover: originalCover, body } = articleParts(converted.blocks);
      const blockTextSections = body
        .map((b: ArticleBlock, idx: number) => {
          const tag = b.slide !== undefined ? `[Slide ${b.slide}${b.timeLabel ? ` @ ${b.timeLabel}` : ""}] ` : "";
          if (b.kind === "heading") return `## ${tag}${b.text ?? ""}`;
          if (b.kind === "quote") return `> ${tag}${b.text ?? ""}${b.cite ? ` — ${b.cite}` : ""}`;
          if (b.kind === "image" && b.media)
            return `[Figure #${idx + 1}: cid=${b.media.cid}${b.slide !== undefined ? ` slide=${b.slide}` : ""}${b.caption ? ` caption=${JSON.stringify(b.caption)}` : ""}]`;
          return `${tag}${paragraphMarkdown(b)}`;
        })
        .filter((line: string) => line.trim().length > 0)
        .join("\n\n");

      const editorialBrief = recap
        ? [
            EDITORIAL_ARTICLE_PROMPT_RUBRIC,
            "Edit the Recap as a self-contained feature. Name the subject in the headline. Omit a speaker prefix. Add an optional single-line subtitle of at most 160 characters only when it contributes a supported detail. Keep the full lead separate. Attribute the talk to verified speakers once in the opening. Keep editors and tools out of the byline. Turn lists of claims into connected prose, preserve evidence limits and final questions, explain each data figure and leave room photos uncaptioned. Keep accessibility text in alt, separate from visible captions.",
          ].join("\n")
        : EDITORIAL_ARTICLE_PROMPT_RUBRIC;
      const manuscript = [draftLines.join("\n"), `## Draft Blocks\n${blockTextSections}`, ...transcriptChunks]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 175_000);

      let normalizedResult: ReturnType<typeof normalizePolishedArticleDeliverable>;

      if (agent) {
        try {
          const agentAsk = [
            editorialBrief,
            eventRef
              ? `Event reference: ${eventRef}. You may query granted plugins (\`events\`, \`who\`, \`archive\`) only to verify claims already in the draft.`
              : "Use the attached manuscript and candidate media assets to produce the publication-ready article.",
            'Deliver the finished article in a single `deliver_draft` tool call with `kind: "post_article"` and `body: { title, subtitle?, lead, hookTweet?, blocks: [{ kind: "heading" | "paragraph" | "quote" | "image" | "divider", level?, text?, html?, cite?, cid?, slide?, caption?, alt?, width? }] }`.',
          ].join("\n\n");

          const sent = await agent.call("threads-send", {
            text: agentAsk,
            inlineAttachments: [{ name: "manuscript.md", mime: "text/markdown", text: manuscript }],
          });
          const extractBotText = (messages: readonly { readonly role: string; readonly blocksJson: string }[]): string => {
            for (let i = messages.length - 1; i >= 0; i--) {
              const m = messages[i];
              if (m?.role !== "bot") continue;
              try {
                const blocks = JSON.parse(m.blocksJson) as readonly { readonly kind?: string; readonly text?: string }[];
                const texts = blocks.filter((b) => b.kind === "text" && typeof b.text === "string").map((b) => b.text ?? "");
                if (texts.length > 0) return texts.join("\n").trim();
              } catch {}
            }
            return "";
          };

          for (let attempt = 0; attempt < 360; attempt++) {
            const snap = await agent.call("threads-get", { threadId: sent.threadId, limit: 1 });
            if (snap.thread.state === "waiting_input") {
              let handled = false;
              for (const m of snap.messages) {
                let blocks: readonly {
                  readonly kind?: string;
                  readonly status?: string;
                  readonly questionId?: string;
                  readonly workId?: string;
                }[] = [];
                try {
                  blocks = JSON.parse(m.blocksJson) as typeof blocks;
                } catch {}
                for (const b of blocks) {
                  if (b.kind === "question" && b.status === "pending" && typeof b.questionId === "string") {
                    await agent.call("threads-answer", {
                      threadId: sent.threadId,
                      questionId: b.questionId,
                      answer:
                        "Automated polish request. Preserve the existing draft and its perspective. Skip unsupported additions. No publication is authorized.",
                    });
                    handled = true;
                  } else if (b.kind === "device_work" && b.status === "pending" && typeof b.workId === "string") {
                    await agent.call("devices-submit", { workId: b.workId, outcome: "declined" }).catch(() => {});
                    handled = true;
                  }
                }
              }
              if (!handled) {
                const pending = await agent.call("devices-pending", { threadId: sent.threadId }).catch(() => undefined);
                for (const item of pending?.items ?? []) {
                  await agent.call("devices-submit", { workId: item.workId, outcome: "declined" }).catch(() => {});
                  handled = true;
                }
              }
              if (handled) continue;
            }
            if (snap.thread.state === "idle") {
              const postDeliverable = [...(snap.deliverables ?? [])].reverse().find((d) => d.kind === "post_article");
              if (postDeliverable) {
                let parsedBody: unknown;
                try {
                  parsedBody = JSON.parse(postDeliverable.body);
                } catch {
                  parsedBody = undefined;
                }
                normalizedResult = normalizePolishedArticleDeliverable({
                  rawBody: parsedBody,
                  fallbackTitle: converted.title,
                  fallbackLead: converted.lead,
                  originalCover,
                  candidates,
                  ...(postDeliverable.blobs
                    ? {
                        promotedBlobs: postDeliverable.blobs.map((b) => ({
                          path: b.path,
                          cid: b.cid,
                          mime: b.mime,
                          ...(b.alt ? { alt: b.alt } : {}),
                        })),
                      }
                    : {}),
                  now,
                });
              }
              const botText = extractBotText(snap.messages);
              if (!normalizedResult && botText) {
                const jsonMatch = /\{[\s\S]*\}/.exec(botText);
                if (jsonMatch?.[0]) {
                  try {
                    normalizedResult = normalizePolishedArticleDeliverable({
                      rawBody: JSON.parse(jsonMatch[0]),
                      fallbackTitle: converted.title,
                      fallbackLead: converted.lead,
                      originalCover,
                      candidates,
                      now,
                    });
                  } catch {}
                }
              }
              break;
            }
            if (snap.thread.state === "failed") {
              if (isAiQuotaText(snap.thread.error) && !personalAiOptedIn(ctx)) throw new Error(CITY_AI_QUOTA);
              if (!ai) throw new Error(snap.thread.error || "Couldn’t finish. Try again.");
              break;
            }
            if (snap.thread.state === "stopped") break;
            if (ctx.clock.pause) await ctx.clock.pause(500);
            else await Promise.resolve();
          }
        } catch (err) {
          if (isAiQuotaFailure(err) && !personalAiOptedIn(ctx)) throw new Error(CITY_AI_QUOTA);
          if (!ai) throw err;
        }
      }

      if (!normalizedResult && ai) {
        const aiPrompt = [
          editorialBrief,
          'Return strictly one valid JSON object matching `{ "title": string, "subtitle"?: string, "lead": string, "hookTweet"?: string, "blocks": Array<{ "kind": "heading" | "paragraph" | "quote" | "image" | "divider", "level"?: 2 | 3, "text"?: string, "html"?: string, "cite"?: string, "cid"?: string, "slide"?: number, "caption"?: string, "alt"?: string, "width"?: "column" | "wide" }> }` with zero markdown code fences around the JSON.',
          `Manuscript & Candidate Assets:\n${manuscript.slice(0, 96_000)}`,
        ].join("\n\n");
        const res = await ai.call("chat", {
          json: true,
          max: 12_000,
          think: true,
          messages: [{ role: "user", content: aiPrompt }],
        });
        const cleanedJson = res.text
          .trim()
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```$/, "");
        let parsedAi: unknown;
        try {
          parsedAi = JSON.parse(cleanedJson);
        } catch {
          const match = /\{[\s\S]*\}/.exec(cleanedJson);
          if (match?.[0]) {
            try {
              parsedAi = JSON.parse(match[0]);
            } catch {}
          }
        }
        normalizedResult = normalizePolishedArticleDeliverable({
          rawBody: parsedAi,
          fallbackTitle: converted.title,
          fallbackLead: converted.lead,
          originalCover,
          candidates,
          now,
        });
      }

      if (!normalizedResult) {
        throw new Error("Couldn’t finish. Try again.");
      }

      const nextDraft: PostDraft = {
        ...found,
        format: "article",
        title: normalizedResult.title,
        ...(normalizedResult.subtitle ? { subtitle: normalizedResult.subtitle } : {}),
        lead: normalizedResult.lead,
        blocks: normalizedResult.blocks,
        segments: normalizedResult.segments,
        updatedAt: now,
      };
      await putDraft(nextDraft);
      return nextDraft;
    },

    async loadTapeQuotes(itemId) {
      return readQuotesInternal(itemId);
    },

    async updateMaterialPrefs(patch) {
      const cur = localCell.getSnapshot().materialPrefs;
      const next: MaterialPrefs = {
        autoCredit: patch.autoCredit ?? cur.autoCredit,
      };
      updateLocal({ materialPrefs: next });
      await MaterialPrefsStore.put(ctx.data, "mat-prefs", {
        kind: "mat-prefs",
        autoCredit: next.autoCredit,
      });
    },

    async createDraftFromRefs(refs, eventRef) {
      const cleanRefs = [...new Set(refs.map((r) => r.trim()).filter(Boolean))];
      const snap = studio.getSnapshot();
      const pool: readonly MaterialItem[] = [...(snap.archiveMaterials ?? []), ...(snap.privateMaterials ?? [])];
      const matched = cleanRefs.map((r) => pool.find((m) => m.ref === r || m.id === r)).filter((m): m is MaterialItem => m !== undefined);

      const now = ctx.clock.now();
      const detectedEvent = eventRef?.trim() || sharedEvent(matched);
      const item = matched.length === 1 ? matched[0] : undefined;
      if (item?.publication) {
        const article = archivedPublication(item);
        if (!article) throw refusal("Check the article and its images in Archive before creating a draft.");
        const base = defaultDraft(now, platformsNow(), localCell.getSnapshot().drafts);
        const isRecap = article.workKind === "recap" || item.workKind === "recap" || resolvedMaterialWorkKind(item) === "recap";
        const nextWorkKind = isRecap ? "recap" : article.workKind;
        await putDraft({
          ...base,
          ...article,
          id: base.id,
          ...(nextWorkKind ? { workKind: nextWorkKind } : {}),
          format: "article",
          targets: isRecap ? base.targets.filter((t) => t.platform === "x") : base.targets,
          updatedAt: now,
          segments: isRecap ? [] : articleToThreadSegments(article, now),
          ...(detectedEvent ? { event: detectedEvent } : {}),
        });
        return base.id;
      }

      const recapItem = matched.find((m) => m.workKind === "recap" || resolvedMaterialWorkKind(m) === "recap");
      if (recapItem) {
        const base = defaultDraft(now, platformsNow(), localCell.getSnapshot().drafts);
        const xTargets = base.targets.filter((t) => t.platform === "x");
        const extraItems = matched.filter((m) => m !== recapItem);
        const extraSegs = extraItems.length > 0 ? await segmentsFrom(extraItems, now + 40) : { segments: [], from: [] };
        const extraBlocks =
          extraSegs.segments.length > 0 ? threadSegmentsToArticle({ segments: extraSegs.segments, tag: "" }, now + 80).blocks : [];

        if (recapItem.publication) {
          const pub = archivedPublication(recapItem);
          if (!pub) throw refusal("Check the article and its images in Archive before creating a draft.");
          await putDraft({
            ...base,
            ...pub,
            id: base.id,
            workKind: "recap",
            format: "article",
            targets: xTargets,
            blocks: [...(pub.blocks ?? []), ...extraBlocks],
            segments: [],
            from: [...new Set([...(pub.from ?? [recapItem.ref]), ...extraSegs.from])],
            ...(detectedEvent ? { event: detectedEvent } : {}),
            updatedAt: now,
          });
          return base.id;
        }

        if (isImportableArticleMaterial(recapItem)) {
          const {
            pool: matPool,
            chapters,
            article: hydratedArticle,
            chosenLang,
            chosenCredits,
            articleRef,
          } = await readDeckChaptersInternal(recapItem.id);
          const art = buildArticleFromMaterial({
            item: recapItem,
            pool: matPool,
            chapters,
            ...(hydratedArticle ? { hydratedArticle } : {}),
            now,
          });
          const from = [
            ...new Set([
              recapItem.ref,
              ...(recapItem.article?.deckRef ? [recapItem.article.deckRef] : []),
              ...(articleRef ? [articleRef] : []),
              ...(recapItem.from ?? []),
              ...(recapItem.article?.from ?? []),
              ...art.usedFromRefs,
              ...extraSegs.from,
            ]),
          ];
          await putDraft({
            ...base,
            ...creditsOf(chosenCredits ?? recapItem),
            workKind: "recap",
            format: "article",
            targets: xTargets,
            title: art.title,
            ...(chosenLang ? { lang: chosenLang, editionSource: recapItem.ref } : {}),
            ...(art.subtitle ? { subtitle: art.subtitle } : {}),
            lead: art.lead,
            blocks: [...art.blocks, ...extraBlocks],
            segments: [],
            ...(detectedEvent ? { event: detectedEvent } : {}),
            from,
            updatedAt: now,
          });
          return base.id;
        }

        const { segments: recapSegs, from: readRefs } = await segmentsFrom(matched, now);
        const converted = threadSegmentsToArticle(
          {
            title: recapItem.title,
            lead: recapItem.excerpt,
            segments: recapSegs,
            tag: "",
          },
          now,
        );
        await putDraft({
          ...base,
          ...creditsOf(recapItem),
          workKind: "recap",
          format: "article",
          targets: xTargets,
          title: converted.title || recapItem.title,
          lead: converted.lead,
          blocks: converted.blocks,
          segments: [],
          ...(detectedEvent ? { event: detectedEvent } : {}),
          ...(readRefs.length > 0 ? { from: readRefs } : {}),
          updatedAt: now,
        });
        return base.id;
      }
      const { segments, from: readRefs } = await segmentsFrom(matched, now);
      if (segments.length === 0) {
        segments.push({ id: newKey(now, "seg1"), text: "", media: [] });
      }

      const draft: PostDraft = {
        ...defaultDraft(now, platformsNow(), localCell.getSnapshot().drafts),
        segments,
        ...(detectedEvent ? { event: detectedEvent } : {}),
        ...(readRefs.length > 0 ? { from: readRefs } : {}),
      };
      await putDraft(draft);
      return draft.id;
    },

    async createEventDraft({ event, kind, refs, link }) {
      await loaded;
      if (eventsSlice) await localReady(eventsSlice).catch(() => {});
      else if (sharedCalendar) await domainCalendarReady(sharedCalendar).catch(() => {});
      const row = events.getSnapshot().rows.get(event);
      if (!row) throw refusal("This event hasn’t turned on Post.");
      const id = eventDraftId(kind, event);
      if (localCell.getSnapshot().drafts.some((d) => d.id === id)) return id;

      const now = ctx.clock.now();
      const when = stampOf(row.start, row.tz, ctx.clock.zone(row.start));
      const head = [row.title, `${when} · ${row.place}`];
      const segments: ThreadSegment[] = [];
      let from: string[] = [];
      if (kind === "promote") {
        segments.push({ id: newKey(now, "seg1"), text: [...head, ...(link ? [link] : [])].join("\n"), media: [] });
      } else {
        const asked = refs && refs.length > 0 ? new Set(refs.map((r) => r.trim())) : undefined;
        const allowed = row.materials.filter((r) => !asked || asked.has(r));
        const pool = studio.getSnapshot().archiveMaterials ?? [];
        const matched = allowed
          .map((r) => pool.find((m) => m.ref === r && m.source === "archive"))
          .filter((m): m is MaterialItem => m !== undefined)
          .sort((a, b) => Number(b.kind === "text") - Number(a.kind === "text"))
          .slice(0, EVENT_MATERIALS_MAX);
        segments.push({ id: newKey(now, "seg1"), text: head.join("\n"), media: [] });
        const parts = await segmentsFrom(matched, now + 1);
        segments.push(...parts.segments);
        from = parts.from;
      }

      const draft: PostDraft = {
        ...defaultDraft(now, platformsNow(), localCell.getSnapshot().drafts),
        id,
        segments,
        event,
        ...(from.length > 0 ? { from } : {}),
      };
      await putDraft(draft);
      return id;
    },

    async splitTextToSegments(title, text) {
      const trimmed = text.trim();
      if (!trimmed) throw new Error("Choose an item that has text.");
      const ai = aiClient.bridge();
      if (ai) {
        try {
          const prompt = `Split the following note or minutes into a 3 to 5 post thread suitable for X / Bluesky, preserving the original language of the text. Keep each post clear, restrained, and within 250 Latin characters (or 125 CJK characters). Separate posts with a line containing only "---", without numbering prefixes:\n\nTitle: ${title}\n\n${trimmed.slice(0, 4000)}`;
          const res = await ai.call("chat", { messages: [{ role: "user", content: prompt }] });
          const aiParts = res.text
            .split(/\n\s*---\s*\n/)
            .map((p) => p.trim())
            .filter(Boolean);
          if (aiParts.length >= 2) return aiParts.slice(0, 8);
        } catch {}
      }
      return splitTextDeterministic(title, trimmed);
    },

    async loadDeckChapters(itemId, preferredLang) {
      await Promise.all([loaded, localReady(materialsSlice).catch(() => undefined)]);
      const { chapters, articleRef } = await readDeckChaptersInternal(itemId, preferredLang, undefined, true);
      return articleRef ? chapters.map((chapter) => ({ ...chapter, articleRef })) : chapters;
    },

    async createDraftFromDeck(input: CreateDeckDraftInput) {
      await readStudio();
      const slideTextsMap = new Map<number, string>();
      if (input.slideTexts) {
        for (const [k, v] of Object.entries(input.slideTexts)) {
          const page = Number.parseInt(k, 10);
          if (Number.isFinite(page) && page > 0 && typeof v === "string" && v.trim()) {
            slideTextsMap.set(page, v.trim());
          }
        }
      }
      const {
        item,
        pool,
        chapters,
        article: hydratedArticle,
        chosenLang,
        chosenCredits,
        articleRef,
      } = await readDeckChaptersInternal(input.itemId, input.preferredLang, slideTextsMap.size > 0 ? slideTextsMap : undefined);
      if (!item) throw refusal("Couldn’t find this material item.");
      if (!isImportableArticleMaterial(item)) {
        throw refusal("Select a Recap or Article to import as an article draft.");
      }
      const now = ctx.clock.now();
      const event = materialEvent(item);
      if (
        input.exactLang &&
        (!input.preferredLang ||
          !hydratedArticle ||
          chosenLang !== input.preferredLang ||
          (hydratedArticle.lang && hydratedArticle.lang !== input.preferredLang))
      )
        throw refusal("This language version is unavailable. Refresh the article and try again.");
      const base = defaultDraft(now, platformsNow(), localCell.getSnapshot().drafts);
      if (item.publication && !item.article) {
        const pub = archivedPublication(item);
        if (!pub) throw refusal("Check the article and its images in Archive before creating a draft.");
        const isRecap = pub.workKind !== "article" || item.workKind === "recap" || resolvedMaterialWorkKind(item) === "recap";
        const effectiveFormat = isRecap ? "article" : input.format;
        const resolvedTargets = input.targets
          ? [...input.targets]
          : isRecap
            ? base.targets.filter((t) => t.platform === "x")
            : base.targets;
        const syncSegs = isRecap ? [] : articleToThreadSegments(pub, now + 100);
        const draft: PostDraft =
          effectiveFormat === "article"
            ? {
                ...base,
                ...pub,
                id: base.id,
                workKind: isRecap ? "recap" : "article",
                format: "article",
                segments: syncSegs,
                targets: resolvedTargets,
                ...(event ? { event } : {}),
                updatedAt: now,
              }
            : {
                ...base,
                ...creditsOf(pub),
                format: "short",
                segments: syncSegs,
                targets: resolvedTargets,
                ...(event ? { event } : {}),
                ...(pub.from ? { from: pub.from } : {}),
                updatedAt: now,
              };
        await putDraft(draft);
        return draft.id;
      }
      const credits = creditsOf(chosenCredits ?? item);
      const explicitSlides = new Map<number, MediaAttachment>();
      for (const sl of input.slides ?? []) {
        if (sl.page > 0 && sl.media.cid) {
          explicitSlides.set(sl.page, {
            ...sl.media,
            origin: sl.media.origin ?? (item.source === "private" ? "pod" : "archive"),
            fromRef: sl.media.fromRef ?? item.article?.deckRef ?? item.ref,
          });
        }
      }
      const art = buildArticleFromMaterial({
        item,
        pool,
        chapters,
        ...(hydratedArticle ? { hydratedArticle } : {}),
        explicitSlides,
        now,
      });
      const from = [
        ...new Set([
          item.ref,
          ...(item.article?.deckRef ? [item.article.deckRef] : []),
          ...(articleRef ? [articleRef] : []),
          ...(item.from ?? []),
          ...(item.article?.from ?? []),
          ...art.usedFromRefs,
        ]),
      ];
      const draftWorkKind: "recap" | "article" =
        resolvedMaterialWorkKind(item) === "article" && item.workKind !== "recap" ? "article" : "recap";
      const effectiveFormat = draftWorkKind === "recap" ? "article" : input.format;
      const resolvedTargets = input.targets
        ? [...input.targets]
        : draftWorkKind === "recap"
          ? base.targets.filter((t) => t.platform === "x")
          : base.targets;
      const syncSegs = draftWorkKind === "recap" ? [] : articleToThreadSegments({ ...art, segments: [] }, now + 100);
      if (effectiveFormat === "article") {
        const draft: PostDraft = {
          ...base,
          ...credits,
          workKind: draftWorkKind,
          format: "article",
          title: art.title,
          ...(chosenLang ? { lang: chosenLang, editionSource: item.ref } : {}),
          ...(art.subtitle ? { subtitle: art.subtitle } : {}),
          lead: art.lead,
          blocks: art.blocks,
          segments: syncSegs,
          targets: resolvedTargets,
          ...(event ? { event } : {}),
          from,
        };
        await putDraft(draft);
        return draft.id;
      }
      const draft: PostDraft = {
        ...base,
        ...credits,
        format: "short",
        segments: syncSegs,
        targets: resolvedTargets,
        ...(event ? { event } : {}),
        from,
      };
      await putDraft(draft);
      return draft.id;
    },

    async stageDraftMedia(draftId) {
      await loaded;
      const found = localCell.getSnapshot().drafts.find((d) => d.id === draftId);
      if (!found) throw new Error("Couldn’t find this draft.");
      const mediaList: MediaAttachment[] = [];
      const seen = new Set<string>();
      const push = (m: MediaAttachment | undefined): void => {
        if (!m || !m.cid || seen.has(m.cid)) return;
        seen.add(m.cid);
        mediaList.push(m);
      };
      for (const b of found.blocks ?? []) {
        push(b.media);
        for (const gm of b.gallery ?? []) push(gm);
      }
      for (const s of found.segments) {
        for (const m of s.media) push(m);
      }
      if (mediaList.length === 0) return {};

      let activeSvc: { readonly platform: SocialPlatform; readonly svc: SocialService } | undefined;
      for (const pl of SOCIAL_PLATFORMS) {
        const svc = socialOf(pl);
        if (svc) {
          activeSvc = { platform: pl, svc };
          break;
        }
      }
      if (activeSvc) {
        const posts: SocialPost[] = [
          {
            text: "",
            media: mediaList.map((m) => ({ cid: m.cid, mime: m.mime, ...(m.alt ? { alt: m.alt } : {}) })),
          },
        ];
        await stagePostsMedia(activeSvc.svc, activeSvc.platform, posts, new Map()).catch(() => {});
      }

      const urls: Record<string, string> = {};
      for (const m of mediaList) {
        const lower = m.mime.toLowerCase();
        const ext = lower.includes("png") ? "png" : lower.includes("mp4") ? "mp4" : lower.includes("quicktime") ? "mov" : "jpg";
        urls[m.cid] = `/.well-known/pol-social/media/${m.cid}.${ext}`;
      }
      return urls;
    },

    async recordManualPublish(input: RecordManualPublishInput) {
      await loaded;
      const found = localCell.getSnapshot().drafts.find((d) => d.id === input.draftId);
      if (!found) throw new Error("Couldn’t find this draft.");
      const nonEmptySegments = contentOf(found);
      if (nonEmptySegments.length === 0) throw new Error("Write something first.");
      const cleanedUrl = safeUrl(input.url);
      if (!cleanedUrl) throw refusal("Enter a valid https:// post URL.");
      const city = ctx.city.now().did;
      if (!city) throw refusal("No city selected.");

      const now = ctx.clock.now();
      const noteKey = newKey(now, (found.title ?? nonEmptySegments[0]?.text ?? "post").slice(0, 16));
      const rawMedia =
        found.format === "article"
          ? articleToLongPostText(found).media.slice(0, 20)
          : nonEmptySegments.flatMap((s) => s.media).slice(0, 20);
      const allMedia = await withNoteBlobs(rawMedia);
      const fullText =
        found.format === "article"
          ? articleToLongPostText(found).text
          : nonEmptySegments
              .map((s) => s.text.trim())
              .filter(Boolean)
              .join("\n\n");
      const noteSegments = nonEmptySegments
        .map((s) => s.text.slice(0, 5000))
        .filter((t) => t.trim().length > 0)
        .slice(0, 25);
      if (noteSegments.length === 0) noteSegments.push(fullText.slice(0, 5000) || "Post");
      const receiptId = cleanedUrl.split("/").filter(Boolean).at(-1)?.slice(0, 200) || noteKey;

      await Notes.put(ctx.store, {
        to: city,
        key: noteKey,
        at: now,
        body: {
          text: fullText.slice(0, 20_000),
          segments: noteSegments,
          ...(allMedia.length > 0 ? { media: allMedia } : {}),
          receipts: [
            {
              platform: input.platform,
              id: receiptId,
              url: cleanedUrl,
              ...(input.handle ? { handle: input.handle.replace(/^@/, "").slice(0, 200) } : {}),
              owner: input.owner ?? "me",
            },
          ],
          ...publicationRelations(found),
        },
      });
      await removeDraftLocal(found.id);
      return noteKey;
    },

    upsertExternalReceipt: (input: UpsertExternalReceiptInput) =>
      signReceipt(async () => {
        await Promise.all([loaded, localReady(notesSlice)]);
        if (!RECEIPT_CHANNEL_PATTERN.test(input.platform)) {
          throw refusal("Enter a valid channel identifier.");
        }
        const cleanedUrl = safeUrl(input.url);
        if (!cleanedUrl) throw refusal("Enter a valid https:// post URL.");
        const { did: city, me } = ctx.city.now();
        if (!city) throw refusal("No city selected.");
        const context = receiptContext(studio.getSnapshot(), input);
        if (!context) throw refusal("This receipt belongs to a different viewer, city, or event.");
        const { draft, existing, material, event: eventRef } = context;
        const now = ctx.clock.now();
        const noteKey = existing?.key ?? input.noteKey ?? newKey(now, (input.title ?? draft?.title ?? input.text ?? "post").slice(0, 16));

        const receiptId = cleanedUrl.split("/").filter(Boolean).at(-1)?.slice(0, 200) || noteKey;
        const incomingReceipt = {
          platform: input.platform,
          id: receiptId,
          url: cleanedUrl,
          ...(input.handle ? { handle: input.handle.replace(/^@/, "").slice(0, 200) } : {}),
          owner: input.owner ?? "me",
        };

        const credits = updatedCredits(existing ?? draft ?? {}, input);
        const mergedReceipts = [...(existing?.receipts ?? [])];
        const index = mergedReceipts.findIndex((r) => r.platform === incomingReceipt.platform && r.url === incomingReceipt.url);
        if (index >= 0) mergedReceipts[index] = incomingReceipt;
        else if (mergedReceipts.length >= 30) throw refusal("This post has reached its receipt limit.");
        else mergedReceipts.push(incomingReceipt);

        const draftSegments = draft ? contentOf(draft) : [];
        const explicitSegments = (input.segments ?? [])
          .map((s) => s.slice(0, 5000))
          .filter((t) => t.trim().length > 0)
          .slice(0, 25);
        const fallbackText =
          input.text?.trim() ||
          (explicitSegments.length > 0 ? explicitSegments.join("\n\n").trim() : "") ||
          existing?.text ||
          input.title?.trim() ||
          existing?.segments.join("\n\n").trim() ||
          material?.title.trim() ||
          (draft?.format === "article"
            ? articleToLongPostText(draft).text
            : draftSegments
                .map((s) => s.text)
                .join("\n\n")
                .trim()) ||
          "Post";

        const noteSegments =
          explicitSegments.length > 0
            ? explicitSegments
            : existing && existing.segments.length > 0
              ? [...existing.segments]
              : draftSegments.length > 0
                ? draftSegments
                    .map((s) => s.text.slice(0, 5000))
                    .filter((t) => t.trim().length > 0)
                    .slice(0, 25)
                : [fallbackText.slice(0, 5000)];

        const rawMedia =
          input.media && input.media.length > 0
            ? input.media.slice(0, 20)
            : existing && existing.media.length > 0
              ? existing.media
              : draft
                ? draft.format === "article"
                  ? articleToLongPostText(draft).media.slice(0, 20)
                  : draftSegments.flatMap((s) => s.media).slice(0, 20)
                : [];
        const allMedia = await withNoteBlobs(rawMedia);

        const fromRefs = [
          ...new Set([
            ...(existing?.from ?? []),
            ...(draft ? (publicationRelations(draft).from ?? []) : []),
            ...(material ? [material.ref] : []),
            ...(input.from ?? []),
            ...allMedia.map((m) => m.fromRef ?? "").filter(Boolean),
          ]),
        ].slice(0, 40);
        if (ctx.city.now().did !== city || ctx.city.now().me !== me) throw refusal("The viewer or city changed. Reopen Post and retry.");
        if (
          existing &&
          sameData(existing.receipts, mergedReceipts) &&
          sameData(creditsOf(existing), credits) &&
          sameData(existing.from ?? [], fromRefs) &&
          existing.event === eventRef
        ) {
          if (input.archiveDraft && draft) await removeDraftLocal(draft.id);
          return { noteKey, receiptCount: existing.receipts.length };
        }

        await Notes.put(ctx.store, {
          to: city,
          key: noteKey,
          at: existing ? Math.max(existing.at + 1, now) : now,
          body: {
            ...credits,
            text: fallbackText.slice(0, 20_000),
            segments: noteSegments.length > 0 ? noteSegments : ["Post"],
            ...(allMedia.length > 0 ? { media: allMedia } : {}),
            receipts: mergedReceipts,
            ...(eventRef ? { event: eventRef } : {}),
            ...(fromRefs.length > 0 ? { from: fromRefs } : {}),
          },
        });

        if (input.archiveDraft && draft) {
          await removeDraftLocal(draft.id);
        }
        return { noteKey, receiptCount: mergedReceipts.length };
      }),

    async readMaterialFile(cid) {
      const trimmed = cid.trim();
      if (!trimmed) return undefined;
      return ctx.files.read(trimmed).catch(() => undefined);
    },

    async pushXArticleDraft(draftId, requestedTarget) {
      await loaded;
      const found = localCell.getSnapshot().drafts.find((d) => d.id === draftId);
      if (!found) throw new Error("Couldn’t find this draft.");

      if (contentOf(found).length === 0) throw new Error("Write something first.");
      assertXWithinLimit(found);
      assertVideoWithinLimits(found, ["x"]);

      const targets = found.targets.filter((target) => target.platform === "x");
      const target = requestedTarget ?? (targets.length === 1 ? targets[0] : undefined);
      if (!target) throw refusal("Choose one X account.");
      const account = exactXAccount(platformsNow(), target);
      const { cover } = articleParts(found.blocks);
      const { article } = articleToXArticlePayload(found, { draftOnly: true });
      if (cover && !article.cover) throw refusal("Check the cover image.");
      const viewer = ctx.city.now();
      const input = {
        cityDid: viewer.did,
        viewerDid: viewer.me,
        sourceId: found.id,
        target,
        expectedHandle: account.handle,
        article,
      };
      if (!draftCommand.is(input)) throw refusal("Check the article and its X account.");
      const { id, url, handle } = await saveXDraft(input);
      return { id, url, handle };
    },

    inspectDeliverable: (args) => inspectPostDeliverable(args),

    async adoptDeliverable(args) {
      await loaded;
      return adoptPostDeliverable(ctx, args, (saved) => {
        const rest = localCell.getSnapshot().drafts.filter((d) => d.id !== saved.id);
        updateLocal({ drafts: sortDrafts([saved, ...rest]) });
        afterEdit?.();
      });
    },
  });

  return {
    sources: { studio, tile, events },
    commands,
  };
}
