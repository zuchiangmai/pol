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
import type { EchoProviderId } from "@pol/contract/svc/echo";
import {
  CAT_MAX,
  type Echo,
  type EchoAddLinkOptions,
  type EchoCreatorHandle,
  type EchoJobView,
  type EchoJudgeMeta,
  type EchoMentionRole,
  type EchoMentionView,
  type EchoPeriodKey,
  type EchoPeriodSummary,
  type EchoPref,
  type EchoProcessStep,
  type EchoSeed,
  type EchoServiceView,
  type EchoSortKey,
  type EchoStance,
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
  readonly privateEvent: string;
  readonly noService: string;
  readonly noAi: string;
  readonly unknownEvent: string;
}

interface EchoSummaryWatchItem {
  readonly id: string;
  readonly code: string;
  readonly kind: "event" | "creator";
  readonly title: string;
  readonly sub: string;
  readonly count: number;
  readonly unsure: number;
  readonly sortAt: number;
  readonly eventRef?: string;
  readonly did?: string;
}

interface EchoSummaryEventItem {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly start: number;
  readonly category: string;
  readonly selfHosted: boolean;
  readonly came: number;
  readonly registered: number;
  readonly inCity: number;
  readonly retained: boolean;
  readonly mentions7d: number;
  readonly mentions: number;
  readonly unsure: number;
  readonly engagement: number;
}

interface EchoSummaryOutput {
  readonly city?: { readonly id: string; readonly name: string };
  readonly viewerRole: Echo["viewerRole"];
  readonly steward: boolean;
  readonly echoServiceAvailable: boolean;
  readonly aiAvailable: boolean;
  readonly period: EchoPeriodKey;
  readonly metrics: {
    readonly eventsCount: number;
    readonly selfHostedCount: number;
    readonly selfHostedRate?: number;
    readonly totalRegistered: number;
    readonly totalCame: number;
    readonly retainedCount: number;
    readonly retainedRate?: number;
    readonly externalMentions: number;
    readonly externalAuthors: number;
    readonly pendingTotal: number;
  };
  readonly categories: readonly string[];
  readonly watches: readonly EchoSummaryWatchItem[];
  readonly events: readonly EchoSummaryEventItem[];
  readonly caps?: { readonly run: number; readonly month: number };
  readonly usage?: { readonly month: string; readonly calls: number };
}

interface EchoLedgerItem {
  readonly targetId: string;
  readonly targetCode: string;
  readonly key: string;
  readonly url: string;
  readonly pf: string;
  readonly at?: number;
  readonly author: string;
  readonly role: EchoMentionRole;
  readonly title: string;
  readonly quote: string;
  readonly via: EchoMentionView["via"];
  readonly verdict: EchoVerdict;
  readonly stance?: EchoStance;
  readonly step?: string;
  readonly topic?: string;
  readonly replyTo?: string;
  readonly eng: number;
  readonly views?: number;
  readonly archived: boolean;
}

interface EchoLedgerOutput {
  readonly targetId?: string;
  readonly targetCode?: string;
  readonly total: number;
  readonly items: readonly EchoLedgerItem[];
}

interface EchoQuotaOutput {
  readonly available: boolean;
  readonly caps?: { readonly run: number; readonly month: number };
  readonly usage?: { readonly month: string; readonly calls: number };
  readonly providers: readonly { readonly id: string; readonly status: string; readonly from: string }[];
  readonly channels: readonly {
    readonly id: string;
    readonly group: string;
    readonly free: boolean;
    readonly on: boolean;
    readonly provider?: string;
  }[];
}

interface EchoSaveWatchOutput {
  readonly id: string;
  readonly code: string;
  readonly kind: "event" | "creator";
  readonly title: string;
}

