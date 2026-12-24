import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  CohortExprSchema,
  type CommandConfirm,
  type CommandEffect,
  type CommandEnv,
  type CreatorCredits,
  creatorFields,
  defineCommands,
  type NextStepResolver,
  recordCodeMap,
  resolveRecordSlug,
  type Schema,
  s,
  shortCodeOfId,
  withInteraction,
} from "@pol/app-kit";
import type { EchoProviderId } from "@pol/contract/svc/echo";
import { deriveEchoFollowup, EMPTY_SENTIMENT } from "./followup.ts";
import { normalizeAccountInput, UNLINKED_ACCOUNT_TARGET } from "./identity.ts";
import {
  CAT_MAX,
  type Echo,
  type EchoAddLinkOptions,
  type EchoCreatorHandle,
  type EchoJudgeMeta,
  type EchoMentionRole,
  type EchoMentionView,
  type EchoPeriodSummary,
  type EchoPref,
  type EchoProcessStep,
  type EchoSeed,
  type EchoServiceView,
  type EchoVerdict,
  type EchoViewpoint,
  type EchoWatchInput,
  NOTE_MAX,
} from "./model.ts";

interface EchoRefusalCatalog {
  readonly signIn: string;
  readonly resident: string;
  readonly hostOrCoord: string;
  readonly creatorOrCoord: string;
  readonly coordinator: string;
  readonly badUrl: string;
  readonly badTitle: string;
  readonly badAccount: string;
  readonly oauthAccount: string;
  readonly badReel: string;
  readonly privateEvent: string;
  readonly noService: string;
  readonly noAi: string;
  readonly unknownEvent: string;
}

function noteCredits({ creator, creditText }: CreatorCredits): CreatorCredits {
  return { ...(creator ? { creator } : {}), ...(creditText ? { creditText } : {}) };
}

export interface EchoCommandOps {
  readonly refused: EchoRefusalCatalog;
  readEcho(): Promise<Echo>;
  readPref(): Promise<EchoPref>;
  setPref<K extends keyof EchoPref>(key: K, value: EchoPref[K]): Promise<void>;
  saveSeed(eventId: string, patch: Partial<EchoSeed>): Promise<void>;
  saveWatch(input: EchoWatchInput, existingId?: string): Promise<string>;
  deleteWatch(targetId: string): Promise<void>;
  saveAccount(input: {
    readonly accounts: readonly EchoCreatorHandle[];
    readonly entityIds?: readonly string[];
    readonly newEntityTitle?: string;
  }): Promise<{ readonly keys: readonly string[]; readonly entityIds: readonly string[] }>;
  setAccountEntities(input: {
    readonly accountKey: string;
    readonly entityIds: readonly string[];
    readonly newEntityTitle?: string;
  }): Promise<{ readonly key: string; readonly entityIds: readonly string[] }>;
  removeAccount(accountKey: string): Promise<void>;
  saveEventStructure(
    targetId: string,
    patch: { readonly steps?: readonly EchoProcessStep[]; readonly viewpoints?: readonly EchoViewpoint[] },
  ): Promise<void>;
  addLink(targetId: string, url: string, opts?: EchoAddLinkOptions): Promise<void>;
  judge(targetId: string, keys: readonly string[], verdict: EchoVerdict, role?: EchoMentionRole, meta?: EchoJudgeMeta): Promise<void>;
  revisit(targetId: string): Promise<number>;
  importReelPlays(
    targetId: string,
    items: readonly { readonly key: string; readonly plays: number; readonly at: number }[],
  ): Promise<number>;
  keep(targetId: string, keys: readonly string[], hide: boolean, credits: CreatorCredits): Promise<void>;
  saveNote(targetId: string, text: string, credits: CreatorCredits, from?: readonly string[]): Promise<void>;
  publishNote(targetId: string, title: string, text: string, credits: CreatorCredits, from?: readonly string[]): Promise<void>;
  suggest(targetId: string, terms: readonly string[]): Promise<string[]>;
  listen(eventId: string, seed: EchoSeed, maxCalls: number): Promise<void>;
  listenWatch(watchId: string, maxCalls: number): Promise<void>;
  stop(targetId: string): Promise<void>;
  refreshService(): Promise<void>;
  setProviderKey(provider: EchoProviderId, key: string): Promise<void>;
  saveCaps(run: number, month: number): Promise<void>;
}

const PROVIDER_IDS = [
  "twitterapi",
  "socialdata",
  "neynar",
  "youtube",
  "github",
  "justoneapi",
  "tikhub",
  "zhipu",
  "bocha",
  "brave",
  "tavily",
  "exa",
  "ai",
] as const satisfies readonly EchoProviderId[];

const processStepSchema = s.object({
  id: s.string(32),
  date: s.string(24),
  title: s.string(80),
  desc: s.optional(s.string(240)),
});

const stanceSchema = s.oneOf("support", "extend", "critique", "question");
const sentimentSchema = s.oneOf("positive", "neutral", "negative");
const roleSchema = s.oneOf("own", "org", "person");
const verdictSchema = s.oneOf("y", "n", "u");

const sentimentSummarySchema = s.object({
  positive: s.int(),
  neutral: s.int(),
  negative: s.int(),
  total: s.int(),
  positivePct: s.int(),
  neutralPct: s.int(),
  negativePct: s.int(),
});

const liveViewpointSchema = s.object({
  id: s.string(),
  slot: s.int(),
  title: s.string(),
  thesis: s.string(),
  sentiment: sentimentSchema,
  count: s.int(),
  authors: s.int(),
  sharePct: s.int(),
  quote: s.string(),
  quoteAuthor: s.string(),
  platforms: s.array(s.string()),
});

const liveSummarySchema = s.object({
  totalPosts: s.int(),
  totalAuthors: s.int(),
  sentiment: sentimentSummarySchema,
  consensus: s.optional(s.string()),
  viewpoints: s.array(liveViewpointSchema),
  emergingCount: s.int(),
  emergingSample: s.optional(s.string()),
});

const snapPointSchema = s.object({
  at: s.int(),
  eng: s.int(),
  views: s.optional(s.int()),
});

const accountSummarySchema = s.object({
  key: s.string(),
  pf: s.string(),
  handle: s.string(),
  url: s.optional(s.string()),
  ownerTitle: s.string(),
  watchId: s.optional(s.string()),
  postCount: s.int(),
  views: s.optional(s.int()),
  saves: s.optional(s.int()),
  likes: s.optional(s.int()),
  platformReplies: s.optional(s.int()),
  viewsFloor: s.boolean(),
  eng: s.int(),
  replyCount: s.int(),
  latestAt: s.optional(s.int()),
  baselineMultiple: s.optional(s.number()),
  sentiment: sentimentSummarySchema,
});

const contentFollowupSchema = s.object({
  key: s.string(),
  watchId: s.string(),
  ownerTitle: s.string(),
  pf: s.string(),
  account: s.string(),
  originalAuthor: s.optional(s.string()),
  title: s.string(),
  url: s.string(),
  at: s.optional(s.int()),
  topicKey: s.string(),
  topicLabel: s.string(),
  views: s.optional(s.int()),
  saves: s.optional(s.int()),
  likes: s.optional(s.int()),
  platformReplies: s.optional(s.int()),
  viewsFloor: s.boolean(),
  eng: s.int(),
  deltaEng: s.int(),
  snapCount: s.int(),
  snaps: s.array(snapPointSchema),
  baselineMultiple: s.optional(s.number()),
  replyCount: s.int(),
  replyEng: s.int(),
  replyAuthors: s.int(),
  sentiment: sentimentSummarySchema,
  liveSummary: liveSummarySchema,
});

const topicSummarySchema = s.object({
  key: s.string(),
  title: s.string(),
  ownPostCount: s.int(),
  externalCount: s.int(),
  views: s.int(),
  eng: s.int(),
  baselineMultiple: s.optional(s.number()),
  sentiment: sentimentSummarySchema,
  liveSummary: liveSummarySchema,
  contentKeys: s.array(s.string()),
});

const viewpointSchema = s.object({
  id: s.string(32),
  stance: stanceSchema,
  title: s.string(100),
  desc: s.optional(s.string(280)),
});

const creatorHandleSchema = s.object({
  pf: s.string(24),
  handle: s.string(160),
  acct: s.optional(s.string(260)),
  id: s.optional(s.string(160)),
  url: s.optional(s.string(600)),
  mode: s.optional(s.oneOf("auto", "link_only")),
  trust: s.optional(s.oneOf("self", "steward", "observed")),
});

const summaryWatchSchema = s.object({
  id: s.string(),
  code: s.string(),
  kind: s.oneOf("event", "creator"),
  title: s.string(),
  sub: s.string(),
  count: s.int(),
  unsure: s.int(),
  sortAt: s.int(),
  eventRef: s.optional(s.string()),
  did: s.optional(s.string()),
});

const summaryEventSchema = s.object({
  id: s.string(),
  code: s.string(),
  title: s.string(),
  start: s.int(),
  category: s.string(),
  selfHosted: s.boolean(),
  came: s.int(),
  registered: s.int(),
  inCity: s.int(),
  retained: s.boolean(),
  mentions7d: s.int(),
  mentions: s.int(),
  unsure: s.int(),
  engagement: s.int(),
});

const ledgerItemSchema = s.object({
  post: s.optional(s.object({ ref: s.string(), credited: s.optional(s.boolean()) })),
  targetId: s.string(),
  targetCode: s.string(),
  key: s.string(),
  url: s.string(),
  pf: s.string(),
  at: s.optional(s.int()),
  author: s.string(),
  coauthor: s.optional(s.string()),
  role: roleSchema,
  title: s.string(),
  quote: s.string(),
  via: s.oneOf("hand", "search", "post", "backlink"),
  verdict: verdictSchema,
  stance: s.optional(stanceSchema),
  sentiment: s.optional(sentimentSchema),
  step: s.optional(s.string()),
  topic: s.optional(s.string()),
  replyTo: s.optional(s.string()),
  eng: s.int(),
  views: s.optional(s.int()),
  archived: s.boolean(),
});

const quotaOutputFields = {
  available: s.boolean(),
  caps: s.optional(s.object({ run: s.int(), month: s.int() })),
  usage: s.optional(s.object({ month: s.string(), calls: s.int() })),
  providers: s.array(s.object({ id: s.string(), status: s.string(), from: s.string() })),
  channels: s.array(
    s.object({
      id: s.string(),
      group: s.string(),
      free: s.boolean(),
      on: s.boolean(),
      provider: s.optional(s.string()),
    }),
  ),
};

const quotaOutputSchema = s.object(quotaOutputFields);

const quotaReadRetSchema = s.object({
  ...quotaOutputFields,
  audiences: s.optional(
    s.array(
      s.object({
        target: s.string(),
        pf: s.oneOf("x", "ins"),
        handle: s.string(),
        followers: s.int(),
        at: s.int(),
        change: s.optional(s.int()),
        history: s.array(s.object({ at: s.int(), count: s.int() })),
      }),
    ),
  ),
  sync: s.optional(
    s.array(
      s.object({
        target: s.string(),
        pf: s.oneOf("x", "ins", "wx"),
        handle: s.string(),
        lastSuccess: s.int(),
        count: s.int(),
        coverage: s.string(),
      }),
    ),
  ),
  nextCursor: s.optional(s.string()),
});

function parseCursorOffset(cursor: string | undefined, totalLen: number): number {
  const trimmed = cursor?.trim() ?? "";
  if (trimmed === "") return 0;
  const match = /^(?:offset:)?(\d+)$/.exec(trimmed);
  return match ? Math.min(totalLen, Number.parseInt(match[1] ?? "0", 10)) : totalLen;
}

function paginateItems<T>(
  all: readonly T[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") {
    return { items: all };
  }
  const start = parseCursorOffset(trimmed, all.length);
  const cap = limit !== undefined ? Math.max(0, Math.trunc(limit)) : all.length;
  const page = cap === 0 ? [] : all.slice(start, start + cap);
  if (cap === 0 || start + page.length >= all.length) {
    return { items: page };
  }
  return { items: page, nextCursor: String(start + page.length) };
}