export interface EchoCommandOps {
  readonly refused: EchoRefusalCatalog;
  readEcho(): Promise<Echo>;
  readPref(): Promise<EchoPref>;
  setPref<K extends keyof EchoPref>(key: K, value: EchoPref[K]): Promise<void>;
  saveSeed(eventId: string, patch: Partial<EchoSeed>): Promise<void>;
  saveWatch(input: EchoWatchInput, existingId?: string): Promise<string>;
  saveEventStructure(
    targetId: string,
    patch: { readonly steps?: readonly EchoProcessStep[]; readonly viewpoints?: readonly EchoViewpoint[] },
  ): Promise<void>;
  addLink(targetId: string, url: string, opts?: EchoAddLinkOptions): Promise<void>;
  judge(targetId: string, keys: readonly string[], verdict: EchoVerdict, role?: EchoMentionRole, meta?: EchoJudgeMeta): Promise<void>;
  revisit(targetId: string): Promise<number>;
  keep(targetId: string, keys: readonly string[], hide: boolean): Promise<void>;
  saveNote(targetId: string, text: string): Promise<void>;
  publishNote(targetId: string, title: string, text: string): Promise<void>;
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
const roleSchema = s.oneOf("own", "org", "person");
const verdictSchema = s.oneOf("y", "n", "u");

const viewpointSchema = s.object({
  id: s.string(32),
  stance: stanceSchema,
  title: s.string(100),
  desc: s.optional(s.string(280)),
});

const creatorHandleSchema = s.object({
  pf: s.string(24),
  handle: s.string(120),
  url: s.optional(s.string(600)),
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
  targetId: s.string(),
  targetCode: s.string(),
  key: s.string(),
  url: s.string(),
  pf: s.string(),
  at: s.optional(s.int()),
  author: s.string(),
  role: roleSchema,
  title: s.string(),
  quote: s.string(),
  via: s.oneOf("hand", "search", "post", "backlink"),
  verdict: verdictSchema,
  stance: s.optional(stanceSchema),
  step: s.optional(s.string()),
  topic: s.optional(s.string()),
  replyTo: s.optional(s.string()),
  eng: s.int(),
  views: s.optional(s.int()),
  archived: s.boolean(),
});

const quotaOutputSchema = s.object({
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
});

interface EchoCommandArgs {
  readonly summary: {
    readonly period?: EchoPeriodKey;
    readonly category?: string;
    readonly sort?: EchoSortKey;
  };
  readonly ledger: {
    readonly target?: string;
    readonly verdict?: EchoVerdict | "all";
    readonly role?: EchoMentionRole | "ext" | "all";
    readonly platform?: string;
    readonly search?: string;
    readonly sort?: "eng" | "time";
    readonly limit?: number;
  };
  readonly quota: {
    readonly refresh?: boolean;
  };
  readonly setPref: {
    readonly period?: EchoPeriodKey;
    readonly sort?: EchoSortKey;
    readonly intro?: boolean;
  };
  readonly saveSeed: {
    readonly event: string;
    readonly cat?: string;
    readonly tags?: readonly string[];
    readonly exclude?: readonly string[];
    readonly accounts?: readonly string[];
    readonly links?: readonly string[];
    readonly queries?: readonly string[];
    readonly sources?: readonly string[];
    readonly steps?: readonly EchoProcessStep[];
    readonly viewpoints?: readonly EchoViewpoint[];
  };
  readonly saveWatch: {
    readonly id?: string;
    readonly kind: "event" | "creator";
    readonly title: string;
    readonly about?: string;
    readonly start?: number;
    readonly end?: number;
    readonly eventRef?: string;
    readonly place?: string;
    readonly speakers?: readonly string[];
    readonly cat?: string;
    readonly roleLabel?: string;
    readonly did?: string;
    readonly handles?: readonly EchoCreatorHandle[];
    readonly domains?: readonly string[];
    readonly terms?: readonly string[];
    readonly exclude?: readonly string[];
    readonly queries?: readonly string[];
    readonly sources?: readonly string[];
  };
  readonly saveStructure: {
    readonly target: string;
    readonly steps?: readonly EchoProcessStep[];
    readonly viewpoints?: readonly EchoViewpoint[];
  };
  readonly addLink: {
    readonly target: string;
    readonly url: string;
    readonly role?: EchoMentionRole;
    readonly step?: string;
    readonly topic?: string;
    readonly stance?: EchoStance;
    readonly replyTo?: string;
  };
  readonly judge: {
    readonly target: string;
    readonly keys: readonly string[];
    readonly verdict: EchoVerdict;
    readonly role?: EchoMentionRole;
    readonly step?: string;
    readonly topic?: string;
    readonly stance?: EchoStance;
    readonly replyTo?: string;
  };
  readonly revisit: {
    readonly target: string;
  };
  readonly keep: {
    readonly target: string;
    readonly keys: readonly string[];
    readonly hide?: boolean;
  };
  readonly saveNote: {
    readonly target: string;
    readonly text: string;
  };
  readonly publishNote: {
    readonly target: string;
    readonly title?: string;
    readonly text: string;
  };
  readonly suggest: {
    readonly target: string;
    readonly terms?: readonly string[];
  };
  readonly listen: {
    readonly target: string;
    readonly maxCalls: number;
    readonly cat?: string;
    readonly tags?: readonly string[];
    readonly exclude?: readonly string[];
    readonly accounts?: readonly string[];
    readonly links?: readonly string[];
    readonly queries?: readonly string[];
    readonly sources?: readonly string[];
  };
  readonly stop: {
    readonly target: string;
  };
  readonly setProviderKey: {
    readonly provider: EchoProviderId;
    readonly key: string;
  };
  readonly setQuota: {
    readonly run: number;
    readonly month: number;
  };
}

interface EchoCommandRet {
  readonly summary: EchoSummaryOutput;
  readonly ledger: EchoLedgerOutput;
  readonly quota: EchoQuotaOutput;
  readonly setPref: EchoPref;
  readonly saveSeed: { readonly event: string; readonly code: string; readonly saved: boolean };
  readonly saveWatch: EchoSaveWatchOutput;
  readonly saveStructure: { readonly target: string; readonly code: string; readonly saved: boolean };
  readonly addLink: { readonly target: string; readonly code: string; readonly url: string };
  readonly judge: { readonly target: string; readonly code: string; readonly count: number; readonly verdict: EchoVerdict };
  readonly revisit: { readonly target: string; readonly code: string; readonly updated: number };
  readonly keep: { readonly target: string; readonly code: string; readonly archived: number };
  readonly saveNote: { readonly target: string; readonly code: string; readonly length: number };
  readonly publishNote: { readonly target: string; readonly code: string; readonly published: boolean };
  readonly suggest: { readonly target: string; readonly code: string; readonly queries: readonly string[] };
  readonly listen: { readonly target: string; readonly code: string; readonly started: boolean; readonly job?: EchoJobView };
  readonly stop: { readonly target: string; readonly code: string; readonly stopped: boolean };
  readonly setProviderKey: { readonly provider: EchoProviderId; readonly cleared: boolean };
  readonly setQuota: EchoQuotaOutput;
}

function codeMapOf(snap: Echo): ReadonlyMap<string, string> {
  return recordCodeMap([...snap.watches.map((w) => w.id), ...snap.reports.keys(), ...snap.watchReports.keys()]);
}

function resolveTarget(snap: Echo, rawTarget: string): string | undefined {
  const trimmed = rawTarget.trim();
  if (trimmed === "") return undefined;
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

function quotaOf(available: boolean, service: EchoServiceView | null): EchoQuotaOutput {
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

function metricsOf(summary: EchoPeriodSummary): EchoSummaryOutput["metrics"] {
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

function serializeMention(targetId: string, targetCode: string, m: EchoMentionView): EchoLedgerItem {
  return {
    targetId,
    targetCode,
    key: m.key,
    url: m.url,
    pf: m.pf,
    ...(m.at !== undefined ? { at: m.at } : {}),
    author: m.author,
    role: m.role,
    title: m.title,
    quote: m.quote,
    via: m.via,
    verdict: m.verdict,
    ...(m.stance !== undefined ? { stance: m.stance } : {}),
    ...(m.step !== undefined ? { step: m.step } : {}),
    ...(m.topic !== undefined ? { topic: m.topic } : {}),
    ...(m.replyTo !== undefined ? { replyTo: m.replyTo } : {}),
    eng: m.eng,
    ...(m.views !== undefined ? { views: m.views } : {}),
    archived: m.archived,
  };
}

function mapEchoError(err: unknown, refused: EchoRefusalCatalog, fallbackNextStep: string): ActionOutcome<never> {
  if (err instanceof Error) {
    const msg = err.message;
    const known: readonly (readonly [string, ActionErrorCode, string, string | undefined])[] = [
      [refused.signIn, "forbidden", "Sign in as a city resident before adding Echo links.", undefined],
      [refused.resident, "forbidden", "Join this city as a resident before adding Echo links.", undefined],
      [refused.hostOrCoord, "forbidden", "Sign in as this event's host or a city coordinator and retry.", undefined],
      [refused.creatorOrCoord, "forbidden", "Sign in as the linked creator or a city coordinator and retry.", undefined],
      [refused.coordinator, "forbidden", "Sign in with a city coordinator identity and retry.", undefined],
      [refused.badUrl, "invalid", "Pass a valid http:// or https:// URL.", "url"],
      [refused.badTitle, "invalid", "Pass a non-empty --title for the watch.", "title"],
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
  return {
    ok: false,
    error: {
      ...base,
      nextStep: base.nextStep ?? fallbackNextStep,
    },
  };
}

export function echoCommands(ops: EchoCommandOps) {
  return defineCommands<EchoCommandArgs, EchoCommandRet>({
    summary: {
      doc: "Read city pulse metrics, tracked watches, and event report summaries from local state.",
      effect: "read",
      args: s.object({
        period: s.optional(s.doc(s.oneOf("30d", "90d", "all"), "Aggregation period window (default 30d)")),
        category: s.optional(s.doc(s.string(CAT_MAX), "Filter event summaries by category")),
        sort: s.optional(s.doc(s.oneOf("start", "came", "city", "out"), "Sort order for event summaries")),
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
      }),
      async run(args): Promise<ActionOutcome<EchoSummaryOutput>> {
        try {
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
              watches: snap.watches.map((w) => ({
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
              })),
              events: reports.map((r) => ({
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
              })),
              ...(snap.service ? { caps: { run: snap.service.caps.run, month: snap.service.caps.month } } : {}),
              ...(snap.service ? { usage: { month: snap.service.usage.month, calls: snap.service.usage.calls } } : {}),
            },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Check local device storage and retry echo.summary.");
        }
      },
    },
    ledger: {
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
      }),
      ret: s.object({
        targetId: s.optional(s.string()),
        targetCode: s.optional(s.string()),
        total: s.int(),
        items: s.array(ledgerItemSchema),
      }),
      errs: {
        not_found: "No tracked watch or event matches the given code or ID.",
      },
      async run(args): Promise<ActionOutcome<EchoLedgerOutput>> {
        try {
          const snap = await ops.readEcho();
          const codes = codeMapOf(snap);
          const verdictFilter = args.verdict ?? "y";
          const roleFilter = args.role ?? "all";
          const pfFilter = args.platform?.trim().toLowerCase() ?? "";
          const searchLower = args.search?.trim().toLowerCase() ?? "";
          const sortBy = args.sort ?? "eng";

          const collectFrom = (targetId: string, mentions: readonly EchoMentionView[]): EchoLedgerItem[] => {
            const targetCode = codes.get(targetId) ?? shortCodeOfId(targetId, codes);
            const matched: EchoLedgerItem[] = [];
            for (const m of mentions) {
              if (verdictFilter !== "all" && m.verdict !== verdictFilter) continue;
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
          let items: EchoLedgerItem[] = [];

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
            const sourceMentions = report?.mentions ?? watch?.mentions ?? [];
            items = collectFrom(resolvedId, sourceMentions);
          } else {
            const seenTargets = new Set<string>();
            for (const w of snap.watches) {
              if (seenTargets.has(w.id)) continue;
              seenTargets.add(w.id);
              const view = snap.watchReports.get(w.id);
              if (view) items.push(...collectFrom(w.id, view.mentions));
            }
          }

          items.sort((a, b) => {
            if (sortBy === "time") return (b.at ?? 0) - (a.at ?? 0) || b.eng - a.eng;
            return b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0);
          });

          const total = items.length;
          if (args.limit !== undefined) {
            items = items.slice(0, Math.max(0, Math.trunc(args.limit)));
          }

          return {
            ok: true,
            data: {
              ...(resolvedId !== undefined ? { targetId: resolvedId } : {}),
              ...(resolvedCode !== undefined ? { targetCode: resolvedCode } : {}),
              total,
              items,
            },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Check local device storage and retry echo.ledger.");
        }
      },
    },
    quota: {
      doc: "Read Echo search channel status, provider readiness, and quota usage from local state.",
      effect: "read",
      args: s.object({
        refresh: s.optional(s.doc(s.boolean(), "When true, refresh service quota state from the city host")),
      }),
      ret: quotaOutputSchema,
      async run(args): Promise<ActionOutcome<EchoQuotaOutput>> {
        try {
          if (args.refresh === true) {
            await ops.refreshService();
          }
          const snap = await ops.readEcho();
          return {
            ok: true,
            data: quotaOf(snap.echoServiceAvailable, snap.service),
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Retry echo.quota without --refresh to inspect cached quota limits.");
        }
      },
    },
    setPref: {
      doc: "Update local Echo view preferences (period window, sort column, or intro visibility).",
      effect: "write",
      args: s.object({
        period: s.optional(s.doc(s.oneOf("30d", "90d", "all"), "Default pulse period window")),
        sort: s.optional(s.doc(s.oneOf("start", "came", "city", "out"), "Default pulse sort column")),
        intro: s.optional(s.doc(s.boolean(), "Whether intro banner has been dismissed")),
      }),
      ret: s.object({
        period: s.oneOf("30d", "90d", "all"),
        sort: s.oneOf("start", "came", "city", "out"),
        intro: s.boolean(),
      }),
      async run(args): Promise<ActionOutcome<EchoPref>> {
        try {
          if (args.period !== undefined) await ops.setPref("period", args.period);
          if (args.sort !== undefined) await ops.setPref("sort", args.sort);
          if (args.intro !== undefined) await ops.setPref("intro", args.intro);
          return { ok: true, data: await ops.readPref() };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Check local device storage and retry echo.setPref.");
        }
      },
    },
    saveSeed: {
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
        steps: s.optional(s.array(processStepSchema, 12)),
        viewpoints: s.optional(s.array(viewpointSchema, 8)),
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
      async run(args): Promise<ActionOutcome<{ readonly event: string; readonly code: string; readonly saved: boolean }>> {
        try {
          const snap = await ops.readEcho();
          const resolved = resolveTarget(snap, args.event);
          if (!resolved) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "event",
                retryable: false,
                messageKey: ops.refused.unknownEvent,
                nextStep: "Run echo.summary to inspect available event IDs and short codes.",
              },
            };
          }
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
          const codes = codeMapOf(await ops.readEcho());
          return {
            ok: true,
            data: { event: resolved, code: codes.get(resolved) ?? shortCodeOfId(resolved, codes), saved: true },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Verify host or coordinator permissions and retry echo.saveSeed.");
        }
      },
    },
    saveWatch: {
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
        speakers: s.optional(s.array(s.string(60), 12)),
        cat: s.optional(s.string(CAT_MAX)),
        roleLabel: s.optional(s.string(40)),
        did: s.optional(s.string(120)),
        handles: s.optional(s.array(creatorHandleSchema, 16)),
        domains: s.optional(s.array(s.string(120), 8)),
        terms: s.optional(s.array(s.string(60), 12)),
        exclude: s.optional(s.array(s.string(60), 16)),
        queries: s.optional(s.array(s.string(100), 8)),
        sources: s.optional(s.array(s.string(24), 30)),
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
      async run(args): Promise<ActionOutcome<EchoSaveWatchOutput>> {
        try {
          const snap = await ops.readEcho();
          const existingId = args.id ? (resolveTarget(snap, args.id) ?? args.id) : undefined;
          const resolvedEventRef = args.eventRef ? (resolveTarget(snap, args.eventRef) ?? args.eventRef) : undefined;
          const input: EchoWatchInput =
            args.kind === "event"
              ? {
                  kind: "event",
                  title: args.title,
                  ...(args.about !== undefined ? { about: args.about } : {}),
                  start: args.start ?? 0,
                  ...(args.end !== undefined ? { end: args.end } : {}),
                  ...(resolvedEventRef !== undefined ? { eventRef: resolvedEventRef } : {}),
                  ...(args.place !== undefined ? { place: args.place } : {}),
                  ...(args.speakers !== undefined ? { speakers: args.speakers } : {}),
                  ...(args.cat !== undefined ? { cat: args.cat } : {}),
                  terms: args.terms ?? [args.title],
                  ...(args.exclude !== undefined ? { exclude: args.exclude } : {}),
                  ...(args.queries !== undefined ? { queries: args.queries } : {}),
                  ...(args.sources !== undefined ? { sources: args.sources } : {}),
                }
              : {
                  kind: "creator",
                  title: args.title,
                  ...(args.about !== undefined ? { about: args.about } : {}),
                  ...(args.roleLabel !== undefined ? { roleLabel: args.roleLabel } : {}),
                  ...(args.did !== undefined ? { did: args.did } : {}),
                  handles: args.handles ?? [],
                  ...(args.domains !== undefined ? { domains: args.domains } : {}),
                  terms: args.terms ?? [args.title],
                  ...(args.exclude !== undefined ? { exclude: args.exclude } : {}),
                  ...(args.queries !== undefined ? { queries: args.queries } : {}),
                  ...(args.sources !== undefined ? { sources: args.sources } : {}),
                };
          const savedId = await ops.saveWatch(input, existingId);
          const nextSnap = await ops.readEcho();
          const codes = codeMapOf(nextSnap);
          return {
            ok: true,
            data: {
              id: savedId,
              code: codes.get(savedId) ?? shortCodeOfId(savedId, codes),
              kind: args.kind,
              title: args.title.trim(),
            },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Verify watch permissions and fields, then retry echo.saveWatch.");
        }
      },
    },
    saveStructure: {
      doc: "Update process stages and viewpoint groups on an event watch.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Event watch ID, slug, or short code"),
        steps: s.optional(s.array(processStepSchema, 12)),
        viewpoints: s.optional(s.array(viewpointSchema, 8)),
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
      async run(args): Promise<ActionOutcome<{ readonly target: string; readonly code: string; readonly saved: boolean }>> {
        try {
          const snap = await ops.readEcho();
          const resolved = resolveTarget(snap, args.target);
          if (!resolved) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: ops.refused.unknownEvent,
                nextStep: "Run echo.summary to inspect available watch IDs and short codes.",
              },
            };
          }
          await ops.saveEventStructure(resolved, {
            ...(args.steps !== undefined ? { steps: args.steps } : {}),
            ...(args.viewpoints !== undefined ? { viewpoints: args.viewpoints } : {}),
          });
          const codes = codeMapOf(await ops.readEcho());
          return {
            ok: true,
            data: { target: resolved, code: codes.get(resolved) ?? shortCodeOfId(resolved, codes), saved: true },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Verify watch manager permissions and retry echo.saveStructure.");
        }
      },
    },
    addLink: {
      doc: "Add a public post or article URL into an event or creator watch.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
        url: s.doc(s.text(2000), "Public http(s) URL or share text containing a URL"),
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
      async run(args): Promise<ActionOutcome<{ readonly target: string; readonly code: string; readonly url: string }>> {
        try {
          const snap = await ops.readEcho();
          const resolved = resolveTarget(snap, args.target);
          if (!resolved) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: ops.refused.unknownEvent,
                nextStep: "Run echo.summary to inspect available watch IDs and short codes.",
              },
            };
          }
          const opts: EchoAddLinkOptions = {
            ...(args.role !== undefined ? { role: args.role } : {}),
            ...(args.step !== undefined ? { step: args.step } : {}),
            ...(args.topic !== undefined ? { topic: args.topic } : {}),
            ...(args.stance !== undefined ? { stance: args.stance } : {}),
            ...(args.replyTo !== undefined ? { replyTo: args.replyTo } : {}),
          };
          await ops.addLink(resolved, args.url, Object.keys(opts).length > 0 ? opts : undefined);
          const codes = codeMapOf(await ops.readEcho());
          return {
            ok: true,
            data: { target: resolved, code: codes.get(resolved) ?? shortCodeOfId(resolved, codes), url: args.url.trim() },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Verify the URL and watch permissions, then retry echo.addLink.");
        }
      },
    },
    judge: {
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
      async run(
        args,
      ): Promise<ActionOutcome<{ readonly target: string; readonly code: string; readonly count: number; readonly verdict: EchoVerdict }>> {
        try {
          const snap = await ops.readEcho();
          const resolved = resolveTarget(snap, args.target);
          if (!resolved) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: ops.refused.unknownEvent,
                nextStep: "Run echo.summary to inspect available watch IDs and short codes.",
              },
            };
          }
          const meta: EchoJudgeMeta = {
            ...(args.step !== undefined ? { step: args.step } : {}),
            ...(args.topic !== undefined ? { topic: args.topic } : {}),
            ...(args.stance !== undefined ? { stance: args.stance } : {}),
            ...(args.replyTo !== undefined ? { replyTo: args.replyTo } : {}),
          };
          await ops.judge(resolved, args.keys, args.verdict, args.role, Object.keys(meta).length > 0 ? meta : undefined);
          const codes = codeMapOf(await ops.readEcho());
          return {
            ok: true,
            data: {
              target: resolved,
              code: codes.get(resolved) ?? shortCodeOfId(resolved, codes),
              count: args.keys.length,
              verdict: args.verdict,
            },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Verify manager permissions and mention keys via echo.ledger, then retry.");
        }
      },
    },
    revisit: {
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
      async run({ target }): Promise<ActionOutcome<{ readonly target: string; readonly code: string; readonly updated: number }>> {
        try {
          const snap = await ops.readEcho();
          const resolved = resolveTarget(snap, target);
          if (!resolved) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: ops.refused.unknownEvent,
                nextStep: "Run echo.summary to inspect available watch IDs and short codes.",
              },
            };
          }
          const updated = await ops.revisit(resolved);
          const codes = codeMapOf(await ops.readEcho());
          return {
            ok: true,
            data: { target: resolved, code: codes.get(resolved) ?? shortCodeOfId(resolved, codes), updated },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Check that svc.echo is online and retry echo.revisit.");
        }
      },
    },
    keep: {
      doc: "Save confirmed Echo mentions into the city Archive.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
        keys: s.doc(s.array(s.text(200), 100), "Mention keys to archive"),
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
      async run(args): Promise<ActionOutcome<{ readonly target: string; readonly code: string; readonly archived: number }>> {
        try {
          const snap = await ops.readEcho();
          const resolved = resolveTarget(snap, args.target);
          if (!resolved) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: ops.refused.unknownEvent,
                nextStep: "Run echo.summary to inspect available watch IDs and short codes.",
              },
            };
          }
          await ops.keep(resolved, args.keys, args.hide === true);
          const codes = codeMapOf(await ops.readEcho());
          return {
            ok: true,
            data: { target: resolved, code: codes.get(resolved) ?? shortCodeOfId(resolved, codes), archived: args.keys.length },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Verify manager permissions and retry echo.keep.");
        }
      },
    },
    saveNote: {
      doc: "Save a private local recap note for a watch on this device.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
        text: s.doc(s.string(NOTE_MAX), "Recap note text"),
      }),
      ret: s.object({
        target: s.string(),
        code: s.string(),
        length: s.int(),
      }),
      errs: {
        forbidden: "Only hosts or coordinators can edit recap notes.",
        not_found: "Couldn't find this watch.",
      },
      async run(args): Promise<ActionOutcome<{ readonly target: string; readonly code: string; readonly length: number }>> {
        try {
          const snap = await ops.readEcho();
          const resolved = resolveTarget(snap, args.target);
          if (!resolved) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: ops.refused.unknownEvent,
                nextStep: "Run echo.summary to inspect available watch IDs and short codes.",
              },
            };
          }
          await ops.saveNote(resolved, args.text);
          const codes = codeMapOf(await ops.readEcho());
          return {
            ok: true,
            data: { target: resolved, code: codes.get(resolved) ?? shortCodeOfId(resolved, codes), length: args.text.length },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Verify manager permissions and retry echo.saveNote.");
        }
      },
    },
    publishNote: {
      doc: "Publish a watch recap note into the city Archive.",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
        title: s.optional(s.doc(s.string(120), "Archive note title")),
        text: s.doc(s.text(NOTE_MAX), "Recap note body"),
      }),
      ret: s.object({
        target: s.string(),
        code: s.string(),
        published: s.boolean(),
      }),
      errs: {
        forbidden: "Only hosts or coordinators can publish recap notes.",
        not_found: "Couldn't find this watch.",
      },
      async run(args): Promise<ActionOutcome<{ readonly target: string; readonly code: string; readonly published: boolean }>> {
        try {
          const snap = await ops.readEcho();
          const resolved = resolveTarget(snap, args.target);
          if (!resolved) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: ops.refused.unknownEvent,
                nextStep: "Run echo.summary to inspect available watch IDs and short codes.",
              },
            };
          }
          await ops.publishNote(resolved, args.title ?? "", args.text);
          const codes = codeMapOf(await ops.readEcho());
          return {
            ok: true,
            data: { target: resolved, code: codes.get(resolved) ?? shortCodeOfId(resolved, codes), published: true },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Verify manager permissions and retry echo.publishNote.");
        }
      },
    },
    suggest: {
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
      async run(args): Promise<ActionOutcome<{ readonly target: string; readonly code: string; readonly queries: readonly string[] }>> {
        try {
          const snap = await ops.readEcho();
          const resolved = resolveTarget(snap, args.target);
          if (!resolved) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: ops.refused.unknownEvent,
                nextStep: "Run echo.summary to inspect available watch IDs and short codes.",
              },
            };
          }
          const queries = await ops.suggest(resolved, args.terms ?? []);
          const codes = codeMapOf(await ops.readEcho());
          return {
            ok: true,
            data: { target: resolved, code: codes.get(resolved) ?? shortCodeOfId(resolved, codes), queries },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Check watch permissions and retry echo.suggest.");
        }
      },
    },
    listen: {
      doc: "Start a multi-channel Echo discovery job for an event or creator watch (coordinators only).",
      effect: "write",
      args: s.object({
        target: s.doc(s.text(600), "Watch or event ID, slug, or short code"),
        maxCalls: s.doc(s.int(), "Maximum search calls allowed for this run (1-200)"),
        cat: s.optional(s.string(CAT_MAX)),
        tags: s.optional(s.array(s.string(60), 8)),
        exclude: s.optional(s.array(s.string(60), 16)),
        accounts: s.optional(s.array(s.string(60), 8)),
        links: s.optional(s.array(s.string(600), 8)),
        queries: s.optional(s.array(s.string(80), 8)),
        sources: s.optional(s.array(s.string(24), 30)),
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
      async run(
        args,
      ): Promise<ActionOutcome<{ readonly target: string; readonly code: string; readonly started: boolean; readonly job?: EchoJobView }>> {
        try {
          const snap = await ops.readEcho();
          const resolved = resolveTarget(snap, args.target);
          if (!resolved) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: ops.refused.unknownEvent,
                nextStep: "Run echo.summary to inspect available watch IDs and short codes.",
              },
            };
          }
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
            ok: true,
            data: {
              target: resolved,
              code: codes.get(resolved) ?? shortCodeOfId(resolved, codes),
              started: true,
              ...(job !== undefined ? { job } : {}),
            },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Verify coordinator permissions and svc.echo availability, then retry echo.listen.");
        }
      },
    },
    stop: {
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
      async run({ target }): Promise<ActionOutcome<{ readonly target: string; readonly code: string; readonly stopped: boolean }>> {
        try {
          const snap = await ops.readEcho();
          const resolved = resolveTarget(snap, target);
          if (!resolved) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: ops.refused.unknownEvent,
                nextStep: "Run echo.summary to inspect available watch IDs and short codes.",
              },
            };
          }
          await ops.stop(resolved);
          const codes = codeMapOf(await ops.readEcho());
          return {
            ok: true,
            data: { target: resolved, code: codes.get(resolved) ?? shortCodeOfId(resolved, codes), stopped: true },
          };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Verify coordinator permissions and retry echo.stop.");
        }
      },
    },
    setProviderKey: {
      doc: "Set or clear a third-party search provider API key on the city host (coordinators only).",
      effect: "write",
      args: s.object({
        provider: s.doc(s.oneOf(...PROVIDER_IDS), "Provider identifier"),
        key: s.doc(s.string(512), "Provider API key, or empty string to clear the city override"),
      }),
      ret: s.object({
        provider: s.oneOf(...PROVIDER_IDS),
        cleared: s.boolean(),
      }),
      errs: {
        forbidden: "Only this city's coordinators can update provider keys.",
        unavailable: "Echo search isn't turned on in this city.",
      },
      async run(args): Promise<ActionOutcome<{ readonly provider: EchoProviderId; readonly cleared: boolean }>> {
        try {
          await ops.setProviderKey(args.provider, args.key);
          return { ok: true, data: { provider: args.provider, cleared: args.key.trim() === "" } };
        } catch (err) {
          return mapEchoError(
            err,
            ops.refused,
            "Verify coordinator permissions and svc.echo availability, then retry echo.setProviderKey.",
          );
        }
      },
    },
    setQuota: {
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
      async run(args): Promise<ActionOutcome<EchoQuotaOutput>> {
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
        try {
          await ops.saveCaps(args.run, args.month);
          const snap = await ops.readEcho();
          return { ok: true, data: quotaOf(snap.echoServiceAvailable, snap.service) };
        } catch (err) {
          return mapEchoError(err, ops.refused, "Verify coordinator permissions and svc.echo availability, then retry echo.setQuota.");
        }
      },
    },
  });
}

export type EchoCommands = ReturnType<typeof echoCommands>;