function paginatePair<A, B>(
  firstAll: readonly A[],
  secondAll: readonly B[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly first: readonly A[]; readonly second: readonly B[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") {
    return { first: firstAll, second: secondAll };
  }
  const maxLen = Math.max(firstAll.length, secondAll.length);
  const start = parseCursorOffset(trimmed, maxLen);
  const cap = limit !== undefined ? Math.max(0, Math.trunc(limit)) : maxLen;
  const first = cap === 0 ? [] : firstAll.slice(start, start + cap);
  const second = cap === 0 ? [] : secondAll.slice(start, start + cap);
  const hasMore = cap > 0 && (start + first.length < firstAll.length || start + second.length < secondAll.length);
  return {
    first,
    second,
    ...(hasMore ? { nextCursor: String(start + cap) } : {}),
  };
}

function codeMapOf(snap: Echo): ReadonlyMap<string, string> {
  return recordCodeMap([...snap.watches.map((w) => w.id), ...snap.reports.keys(), ...snap.watchReports.keys()]);
}

function resolveTarget(snap: Echo, rawTarget: string): string | undefined {
  const trimmed = rawTarget.trim();
  if (trimmed === "") return undefined;
  if (trimmed === UNLINKED_ACCOUNT_TARGET) return UNLINKED_ACCOUNT_TARGET;
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {}
  if (snap.watchReports.has(decoded) || snap.reports.has(decoded)) return decoded;
  if (snap.watchReports.has(trimmed) || snap.reports.has(trimmed)) return trimmed;
  const byId = new Map<string, { readonly id: string; readonly title: string }>();
  for (const w of snap.watches) byId.set(w.id, { id: w.id, title: w.title });
  for (const w of snap.watchReports.values()) if (!byId.has(w.id)) byId.set(w.id, { id: w.id, title: w.title });
  for (const r of snap.reports.values()) if (!byId.has(r.event.id)) byId.set(r.event.id, { id: r.event.id, title: r.event.title });
  const codes = recordCodeMap(byId.keys());
  return resolveRecordSlug(
    decoded,
    byId.values(),
    (x) => x.id,
    (x) => x.title,
    codes,
  )?.id;
}

function quotaOf(available: boolean, service: EchoServiceView | null) {
  return {
    available,
    ...(service ? { caps: { run: service.caps.run, month: service.caps.month } } : {}),
    ...(service ? { usage: { month: service.usage.month, calls: service.usage.calls } } : {}),
    providers: (service?.providers ?? []).map((p) => ({ id: p.id, status: p.status, from: p.from })),
    channels: (service?.channels ?? []).map((c) => ({
      id: c.id,
      group: c.group,
      free: c.free,
      on: c.on,
      ...(c.provider !== undefined ? { provider: c.provider } : {}),
    })),
  };
}

function metricsOf(summary: EchoPeriodSummary) {
  return {
    eventsCount: summary.eventsCount,
    selfHostedCount: summary.selfHostedCount,
    ...(summary.selfHostedRate !== null ? { selfHostedRate: summary.selfHostedRate } : {}),
    totalRegistered: summary.totalRegistered,
    totalCame: summary.totalCame,
    retainedCount: summary.retainedCount,
    ...(summary.retainedRate !== null ? { retainedRate: summary.retainedRate } : {}),
    externalMentions: summary.externalMentions,
    externalAuthors: summary.externalAuthors,
    pendingTotal: summary.pendingTotal,
  };
}

function serializeMention(targetId: string, targetCode: string, m: EchoMentionView) {
  return {
    ...(m.post ? { post: m.post } : {}),
    targetId,
    targetCode,
    key: m.key,
    url: m.url,
    pf: m.pf,
    ...(m.at !== undefined ? { at: m.at } : {}),
    author: m.author,
    ...(m.coauthor ? { coauthor: m.coauthor } : {}),
    role: m.role,
    title: m.title,
    quote: m.quote,
    via: m.via,
    verdict: m.verdict,
    ...(m.stance !== undefined ? { stance: m.stance } : {}),
    ...(m.sentiment !== undefined ? { sentiment: m.sentiment } : {}),
    ...(m.step !== undefined ? { step: m.step } : {}),
    ...(m.topic !== undefined ? { topic: m.topic } : {}),
    ...(m.replyTo !== undefined ? { replyTo: m.replyTo } : {}),
    eng: m.eng,
    ...(m.views !== undefined ? { views: m.views } : {}),
    archived: m.archived,
  };
}

function mapEchoError(err: unknown, refused: EchoRefusalCatalog, fallbackNextStep: string): ErrOutcome {
  if (err instanceof Error) {
    const msg = err.message;
    const known: readonly (readonly [string, ActionErrorCode, string, string | undefined])[] = [
      [refused.signIn, "forbidden", "Sign in as a city resident before adding Echo links.", undefined],
      [refused.resident, "forbidden", "Join this city as a resident before adding Echo links.", undefined],
      [refused.hostOrCoord, "forbidden", "Sign in as this event's host or a city coordinator and retry.", undefined],
      [refused.creatorOrCoord, "forbidden", "Sign in as the linked creator or a city coordinator and retry.", undefined],
      [refused.coordinator, "forbidden", "Sign in with a city coordinator identity and retry.", undefined],
      [refused.badReel, "invalid", "Use confirmed Instagram Reel keys and new observations in Unix milliseconds.", "items"],
      [refused.badUrl, "invalid", "Pass a valid http:// or https:// URL.", "url"],
      [refused.badTitle, "invalid", "Pass a non-empty --title for the watch.", "title"],
      [refused.badAccount, "invalid", "Pass a valid @handle or social profile URL.", "account"],
      [refused.oauthAccount, "forbidden", "Disconnect Post OAuth accounts in Embassy.", "accountKey"],
      [refused.privateEvent, "forbidden", "Private link-only events cannot be searched on the public web.", "target"],
      [refused.noService, "unavailable", "Enable svc.echo on the city host before running search or quota commands.", undefined],
      [refused.noAi, "unavailable", "Enable svc.ai on the city host before requesting AI query suggestions.", undefined],
      [refused.unknownEvent, "not_found", "Run echo.summary to inspect available watch and event codes.", "target"],
    ];
    for (const [text, code, nextStep, field] of known) {
      if (msg === text) {
        return {
          ok: false,
          error: {
            code,
            ...(field !== undefined ? { field } : {}),
            retryable: false,
            messageKey: text,
            nextStep,
          },
        };
      }
    }
  }
  const base = actionErrorOf(err);
  return { ok: false, error: { ...base, nextStep: base.nextStep ?? fallbackNextStep } };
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

export const settingsCommands = ["setPref", "quota", "setQuota", "setProviderKey"] as const satisfies readonly (keyof ReturnType<
  typeof echoCommands
>)[];

export function echoCommands(ops: EchoCommandOps) {
  const guard = async <T>(nextStep: string, fn: () => Promise<ActionOutcome<T>>): Promise<ActionOutcome<T>> => {
    try {
      return await fn();
    } catch (err) {
      return mapEchoError(err, ops.refused, nextStep);
    }
  };

  const targetNotFound = (field = "target"): ErrOutcome => ({
    ok: false,
    error: {
      code: "not_found",
      field,
      retryable: false,
      messageKey: ops.refused.unknownEvent,
      nextStep:
        field === "event"
          ? "Run echo.summary to inspect available event IDs and short codes."
          : "Run echo.summary to inspect available watch IDs and short codes.",
    },
  });

  const withTarget = <T>(
    raw: string,
    nextStep: string,
    fn: (resolved: string, snap: Echo) => Promise<T>,
    field = "target",
  ): Promise<ActionOutcome<T>> =>
    guard(nextStep, async () => {
      const snap = await ops.readEcho();
      const resolved = resolveTarget(snap, raw);
      if (!resolved) return targetNotFound(field);
      return { ok: true, data: await fn(resolved, snap) };
    });

  const codeAfter = async (id: string): Promise<string> => {
    const codes = codeMapOf(await ops.readEcho());
    return codes.get(id) ?? shortCodeOfId(id, codes);
  };

  const defs = {
    summary: cmd({
      doc: "Read city pulse metrics, tracked watches, and event report summaries from local state.",
      effect: "read",
      args: s.object({
        period: s.optional(s.doc(s.oneOf("30d", "90d", "all"), "Aggregation period window (default 30d)")),
        category: s.optional(s.doc(s.string(CAT_MAX), "Filter event summaries by category")),
        sort: s.optional(s.doc(s.oneOf("start", "came", "city", "out"), "Sort order for event summaries")),
        limit: s.optional(s.doc(s.int(), "Maximum number of watches and events to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        city: s.optional(s.object({ id: s.string(), name: s.string() })),
        viewerRole: s.oneOf("visitor", "resident", "host", "coordinator"),
        steward: s.boolean(),
        echoServiceAvailable: s.boolean(),
        aiAvailable: s.boolean(),
        period: s.oneOf("30d", "90d", "all"),
        metrics: s.object({
          eventsCount: s.int(),
          selfHostedCount: s.int(),
          selfHostedRate: s.optional(s.number()),
          totalRegistered: s.int(),
          totalCame: s.int(),
          retainedCount: s.int(),
          retainedRate: s.optional(s.number()),
          externalMentions: s.int(),
          externalAuthors: s.int(),
          pendingTotal: s.int(),
        }),
        categories: s.array(s.string()),
        watches: s.array(summaryWatchSchema),
        events: s.array(summaryEventSchema),
        caps: s.optional(s.object({ run: s.int(), month: s.int() })),
        usage: s.optional(s.object({ month: s.string(), calls: s.int() })),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry echo.summary.",
      async run(args) {
        const [snap, pref] = await Promise.all([ops.readEcho(), ops.readPref()]);
        const period = args.period ?? pref.period;
        const sort = args.sort ?? pref.sort;
        const codes = codeMapOf(snap);
        const catFilter = args.category?.trim() ?? "";

        const reports = snap.events
          .map((e) => snap.reports.get(e.id))
          .filter((r): r is NonNullable<typeof r> => r !== undefined)
          .filter((r) => catFilter === "" || r.seed.cat === catFilter)
          .sort((a, b) => {
            if (sort === "came") return b.turnout.came - a.turnout.came || b.event.start - a.event.start;
            if (sort === "city") return b.city.total - a.city.total || b.event.start - a.event.start;
            if (sort === "out") return b.outward.mentions7d - a.outward.mentions7d || b.event.start - a.event.start;
            return b.event.start - a.event.start;
          });

        const allWatches = snap.watches.map((w) => ({
          id: w.id,
          code: codes.get(w.id) ?? shortCodeOfId(w.id, codes),
          kind: w.kind,
          title: w.title,
          sub: w.sub,
          count: w.count,
          unsure: w.unsure,
          sortAt: w.sortAt,
          ...(w.eventRef !== undefined ? { eventRef: w.eventRef } : {}),
          ...(w.did !== undefined ? { did: w.did } : {}),
        }));
        const allEvents = reports.map((r) => ({
          id: r.event.id,
          code: codes.get(r.event.id) ?? shortCodeOfId(r.event.id, codes),
          title: r.event.title,
          start: r.event.start,
          category: r.seed.cat,
          selfHosted: r.event.selfHosted,
          came: r.turnout.came,
          registered: r.turnout.registered,
          inCity: r.city.total,
          retained: r.city.retained,
          mentions7d: r.outward.mentions7d,
          mentions: r.outward.mentions,
          unsure: r.outward.unsure,
          engagement: r.outward.eng,
        }));
        const paged = paginatePair(allWatches, allEvents, args.limit, args.cursor);

        return {
          ok: true,
          data: {
            ...(snap.city ? { city: snap.city } : {}),
            viewerRole: snap.viewerRole,
            steward: snap.steward,
            echoServiceAvailable: snap.echoServiceAvailable,
            aiAvailable: snap.aiAvailable,
            period,
            metrics: metricsOf(snap.periods[period]),
            categories: [...snap.categories],
            watches: paged.first,
            events: paged.second,
            ...(snap.service ? { caps: { run: snap.service.caps.run, month: snap.service.caps.month } } : {}),
            ...(snap.service ? { usage: { month: snap.service.usage.month, calls: snap.service.usage.calls } } : {}),
            ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
          },
        };
      },
    }),
    ledger: cmd({
      doc: "Query collected Echo mentions across all watches or for a specific event or creator watch.",
      effect: "read",
      args: s.object({
        target: s.optional(s.doc(s.string(600), "Watch or event ID, slug, or short code")),
        verdict: s.optional(s.doc(s.oneOf("y", "n", "u", "all"), "Filter by verdict (default y)")),
        role: s.optional(s.doc(s.oneOf("own", "org", "person", "ext", "all"), "Filter by author role")),
        platform: s.optional(s.doc(s.string(24), "Filter by platform identifier")),
        search: s.optional(s.doc(s.string(256), "Filter mentions matching text in title, quote, or author")),
        sort: s.optional(s.doc(s.oneOf("eng", "time"), "Sort by engagement (eng) or publish time (time)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of ledger entries to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        targetId: s.optional(s.string()),
        targetCode: s.optional(s.string()),
        total: s.int(),
        items: s.array(ledgerItemSchema),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        not_found: "No tracked watch or event matches the given code or ID.",
      },
      nextStep: "Check local device storage and retry echo.ledger.",
      async run(args) {
        const snap = await ops.readEcho();
        const codes = codeMapOf(snap);
        const verdictFilter = args.verdict ?? "y";
        const roleFilter = args.role ?? "all";
        const pfFilter = args.platform?.trim().toLowerCase() ?? "";
        const searchLower = args.search?.trim().toLowerCase() ?? "";
        const sortBy = args.sort ?? "eng";

        const collectFrom = (targetId: string, mentions: readonly EchoMentionView[]) => {
          const targetCode = codes.get(targetId) ?? shortCodeOfId(targetId, codes);
          const matched: ReturnType<typeof serializeMention>[] = [];
          for (const m of mentions) {
            if (verdictFilter !== "all" && m.verdict !== verdictFilter) continue;
            if (roleFilter === "own" && m.post?.credited === false) continue;
            if (roleFilter === "ext") {
              if (m.role === "own") continue;
            } else if (roleFilter !== "all" && m.role !== roleFilter) {
              continue;
            }
            if (pfFilter !== "" && m.pf.toLowerCase() !== pfFilter) continue;
            if (searchLower !== "") {
              const hay = `${m.title} ${m.quote} ${m.author} ${m.pf}`.toLowerCase();
              if (!hay.includes(searchLower)) continue;
            }
            matched.push(serializeMention(targetId, targetCode, m));
          }
          return matched;
        };

        let resolvedId: string | undefined;
        let resolvedCode: string | undefined;
        let items: ReturnType<typeof serializeMention>[] = [];

        if (args.target !== undefined && args.target.trim() !== "") {
          resolvedId = resolveTarget(snap, args.target);
          if (!resolvedId) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: ops.refused.unknownEvent,
                nextStep: "Run echo.summary to inspect available watch and event codes.",
              },
            };
          }
          resolvedCode = codes.get(resolvedId) ?? shortCodeOfId(resolvedId, codes);
          const watch = snap.watchReports.get(resolvedId);
          const report = snap.reports.get(resolvedId);
          items = collectFrom(resolvedId, report?.mentions ?? watch?.mentions ?? []);
        } else {
          const seenTargets = new Set<string>();
          for (const w of snap.watches) {
            if (seenTargets.has(w.id)) continue;
            seenTargets.add(w.id);
            const view = snap.watchReports.get(w.id);
            if (view) items.push(...collectFrom(w.id, view.mentions));
          }
        }

        items.sort((a, b) => (sortBy === "time" ? (b.at ?? 0) - (a.at ?? 0) || b.eng - a.eng : b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0)));

        const total = items.length;
        const page = paginateItems(items, args.limit, args.cursor);

        return {
          ok: true,
          data: {
            ...(resolvedId !== undefined ? { targetId: resolvedId } : {}),
            ...(resolvedCode !== undefined ? { targetCode: resolvedCode } : {}),
            total,
            items: page.items,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    content: cmd({
      doc: "Read published content follow-up snapshots, independent account stats, sentiment breakdown, and Live-style viewpoint summaries.",
      effect: "read",
      args: s.object({
        target: s.optional(s.doc(s.string(600), "Filter by watch or event ID, slug, or short code")),
        platform: s.optional(s.doc(s.string(24), "Filter by platform identifier")),
        topic: s.optional(s.doc(s.string(120), "Filter by topic key or title substring")),
        limit: s.optional(s.doc(s.int(), "Maximum number of content items and accounts to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        totalContents: s.int(),
        totalAccounts: s.int(),
        sentiment: sentimentSummarySchema,
        accounts: s.array(accountSummarySchema),
        items: s.array(contentFollowupSchema),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        not_found: "No tracked watch or event matches the given code or ID.",
      },
      nextStep: "Run echo.summary to inspect tracked watches and retry echo.content.",
      async run(args) {
        const snap = await ops.readEcho();
        let targetFilter: string | undefined;
        if (args.target !== undefined && args.target.trim() !== "") {
          targetFilter = resolveTarget(snap, args.target);
          if (!targetFilter) return targetNotFound("target");
        }
        const followup =
          snap.contents && snap.accounts && snap.sentiment
            ? { accounts: snap.accounts, contents: snap.contents, sentiment: snap.sentiment }
            : deriveEchoFollowup(snap.watchReports, snap.reports);
        const pfLower = args.platform?.trim().toLowerCase() ?? "";
        const topicLower = args.topic?.trim().toLowerCase() ?? "";

        const accountsAll = followup.accounts
          .filter((a) => (!targetFilter || a.watchId === targetFilter) && (!pfLower || a.pf === pfLower))
          .map((a) => ({
            key: a.key,
            pf: a.pf,
            handle: a.handle,
            ...(a.url ? { url: a.url } : {}),
            ownerTitle: a.ownerTitle,
            ...(a.watchId ? { watchId: a.watchId } : {}),
            postCount: a.postCount,
            ...(a.views !== undefined ? { views: a.views } : {}),
            ...(a.saves !== undefined ? { saves: a.saves } : {}),
            ...(a.likes !== undefined ? { likes: a.likes } : {}),
            ...(a.platformReplies !== undefined ? { platformReplies: a.platformReplies } : {}),
            viewsFloor: a.viewsFloor,
            eng: a.eng,
            replyCount: a.replyCount,
            ...(a.latestAt !== undefined ? { latestAt: a.latestAt } : {}),
            ...(a.baselineMultiple !== null ? { baselineMultiple: a.baselineMultiple } : {}),
            sentiment: a.sentiment,
          }));

        const contentsAll = followup.contents
          .filter((c) => {
            if (targetFilter && c.watchId !== targetFilter) return false;
            if (pfLower && c.pf.toLowerCase() !== pfLower) return false;
            if (topicLower && !c.topicKey.includes(topicLower) && !c.topicLabel.toLowerCase().includes(topicLower)) return false;
            return true;
          })
          .map((c) => ({
            key: c.key,
            watchId: c.watchId,
            ownerTitle: c.ownerTitle,
            pf: c.pf,
            account: c.account,
            ...(c.originalAuthor ? { originalAuthor: c.originalAuthor } : {}),
            title: c.title,
            url: c.url,
            ...(c.at !== undefined ? { at: c.at } : {}),
            topicKey: c.topicKey,
            topicLabel: c.topicLabel,
            ...(c.views !== undefined ? { views: c.views } : {}),
            ...(c.saves !== undefined ? { saves: c.saves } : {}),
            ...(c.likes !== undefined ? { likes: c.likes } : {}),
            ...(c.platformReplies !== undefined ? { platformReplies: c.platformReplies } : {}),
            viewsFloor: c.viewsFloor,
            eng: c.eng,
            deltaEng: c.deltaEng,
            snapCount: c.snapCount,
            snaps: c.snaps.map((sn) => ({ at: sn.at, eng: sn.eng, ...(sn.views !== undefined ? { views: sn.views } : {}) })),
            ...(c.baselineMultiple !== null ? { baselineMultiple: c.baselineMultiple } : {}),
            replyCount: c.replyCount,
            replyEng: c.replyEng,
            replyAuthors: c.replyAuthors,
            sentiment: c.sentiment,
            liveSummary: {
              totalPosts: c.liveSummary.totalPosts,
              totalAuthors: c.liveSummary.totalAuthors,
              sentiment: c.liveSummary.sentiment,
              ...(c.liveSummary.consensus !== null ? { consensus: c.liveSummary.consensus } : {}),
              viewpoints: [...c.liveSummary.viewpoints],
              emergingCount: c.liveSummary.emergingCount,
              ...(c.liveSummary.emergingSample !== null ? { emergingSample: c.liveSummary.emergingSample } : {}),
            },
          }));

        const paged = paginatePair(accountsAll, contentsAll, args.limit, args.cursor);
        return {
          ok: true,
          data: {
            totalContents: contentsAll.length,
            totalAccounts: accountsAll.length,
            sentiment: followup.sentiment ?? EMPTY_SENTIMENT,
            accounts: paged.first,
            items: paged.second,
            ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
          },
        };
      },
    }),
    topics: cmd({
      doc: "Read NLP-grouped hot topics across published content and external echoes with sentiment ratios and Live-style viewpoint consensus.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of topics to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        items: s.array(topicSummarySchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry echo.topics.",
      async run(args) {
        const snap = await ops.readEcho();
        const rawTopics = snap.topics ?? deriveEchoFollowup(snap.watchReports, snap.reports).topics;
        const mapped = rawTopics.map((tp) => ({
          key: tp.key,
          title: tp.title,
          ownPostCount: tp.ownPostCount,
          externalCount: tp.externalCount,
          views: tp.views,
          eng: tp.eng,
          ...(tp.baselineMultiple !== null ? { baselineMultiple: tp.baselineMultiple } : {}),
          sentiment: tp.sentiment,
          liveSummary: {
            totalPosts: tp.liveSummary.totalPosts,
            totalAuthors: tp.liveSummary.totalAuthors,
            sentiment: tp.liveSummary.sentiment,
            ...(tp.liveSummary.consensus !== null ? { consensus: tp.liveSummary.consensus } : {}),
            viewpoints: [...tp.liveSummary.viewpoints],
            emergingCount: tp.liveSummary.emergingCount,
            ...(tp.liveSummary.emergingSample !== null ? { emergingSample: tp.liveSummary.emergingSample } : {}),
          },
          contentKeys: [...tp.contentKeys],
        }));
        const paged = paginateItems(mapped, args.limit, args.cursor);
        return {
          ok: true,
          data: {
            total: mapped.length,
            items: paged.items,
            ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
          },
        };
      },
    }),
    quota: cmd({
      doc: "Read Echo follower counts and history, account sync status, channels, providers, and quota usage.",
      effect: "read",
      args: s.object({
        refresh: s.optional(s.doc(s.boolean(), "When true, refresh service quota state from the city host")),
        limit: s.optional(s.doc(s.int(), "Maximum results per list, including follower histories")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: quotaReadRetSchema,
      run: (args) =>
        guard("Retry echo.quota without --refresh to inspect cached quota limits.", async () => {
          if (args.refresh === true) await ops.refreshService();
          const snap = await ops.readEcho();
          const raw = quotaOf(snap.echoServiceAvailable, snap.service);
          const paged = paginatePair(raw.providers, raw.channels, args.limit, args.cursor);
          const sync = snap.service?.sync && paginateItems(snap.service.sync, args.limit, args.cursor);
          const audiences = snap.service?.audiences && paginateItems(snap.service.audiences, args.limit, args.cursor);
          const next = paged.nextCursor ?? sync?.nextCursor ?? audiences?.nextCursor;
          return {
            ok: true,
            data: {
              ...raw,
              providers: paged.first,
              channels: paged.second,
              ...(sync ? { sync: sync.items } : {}),
              ...(audiences ? { audiences: audiences.items } : {}),
              ...(next !== undefined ? { nextCursor: next } : {}),
            },
          };
        }),
    }),
    setPref: cmd({
      doc: "Update local Echo view preferences (period window, sort column, intro visibility, or dismissed sync timestamp).",
      effect: "write",
      args: s.object({
        period: s.optional(s.doc(s.oneOf("30d", "90d", "all"), "Default pulse period window")),
        sort: s.optional(s.doc(s.oneOf("start", "came", "city", "out"), "Default pulse sort column")),
        intro: s.optional(s.doc(s.boolean(), "Whether intro banner has been dismissed")),
        dismissedJobAt: s.optional(s.doc(s.int(), "Timestamp of last dismissed finished sync panel")),
      }),
      ret: s.object({
        period: s.oneOf("30d", "90d", "all"),
        sort: s.oneOf("start", "came", "city", "out"),
        intro: s.boolean(),
        dismissedJobAt: s.optional(s.int()),
      }),
      nextStep: "Check local device storage and retry echo.setPref.",
      async run(args) {
        if (args.period !== undefined) await ops.setPref("period", args.period);
        if (args.sort !== undefined) await ops.setPref("sort", args.sort);
        if (args.intro !== undefined) await ops.setPref("intro", args.intro);
        if (args.dismissedJobAt !== undefined) await ops.setPref("dismissedJobAt", args.dismissedJobAt);
        return { ok: true, data: await ops.readPref() };
      },
    }),
    saveSeed: cmd({
      doc: "Save event Echo tracking seeds, categories, handles, and search queries (hosts or coordinators).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        cat: s.optional(s.doc(s.string(CAT_MAX), "Event category label")),
        tags: s.optional(s.doc(s.array(s.string(60), 8), "Key hashtags and search terms")),
        exclude: s.optional(s.doc(s.array(s.string(60), 16), "Excluded words")),
        accounts: s.optional(s.doc(s.array(s.string(60), 8), "Official host and speaker handles")),
        links: s.optional(s.doc(s.array(s.string(600), 8), "Announcement or registration URLs")),
        queries: s.optional(s.doc(s.array(s.string(80), 8), "Multi-angle search queries")),
        sources: s.optional(s.doc(s.array(s.string(24), 30), "Channel IDs to search")),
        steps: s.optional(s.doc(s.array(processStepSchema, 12), "Up to 12 timeline steps, each with an ID, date and title")),
        viewpoints: s.optional(s.doc(s.array(viewpointSchema, 8), "Up to 8 perspectives, each with an ID, stance and title")),
      }),
      ret: s.object({
        event: s.string(),
        code: s.string(),
        saved: s.boolean(),
      }),
      errs: {
        forbidden: "Only this event's hosts or this city's coordinators can update seeds.",
        not_found: "Couldn't find this event.",
      },
      run: (args) =>
        withTarget(
          args.event,
          "Verify host or coordinator permissions and retry echo.saveSeed.",
          async (resolved) => {
            const patch: Partial<EchoSeed> = {
              ...(args.cat !== undefined ? { cat: args.cat } : {}),
              ...(args.tags !== undefined ? { tags: args.tags } : {}),
              ...(args.exclude !== undefined ? { exclude: args.exclude } : {}),
              ...(args.accounts !== undefined ? { accounts: args.accounts } : {}),
              ...(args.links !== undefined ? { links: args.links } : {}),
              ...(args.queries !== undefined ? { queries: args.queries } : {}),
              ...(args.sources !== undefined ? { sources: args.sources } : {}),
              ...(args.steps !== undefined ? { steps: args.steps } : {}),
              ...(args.viewpoints !== undefined ? { viewpoints: args.viewpoints } : {}),
            };
            await ops.saveSeed(resolved, patch);
            return { event: resolved, code: await codeAfter(resolved), saved: true };
          },
          "event",
        ),
    }),
    saveWatch: cmd({
      doc: "Create or update an event or creator Echo watch.",
      effect: "write",
      args: s.object({
        id: s.optional(s.doc(s.string(600), "Existing watch ID or short code when updating")),
        kind: s.doc(s.oneOf("event", "creator"), "Watch kind: event or creator"),
        title: s.doc(s.text(120), "Watch display title"),
        about: s.optional(s.doc(s.string(500), "Short background summary or bio")),
        start: s.optional(s.doc(s.int(), "Event start timestamp in milliseconds (for event watches)")),
        end: s.optional(s.doc(s.int(), "Event end timestamp in milliseconds")),
        eventRef: s.optional(s.doc(s.string(600), "Linked city calendar event ID or short code")),
        place: s.optional(s.doc(s.string(120), "Event location")),
        speakers: s.optional(s.doc(s.array(s.string(60), 12), "Up to 12 speaker names for an event watch")),
        cat: s.optional(s.doc(s.string(CAT_MAX), "Event category label")),
        roleLabel: s.optional(s.doc(s.string(40), "Creator role shown with the watch, up to 40 characters")),
        did: s.optional(s.doc(s.string(120), "Resident DID linked to the creator")),
        handles: s.optional(
          s.doc(s.array(creatorHandleSchema, 24), "Up to 24 creator accounts with platform, handle, and optional acct/URL"),
        ),
        domains: s.optional(s.doc(s.array(s.string(120), 8), "Up to 8 website domains associated with the creator")),
        stewards: s.optional(s.doc(s.array(s.string(120), 16), "Up to 16 resident DIDs delegated to manage and sync this watch")),
        stewardRoles: s.optional(s.doc(s.array(s.string(64), 12), "Up to 12 city role or badge tokens delegated to manage this watch")),
        stewardCohort: s.optional(s.doc(CohortExprSchema, "Optional cohort expression granting watch steward access")),
        memberCohort: s.optional(s.doc(CohortExprSchema, "Optional cohort expression whose members auto-populate watch handles")),
        terms: s.optional(s.doc(s.array(s.string(60), 12), "Up to 12 search terms associated with the creator")),
        exclude: s.optional(s.doc(s.array(s.string(60), 16), "Up to 16 words to exclude from search results")),
        queries: s.optional(s.doc(s.array(s.string(100), 8), "Up to 8 search queries for the watch or event")),
        sources: s.optional(s.doc(s.array(s.string(24), 30), "Up to 30 channel IDs to search")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        kind: s.oneOf("event", "creator"),
        title: s.string(),
      }),
      errs: {
        invalid: "Watch title or required fields are invalid.",
        forbidden: "Insufficient permissions to create or edit this watch.",
      },
      run: (args) =>
        guard("Verify watch permissions and fields, then retry echo.saveWatch.", async () => {
          const snap = await ops.readEcho();
          const existingId = args.id ? (resolveTarget(snap, args.id) ?? args.id) : undefined;
          const resolvedEventRef = args.eventRef ? (resolveTarget(snap, args.eventRef) ?? args.eventRef) : undefined;
          const shared = {
            title: args.title,
            ...(args.about !== undefined ? { about: args.about } : {}),
            terms: args.terms ?? [args.title],
            ...(args.exclude !== undefined ? { exclude: args.exclude } : {}),
            ...(args.queries !== undefined ? { queries: args.queries } : {}),
            ...(args.sources !== undefined ? { sources: args.sources } : {}),
          };
          const input: EchoWatchInput =
            args.kind === "event"
              ? {
                  ...shared,
                  kind: "event",
                  start: args.start ?? 0,
                  ...(args.end !== undefined ? { end: args.end } : {}),
                  ...(resolvedEventRef !== undefined ? { eventRef: resolvedEventRef } : {}),
                  ...(args.place !== undefined ? { place: args.place } : {}),
                  ...(args.speakers !== undefined ? { speakers: args.speakers } : {}),
                  ...(args.cat !== undefined ? { cat: args.cat } : {}),
                }
              : {
                  ...shared,
                  kind: "creator",
                  ...(args.roleLabel !== undefined ? { roleLabel: args.roleLabel } : {}),
                  ...(args.did !== undefined ? { did: args.did } : {}),
                  handles: args.handles ?? [],
                  ...(args.domains !== undefined ? { domains: args.domains } : {}),
                  ...(args.stewards !== undefined ? { stewards: args.stewards } : {}),
                  ...(args.stewardRoles !== undefined ? { stewardRoles: args.stewardRoles } : {}),
                  ...(args.stewardCohort !== undefined ? { stewardCohort: args.stewardCohort } : {}),
                  ...(args.memberCohort !== undefined ? { memberCohort: args.memberCohort } : {}),
                };
          const savedId = await ops.saveWatch(input, existingId);
          return {
            ok: true,
            data: { id: savedId, code: await codeAfter(savedId), kind: args.kind, title: args.title.trim() },
          };
        }),
    }),
    deleteWatch: cmd({
      doc: "Archive and remove a tracked Echo watch profile.",
      effect: "write",
      confirm: true,
      args: s.object({
        target: s.doc(s.text(600), "Watch ID, slug, or short code"),
      }),
      ret: s.object({
        id: s.string(),
        removed: s.boolean(),
      }),
      errs: {
        forbidden: "Only the profile owner, linked creator, or city coordinators can remove this watch.",
        not_found: "Couldn't find this watch.",
      },
      run: ({ target }) =>
        withTarget(target, "Verify watch owner or coordinator permissions and retry echo.deleteWatch.", async (resolved) => {
          await ops.deleteWatch(resolved);
          return { id: resolved, removed: true };
        }),
    }),
    saveAccount: cmd({
      doc: "Add one or more social media accounts to Echo and optionally link them to organizations/entities.",
      effect: "write",
      args: s.object({
        account: s.optional(s.doc(s.string(600), "Single social media @handle or profile URL")),
        accounts: s.optional(s.doc(s.array(s.string(600), 24), "Social media @handles or profile URLs")),
        handles: s.optional(s.doc(s.array(creatorHandleSchema, 24), "Structured social media account handles")),
        entityIds: s.optional(s.doc(s.array(s.string(600), 24), "Entity IDs, slugs, or short codes to associate")),
        newEntityTitle: s.optional(s.doc(s.string(120), "Optional new organization/entity name to create and associate")),
      }),
      ret: s.object({
        keys: s.array(s.string()),
        entityIds: s.array(s.string()),
      }),
      errs: {
        invalid: "Enter a valid social media account or profile link.",
        forbidden: "Insufficient permissions to add this account.",
      },
      run: (args) =>
        guard("Verify account handle and entity permissions, then retry echo.saveAccount.", async () => {
          const snap = await ops.readEcho();
          const parsedHandles: EchoCreatorHandle[] = [...(args.handles ?? [])];
          const rawList = [...(args.account ? [args.account] : []), ...(args.accounts ?? [])];
          for (const raw of rawList) {
            const p = normalizeAccountInput(raw);
            if (p.handle) parsedHandles.push(p.handle);
          }
          const resolvedEntityIds = (args.entityIds ?? []).map((id) => resolveTarget(snap, id) ?? id);
          const data = await ops.saveAccount({
            accounts: parsedHandles,
            entityIds: resolvedEntityIds,
            ...(args.newEntityTitle !== undefined ? { newEntityTitle: args.newEntityTitle } : {}),
          });
          return { ok: true, data };
        }),
    }),
    setAccountEntities: cmd({
      doc: "Associate or unlink a social media account across one or more organizations/entities.",
      effect: "write",
      args: s.object({
        accountKey: s.doc(s.text(240), "Normalized account key (platform:handle, e.g. x:zuchiangmai)"),
        entityIds: s.doc(s.array(s.string(600), 24), "Entity IDs, slugs, or short codes to associate (empty array unlinks)"),
        newEntityTitle: s.optional(s.doc(s.string(120), "Optional new organization/entity name to create and associate")),
      }),
      ret: s.object({
        key: s.string(),
        entityIds: s.array(s.string()),
      }),
      errs: {
        invalid: "Enter a valid social media account or profile link.",
        forbidden: "Insufficient permissions to update account entity links.",
      },
      run: (args) =>
        guard("Verify account key and entity permissions, then retry echo.setAccountEntities.", async () => {
          const snap = await ops.readEcho();
          const resolvedEntityIds = args.entityIds.map((id) => resolveTarget(snap, id) ?? id);
          const data = await ops.setAccountEntities({
            accountKey: args.accountKey,
            entityIds: resolvedEntityIds,
            ...(args.newEntityTitle !== undefined ? { newEntityTitle: args.newEntityTitle } : {}),
          });
          return { ok: true, data };
        }),
    }),
    removeAccount: cmd({
      doc: "Remove a non-OAuth social media account from Echo and unlink it from all entities.",
      effect: "write",
      confirm: true,
      args: s.object({
        accountKey: s.doc(s.text(240), "Normalized account key (platform:handle, e.g. x:zuchiangmai)"),
      }),
      ret: s.object({
        key: s.string(),
        removed: s.boolean(),
      }),
      errs: {
        invalid: "Enter a valid social media account or profile link.",
        forbidden: "Only city coordinators can remove non-OAuth social media accounts.",
      },
      run: (args) =>
        guard("Verify coordinator permissions and retry echo.removeAccount.", async () => {
          await ops.removeAccount(args.accountKey);
          return { ok: true, data: { key: args.accountKey, removed: true } };
        }),
    }),
    saveStructure: cmd({
      doc: "Update process stages and viewpoint groups on an event watch.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Event watch ID, slug, or short code"),
        steps: s.optional(s.doc(s.array(processStepSchema, 12), "Up to 12 timeline steps, each with an ID, date and title")),
        viewpoints: s.optional(s.doc(s.array(viewpointSchema, 8), "Up to 8 perspectives, each with an ID, stance and title")),
      }),
      ret: s.object({
        target: s.string(),
        code: s.string(),
        saved: s.boolean(),
      }),
      errs: {
        forbidden: "Only hosts or coordinators can update event stages and viewpoints.",
        not_found: "Couldn't find this watch.",
      },
      run: (args) =>
        withTarget(args.target, "Verify watch manager permissions and retry echo.saveStructure.", async (resolved) => {
          await ops.saveEventStructure(resolved, {
            ...(args.steps !== undefined ? { steps: args.steps } : {}),
            ...(args.viewpoints !== undefined ? { viewpoints: args.viewpoints } : {}),
          });
          return { target: resolved, code: await codeAfter(resolved), saved: true };
        }),
    }),
    addLink: cmd({
      doc: "Add a public post or article URL into an event or creator watch.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
        url: s.doc(s.text(2000), "Public http(s) URL or share text containing a URL"),
        accountKey: s.optional(s.doc(s.string(200), "Bound account key to use when an Instagram post has no known author")),
        role: s.optional(s.doc(roleSchema, "Author attribution role (own, org, or person)")),
        step: s.optional(s.doc(s.string(32), "Optional stage ID")),
        topic: s.optional(s.doc(s.string(32), "Optional viewpoint ID")),
        stance: s.optional(s.doc(stanceSchema, "Optional stance tag")),
        replyTo: s.optional(s.doc(s.string(200), "Optional parent work key for creator echoes")),
      }),
      ret: s.object({
        target: s.string(),
        code: s.string(),
        url: s.string(),
      }),
      errs: {
        invalid: "Enter a link that starts with http:// or https://.",
        forbidden: "Insufficient permissions to add links to this watch.",
        not_found: "Couldn't find this watch.",
      },
      run: (args) =>
        withTarget(args.target, "Verify the URL and watch permissions, then retry echo.addLink.", async (resolved) => {
          const opts: EchoAddLinkOptions = {
            ...(args.accountKey ? { accountKey: args.accountKey } : {}),
            ...(args.role !== undefined ? { role: args.role } : {}),
            ...(args.step !== undefined ? { step: args.step } : {}),
            ...(args.topic !== undefined ? { topic: args.topic } : {}),
            ...(args.stance !== undefined ? { stance: args.stance } : {}),
            ...(args.replyTo !== undefined ? { replyTo: args.replyTo } : {}),
          };
          await ops.addLink(resolved, args.url, Object.keys(opts).length > 0 ? opts : undefined);
          return { target: resolved, code: await codeAfter(resolved), url: args.url.trim() };
        }),
    }),
    judge: cmd({
      doc: "Confirm, exclude, or reassign collected mentions on a watch.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
        keys: s.doc(s.array(s.text(200), 100), "Mention keys to judge"),
        verdict: s.doc(verdictSchema, "Verdict: y (confirm), n (exclude), or u (pending)"),
        role: s.optional(s.doc(roleSchema, "Updated author attribution role")),
        step: s.optional(s.doc(s.string(32), "Updated stage ID")),
        topic: s.optional(s.doc(s.string(32), "Updated viewpoint ID")),
        stance: s.optional(s.doc(stanceSchema, "Updated stance")),
        replyTo: s.optional(s.doc(s.string(200), "Updated linked original work key")),
      }),
      ret: s.object({
        target: s.string(),
        code: s.string(),
        count: s.int(),
        verdict: verdictSchema,
      }),
      errs: {
        forbidden: "Only hosts or coordinators can judge mentions.",
        not_found: "Couldn't find this watch.",
      },
      run: (args) =>
        withTarget(args.target, "Verify manager permissions and mention keys via echo.ledger, then retry.", async (resolved) => {
          const meta: EchoJudgeMeta = {
            ...(args.step !== undefined ? { step: args.step } : {}),
            ...(args.topic !== undefined ? { topic: args.topic } : {}),
            ...(args.stance !== undefined ? { stance: args.stance } : {}),
            ...(args.replyTo !== undefined ? { replyTo: args.replyTo } : {}),
          };
          await ops.judge(resolved, args.keys, args.verdict, args.role, Object.keys(meta).length > 0 ? meta : undefined);
          return { target: resolved, code: await codeAfter(resolved), count: args.keys.length, verdict: args.verdict };
        }),
    }),
    importReelPlays: cmd({
      doc: "Add measured play counts to confirmed Instagram Reels for a managed creator.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Creator watch ID, slug, or short code"),
        items: s.doc(
          s.array(s.object({ key: s.text(200), plays: s.int(), at: s.int() }), 100),
          "Unique Reel keys, nonnegative play counts and observation times in Unix milliseconds",
        ),
      }),
      ret: s.object({ target: s.string(), code: s.string(), updated: s.int() }),
      errs: {
        forbidden: "Only creator watch managers can add plays.",
        invalid: "Check the Reel keys, play counts and observation times.",
        not_found: "Couldn't find this watch.",
      },
      run: ({ target, items }) =>
        withTarget(target, "Check the watch and Reel keys with echo.ledger.", async (resolved) => {
          const updated = await ops.importReelPlays(resolved, items);
          return { target: resolved, code: await codeAfter(resolved), updated };
        }),
    }),
    revisit: cmd({
      doc: "Refresh public engagement snapshots for confirmed mentions on a watch.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
      }),
      ret: s.object({
        target: s.string(),
        code: s.string(),
        updated: s.int(),
      }),
      errs: {
        forbidden: "Only hosts or coordinators can refresh snapshots.",
        unavailable: "Echo search isn't turned on in this city.",
        not_found: "Couldn't find this watch.",
      },
      run: ({ target }) =>
        withTarget(target, "Check that svc.echo is online and retry echo.revisit.", async (resolved) => {
          const updated = await ops.revisit(resolved);
          return { target: resolved, code: await codeAfter(resolved), updated };
        }),
    }),
    keep: cmd({
      doc: "Save confirmed Echo mentions into the city Archive.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
        ...creatorFields,
        keys: s.doc(s.array(s.text(200), 100), "Mention keys to archive. Supply credits for a single item only."),
        hide: s.optional(s.doc(s.boolean(), "Hide newly archived items from default feed")),
      }),
      ret: s.object({
        target: s.string(),
        code: s.string(),
        archived: s.int(),
      }),
      errs: {
        forbidden: "Only hosts or coordinators can archive mentions.",
        not_found: "Couldn't find this watch.",
      },
      run: (args) =>
        withTarget(args.target, "Verify manager permissions and retry echo.keep.", async (resolved) => {
          await ops.keep(resolved, args.keys, args.hide === true, noteCredits(args));
          return { target: resolved, code: await codeAfter(resolved), archived: args.keys.length };
        }),
    }),
    saveNote: cmd({
      doc: "Save a private local debrief for a watch on this device.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
        ...creatorFields,
        text: s.doc(s.string(NOTE_MAX), "Debrief text"),
        from: s.optional(s.doc(s.array(s.text(600), 60), "Materials used to write the debrief")),
      }),
      ret: s.object({
        target: s.string(),
        code: s.string(),
        length: s.int(),
      }),
      errs: {
        forbidden: "Only hosts or coordinators can edit debriefs.",
        not_found: "Couldn't find this watch.",
      },
      run: (args) =>
        withTarget(args.target, "Verify manager permissions and retry echo.saveNote.", async (resolved) => {
          await ops.saveNote(resolved, args.text, noteCredits(args), args.from);
          return { target: resolved, code: await codeAfter(resolved), length: args.text.length };
        }),
    }),
    publishNote: cmd({
      doc: "Publish a watch debrief into the city Archive.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
        ...creatorFields,
        from: s.optional(s.doc(s.array(s.text(600), 60), "Materials used to write the debrief")),
        title: s.optional(s.doc(s.string(120), "Archive text title")),
        text: s.doc(s.text(NOTE_MAX), "Debrief body"),
      }),
      ret: s.object({
        target: s.string(),
        code: s.string(),
        published: s.boolean(),
      }),
      errs: {
        forbidden: "Only hosts or coordinators can publish debriefs.",
        not_found: "Couldn't find this watch.",
      },
      run: (args) =>
        withTarget(args.target, "Verify manager permissions and retry echo.publishNote.", async (resolved) => {
          await ops.publishNote(resolved, args.title ?? "", args.text, noteCredits(args), args.from);
          return { target: resolved, code: await codeAfter(resolved), published: true };
        }),
    }),
    suggest: cmd({
      doc: "Generate multi-angle Echo search queries for a watch using city AI or local heuristics.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
        terms: s.optional(s.doc(s.array(s.string(60), 12), "Seed terms to guide query generation")),
      }),
      ret: s.object({
        target: s.string(),
        code: s.string(),
        queries: s.array(s.string()),
      }),
      errs: {
        forbidden: "Only hosts or coordinators can suggest queries for public watches.",
        not_found: "Couldn't find this watch.",
      },
      run: (args) =>
        withTarget(args.target, "Check watch permissions and retry echo.suggest.", async (resolved) => {
          const queries = await ops.suggest(resolved, args.terms ?? []);
          return { target: resolved, code: await codeAfter(resolved), queries };
        }),
    }),
    listen: cmd({
      doc: "Start a multi-channel Echo discovery job for an event or creator watch (coordinators only).",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
        maxCalls: s.doc(s.int(), "Maximum search calls allowed for this run (1-200)"),
        cat: s.optional(s.doc(s.string(CAT_MAX), "Event category label")),
        tags: s.optional(s.doc(s.array(s.string(60), 8), "Up to 8 hashtags or keywords to search for")),
        exclude: s.optional(s.doc(s.array(s.string(60), 16), "Up to 16 words to exclude from search results")),
        accounts: s.optional(s.doc(s.array(s.string(60), 8), "Up to 8 official host or speaker handles")),
        links: s.optional(s.doc(s.array(s.string(600), 8), "Up to 8 announcement or registration URLs")),
        queries: s.optional(s.doc(s.array(s.string(80), 8), "Up to 8 search queries for the watch or event")),
        sources: s.optional(s.doc(s.array(s.string(24), 30), "Up to 30 channel IDs to search")),
      }),
      ret: s.object({
        target: s.string(),
        code: s.string(),
        started: s.boolean(),
      }),
      errs: {
        forbidden: "Only this city's coordinators can start Echo searches.",
        unavailable: "Echo search isn't turned on in this city.",
        not_found: "Couldn't find this watch.",
      },
      run: (args) =>
        withTarget(
          args.target,
          "Verify coordinator permissions and svc.echo availability, then retry echo.listen.",
          async (resolved, snap) => {
            const hasSeedOverride =
              args.cat !== undefined ||
              args.tags !== undefined ||
              args.exclude !== undefined ||
              args.accounts !== undefined ||
              args.links !== undefined ||
              args.queries !== undefined ||
              args.sources !== undefined;
            if (hasSeedOverride && snap.reports.has(resolved)) {
              const cur = snap.reports.get(resolved)?.seed;
              const seed: EchoSeed = {
                cat: args.cat ?? cur?.cat ?? "",
                tags: args.tags ?? cur?.tags ?? [],
                ...(args.exclude !== undefined ? { exclude: args.exclude } : cur?.exclude ? { exclude: cur.exclude } : {}),
                accounts: args.accounts ?? cur?.accounts ?? [],
                links: args.links ?? cur?.links ?? [],
                queries: args.queries ?? cur?.queries ?? [],
                sources: args.sources ?? cur?.sources ?? [],
              };
              await ops.listen(resolved, seed, args.maxCalls);
            } else {
              await ops.listenWatch(resolved, args.maxCalls);
            }
            const nextSnap = await ops.readEcho();
            const codes = codeMapOf(nextSnap);
            const job = nextSnap.jobs.get(resolved);
            return {
              target: resolved,
              code: codes.get(resolved) ?? shortCodeOfId(resolved, codes),
              started: true,
              ...(job !== undefined ? { job } : {}),
            };
          },
        ),
    }),
    stop: cmd({
      doc: "Stop a running Echo discovery job (coordinators only).",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
      }),
      ret: s.object({
        target: s.string(),
        code: s.string(),
        stopped: s.boolean(),
      }),
      errs: {
        forbidden: "Only this city's coordinators can stop Echo searches.",
        unavailable: "Echo search isn't turned on in this city.",
        not_found: "Couldn't find this watch.",
      },
      run: ({ target }) =>
        withTarget(target, "Verify coordinator permissions and retry echo.stop.", async (resolved) => {
          await ops.stop(resolved);
          return { target: resolved, code: await codeAfter(resolved), stopped: true };
        }),
    }),
    setProviderKey: cmd({
      doc: "Set or clear a third-party search provider API key on the city host (coordinators only).",
      effect: "write",
      args: withInteraction(
        s.object({
          provider: s.doc(s.oneOf(...PROVIDER_IDS), "Provider identifier"),
          key: s.doc(s.string(512), "Provider API key, or empty string to clear the city override"),
        }),
        {
          action: "save",
          secret: { targetField: "key", label: "API Key" },
          fields: { provider: { control: "text" } },
        },
      ),
      ret: s.object({
        provider: s.oneOf(...PROVIDER_IDS),
        cleared: s.boolean(),
      }),
      errs: {
        forbidden: "Only this city's coordinators can update provider keys.",
        unavailable: "Echo search isn't turned on in this city.",
      },
      run: (args) =>
        guard("Verify coordinator permissions and svc.echo availability, then retry echo.setProviderKey.", async () => {
          await ops.setProviderKey(args.provider, args.key);
          return { ok: true, data: { provider: args.provider, cleared: args.key.trim() === "" } };
        }),
    }),
    setQuota: cmd({
      doc: "Update per-search and monthly paid call quota limits on the city host (coordinators only).",
      effect: "write",
      args: s.object({
        run: s.doc(s.int(), "Maximum paid calls per event search run (1-500)"),
        month: s.doc(s.int(), "Maximum paid calls per month for the city (1-50000)"),
      }),
      ret: quotaOutputSchema,
      errs: {
        invalid: "Quota limits must be positive integers within allowed bounds.",
        forbidden: "Only this city's coordinators can change quota limits.",
        unavailable: "Echo search isn't turned on in this city.",
      },
      async run(args) {
        if (args.run < 1 || args.run > 500) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "run",
              retryable: false,
              messageKey: "Per-run limit must be between 1 and 500.",
              nextStep: "Pass --run between 1 and 500.",
            },
          };
        }
        if (args.month < 1 || args.month > 50_000) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "month",
              retryable: false,
              messageKey: "Monthly limit must be between 1 and 50000.",
              nextStep: "Pass --month between 1 and 50000.",
            },
          };
        }
        return guard("Verify coordinator permissions and svc.echo availability, then retry echo.setQuota.", async () => {
          await ops.saveCaps(args.run, args.month);
          const snap = await ops.readEcho();
          return { ok: true, data: quotaOf(snap.echoServiceAvailable, snap.service) };
        });
      },
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type EchoCommands = ReturnType<typeof echoCommands>;
