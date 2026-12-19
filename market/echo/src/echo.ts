import { type AppContext, type CityView, cell, derive, Hidden, Materials, newKey, type PAGE_SERVICES, ref } from "@pol/app-kit";
import { ECHO_CHANNELS, type EchoChannelId, type EchoProviderId } from "@pol/contract/svc/echo";
import { SOCIAL_ENTITY_NAME_MAX, SOCIAL_ENTITY_TYPE, SOCIAL_PLATFORMS, type SocialPlatform } from "@pol/contract/svc/social";
import { type EchoCommandOps, echoCommands } from "./commands.ts";
import { deriveEchoFollowup, EMPTY_SENTIMENT } from "./followup.ts";
import {
  cityAccountRecordKey,
  identityKeyOf,
  isPlatformQuery,
  isPublicPlatformHost,
  normalizeStoredHandle,
  UNLINKED_ACCOUNT_TARGET,
} from "./identity.ts";
import {
  CAT_MAX,
  type Echo,
  type EchoAccountAudience,
  type EchoAccountSync,
  type EchoAddLinkOptions,
  type EchoChannelStatus,
  type EchoCover,
  type EchoCreatorHandle,
  type EchoCreatorWatchView,
  type EchoDomainSnapshot,
  type EchoEvent,
  type EchoEventReport,
  type EchoEventWatchView,
  type EchoJobView,
  type EchoJudgeMeta,
  type EchoMentionRole,
  type EchoModel,
  type EchoPeriodKey,
  type EchoPref,
  type EchoProcessStep,
  type EchoProviderStatus,
  type EchoRecap,
  type EchoRecapRow,
  type EchoResidentOption,
  type EchoSeed,
  type EchoServiceView,
  type EchoVerdict,
  type EchoViewerRole,
  type EchoViewpoint,
  type EchoWatchInput,
  type EchoWatchSummary,
  type EchoWatchView,
  NOTE_MAX,
} from "./model.ts";
import { queriesOf, suggestPrompt, termsOf } from "./plan.ts";
import {
  type CreatorHandleBody,
  Identities,
  Judges,
  type LocalNote,
  Notes,
  Prefs,
  type ProcessStepBody,
  parseUrlLocally,
  Seeds,
  SnapCache,
  type ViewpointBody,
  type WatchBody,
  Watches,
} from "./records.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data", "svc.echo" | "svc.ai">;

export const REFUSED = {
  signIn: "Sign in as a resident of this city to add a link.",
  resident: "Only residents of this city can add Echo links.",
  hostOrCoord: "Only this event’s hosts or this city’s coordinators can do this.",
  creatorOrCoord: "Only this city’s coordinators or entity operators can do this.",
  coordinator: "Only this city’s coordinators can do this.",
  badUrl: "Enter a link that starts with http:// or https://.",
  badTitle: "Enter a name to track.",
  badAccount: "Enter a valid social media account or profile link.",
  oauthAccount: "Disconnect accounts connected in Post from Embassy.",
  badReel: "Choose confirmed Instagram Reels and use current play counts.",
  privateEvent: "Private events open only to people with the link aren’t searched on the web.",
  noService: "Echo search isn’t turned on in this city.",
  noAi: "AI isn’t turned on in this city.",
  unknownEvent: "Couldn’t find this event.",
} as const;

const DEFAULT_SOURCES = ["hn", "github", "mastodon"] as const;
const LEGACY_DEFAULT_SOURCES = ["bsky", "hn", "github", "mastodon", "reddit"];
const ECHO_CHANNEL_SET: ReadonlySet<string> = new Set(ECHO_CHANNELS);

function sourcesOf(saved: readonly string[]): string[] {
  const legacy = saved.length === LEGACY_DEFAULT_SOURCES.length && LEGACY_DEFAULT_SOURCES.every((id) => saved.includes(id));
  return saved.length === 0 || legacy ? [...DEFAULT_SOURCES] : [...saved];
}

function handleChannelsOf(handles: readonly { readonly pf: string }[]): string[] {
  return [...new Set(handles.map((h) => h.pf.toLowerCase()).filter((pf) => ECHO_CHANNEL_SET.has(pf)))];
}

const EMPTY_PERIOD = (key: EchoPeriodKey) => ({
  key,
  eventsCount: 0,
  selfHostedCount: 0,
  selfHostedRate: null,
  totalRegistered: 0,
  totalCame: 0,
  retainedCount: 0,
  retainedRate: null,
  externalMentions: 0,
  externalAuthors: 0,
  pendingTotal: 0,
});

const json = (x: unknown): string => JSON.stringify(x, (_k, v: unknown) => (v instanceof Map ? [...v] : v));
const same = (a: unknown, b: unknown): boolean => a === b || json(a) === json(b);
const keepRef = <T>(was: T, next: T): T => (was === next || same(was, next) ? was : next);

function keptMap<V>(was: ReadonlyMap<string, V>, next: ReadonlyMap<string, V>): ReadonlyMap<string, V> {
  if (was === next) return was;
  const out = new Map<string, V>();
  let changed = was.size !== next.size;
  const before = [...was.keys()];
  let i = 0;
  for (const [key, value] of next) {
    const old = was.get(key);
    const keptVal = old !== undefined && (old === value || same(old, value)) ? old : value;
    if (keptVal !== old || before[i] !== key) changed = true;
    out.set(key, keptVal);
    i += 1;
  }
  return changed ? out : was;
}

function kept(was: Echo, next: Echo): Echo {
  const out: Echo = {
    ...(next.loaded !== undefined ? { loaded: next.loaded } : {}),
    ...(next.syncing ? { syncing: true } : {}),
    city: keepRef(was.city, next.city),
    me: next.me,
    viewerRole: next.viewerRole,
    steward: next.steward,
    aiAvailable: next.aiAvailable,
    echoServiceAvailable: next.echoServiceAvailable,
    events: keepRef(was.events, next.events),
    myEvents: keepRef(was.myEvents, next.myEvents),
    untrackedEvents: keepRef(was.untrackedEvents, next.untrackedEvents),
    residents: keepRef(was.residents, next.residents),
    ...(next.badgeOptions !== undefined ? { badgeOptions: keepRef(was.badgeOptions ?? [], next.badgeOptions) } : {}),
    reports: keptMap(was.reports, next.reports),
    watches: keepRef(was.watches, next.watches),
    watchReports: keptMap(was.watchReports, next.watchReports),
    periods: keepRef(was.periods, next.periods),
    categories: keepRef(was.categories, next.categories),
    covers: keptMap(was.covers, next.covers),
    service: keepRef(was.service, next.service),
    jobs: keptMap(was.jobs, next.jobs),
    ...(next.accounts !== undefined ? { accounts: keepRef(was.accounts ?? [], next.accounts) } : {}),
    ...(next.contents !== undefined ? { contents: keepRef(was.contents ?? [], next.contents) } : {}),
    ...(next.topics !== undefined ? { topics: keepRef(was.topics ?? [], next.topics) } : {}),
    people: [],
    ...(next.sentiment !== undefined ? { sentiment: keepRef(was.sentiment ?? EMPTY_SENTIMENT, next.sentiment) } : {}),
    ...(next.discoveredAccounts !== undefined
      ? { discoveredAccounts: keepRef(was.discoveredAccounts ?? [], next.discoveredAccounts) }
      : {}),
  };
  return Boolean(out.syncing) === Boolean(was.syncing) &&
    out.loaded === was.loaded &&
    (Object.keys(out) as (keyof Echo)[]).every((k) => out[k] === was[k])
    ? was
    : out;
}

function parseAccountSync(entry: unknown): EchoAccountSync[] {
  if (!entry || typeof entry !== "object") return [];
  const { target, pf, handle, lastSuccess, count, coverage } = entry as Record<string, unknown>;
  if (typeof target !== "string" || !target || (pf !== "ins" && pf !== "x" && pf !== "wx") || typeof handle !== "string" || !handle)
    return [];
  if ((typeof lastSuccess !== "number" && typeof lastSuccess !== "bigint") || (typeof count !== "number" && typeof count !== "bigint"))
    return [];
  const at = Number(lastSuccess);
  const found = Number(count);
  if (!Number.isSafeInteger(at) || at < 0 || at > 8640000000000000 || !Number.isSafeInteger(found) || found < 0) return [];
  if (
    coverage !== "pending" &&
    coverage !== "recent" &&
    coverage !== "backfilling" &&
    coverage !== "complete" &&
    coverage !== "partial" &&
    coverage !== "retry" &&
    coverage !== "paused"
  )
    return [];
  return [{ target, pf, handle: handle.toLowerCase(), lastSuccess: at, count: found, coverage }];
}

function audienceCount(value: unknown): number | undefined {
  if (typeof value !== "number" && typeof value !== "bigint") return;
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

function parseAccountAudience(entry: unknown): EchoAccountAudience[] {
  if (!entry || typeof entry !== "object") return [];
  const raw = entry as Record<string, unknown>;
  const { target, pf, handle, history } = raw;
  if (
    typeof target !== "string" ||
    !target ||
    (pf !== "ins" && pf !== "x") ||
    typeof handle !== "string" ||
    !handle ||
    !Array.isArray(history)
  )
    return [];
  const at = audienceCount(raw.at);
  const followers = audienceCount(raw.followers);
  if (!at || at > 8640000000000000 || followers === undefined) return [];
  const points: { at: number; count: number }[] = [];
  for (const sample of history) {
    if (!sample || typeof sample !== "object") return [];
    const time = audienceCount(sample.at);
    const count = audienceCount(sample.count);
    if (!time || time > at || time <= (points.at(-1)?.at ?? 0) || count === undefined) return [];
    points.push({ at: time, count });
  }
  const current = points.at(-1);
  if (current?.at !== at || current.count !== followers) return [];
  const previous = points.at(-2);
  return [
    {
      target,
      pf,
      handle: handle.toLowerCase(),
      at,
      followers,
      history: points,
      ...(previous ? { change: followers - previous.count } : {}),
    },
  ];
}

function parseServiceState(raw: unknown): EchoServiceView | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawCh = Array.isArray(obj.channels) ? obj.channels : [];
  const channels: EchoChannelStatus[] = [];
  for (const x of rawCh) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    const id = String(o.id ?? "") as EchoChannelId;
    const group = o.group === "global" || o.group === "cn" || o.group === "web" ? o.group : "open";
    channels.push({
      id,
      group,
      free: o.free === true,
      on: o.on === true,
      ...(typeof o.provider === "string" && o.provider ? { provider: o.provider } : {}),
    });
  }
  const rawProv = Array.isArray(obj.providers) ? obj.providers : [];
  const providers: EchoProviderStatus[] = [];
  for (const x of rawProv) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    const id = String(o.id ?? "") as EchoProviderId;
    const status = o.status === "ok" || o.status === "invalid" ? o.status : "missing";
    const from = o.from === "city" || o.from === "host" ? o.from : "";
    providers.push({ id, status, from });
  }
  const capsObj = obj.caps && typeof obj.caps === "object" ? (obj.caps as Record<string, unknown>) : {};
  const usageObj = obj.usage && typeof obj.usage === "object" ? (obj.usage as Record<string, unknown>) : {};
  return {
    channels,
    providers,
    ...(Array.isArray(obj.audiences) ? { audiences: obj.audiences.flatMap(parseAccountAudience) } : {}),
    ...(Array.isArray(obj.sync) ? { sync: obj.sync.flatMap(parseAccountSync) } : {}),
    caps: { run: Number(capsObj.run ?? 40), month: Number(capsObj.month ?? 400) },
    usage: { month: String(usageObj.month ?? ""), calls: Number(usageObj.calls ?? 0) },
  };
}

function cleanJobWhy(raw: string): string {
  const plain = raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/<[a-zA-Z!/][^>]*$/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (plain || "failed").slice(0, 120);
}

function parseJobView(raw: unknown): EchoJobView | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const event = typeof o.event === "string" ? o.event : "";
  if (!event) return undefined;
  const st = o.state;
  const state: EchoJobView["state"] =
    st === "running" || st === "judging" || st === "done" || st === "stopped" || st === "failed" ? st : "done";
  const channels: EchoJobView["channels"][number][] = [];
  for (const ch of Array.isArray(o.channels) ? o.channels : []) {
    if (!ch || typeof ch !== "object") continue;
    const c = ch as Record<string, unknown>;
    const cst = c.status;
    const status = cst === "running" || cst === "done" || cst === "skipped" || cst === "failed" ? cst : "queued";
    channels.push({
      id: String(c.id ?? ""),
      status,
      found: Number(c.found ?? 0),
      ...(typeof c.why === "string" && c.why ? { why: cleanJobWhy(c.why) } : {}),
    });
  }
  return {
    event,
    state,
    at: Number(o.at ?? 0),
    ...(o.done !== undefined ? { done: Number(o.done) } : {}),
    calls: Number(o.calls ?? 0),
    max: Number(o.max ?? 0),
    found: Number(o.found ?? 0),
    kept: Number(o.kept ?? 0),
    unsure: Number(o.unsure ?? 0),
    excluded: Number(o.excluded ?? 0),
    ...(typeof o.error === "string" && o.error ? { error: cleanJobWhy(o.error) } : {}),
    channels,
  };
}

function cleanStrings(arr: readonly string[] | undefined, maxLen: number, maxCount: number): string[] {
  return [...new Set((arr ?? []).map((x) => x.trim().slice(0, maxLen)).filter(Boolean))].slice(0, maxCount);
}

function cleanSteps(steps: readonly EchoProcessStep[] | undefined): ProcessStepBody[] {
  const out: ProcessStepBody[] = [];
  for (const st of (steps ?? []).slice(0, 12)) {
    const id = st.id.trim().slice(0, 32);
    const date = st.date.trim().slice(0, 24) || "阶段";
    const title = st.title.trim().slice(0, 80);
    const desc = st.desc?.trim().slice(0, 240);
    if (!id || !title) continue;
    out.push({ id, date, title, ...(desc ? { desc } : {}) });
  }
  return out;
}

function cleanViewpoints(vps: readonly EchoViewpoint[] | undefined): ViewpointBody[] {
  const out: ViewpointBody[] = [];
  for (const vp of (vps ?? []).slice(0, 8)) {
    const id = vp.id.trim().slice(0, 32);
    const title = vp.title.trim().slice(0, 100);
    const desc = vp.desc?.trim().slice(0, 280);
    if (!id || !title) continue;
    out.push({ id, stance: vp.stance, title, ...(desc ? { desc } : {}) });
  }
  return out;
}

function cleanHandles(handles: readonly EchoCreatorHandle[] | undefined): CreatorHandleBody[] {
  const out: CreatorHandleBody[] = [];
  const seen = new Set<string>();
  for (const h of (handles ?? []).slice(0, 24)) {
    const pf = h.pf.trim().slice(0, 24);
    const rawHandle = h.handle.trim().replace(/^@/, "").slice(0, 160);
    if (!pf && !rawHandle && !h.url && !h.acct) continue;
    const std = normalizeStoredHandle({
      pf,
      handle: rawHandle,
      ...(h.acct ? { acct: h.acct.trim().slice(0, 260) } : {}),
      ...(h.id ? { id: h.id.trim().slice(0, 160) } : {}),
      ...(h.url ? { url: h.url.trim().slice(0, 600) } : {}),
      ...(h.mode ? { mode: h.mode } : {}),
      ...(h.trust ? { trust: h.trust } : {}),
    });
    if (!std.pf || !std.handle) continue;
    const key = identityKeyOf(std.pf, std.handle);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      pf: std.pf,
      handle: std.handle,
      ...(std.acct ? { acct: std.acct } : {}),
      ...(std.id ? { id: std.id } : {}),
      ...(std.url ? { url: std.url } : {}),
      ...(std.mode ? { mode: std.mode } : {}),
      ...(std.trust ? { trust: std.trust } : {}),
    });
  }
  return out;
}

function cleanEntityKey(title: string, now: number): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  return slug.length >= 2 ? slug : `org-${newKey(now, title)}`;
}

function recapNote(value: LocalNote | undefined) {
  if (!value) return { note: "" };
  const { text, ...noteCredits } = value;
  return { note: text, noteCredits };
}

interface ParsedHostSnapshot {
  readonly echo: Echo;
  readonly recap: EchoRecap;
  readonly domainGraph: EchoDomainSnapshot;
}

function parseHostSnapshot(raw: string, aiAvailable: boolean, echoServiceAvailable: boolean): ParsedHostSnapshot | undefined {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const root = data as Record<string, unknown>;
  if (!root.echo || typeof root.echo !== "object") return undefined;
  const e = root.echo as Record<string, unknown>;
  const rawReports = Array.isArray(e.reports) ? (e.reports as [string, EchoEventReport][]) : [];
  const reports = new Map<string, EchoEventReport>(
    rawReports.map(([id, rep]) => [
      id,
      rep.mentions.length > 0 ? rep : { ...rep, mentions: [...rep.confirmed, ...rep.pending, ...(rep.excluded ?? [])] },
    ]),
  );
  const rawWatchReports = Array.isArray(e.watchReports) ? (e.watchReports as [string, EchoWatchView][]) : [];
  const watchReports = new Map<string, EchoWatchView>(
    rawWatchReports.map(([id, w]) => {
      const mentions = w.mentions.length > 0 ? w.mentions : [...w.confirmed, ...w.pending, ...(w.excluded ?? [])];
      if (w.kind !== "creator") {
        return [id, w.mentions.length > 0 ? w : { ...w, mentions }];
      }
      const ownPosts =
        w.ownPosts.length > 0
          ? w.ownPosts
          : w.confirmed.filter((m) => m.role === "own" && m.post?.credited !== false).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
      const externalPosts = w.externalPosts.length > 0 ? w.externalPosts : w.confirmed.filter((m) => m.role !== "own");
      return [id, { ...w, mentions, ownPosts, externalPosts }];
    }),
  );
  const cityObj = (e.city as Echo["city"]) ?? null;
  const polisId = cityObj?.id ?? "";
  const untrackedEvents = Array.isArray(e.untrackedEvents) ? (e.untrackedEvents as Echo["untrackedEvents"]) : [];
  for (const u of untrackedEvents) {
    if (reports.has(u.id)) continue;
    const hostDid = u.id.includes("~") ? u.id.slice(0, u.id.indexOf("~")) : "";
    const emptyOutward = {
      mentions: 0,
      authors: 0,
      ownMentions: 0,
      orgMentions: 0,
      platforms: [],
      eng: 0,
      views: 0,
      viewsFloor: false,
      unsure: 0,
      mentions7d: 0,
      authors7d: 0,
      eng7d: 0,
      peakDay: null,
      spark7d: [0, 0, 0, 0, 0, 0, 0],
    };
    reports.set(u.id, {
      event: {
        id: u.id,
        polis: polisId,
        host: hostDid,
        hosts: hostDid ? [hostDid] : [],
        selfHosted: Boolean(hostDid && hostDid !== polisId),
        title: u.title,
        start: u.start,
        end: u.end,
        tz: u.tz,
        place: u.place,
        about: u.about,
        scope: u.scope,
        cover: "",
        state: "",
        started: true,
        speakers: u.speakers,
      },
      canManage: u.canManage,
      seed: {
        cat: "",
        tags: [],
        exclude: [],
        accounts: [],
        links: [],
        queries: [],
        sources: [...DEFAULT_SOURCES],
      },
      turnout: {
        all: Math.max(u.came, u.registered),
        came: u.came,
        walk: 0,
        scan: 0,
        manual: 0,
        registered: u.registered,
        rate: u.registered > 0 ? u.came / u.registered : null,
        absent: Math.max(0, u.registered - u.came),
        regBins: [],
      },
      city: {
        total: 0,
        retained: false,
        live: { questions: 0, leans: 0, topQuestion: null },
        tape: { takes: 0, minutes: 0, transcribed: 0, translated: 0 },
        archive: { materials: 0, notes: 0, links: 0, files: 0, comments: 0, connects: 0 },
        garden: { essays: [] },
        post: { notes: [] },
      },
      steps: [],
      viewpoints: [],
      platformStats: [],
      mentions: [],
      confirmed: [],
      pending: [],
      excluded: [],
      excludedCount: 0,
      outward: emptyOutward,
      timeline: [],
      before7Count: 0,
      after30Count: 0,
      spikes: [],
      band: { label: "", peersCount: 0, ready: false },
      headline: "",
      note: "",
      ageDays: 0,
    });
  }
  for (const [evId, rep] of reports) {
    if (watchReports.has(evId)) continue;
    const evView: EchoEventWatchView = {
      kind: "event",
      id: rep.event.id,
      polis: rep.event.polis,
      title: rep.event.title,
      about: rep.event.about,
      start: rep.event.start,
      end: rep.event.end,
      tz: rep.event.tz,
      place: rep.event.place,
      speakers: rep.event.speakers,
      cat: rep.seed.cat,
      eventRef: rep.event.id,
      canManage: rep.canManage,
      canAddLink: rep.canManage,
      terms: rep.seed.tags.length > 0 ? rep.seed.tags : [rep.event.title],
      exclude: rep.seed.exclude ?? [],
      accounts: rep.seed.accounts,
      links: rep.seed.links,
      queries: rep.seed.queries,
      sources: rep.seed.sources,
      steps: rep.steps ?? [],
      viewpoints: rep.viewpoints ?? [],
      platformStats: rep.platformStats ?? [],
      mentions: rep.mentions,
      confirmed: rep.confirmed,
      pending: rep.pending,
      excluded: rep.excluded ?? [],
      excludedCount: rep.excludedCount,
      outward: rep.outward,
      timeline: rep.timeline,
      spikes: rep.spikes,
      turnout: rep.turnout,
      city: rep.city,
      band: rep.band,
      headline: rep.headline,
      note: rep.note,
      ageDays: rep.ageDays,
      ...(rep.sentiment ? { sentiment: rep.sentiment } : {}),
      ...(rep.liveSummary ? { liveSummary: rep.liveSummary } : {}),
    };
    watchReports.set(evId, evView);
  }
  const covers = new Map<string, EchoCover>(Array.isArray(e.covers) ? (e.covers as [string, EchoCover][]) : []);
  const jobs = new Map<string, EchoJobView>();
  if (Array.isArray(e.jobs)) {
    for (const entry of e.jobs) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
      const parsed = parseJobView(entry[1]);
      if (parsed) jobs.set(entry[0], parsed);
    }
  }
  const echoSnap: Echo = {
    loaded: true,
    city: cityObj,
    me: typeof e.me === "string" ? e.me : undefined,
    viewerRole: (e.viewerRole as EchoViewerRole) ?? "visitor",
    steward: e.steward === true,
    aiAvailable,
    echoServiceAvailable,
    events: Array.isArray(e.events) ? (e.events as EchoEvent[]) : [],
    myEvents: Array.isArray(e.myEvents) ? (e.myEvents as EchoEvent[]) : [],
    untrackedEvents,
    residents: Array.isArray(e.residents) ? (e.residents as EchoResidentOption[]) : [],
    badgeOptions: Array.isArray(e.badgeOptions) ? (e.badgeOptions as { readonly id: string; readonly title: string }[]) : [],
    reports,
    watches: Array.isArray(e.watches) ? (e.watches as EchoWatchSummary[]) : [],
    watchReports,
    periods: (e.periods as Echo["periods"]) ?? {
      "30d": EMPTY_PERIOD("30d"),
      "90d": EMPTY_PERIOD("90d"),
      all: EMPTY_PERIOD("all"),
    },
    categories: Array.isArray(e.categories) ? (e.categories as string[]) : [],
    covers,
    service: parseServiceState(e.service),
    jobs,
    accounts: Array.isArray(e.accounts) ? (e.accounts as NonNullable<Echo["accounts"]>) : [],
    contents: Array.isArray(e.contents) ? (e.contents as NonNullable<Echo["contents"]>) : [],
    topics: Array.isArray(e.topics) ? (e.topics as NonNullable<Echo["topics"]>) : [],
    people: [],
    sentiment: (e.sentiment as NonNullable<Echo["sentiment"]>) ?? EMPTY_SENTIMENT,
    discoveredAccounts: Array.isArray(e.discoveredAccounts) ? (e.discoveredAccounts as EchoCreatorHandle[]) : [],
  };
  const r = root.recap && typeof root.recap === "object" ? (root.recap as Record<string, unknown>) : undefined;
  const recapRows = new Map<string, EchoRecapRow>(Array.isArray(r?.rows) ? (r.rows as [string, EchoRecapRow][]) : []);
  const dg = root.domainGraph && typeof root.domainGraph === "object" ? (root.domainGraph as Record<string, unknown>) : undefined;
  const domainGraph: EchoDomainSnapshot = {
    accountsByDid: {},
    people: [],
    eventEchoes: (dg?.eventEchoes as EchoDomainSnapshot["eventEchoes"]) ?? {},
    workEchoes: (dg?.workEchoes as EchoDomainSnapshot["workEchoes"]) ?? {},
  };
  return {
    echo: echoSnap,
    recap: { loaded: true, rows: recapRows },
    domainGraph,
  };
}

function emptyEchoFor(view: CityView, aiAvailable: boolean, echoServiceAvailable: boolean): Echo {
  const isSteward = Boolean(view.me && view.roles.includes("coordinator"));
  const viewerRole: EchoViewerRole = isSteward ? "coordinator" : view.me && view.residents.includes(view.me) ? "resident" : "visitor";
  const residents: EchoResidentOption[] = view.me
    ? view.residents.map((did) => ({ did, ...(view.openSeats?.[did] ? { name: view.openSeats[did] } : {}) }))
    : [];
  return {
    loaded: true,
    city: view.did ? { id: view.did, name: view.label } : null,
    me: view.me,
    viewerRole,
    steward: isSteward,
    aiAvailable,
    echoServiceAvailable,
    events: [],
    myEvents: [],
    untrackedEvents: [],
    residents,
    badgeOptions: [],
    reports: new Map(),
    watches: [],
    watchReports: new Map(),
    periods: {
      "30d": EMPTY_PERIOD("30d"),
      "90d": EMPTY_PERIOD("90d"),
      all: EMPTY_PERIOD("all"),
    },
    categories: [],
    covers: new Map(),
    service: null,
    jobs: new Map(),
    accounts: [],
    contents: [],
    topics: [],
    people: [],
    sentiment: EMPTY_SENTIMENT,
    discoveredAccounts: [],
  };
}

interface LocalOverlay {
  readonly watches: ReadonlyMap<string, EchoWatchView>;
  readonly deletedWatches: ReadonlySet<string>;
  readonly addedAccounts: ReadonlyMap<string, EchoCreatorHandle>;
  readonly removedAccounts: ReadonlySet<string>;
  readonly seedPatches: ReadonlyMap<string, Partial<EchoSeed>>;
  readonly judgePatches: ReadonlyMap<string, { readonly v: EchoVerdict; readonly role?: EchoMentionRole; readonly meta?: EchoJudgeMeta }>;
  readonly archivedUrls: ReadonlySet<string>;
}

const EMPTY_OVERLAY: LocalOverlay = {
  watches: new Map(),
  deletedWatches: new Set(),
  addedAccounts: new Map(),
  removedAccounts: new Set(),
  seedPatches: new Map(),
  judgePatches: new Map(),
  archivedUrls: new Set(),
};

function applyOverlay(base: Echo, overlay: LocalOverlay, nowMs: number): Echo {
  const hasAny =
    overlay.watches.size > 0 ||
    overlay.deletedWatches.size > 0 ||
    overlay.addedAccounts.size > 0 ||
    overlay.removedAccounts.size > 0 ||
    overlay.seedPatches.size > 0 ||
    overlay.judgePatches.size > 0 ||
    overlay.archivedUrls.size > 0;
  if (!hasAny) return base;

  const reports = new Map(base.reports);
  for (const [evId, patch] of overlay.seedPatches) {
    const rep = reports.get(evId);
    if (!rep) continue;
    reports.set(evId, {
      ...rep,
      seed: { ...rep.seed, ...patch },
      ...(patch.steps ? { steps: patch.steps } : {}),
      ...(patch.viewpoints ? { viewpoints: patch.viewpoints } : {}),
    });
  }

  const watchReports = new Map(base.watchReports);
  for (const delId of overlay.deletedWatches) watchReports.delete(delId);
  for (const [id, w] of overlay.watches) watchReports.set(id, w);

  if (overlay.judgePatches.size > 0 || overlay.archivedUrls.size > 0) {
    const patchMention = (targetId: string, m: EchoEventReport["mentions"][number]) => {
      const j = overlay.judgePatches.get(`${targetId}~${m.key}`);
      const archived = m.archived || overlay.archivedUrls.has(m.url);
      if (!j && archived === m.archived) return m;
      return {
        ...m,
        ...(j
          ? {
              human: j.v,
              verdict: j.v,
              ...(j.role ? { role: j.role } : {}),
              ...(j.meta?.stance ? { stance: j.meta.stance } : {}),
              ...(j.meta?.step ? { step: j.meta.step } : {}),
              ...(j.meta?.topic ? { topic: j.meta.topic } : {}),
              ...(j.meta?.replyTo ? { replyTo: j.meta.replyTo } : {}),
            }
          : {}),
        archived,
      };
    };
    for (const [id, w] of watchReports) {
      const mentions = w.mentions.map((m) => patchMention(id, m));
      const confirmed = mentions.filter((m) => m.verdict === "y");
      const pending = mentions.filter((m) => m.verdict === "u");
      const excluded = mentions.filter((m) => m.verdict === "n");
      watchReports.set(id, { ...w, mentions, confirmed, pending, excluded, excludedCount: excluded.length });
    }
    for (const [id, r] of reports) {
      const mentions = r.mentions.map((m) => patchMention(id, m));
      const confirmed = mentions.filter((m) => m.verdict === "y");
      const pending = mentions.filter((m) => m.verdict === "u");
      const excluded = mentions.filter((m) => m.verdict === "n");
      reports.set(id, { ...r, mentions, confirmed, pending, excluded, excludedCount: excluded.length });
    }
  }

  const watches: EchoWatchSummary[] = base.watches.filter((s) => !overlay.deletedWatches.has(s.id));
  for (const [id, w] of overlay.watches) {
    const summary: EchoWatchSummary = {
      id,
      kind: w.kind,
      title: w.title,
      sub: w.kind === "creator" ? `${w.ownCount} 原发 · ${w.externalCount} 回声` : w.place || "事件追踪",
      count: w.confirmed.length,
      unsure: w.pending.length,
      spark: w.outward.spark7d,
      sortAt: w.kind === "event" ? w.start : nowMs,
      ...(w.kind === "event" && w.eventRef ? { eventRef: w.eventRef } : {}),
    };
    const idx = watches.findIndex((s) => s.id === id);
    if (idx >= 0) watches[idx] = summary;
    else watches.unshift(summary);
  }

  const linkedKeys = new Set<string>();
  for (const w of watchReports.values()) {
    if (w.kind === "creator") {
      for (const h of w.handles) linkedKeys.add(identityKeyOf(h.pf, h.handle));
    }
  }
  const unassignedOverlay: EchoCreatorHandle[] = [];
  const seenUnassigned = new Set<string>();
  for (const acc of base.accounts ?? []) {
    if (overlay.removedAccounts.has(acc.key) || linkedKeys.has(acc.key) || seenUnassigned.has(acc.key)) continue;
    if ((acc.entityIds && acc.entityIds.length > 0) || acc.watchId) continue;
    seenUnassigned.add(acc.key);
    unassignedOverlay.push({
      pf: acc.pf,
      handle: acc.handle,
      ...(acc.url ? { url: acc.url } : {}),
      ...(acc.oauthId ? { id: acc.oauthId } : {}),
      ...(acc.sourceKind ? { sourceKind: acc.sourceKind } : {}),
    });
  }
  for (const [key, h] of overlay.addedAccounts) {
    if (overlay.removedAccounts.has(key) || linkedKeys.has(key) || seenUnassigned.has(key)) continue;
    seenUnassigned.add(key);
    unassignedOverlay.push(h);
  }

  const followup = deriveEchoFollowup(watchReports, reports, unassignedOverlay);
  return {
    ...base,
    reports,
    watches,
    watchReports,
    accounts: followup.accounts,
    contents: followup.contents,
    topics: followup.topics,
    sentiment: followup.sentiment,
  };
}

export function echoOf(ctx: Ctx): EchoModel {
  const cityDid = ctx.city.now().did;
  void ctx.city.refresh().catch(() => undefined);

  const pref = cell<EchoPref>({ period: "30d", sort: "start", intro: false });
  const notesCell = cell<ReadonlyMap<string, LocalNote>>(new Map());
  const serviceCell = cell<EchoServiceView | null>(null);
  const jobsCell = cell<ReadonlyMap<string, EchoJobView>>(new Map());
  const hostSnapCell = cell<ParsedHostSnapshot | null>(null);
  const overlayCell = cell<LocalOverlay>(EMPTY_OVERLAY);
  const syncingCell = cell<boolean>(false);
  const svcTickCell = cell<number>(0);

  const cacheKeyFor = (did: string, me: string | undefined): string => `${did}|${me ?? "anon"}`;
  let cachedSnaps = new Map<string, { readonly raw: string; readonly me?: string; readonly at: number }>();

  const hydrateFromCache = (view: CityView): boolean => {
    if (!view.did) return false;
    const hit = cachedSnaps.get(cacheKeyFor(view.did, view.me));
    if (!hit || (hit.me ?? "") !== (view.me ?? "")) return false;
    const parsed = parseHostSnapshot(hit.raw, Boolean(ctx["svc.ai"]), Boolean(ctx["svc.echo"]));
    if (!parsed) return false;
    hostSnapCell.set(parsed);
    if (parsed.echo.service) serviceCell.set(parsed.echo.service);
    return true;
  };

  const localReady = Promise.all([Prefs.list(ctx.data), Notes.list(ctx.data), SnapCache.list(ctx.data)])
    .then(([prefs, notes, snaps]) => {
      const chosen = prefs.find((p) => p.key === cityDid)?.value;
      if (chosen) {
        pref.set(
          keepRef(pref.getSnapshot(), {
            period: chosen.period ?? "30d",
            sort: chosen.sort ?? "start",
            intro: chosen.intro ?? false,
            ...(chosen.dismissedJobAt !== undefined ? { dismissedJobAt: chosen.dismissedJobAt } : {}),
          }),
        );
      }
      notesCell.set(new Map(notes.map((n) => [n.key, n.value])));
      cachedSnaps = new Map(snaps.map((s) => [s.key, s.value]));
      if (hostSnapCell.getSnapshot() === null) {
        hydrateFromCache(ctx.city.source.getSnapshot());
      }
    })
    .catch(() => undefined);

  const SNAPSHOT_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;
  const isTransientSnapshotError = (err: unknown): boolean => {
    if (!err || typeof err !== "object") return false;
    const rec = err as { status?: unknown; word?: unknown; err?: unknown; step?: unknown; message?: unknown };
    if (rec.step === "wait") return true;
    const st = typeof rec.status === "number" ? rec.status : -1;
    if (st === 0 || st === 429 || st === 502 || st === 503 || st === 504) return true;
    const w = typeof rec.word === "string" ? rec.word : typeof rec.err === "string" ? rec.err : "";
    if (w === "full" || w === "busy" || w === "timeout" || w === "offline") return true;
    const msg = typeof rec.message === "string" ? rec.message : "";
    return /\b(429|502|503|504|too many requests|timeout|offline)\b/i.test(msg);
  };

  let disposed = false;
  let retryPending = false;
  let retryToken = 0;
  let retryAttempt = 0;
  const clearRetry = (): void => {
    retryToken += 1;
    retryPending = false;
  };
  const pauseRetryMs = async (ms: number, token: number): Promise<void> => {
    const pause = ctx.clock.pause?.bind(ctx.clock);
    if (!pause) {
      await Promise.resolve();
      return;
    }
    let left = ms;
    while (left > 0 && !disposed && token === retryToken) {
      const slice = Math.min(1_000, left);
      await pause(slice);
      left -= slice;
    }
  };
  ctx.effect(
    () => () => {
      disposed = true;
      clearRetry();
    },
    "echo.snapshot",
  );

  let reqSeq = 0;
  let inFlightKey = "";
  let inFlight: Promise<void> | undefined;
  let lastScopeKey = "";
  let scopeQueued = false;
  const refreshSnapshot = async (clearLocalOverlay = false, fromRetry = false): Promise<void> => {
    const svcEcho = ctx["svc.echo"];
    if (!svcEcho || disposed) return;
    const reqView = ctx.city.source.getSnapshot();
    const zone = String(ctx.clock.zone());
    const reqKey = `${reqView.did}|${reqView.me ?? ""}|${zone}`;
    if (!clearLocalOverlay && inFlight && inFlightKey === reqKey) {
      return inFlight;
    }
    if (!fromRetry) {
      retryAttempt = 0;
      clearRetry();
    }
    const seq = ++reqSeq;
    inFlightKey = reqKey;
    syncingCell.set(true);
    const run = (async () => {
      try {
        const res = await svcEcho.call("snapshot", { zone });
        if (disposed || seq !== reqSeq || typeof res?.snapshot !== "string") return;
        const parsed = parseHostSnapshot(res.snapshot, Boolean(ctx["svc.ai"]), true);
        if (!parsed) return;
        retryAttempt = 0;
        clearRetry();
        if (clearLocalOverlay) overlayCell.set(EMPTY_OVERLAY);
        hostSnapCell.set(parsed);
        if (parsed.echo.service) serviceCell.set(parsed.echo.service);
        const curView = ctx.city.source.getSnapshot();
        const saveDid = parsed.echo.city?.id || curView.did;
        const saveMe = parsed.echo.me ?? curView.me;
        if (saveDid) {
          const entry = { raw: res.snapshot, ...(saveMe ? { me: saveMe } : {}), at: ctx.clock.now() };
          const ck = cacheKeyFor(saveDid, saveMe);
          cachedSnaps.set(ck, entry);
          void SnapCache.put(ctx.data, ck, entry).catch(() => undefined);
        }
      } catch (err) {
        if (!disposed && seq === reqSeq && isTransientSnapshotError(err) && retryAttempt < SNAPSHOT_RETRY_DELAYS_MS.length) {
          const delay = SNAPSHOT_RETRY_DELAYS_MS[retryAttempt++] ?? 15_000;
          const token = ++retryToken;
          retryPending = true;
          void pauseRetryMs(delay, token).then(() => {
            if (token === retryToken) retryPending = false;
            if (!disposed && token === retryToken && seq === reqSeq) {
              void refreshSnapshot(clearLocalOverlay, true);
            }
          });
        }
      }
    })();
    inFlight = run;
    try {
      await run;
    } finally {
      if (inFlight === run) {
        inFlight = undefined;
        inFlightKey = "";
        if (!retryPending || hostSnapCell.getSnapshot() !== null) {
          syncingCell.set(false);
        }
      }
    }
  };

  const scopeKeyOf = (v: CityView): string => `${v.did}|${v.me ?? ""}|${[...v.roles].sort().join(",")}|${v.closed ?? ""}`;
  lastScopeKey = scopeKeyOf(ctx.city.source.getSnapshot());
  ctx.city.source.subscribe(() => {
    if (scopeQueued) return;
    scopeQueued = true;
    queueMicrotask(() => {
      scopeQueued = false;
      const v = ctx.city.source.getSnapshot();
      const nextKey = scopeKeyOf(v);
      if (nextKey === lastScopeKey) return;
      const prevParts = lastScopeKey.split("|");
      const sameIdentity = prevParts[0] === v.did && prevParts[1] === (v.me ?? "");
      lastScopeKey = nextKey;
      if (!sameIdentity) {
        if (!hydrateFromCache(v)) {
          hostSnapCell.set(null);
          serviceCell.set(null);
          overlayCell.set(EMPTY_OVERLAY);
        }
      }
      const zone = String(ctx.clock.zone());
      const reqKey = `${v.did}|${v.me ?? ""}|${zone}`;
      if (sameIdentity && inFlight && inFlightKey === reqKey) return;
      if (
        sameIdentity &&
        hostSnapCell.getSnapshot()?.echo.steward === v.roles.includes("coordinator") &&
        prevParts[3] === (v.closed ?? "")
      ) {
        return;
      }
      void refreshSnapshot(true);
    });
  });
  const stopServices = ctx.on?.("services/changed", (svcName) => {
    if (svcName !== "echo" && svcName !== "ai") return;
    svcTickCell.set(svcTickCell.getSnapshot() + 1);
    if (svcName === "echo" && ctx["svc.echo"]) {
      void refreshSnapshot(false);
    }
  });
  if (stopServices) ctx.effect(() => stopServices, "echo.services");
  void refreshSnapshot(false);

  let last: Echo = emptyEchoFor(ctx.city.source.getSnapshot(), Boolean(ctx["svc.ai"]), Boolean(ctx["svc.echo"]));

  const echo = derive(
    [hostSnapCell, ctx.city.source, notesCell, serviceCell, jobsCell, overlayCell, syncingCell, svcTickCell],
    (hostSnap, view, noteOf, svcState, localJobs, overlay, syncing): Echo => {
      const base = hostSnap
        ? {
            ...hostSnap.echo,
            city: hostSnap.echo.city ?? (view.did ? { id: view.did, name: view.label } : null),
            me: view.me ?? hostSnap.echo.me,
            steward: view.me !== undefined ? view.roles.includes("coordinator") : hostSnap.echo.steward,
            aiAvailable: Boolean(ctx["svc.ai"]),
            echoServiceAvailable: Boolean(ctx["svc.echo"]),
          }
        : {
            ...emptyEchoFor(view, Boolean(ctx["svc.ai"]), Boolean(ctx["svc.echo"])),
            ...(syncing ? { syncing: true } : {}),
          };

      let mergedJobs = base.jobs;
      if (localJobs.size > 0) {
        const nextJobs = new Map(base.jobs);
        for (const [k, v] of localJobs) nextJobs.set(k, v);
        mergedJobs = nextJobs;
      }

      let reportsWithNotes = base.reports;
      let watchesWithNotes = base.watchReports;
      if (noteOf.size > 0) {
        const nextReports = new Map<string, EchoEventReport>();
        for (const [id, r] of base.reports) {
          const note = noteOf.get(id);
          nextReports.set(id, note ? { ...r, ...recapNote(note) } : r);
        }
        reportsWithNotes = nextReports;
        const nextWatches = new Map<string, EchoWatchView>();
        for (const [id, w] of base.watchReports) {
          const note = noteOf.get(id);
          nextWatches.set(id, note ? { ...w, ...recapNote(note) } : w);
        }
        watchesWithNotes = nextWatches;
      }

      const withLocal: Echo = {
        ...base,
        reports: reportsWithNotes,
        watchReports: watchesWithNotes,
        service: svcState ?? base.service,
        jobs: mergedJobs,
      };
      last = kept(last, applyOverlay(withLocal, overlay, ctx.clock.now()));
      return last;
    },
  );

  let lastDomain: EchoDomainSnapshot = { accountsByDid: {}, people: [], eventEchoes: {}, workEchoes: {} };
  const domainGraph = derive([echo, hostSnapCell], (snap, hostSnap): EchoDomainSnapshot => {
    if (hostSnap) {
      lastDomain = keepRef(lastDomain, hostSnap.domainGraph);
      return lastDomain;
    }
    const eventEchoes: Record<
      string,
      { readonly mentions: number; readonly authors: number; readonly eng: number; readonly views: number }
    > = {};
    for (const [id, r] of snap.reports) {
      eventEchoes[id] = { mentions: r.outward.mentions, authors: r.outward.authors, eng: r.outward.eng, views: r.outward.views };
    }
    const workEchoes: Record<string, { readonly replies: number; readonly eng: number; readonly views: number }> = {};
    for (const c of snap.contents ?? []) {
      workEchoes[c.url] = { replies: c.replyCount, eng: c.eng + c.replyEng, views: c.views ?? 0 };
    }
    lastDomain = keepRef(lastDomain, { accountsByDid: {}, people: [], eventEchoes, workEchoes });
    return lastDomain;
  });

  let lastRecap: EchoRecap = { loaded: true, rows: new Map() };
  const recap = derive([hostSnapCell, echo], (hostSnap, snap): EchoRecap => {
    const rows = new Map<string, EchoRecapRow>();
    if (snap.echoServiceAvailable) {
      if (hostSnap) {
        for (const [k, v] of hostSnap.recap.rows) rows.set(k, v);
      } else {
        for (const [id, rep] of snap.reports) {
          rows.set(id, { event: id, inCity: rep.city.total, outside: rep.outward.mentions, pending: rep.pending.length });
        }
      }
    }
    const nextRows = keptMap(lastRecap.rows, rows);
    if (!lastRecap.loaded || nextRows !== lastRecap.rows) lastRecap = { loaded: true, rows: nextRows };
    return lastRecap;
  });

  const requireReport = (eventId: string): EchoEventReport => {
    const r = echo.getSnapshot().reports.get(eventId);
    if (!r) throw new Error(REFUSED.unknownEvent);
    return r;
  };

  const requireWatch = (targetId: string): EchoWatchView => {
    const w = echo.getSnapshot().watchReports.get(targetId);
    if (!w) throw new Error(REFUSED.unknownEvent);
    return w;
  };

  const requireManager = (eventId: string): EchoEventReport => {
    const view = ctx.city.source.getSnapshot();
    const r = requireReport(eventId);
    if (!view.me || !r.canManage || r.event.polis !== view.did) throw new Error(REFUSED.hostOrCoord);
    return r;
  };

  const requireWatchManager = (targetId: string): EchoWatchView => {
    const view = ctx.city.source.getSnapshot();
    const w = requireWatch(targetId);
    if (!view.me || !w.canManage || w.polis !== view.did) {
      throw new Error(w.kind === "creator" ? REFUSED.creatorOrCoord : REFUSED.hostOrCoord);
    }
    return w;
  };

  const requireCoordinator = (): string => {
    const view = ctx.city.source.getSnapshot();
    if (!view.me || !view.roles.includes("coordinator")) throw new Error(REFUSED.coordinator);
    return view.did;
  };

  const upsertJob = (job: EchoJobView | undefined): void => {
    if (!job) return;
    const prev = jobsCell.getSnapshot().get(job.event);
    const next = new Map(jobsCell.getSnapshot());
    next.set(job.event, job);
    jobsCell.set(next);
    const wasActive = prev?.state === "running" || prev?.state === "judging";
    const nowDone = job.state === "done" || job.state === "stopped" || job.state === "failed";
    if (wasActive && nowDone) void refreshSnapshot(false);
  };

  const pollJob = async (targetId: string): Promise<void> => {
    const svcEcho = ctx["svc.echo"];
    if (!svcEcho) return;
    try {
      const res = await svcEcho.call("job", { event: targetId });
      upsertJob(parseJobView(res.job));
    } catch {}
  };

  const coreOps: Omit<EchoCommandOps, "refused" | "readEcho" | "readPref"> = {
    async setPref(key, value) {
      await localReady;
      const next = { ...pref.getSnapshot(), [key]: value };
      pref.set(next);
      await Prefs.put(ctx.data, ctx.city.source.getSnapshot().did, next);
    },

    async saveSeed(eventId, patch) {
      const r = requireManager(eventId);
      const cur = r.seed;
      const cat = (patch.cat !== undefined ? patch.cat : cur.cat).trim().slice(0, CAT_MAX);
      const tags = cleanStrings(patch.tags ?? cur.tags, 60, 8);
      const exclude = cleanStrings(patch.exclude ?? cur.exclude, 60, 16);
      const accounts = cleanStrings(
        (patch.accounts ?? cur.accounts).map((a) => a.replace(/^@/, "")),
        60,
        8,
      );
      const links = cleanStrings(patch.links ?? cur.links, 600, 8);
      const queries = cleanStrings(patch.queries ?? cur.queries, 80, 8);
      const sources = cleanStrings(patch.sources ?? cur.sources, 24, 30);
      const steps = cleanSteps(patch.steps ?? cur.steps);
      const viewpoints = cleanViewpoints(patch.viewpoints ?? cur.viewpoints);

      await Seeds.put(ctx.store, {
        key: r.event.id,
        to: r.event.polis,
        body: {
          ...(cat ? { cat } : {}),
          ...(tags.length > 0 ? { tags } : {}),
          ...(exclude.length > 0 ? { exclude } : {}),
          ...(accounts.length > 0 ? { accounts } : {}),
          ...(links.length > 0 ? { links } : {}),
          ...(queries.length > 0 ? { queries } : {}),
          ...(sources.length > 0 ? { sources } : {}),
          ...(steps.length > 0 ? { steps } : {}),
          ...(viewpoints.length > 0 ? { viewpoints } : {}),
        },
      });
      const prevOv = overlayCell.getSnapshot();
      const seedPatches = new Map(prevOv.seedPatches);
      seedPatches.set(r.event.id, { cat, tags, exclude, accounts, links, queries, sources, steps, viewpoints });
      overlayCell.set({ ...prevOv, seedPatches });
      await refreshSnapshot(true);
    },

    async saveWatch(input: EchoWatchInput, existingId?: string) {
      const view = ctx.city.source.getSnapshot();
      const me = view.me;
      const isSteward = Boolean(me && view.roles.includes("coordinator"));
      const title = input.title.trim().slice(0, 120);
      if (!title) throw new Error(REFUSED.badTitle);

      const existing = existingId ? requireWatch(existingId) : undefined;
      if (existing) {
        const canEdit = existing.kind === "creator" ? Boolean(existing.canEditProfile ?? existing.canManage) : existing.canManage;
        if (!me || !canEdit || existing.polis !== view.did) {
          throw new Error(existing.kind === "creator" ? REFUSED.creatorOrCoord : REFUSED.hostOrCoord);
        }
      }

      const terms = cleanStrings(input.terms.length > 0 ? input.terms : [title], 60, 12);
      const exclude = cleanStrings(input.exclude, 60, 16);
      const queries = cleanStrings(input.queries, 100, 8);
      const sources = cleanStrings(input.sources && input.sources.length > 0 ? input.sources : DEFAULT_SOURCES, 24, 30);
      const about = input.about?.trim().slice(0, 500);

      if (input.kind === "event") {
        const watchKey = existingId ?? `w-${newKey(ctx.clock.now(), title)}`;
        const curSnap = echo.getSnapshot();
        const linkedReport = input.eventRef ? curSnap.reports.get(input.eventRef) : undefined;
        const linkedUntracked = input.eventRef ? curSnap.untrackedEvents.find((u) => u.id === input.eventRef) : undefined;
        if ((linkedReport?.event.scope ?? linkedUntracked?.scope) === "link") throw new Error(REFUSED.privateEvent);
        if (!isSteward && (!me || !(linkedReport?.canManage ?? linkedUntracked?.canManage))) throw new Error(REFUSED.hostOrCoord);
        const prevEv = existing?.kind === "event" ? existing : undefined;
        const body: WatchBody = {
          kind: "event",
          title,
          ...(about ? { about } : {}),
          start: Math.round(input.start),
          ...(input.end !== undefined ? { end: Math.round(input.end) } : {}),
          ...(input.eventRef ? { eventRef: input.eventRef.trim().slice(0, 600) } : {}),
          ...(input.place?.trim() ? { place: input.place.trim().slice(0, 120) } : {}),
          ...(input.speakers && input.speakers.length > 0 ? { speakers: cleanStrings(input.speakers, 60, 12) } : {}),
          ...(input.cat?.trim() ? { cat: input.cat.trim().slice(0, CAT_MAX) } : {}),
          terms,
          ...(exclude.length > 0 ? { exclude } : {}),
          ...(queries.length > 0 ? { queries } : {}),
          ...(sources.length > 0 ? { sources } : {}),
          ...(prevEv?.steps && prevEv.steps.length > 0 ? { steps: cleanSteps(prevEv.steps) } : {}),
          ...(prevEv?.viewpoints && prevEv.viewpoints.length > 0 ? { viewpoints: cleanViewpoints(prevEv.viewpoints) } : {}),
        };
        await Watches.put(ctx.store, { key: watchKey, to: view.did, body });
        const prevOv = overlayCell.getSnapshot();
        const watches = new Map(prevOv.watches);
        const deletedWatches = new Set(prevOv.deletedWatches);
        deletedWatches.delete(watchKey);
        const optimisticEvent: EchoEventWatchView = {
          kind: "event",
          id: watchKey,
          polis: view.did,
          title,
          about: about ?? "",
          start: Math.round(input.start),
          end: input.end !== undefined ? Math.round(input.end) : null,
          tz: linkedReport?.event.tz ?? linkedUntracked?.tz,
          place: input.place?.trim() ?? "",
          speakers: input.speakers ?? [],
          cat: input.cat?.trim() ?? "",
          ...(input.eventRef ? { eventRef: input.eventRef } : {}),
          canManage: true,
          canAddLink: true,
          terms,
          exclude,
          accounts: linkedReport?.seed.accounts ?? [],
          links: linkedReport?.seed.links ?? [],
          queries,
          sources,
          steps: prevEv?.steps ?? [],
          viewpoints: prevEv?.viewpoints ?? [],
          platformStats: prevEv?.platformStats ?? [],
          mentions: prevEv?.mentions ?? [],
          confirmed: prevEv?.confirmed ?? [],
          pending: prevEv?.pending ?? [],
          excluded: prevEv?.excluded ?? [],
          excludedCount: prevEv?.excludedCount ?? 0,
          outward: prevEv?.outward ?? {
            mentions: 0,
            authors: 0,
            ownMentions: 0,
            orgMentions: 0,
            platforms: [],
            eng: 0,
            views: 0,
            viewsFloor: false,
            unsure: 0,
            mentions7d: 0,
            authors7d: 0,
            eng7d: 0,
            peakDay: null,
            spark7d: [0, 0, 0, 0, 0, 0, 0, 0],
          },
          timeline: prevEv?.timeline ?? [],
          spikes: prevEv?.spikes ?? [],
          headline: prevEv?.headline ?? "",
          note: prevEv?.note ?? "",
          ageDays: prevEv?.ageDays ?? 0,
        };
        watches.set(watchKey, optimisticEvent);
        overlayCell.set({ ...prevOv, watches, deletedWatches });
        await refreshSnapshot(true);
        return watchKey;
      }

      if (!existingId && !isSteward) throw new Error(REFUSED.coordinator);
      const prevCreator = existing?.kind === "creator" ? existing : undefined;
      const effectiveTitle = isSteward ? title : (prevCreator?.title ?? title);
      const entityKey = existingId ? (prevCreator?.entityKey ?? existingId) : cleanEntityKey(effectiveTitle, ctx.clock.now());
      const watchKey = existingId ?? entityKey;
      const nowMs = ctx.clock.now();

      const oauthHandles = prevCreator ? prevCreator.handles.filter((h) => h.sourceKind === "post") : [];
      const oauthKeys = new Set(oauthHandles.map((h) => identityKeyOf(h.pf, h.handle)));
      const supplementaryInput = input.handles.filter((h) => h.sourceKind !== "post" && !oauthKeys.has(identityKeyOf(h.pf, h.handle)));
      const supplementaryHandles = cleanHandles(supplementaryInput);
      const mergedDisplayHandles: EchoCreatorHandle[] = [
        ...oauthHandles,
        ...supplementaryHandles.map((h) => ({
          ...h,
          sourceKind: (h.pf === "substack" || h.pf === "web" || h.pf === "xyz" ? "feed" : "public") as "feed" | "public",
        })),
      ];

      const creatorSources =
        input.sources && input.sources.length > 0
          ? sources
          : cleanStrings([...handleChannelsOf(mergedDisplayHandles), ...DEFAULT_SOURCES], 24, 30);
      const domains = cleanStrings(input.domains, 120, 8).filter((d) => !isPublicPlatformHost(d));
      const stewards = isSteward ? cleanStrings(input.stewards, 120, 16) : [...(prevCreator?.stewards ?? [])];
      const stewardRoles = isSteward ? cleanStrings(input.stewardRoles, 64, 12) : [...(prevCreator?.stewardRoles ?? [])];

      if (isSteward) {
        const entityAccounts = prevCreator?.entityAccounts ?? [];
        const entitySince = prevCreator?.entitySince ?? nowMs;
        await ctx.store.write({
          type: SOCIAL_ENTITY_TYPE,
          key: entityKey,
          to: view.did,
          body: {
            name: effectiveTitle.slice(0, SOCIAL_ENTITY_NAME_MAX),
            since: entitySince,
            accounts: entityAccounts.map((a) => ({ platform: a.platform, account: a.account })),
            removed: false,
          },
        });
      }

      const body: WatchBody = {
        kind: "creator",
        title: effectiveTitle,
        ...(about ? { about } : {}),
        roleLabel: "Organization",
        handles: supplementaryHandles,
        ...(domains.length > 0 ? { domains } : {}),
        ...(stewards.length > 0 ? { stewards } : {}),
        ...(stewardRoles.length > 0 ? { stewardRoles } : {}),
        ...(isSteward && input.stewardCohort
          ? { stewardCohort: input.stewardCohort }
          : prevCreator?.stewardCohort
            ? { stewardCohort: prevCreator.stewardCohort }
            : {}),
        terms: terms.filter((t) => !isPlatformQuery(t)),
        ...(exclude.length > 0 ? { exclude } : {}),
        ...(queries.length > 0 ? { queries: queries.filter((q) => !isPlatformQuery(q)) } : {}),
        ...(creatorSources.length > 0 ? { sources: creatorSources } : {}),
      };
      await Watches.put(ctx.store, { key: watchKey, to: view.did, body });

      const prevOv = overlayCell.getSnapshot();
      const watches = new Map(prevOv.watches);
      const deletedWatches = new Set(prevOv.deletedWatches);
      deletedWatches.delete(watchKey);
      const ownerDid = prevCreator?.ownerDid ?? me;
      const optimisticCreator: EchoCreatorWatchView = {
        kind: "creator",
        id: watchKey,
        polis: view.did,
        ...(ownerDid ? { ownerDid } : {}),
        title: effectiveTitle,
        about: about ?? "",
        roleLabel: "Organization",
        handles: mergedDisplayHandles,
        domains,
        ...(stewards.length > 0 ? { stewards } : {}),
        ...(stewardRoles.length > 0 ? { stewardRoles } : {}),
        canManage: true,
        canEditProfile: true,
        canAddLink: true,
        terms: terms.filter((t) => !isPlatformQuery(t)),
        exclude,
        queries: queries.filter((q) => !isPlatformQuery(q)),
        sources: creatorSources,
        ownPosts: prevCreator?.ownPosts ?? [],
        externalPosts: prevCreator?.externalPosts ?? [],
        ownCount: prevCreator?.ownCount ?? 0,
        externalCount: prevCreator?.externalCount ?? 0,
        ampRatio: prevCreator?.ampRatio ?? null,
        works: prevCreator?.works ?? [],
        dailyDual: prevCreator?.dailyDual ?? [],
        platformStats: prevCreator?.platformStats ?? [],
        mentions: prevCreator?.mentions ?? [],
        confirmed: prevCreator?.confirmed ?? [],
        pending: prevCreator?.pending ?? [],
        excluded: prevCreator?.excluded ?? [],
        excludedCount: prevCreator?.excludedCount ?? 0,
        outward: prevCreator?.outward ?? {
          mentions: 0,
          authors: 0,
          ownMentions: 0,
          orgMentions: 0,
          platforms: [],
          eng: 0,
          views: 0,
          viewsFloor: false,
          unsure: 0,
          mentions7d: 0,
          authors7d: 0,
          eng7d: 0,
          peakDay: null,
          spark7d: [0, 0, 0, 0, 0, 0, 0, 0],
        },
        note: prevCreator?.note ?? "",
        entityKey,
        entitySince: prevCreator?.entitySince ?? nowMs,
        entityAccounts: prevCreator?.entityAccounts ?? [],
      };
      watches.set(watchKey, optimisticCreator);
      overlayCell.set({ ...prevOv, watches, deletedWatches });
      await refreshSnapshot(true);
      return watchKey;
    },

    async deleteWatch(targetId) {
      const city = requireCoordinator();
      const w = requireWatch(targetId);
      if (w.polis !== city) throw new Error(REFUSED.coordinator);
      if (w.kind === "creator") {
        const entityKey = w.entityKey ?? w.id;
        await ctx.store.write({
          type: SOCIAL_ENTITY_TYPE,
          key: entityKey,
          to: city,
          body: {
            name: w.title.slice(0, SOCIAL_ENTITY_NAME_MAX),
            since: w.entitySince ?? ctx.clock.now(),
            accounts: (w.entityAccounts ?? []).map((a) => ({ platform: a.platform, account: a.account })),
            removed: true,
          },
        });
        await Watches.put(ctx.store, {
          key: w.id,
          to: city,
          body: {
            kind: "creator",
            title: w.title,
            roleLabel: "Organization",
            handles: [],
            terms: [...w.terms],
            off: true,
          },
        });
      } else {
        await Watches.put(ctx.store, {
          key: w.id,
          to: city,
          body: {
            kind: "event",
            title: w.title,
            start: w.start,
            terms: [...w.terms],
            off: true,
          },
        });
      }
      const prevOv = overlayCell.getSnapshot();
      const watches = new Map(prevOv.watches);
      const deletedWatches = new Set(prevOv.deletedWatches);
      watches.delete(targetId);
      deletedWatches.add(targetId);
      overlayCell.set({ ...prevOv, watches, deletedWatches });
      await refreshSnapshot(true);
    },

    async saveAccount(input) {
      const view = ctx.city.source.getSnapshot();
      const me = view.me;
      const isSteward = Boolean(me && view.roles.includes("coordinator"));
      if (!me) throw new Error(REFUSED.signIn);
      const cleaned = cleanHandles(input.accounts);
      if (cleaned.length === 0) throw new Error(REFUSED.badAccount);

      const targetIds = [...new Set((input.entityIds ?? []).map((id) => id.trim()).filter(Boolean))];
      const newTitle = input.newEntityTitle?.trim() ?? "";
      if (newTitle) {
        if (!isSteward) throw new Error(REFUSED.coordinator);
        const createdId = await coreOps.saveWatch({
          kind: "creator",
          title: newTitle,
          roleLabel: "Organization",
          handles: [],
          terms: [newTitle],
        });
        if (!targetIds.includes(createdId)) targetIds.push(createdId);
      }

      if (targetIds.length === 0 && !isSteward) throw new Error(REFUSED.coordinator);

      const snap = echo.getSnapshot();
      const targetWatches: EchoCreatorWatchView[] = [];
      for (const id of targetIds) {
        const w = snap.watchReports.get(id);
        if (!w || w.kind !== "creator") throw new Error(REFUSED.unknownEvent);
        if (!isSteward && !(w.canEditProfile ?? w.canManage)) throw new Error(REFUSED.creatorOrCoord);
        targetWatches.push(w);
      }

      const existingByKey = new Map((snap.accounts ?? []).map((a) => [a.key, a]));
      const discoveredByKey = new Map((snap.discoveredAccounts ?? []).map((d) => [identityKeyOf(d.pf, d.handle), d]));
      const isSocialPlatform = (pf: string): pf is SocialPlatform => (SOCIAL_PLATFORMS as readonly string[]).includes(pf);
      const prevOv = overlayCell.getSnapshot();
      const nextWatches = new Map(prevOv.watches);
      const nextAdded = new Map(prevOv.addedAccounts);
      const nextRemoved = new Set(prevOv.removedAccounts);
      const savedKeys: string[] = [];

      for (const h of cleaned) {
        const key = identityKeyOf(h.pf, h.handle);
        savedKeys.push(key);
        const knownAcc = existingByKey.get(key);
        const knownDisc = discoveredByKey.get(key);
        const oauthId = knownAcc?.sourceKind === "post" ? knownAcc.oauthId : knownDisc?.sourceKind === "post" ? knownDisc.id : undefined;
        const isOAuth = Boolean(oauthId && isSocialPlatform(h.pf));
        const sourceKind = isOAuth ? "post" : h.pf === "substack" || h.pf === "web" || h.pf === "xyz" ? "feed" : "public";
        const displayHandle: EchoCreatorHandle = {
          ...h,
          ...(oauthId ? { id: oauthId } : {}),
          sourceKind,
        };

        if (isSteward && !isOAuth) {
          await Identities.put(ctx.store, {
            key: cityAccountRecordKey(h.pf, h.handle),
            to: view.did,
            body: {
              pf: h.pf,
              handle: h.handle,
              acct: h.acct ?? `acct:${h.handle.toLowerCase()}@${h.pf}`,
              ...(h.id ? { id: h.id } : {}),
              ...(h.url ? { url: h.url } : {}),
              ...(h.mode ? { mode: h.mode } : {}),
              trust: "steward",
            },
          });
        }
        nextRemoved.delete(key);
        nextAdded.set(key, displayHandle);

        if (targetWatches.length > 0) {
          let oauthPrimaryId: string | undefined;
          if (isOAuth && oauthId && isSteward) {
            const pf = h.pf as SocialPlatform;
            const currentHolder = [...snap.watchReports.values()].find(
              (w): w is EchoCreatorWatchView =>
                w.kind === "creator" && Boolean(w.entityAccounts?.some((a) => a.platform === pf && a.account === oauthId)),
            );
            const candidate = targetWatches.find(
              (w) =>
                w.entityAccounts?.some((a) => a.platform === pf && a.account === oauthId) ||
                !w.entityAccounts?.some((a) => a.platform === pf),
            );
            if (candidate) {
              oauthPrimaryId = candidate.id;
              if (currentHolder && currentHolder.id !== candidate.id) {
                const keptAccounts = (currentHolder.entityAccounts ?? []).filter((a) => !(a.platform === pf && a.account === oauthId));
                await ctx.store.write({
                  type: SOCIAL_ENTITY_TYPE,
                  key: currentHolder.entityKey ?? currentHolder.id,
                  to: view.did,
                  body: {
                    name: currentHolder.title.slice(0, SOCIAL_ENTITY_NAME_MAX),
                    since: currentHolder.entitySince ?? ctx.clock.now(),
                    accounts: keptAccounts.map((a) => ({ platform: a.platform, account: a.account })),
                    removed: false,
                  },
                });
              }
              if (!candidate.entityAccounts?.some((a) => a.platform === pf && a.account === oauthId)) {
                const nextEntityAccounts = [...(candidate.entityAccounts ?? []), { platform: pf, account: oauthId }];
                await ctx.store.write({
                  type: SOCIAL_ENTITY_TYPE,
                  key: candidate.entityKey ?? candidate.id,
                  to: view.did,
                  body: {
                    name: candidate.title.slice(0, SOCIAL_ENTITY_NAME_MAX),
                    since: candidate.entitySince ?? ctx.clock.now(),
                    accounts: nextEntityAccounts.map((a) => ({ platform: a.platform, account: a.account })),
                    removed: false,
                  },
                });
              }
            }
          }

          for (const tw of targetWatches) {
            const curWatch = (nextWatches.get(tw.id) as EchoCreatorWatchView | undefined) ?? tw;
            const already = curWatch.handles.some((x) => identityKeyOf(x.pf, x.handle) === key);
            if (oauthPrimaryId === tw.id) {
              if (!already) {
                nextWatches.set(tw.id, { ...curWatch, handles: [...curWatch.handles, displayHandle] });
              }
              continue;
            }
            if (already) continue;
            const suppBefore = cleanHandles(curWatch.handles.filter((x) => x.sourceKind !== "post"));
            const suppAfter = cleanHandles([...suppBefore, h]);
            const nextSources = cleanStrings([...handleChannelsOf([...curWatch.handles, displayHandle]), ...curWatch.sources], 24, 30);
            const nextTerms = cleanStrings([...curWatch.terms, ...(h.handle.startsWith("biz-") ? [] : [h.handle])], 60, 12).filter(
              (t) => !isPlatformQuery(t),
            );
            await Watches.put(ctx.store, {
              key: curWatch.id,
              to: view.did,
              body: {
                kind: "creator",
                title: curWatch.title,
                ...(curWatch.about ? { about: curWatch.about } : {}),
                roleLabel: "Organization",
                handles: suppAfter,
                ...(curWatch.domains.length > 0 ? { domains: [...curWatch.domains] } : {}),
                ...(curWatch.stewards && curWatch.stewards.length > 0 ? { stewards: [...curWatch.stewards] } : {}),
                ...(curWatch.stewardRoles && curWatch.stewardRoles.length > 0 ? { stewardRoles: [...curWatch.stewardRoles] } : {}),
                ...(curWatch.stewardCohort ? { stewardCohort: curWatch.stewardCohort } : {}),
                terms: nextTerms.length > 0 ? nextTerms : [curWatch.title],
                ...(curWatch.exclude.length > 0 ? { exclude: [...curWatch.exclude] } : {}),
                ...(curWatch.queries.length > 0 ? { queries: [...curWatch.queries] } : {}),
                ...(nextSources.length > 0 ? { sources: nextSources } : {}),
              },
            });
            nextWatches.set(tw.id, { ...curWatch, handles: [...curWatch.handles, displayHandle], sources: nextSources, terms: nextTerms });
          }
        }
      }

      overlayCell.set({ ...prevOv, watches: nextWatches, addedAccounts: nextAdded, removedAccounts: nextRemoved });
      await refreshSnapshot(true);
      return { keys: savedKeys, entityIds: targetIds };
    },

    async setAccountEntities(input) {
      const view = ctx.city.source.getSnapshot();
      const me = view.me;
      const isSteward = Boolean(me && view.roles.includes("coordinator"));
      if (!me) throw new Error(REFUSED.signIn);
      const colon = input.accountKey.indexOf(":");
      if (colon <= 0) throw new Error(REFUSED.badAccount);
      const rawPf = input.accountKey.slice(0, colon);
      const rawHandle = input.accountKey.slice(colon + 1);
      const std = normalizeStoredHandle({ pf: rawPf, handle: rawHandle });
      if (!std.pf || !std.handle) throw new Error(REFUSED.badAccount);
      const normKey = identityKeyOf(std.pf, std.handle);

      const desiredIds = [...new Set(input.entityIds.map((id) => id.trim()).filter(Boolean))];
      const newTitle = input.newEntityTitle?.trim() ?? "";
      if (newTitle) {
        if (!isSteward) throw new Error(REFUSED.coordinator);
        const createdId = await coreOps.saveWatch({
          kind: "creator",
          title: newTitle,
          roleLabel: "Organization",
          handles: [],
          terms: [newTitle],
        });
        if (!desiredIds.includes(createdId)) desiredIds.push(createdId);
      }

      const snap = echo.getSnapshot();
      const existingAcc = (snap.accounts ?? []).find((a) => a.key === normKey);
      const handleObj: EchoCreatorHandle = {
        pf: existingAcc?.pf ?? std.pf,
        handle: existingAcc?.handle ?? std.handle,
        acct: std.acct,
        ...(existingAcc?.oauthId ? { id: existingAcc.oauthId } : {}),
        ...((existingAcc?.url ?? std.url) ? { url: existingAcc?.url ?? std.url } : {}),
        ...(std.mode ? { mode: std.mode } : {}),
        ...(existingAcc?.sourceKind ? { sourceKind: existingAcc.sourceKind } : {}),
      };
      const isSocialPlatform = (pf: string): pf is SocialPlatform => (SOCIAL_PLATFORMS as readonly string[]).includes(pf);
      const isOAuth = Boolean(existingAcc?.sourceKind === "post" && existingAcc.oauthId && isSocialPlatform(handleObj.pf));

      const desiredSet = new Set(desiredIds);
      for (const id of desiredSet) {
        const w = snap.watchReports.get(id);
        if (!w || w.kind !== "creator") throw new Error(REFUSED.unknownEvent);
        if (!isSteward && !(w.canEditProfile ?? w.canManage)) throw new Error(REFUSED.creatorOrCoord);
      }

      if (isSteward && !isOAuth) {
        await Identities.put(ctx.store, {
          key: cityAccountRecordKey(handleObj.pf, handleObj.handle),
          to: view.did,
          body: {
            pf: handleObj.pf,
            handle: handleObj.handle,
            acct: std.acct,
            ...(handleObj.url ? { url: handleObj.url } : {}),
            ...(std.mode ? { mode: std.mode } : {}),
            trust: "steward",
          },
        });
      }

      const allCreators = [...snap.watchReports.values()].filter((w): w is EchoCreatorWatchView => w.kind === "creator");
      const prevOv = overlayCell.getSnapshot();
      const nextWatches = new Map(prevOv.watches);
      const nextAdded = new Map(prevOv.addedAccounts);
      const nextRemoved = new Set(prevOv.removedAccounts);
      nextRemoved.delete(normKey);
      nextAdded.set(normKey, handleObj);

      let oauthPrimaryId: string | undefined;
      if (isOAuth && existingAcc?.oauthId && isSteward) {
        const pf = handleObj.pf as SocialPlatform;
        const oauthId = existingAcc.oauthId;
        const desiredCreators = desiredIds
          .map((id) => snap.watchReports.get(id))
          .filter((w): w is EchoCreatorWatchView => w?.kind === "creator");
        const primary = desiredCreators.find(
          (w) =>
            w.entityAccounts?.some((a) => a.platform === pf && a.account === oauthId) || !w.entityAccounts?.some((a) => a.platform === pf),
        );
        oauthPrimaryId = primary?.id;
        for (const w of allCreators) {
          const hadOAuth = Boolean(w.entityAccounts?.some((a) => a.platform === pf && a.account === oauthId));
          const shouldHoldOAuth = w.id === oauthPrimaryId;
          if (hadOAuth === shouldHoldOAuth) continue;
          const nextEntityAccounts = shouldHoldOAuth
            ? [...(w.entityAccounts ?? []), { platform: pf, account: oauthId }]
            : (w.entityAccounts ?? []).filter((a) => !(a.platform === pf && a.account === oauthId));
          await ctx.store.write({
            type: SOCIAL_ENTITY_TYPE,
            key: w.entityKey ?? w.id,
            to: view.did,
            body: {
              name: w.title.slice(0, SOCIAL_ENTITY_NAME_MAX),
              since: w.entitySince ?? ctx.clock.now(),
              accounts: nextEntityAccounts.map((a) => ({ platform: a.platform, account: a.account })),
              removed: false,
            },
          });
        }
      }

      for (const w of allCreators) {
        if (!isSteward && !(w.canEditProfile ?? w.canManage)) continue;
        const wantsWatchHandle = desiredSet.has(w.id) && w.id !== oauthPrimaryId;
        const hasWatchHandle = w.handles.some((h) => identityKeyOf(h.pf, h.handle) === normKey && h.sourceKind !== "post");
        const wantsAny = desiredSet.has(w.id);

        if (wantsWatchHandle !== hasWatchHandle) {
          const suppBefore = cleanHandles(w.handles.filter((h) => h.sourceKind !== "post"));
          const suppAfter = wantsWatchHandle
            ? cleanHandles([...suppBefore, handleObj])
            : suppBefore.filter((h) => identityKeyOf(h.pf, h.handle) !== normKey);
          const nextSources = wantsWatchHandle
            ? cleanStrings([...handleChannelsOf([...w.handles, handleObj]), ...w.sources], 24, 30)
            : [...w.sources];
          await Watches.put(ctx.store, {
            key: w.id,
            to: view.did,
            body: {
              kind: "creator",
              title: w.title,
              ...(w.about ? { about: w.about } : {}),
              roleLabel: "Organization",
              handles: suppAfter,
              ...(w.domains.length > 0 ? { domains: [...w.domains] } : {}),
              ...(w.stewards && w.stewards.length > 0 ? { stewards: [...w.stewards] } : {}),
              ...(w.stewardRoles && w.stewardRoles.length > 0 ? { stewardRoles: [...w.stewardRoles] } : {}),
              ...(w.stewardCohort ? { stewardCohort: w.stewardCohort } : {}),
              terms: [...w.terms],
              ...(w.exclude.length > 0 ? { exclude: [...w.exclude] } : {}),
              ...(w.queries.length > 0 ? { queries: [...w.queries] } : {}),
              ...(nextSources.length > 0 ? { sources: nextSources } : {}),
            },
          });
        }

        const nextDisplayHandles = wantsAny
          ? w.handles.some((h) => identityKeyOf(h.pf, h.handle) === normKey)
            ? w.handles
            : [...w.handles, handleObj]
          : w.handles.filter((h) => identityKeyOf(h.pf, h.handle) !== normKey);
        nextWatches.set(w.id, { ...w, handles: nextDisplayHandles });
      }

      overlayCell.set({ ...prevOv, watches: nextWatches, addedAccounts: nextAdded, removedAccounts: nextRemoved });
      await refreshSnapshot(true);
      return { key: normKey, entityIds: [...desiredSet] };
    },

    async removeAccount(accountKey) {
      const city = requireCoordinator();
      const colon = accountKey.indexOf(":");
      if (colon <= 0) throw new Error(REFUSED.badAccount);
      const std = normalizeStoredHandle({ pf: accountKey.slice(0, colon), handle: accountKey.slice(colon + 1) });
      if (!std.pf || !std.handle) throw new Error(REFUSED.badAccount);
      const normKey = identityKeyOf(std.pf, std.handle);
      const snap = echo.getSnapshot();
      const existingAcc = (snap.accounts ?? []).find((a) => a.key === normKey);
      if (existingAcc?.sourceKind === "post") throw new Error(REFUSED.oauthAccount);

      await Identities.put(ctx.store, {
        key: cityAccountRecordKey(std.pf, std.handle),
        to: city,
        body: {
          pf: std.pf,
          handle: existingAcc?.handle ?? std.handle,
          acct: std.acct,
          trust: "steward",
          off: true,
        },
      });

      const prevOv = overlayCell.getSnapshot();
      const nextWatches = new Map(prevOv.watches);
      const nextAdded = new Map(prevOv.addedAccounts);
      const nextRemoved = new Set(prevOv.removedAccounts);
      nextAdded.delete(normKey);
      nextRemoved.add(normKey);

      for (const w of snap.watchReports.values()) {
        if (w.kind !== "creator") continue;
        const had = w.handles.some((h) => identityKeyOf(h.pf, h.handle) === normKey && h.sourceKind !== "post");
        if (!had) continue;
        const suppAfter = cleanHandles(w.handles.filter((h) => h.sourceKind !== "post" && identityKeyOf(h.pf, h.handle) !== normKey));
        await Watches.put(ctx.store, {
          key: w.id,
          to: city,
          body: {
            kind: "creator",
            title: w.title,
            ...(w.about ? { about: w.about } : {}),
            roleLabel: "Organization",
            handles: suppAfter,
            ...(w.domains.length > 0 ? { domains: [...w.domains] } : {}),
            ...(w.stewards && w.stewards.length > 0 ? { stewards: [...w.stewards] } : {}),
            ...(w.stewardRoles && w.stewardRoles.length > 0 ? { stewardRoles: [...w.stewardRoles] } : {}),
            ...(w.stewardCohort ? { stewardCohort: w.stewardCohort } : {}),
            terms: [...w.terms],
            ...(w.exclude.length > 0 ? { exclude: [...w.exclude] } : {}),
            ...(w.queries.length > 0 ? { queries: [...w.queries] } : {}),
            ...(w.sources.length > 0 ? { sources: [...w.sources] } : {}),
          },
        });
        nextWatches.set(w.id, { ...w, handles: w.handles.filter((h) => identityKeyOf(h.pf, h.handle) !== normKey) });
      }

      overlayCell.set({ ...prevOv, watches: nextWatches, addedAccounts: nextAdded, removedAccounts: nextRemoved });
      await refreshSnapshot(true);
    },

    async saveEventStructure(targetId, patch) {
      const w = requireWatchManager(targetId);
      if (w.kind !== "event") throw new Error(REFUSED.hostOrCoord);
      const steps = patch.steps !== undefined ? cleanSteps(patch.steps) : cleanSteps(w.steps);
      const viewpoints = patch.viewpoints !== undefined ? cleanViewpoints(patch.viewpoints) : cleanViewpoints(w.viewpoints);
      if (echo.getSnapshot().reports.has(targetId) && !w.id.startsWith("w-")) {
        await this.saveSeed(targetId, { steps, viewpoints });
        return;
      }
      await Watches.put(ctx.store, {
        key: w.id,
        to: w.polis,
        body: {
          kind: "event",
          title: w.title,
          ...(w.about ? { about: w.about } : {}),
          start: w.start,
          ...(w.end !== null ? { end: w.end } : {}),
          ...(w.eventRef ? { eventRef: w.eventRef } : {}),
          ...(w.place ? { place: w.place } : {}),
          ...(w.speakers.length > 0 ? { speakers: [...w.speakers] } : {}),
          ...(w.cat ? { cat: w.cat } : {}),
          terms: [...w.terms],
          ...(w.exclude.length > 0 ? { exclude: [...w.exclude] } : {}),
          ...(w.queries.length > 0 ? { queries: [...w.queries] } : {}),
          ...(w.sources.length > 0 ? { sources: [...w.sources] } : {}),
          ...(steps.length > 0 ? { steps } : {}),
          ...(viewpoints.length > 0 ? { viewpoints } : {}),
        },
      });
      await refreshSnapshot(true);
    },

    async addLink(targetId, rawUrl, opts?: EchoAddLinkOptions) {
      const view = ctx.city.source.getSnapshot();
      if (!view.me) throw new Error(REFUSED.signIn);
      const effectiveTarget =
        targetId === UNLINKED_ACCOUNT_TARGET ? (requireCoordinator(), UNLINKED_ACCOUNT_TARGET) : requireWatchManager(targetId).id;
      const parsed = parseUrlLocally(rawUrl);
      if (!parsed) throw new Error(REFUSED.badUrl);
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      await svcEcho.call("putlink", {
        target: effectiveTarget,
        url: parsed.url,
        ...(opts?.accountKey ? { accountKey: opts.accountKey } : {}),
        ...(opts?.role ? { role: opts.role } : {}),
        ...(opts?.stance ? { stance: opts.stance } : {}),
        ...(opts?.step ? { step: opts.step.slice(0, 32) } : {}),
        ...(opts?.topic ? { topic: opts.topic.slice(0, 32) } : {}),
        ...(opts?.replyTo ? { replyTo: opts.replyTo.slice(0, 200) } : {}),
      });
      await refreshSnapshot(true);
    },

    async judge(targetId, keys, verdict: EchoVerdict, role?: EchoMentionRole, meta?: EchoJudgeMeta) {
      const w = requireWatchManager(targetId);
      const prevOv = overlayCell.getSnapshot();
      const judgePatches = new Map(prevOv.judgePatches);
      for (const mKey of keys) {
        if (!mKey) continue;
        await Judges.put(ctx.store, {
          key: `${w.id}~${mKey}`,
          to: w.polis,
          body: {
            v: verdict,
            ...(role ? { role } : {}),
            ...(meta?.stance ? { stance: meta.stance } : {}),
            ...(meta?.step ? { step: meta.step.slice(0, 32) } : {}),
            ...(meta?.topic ? { topic: meta.topic.slice(0, 32) } : {}),
            ...(meta?.replyTo ? { replyTo: meta.replyTo.slice(0, 200) } : {}),
          },
        });
        judgePatches.set(`${w.id}~${mKey}`, { v: verdict, ...(role ? { role } : {}), ...(meta ? { meta } : {}) });
      }
      overlayCell.set({ ...prevOv, judgePatches });
      await refreshSnapshot(true);
    },

    async importReelPlays(targetId, items) {
      const w = requireWatchManager(targetId);
      if (w.kind !== "creator" || !items.length || items.length > 100) throw new Error(REFUSED.badReel);
      const now = ctx.clock.now();
      const seen = new Set<string>();
      const validItems: { key: string; plays: number; at: number }[] = [];
      for (const { key, plays, at } of items) {
        if (seen.has(key) || !Number.isSafeInteger(plays) || plays < 0 || !Number.isSafeInteger(at) || at <= 0 || at > now + 60_000)
          throw new Error(REFUSED.badReel);
        seen.add(key);
        const post = w.ownPosts.find((p) => p.key === key && p.pf === "ins");
        if (!post) throw new Error(REFUSED.badReel);
        const parsed = parseUrlLocally(post.url);
        if (
          parsed?.pf !== "ins" ||
          parsed.key !== key ||
          !/^\/(?:[a-zA-Z0-9._]{1,30}\/)?reel\/[a-zA-Z0-9_-]+\/?$/.test(new URL(parsed.url).pathname)
        )
          throw new Error(REFUSED.badReel);
        if (post.at !== undefined && at < post.at) throw new Error(REFUSED.badReel);
        if (post.views !== undefined && at < (post.lastSnapAt ?? 0) && post.views !== plays) throw new Error(REFUSED.badReel);
        if (post.lastSnapAt === at && post.views !== undefined) {
          if (post.views !== plays) throw new Error(REFUSED.badReel);
          continue;
        }
        validItems.push({ key, plays, at });
      }
      if (validItems.length === 0) return 0;
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      const res = await svcEcho.call("importreels", { target: w.id, items: validItems });
      await refreshSnapshot(true);
      return Number(res.updated ?? 0);
    },

    async revisit(targetId) {
      const w = requireWatchManager(targetId);
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      const batch = w.confirmed.slice(0, 20).map((m) => ({ key: m.key, url: m.url, pf: m.pf }));
      if (batch.length === 0) return 0;
      const res = await svcEcho.call("revisit", { target: w.id, items: batch });
      await refreshSnapshot(true);
      return Number(res.updated ?? res.items.length);
    },

    async keep(targetId, keys, hide, credits) {
      if (keys.length !== 1 && (credits.creator || credits.creditText)) throw new Error("Choose a single link to credit.");
      const w = requireWatchManager(targetId);
      const selected = new Set(keys);
      const me = ctx.city.source.getSnapshot().me ?? "";
      const eventField = w.kind === "event" ? (w.eventRef ?? (echo.getSnapshot().reports.has(w.id) ? w.id : undefined)) : undefined;
      const prevOv = overlayCell.getSnapshot();
      const archivedUrls = new Set(prevOv.archivedUrls);
      for (const m of w.confirmed) {
        if (!selected.has(m.key) || m.archived) continue;
        const title = (m.title || m.quote || m.author || m.url).slice(0, 120);
        const itemKey = newKey(ctx.clock.now(), m.url);
        await Materials.put(ctx.store, {
          key: itemKey,
          to: w.polis,
          body: {
            kind: "link",
            title,
            url: m.url,
            ...(eventField ? { event: eventField } : {}),
            ...(m.quote ? { about: m.quote.slice(0, 1000) } : {}),
            ...(m.post ? { from: [m.post.ref] } : {}),
            ...credits,
          },
        });
        if (hide && me) {
          await Hidden.put(ctx.store, { key: ref(me, itemKey), to: w.polis, body: {} });
        }
        archivedUrls.add(m.url);
      }
      overlayCell.set({ ...prevOv, archivedUrls });
      await refreshSnapshot(true);
    },

    async saveNote(targetId, text, credits, from) {
      await localReady;
      const w = requireWatchManager(targetId);
      const cut = text.slice(0, NOTE_MAX);
      const note = { text: cut, ...credits, ...(from?.length ? { from: [...new Set(from)] } : {}) };
      await Notes.put(ctx.data, w.id, note);
      const next = new Map(notesCell.getSnapshot());
      next.set(w.id, note);
      notesCell.set(next);
    },

    async publishNote(targetId, title, text, credits, from) {
      const w = requireWatchManager(targetId);
      const cleanText = text.trim().slice(0, NOTE_MAX);
      if (!cleanText) return;
      const cleanTitle = (title.trim() || `${w.title} · Recap note`).slice(0, 120);
      const itemKey = newKey(ctx.clock.now(), `echo-note:${w.id}`);
      const eventField = w.kind === "event" ? (w.eventRef ?? (echo.getSnapshot().reports.has(w.id) ? w.id : undefined)) : undefined;
      await Materials.put(ctx.store, {
        key: itemKey,
        to: w.polis,
        body: {
          kind: "text",
          title: cleanTitle,
          text: cleanText,
          ...credits,
          ...(from?.length ? { from: [...new Set(from)] } : {}),
          ...(eventField ? { event: eventField } : {}),
        },
      });
      await refreshSnapshot(false);
    },

    async suggest(targetId, terms) {
      const w = requireWatchManager(targetId);
      const snap = echo.getSnapshot();
      const linkedReport = snap.reports.get(targetId);
      if (linkedReport?.event.scope === "link") throw new Error(REFUSED.privateEvent);
      const others = snap.events.filter((e) => e.id !== w.id).map((e) => e.title);
      const ai = ctx["svc.ai"];
      if (!ai) return terms.length > 0 ? [...terms].slice(0, 8) : termsOf(w.title, others);
      const pseudoEvent: EchoEvent = linkedReport?.event ?? {
        id: w.id,
        polis: w.polis,
        host: "",
        hosts: [],
        selfHosted: false,
        title: w.title,
        start: w.kind === "event" ? w.start : ctx.clock.now(),
        end: w.kind === "event" ? w.end : null,
        tz: w.kind === "event" ? w.tz : undefined,
        place: w.kind === "event" ? w.place : "",
        about: w.about,
        scope: "",
        cover: "",
        state: "",
        started: true,
        speakers: w.kind === "event" ? w.speakers : [],
      };
      const messages = suggestPrompt(pseudoEvent, terms, pseudoEvent.speakers, others);
      const answer = await ai.call("chat", { messages, max: 800, think: true });
      const parsed = queriesOf(answer.text);
      return parsed.length > 0 ? parsed : termsOf(w.title, others);
    },

    async listen(eventId, seed, maxCalls) {
      requireCoordinator();
      const r = requireReport(eventId);
      if (r.event.scope === "link") throw new Error(REFUSED.privateEvent);
      await this.saveSeed(eventId, seed);
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      const endMs = r.event.end;
      const res = await svcEcho.call("start", {
        event: r.event.id,
        kind: "event",
        title: r.event.title,
        start: r.event.start,
        ...(endMs !== null ? { end: endMs } : {}),
        ...(r.event.place ? { place: r.event.place } : {}),
        ...(r.event.about ? { about: r.event.about.slice(0, 500) } : {}),
        ...(r.event.speakers.length > 0 ? { speakers: [...r.event.speakers] } : {}),
        terms: seed.tags.length > 0 ? [...seed.tags] : [r.event.title],
        ...(seed.exclude && seed.exclude.length > 0 ? { exclude: [...seed.exclude] } : {}),
        accounts: [...seed.accounts],
        links: [...seed.links],
        queries: [...seed.queries],
        channels: seed.sources.length > 0 ? [...seed.sources] : [...DEFAULT_SOURCES],
        max: Math.max(1, Math.min(200, Math.round(maxCalls))),
      });
      upsertJob(parseJobView(res.job));
    },

    async listenWatch(watchId, maxCalls) {
      if (watchId === UNLINKED_ACCOUNT_TARGET) {
        requireCoordinator();
        const svcEcho = ctx["svc.echo"];
        if (!svcEcho) throw new Error(REFUSED.noService);
        const snap = echo.getSnapshot();
        const unlinked = (snap.accounts ?? []).filter((a) => !(a.entityIds && a.entityIds.length > 0) && !a.watchId);
        const channels = [...new Set([...handleChannelsOf(unlinked), ...DEFAULT_SOURCES])];
        const res = await svcEcho.call("start", {
          event: UNLINKED_ACCOUNT_TARGET,
          kind: "creator",
          title: snap.city?.name || "Zuzalu",
          start: 0,
          terms: unlinked
            .map((a) => a.handle)
            .filter((h) => !h.startsWith("biz-"))
            .slice(0, 12),
          accounts: unlinked.map((a) => `${a.pf}:${a.handle}`),
          links: unlinked.map((a) => a.url ?? "").filter(Boolean),
          queries: [],
          channels,
          max: Math.max(1, Math.min(200, Math.round(maxCalls))),
        });
        upsertJob(parseJobView(res.job));
        return;
      }
      const view = ctx.city.source.getSnapshot();
      const w = view.roles.includes("coordinator") ? requireWatch(watchId) : requireWatchManager(watchId);
      const linkedRef = w.kind === "event" ? (w.eventRef ?? w.id) : w.id;
      const linkedReport = echo.getSnapshot().reports.get(linkedRef);
      if (linkedReport?.event.scope === "link") throw new Error(REFUSED.privateEvent);
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      const res =
        w.kind === "event"
          ? await svcEcho.call("start", {
              event: w.id,
              kind: "event",
              title: w.title,
              start: w.start,
              ...(w.end !== null ? { end: w.end } : {}),
              ...(w.place ? { place: w.place } : {}),
              ...(w.about ? { about: w.about.slice(0, 500) } : {}),
              ...(w.speakers.length > 0 ? { speakers: [...w.speakers] } : {}),
              terms: w.terms.length > 0 ? [...w.terms] : [w.title],
              ...(w.exclude.length > 0 ? { exclude: [...w.exclude] } : {}),
              accounts: [...w.accounts],
              links: [...w.links],
              queries: [...w.queries],
              channels: sourcesOf(w.sources),
              max: Math.max(1, Math.min(200, Math.round(maxCalls))),
            })
          : await svcEcho.call("start", {
              event: w.id,
              kind: "creator",
              title: w.title,
              start: 0,
              ...(w.about ? { about: w.about.slice(0, 500) } : {}),
              terms: w.terms.length > 0 ? [...w.terms] : [w.title],
              ...(w.exclude.length > 0 ? { exclude: [...w.exclude] } : {}),
              accounts: w.handles.map((h) => `${h.pf}:${h.handle}`),
              ...(w.domains.length > 0 ? { domains: [...w.domains] } : {}),
              links: w.handles
                .filter((h) => h.mode !== "link_only")
                .map((h) => h.url ?? "")
                .filter(Boolean),
              queries: [...w.queries],
              channels: [...new Set([...handleChannelsOf(w.handles), ...sourcesOf(w.sources)])],
              max: Math.max(1, Math.min(200, Math.round(maxCalls))),
            });
      upsertJob(parseJobView(res.job));
    },

    async stop(targetId) {
      const view = ctx.city.source.getSnapshot();
      if (!view.roles.includes("coordinator")) requireWatchManager(targetId);
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      const res = await svcEcho.call("stop", { event: targetId });
      upsertJob(parseJobView(res.job));
    },

    async refreshService() {
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) return;
      try {
        const st = await svcEcho.call("state", {});
        const parsed = parseServiceState(st);
        if (parsed) serviceCell.set(parsed);
      } catch {}
      await refreshSnapshot(false);
    },

    async setProviderKey(providerName, key) {
      requireCoordinator();
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      await svcEcho.call("key", { provider: providerName, key });
      const st = await svcEcho.call("state", {});
      const parsed = parseServiceState(st);
      if (parsed) serviceCell.set(parsed);
      await refreshSnapshot(false);
    },

    async saveCaps(run, month) {
      requireCoordinator();
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      await svcEcho.call("caps", { run: Math.round(run), month: Math.round(month) });
      const st = await svcEcho.call("state", {});
      const parsed = parseServiceState(st);
      if (parsed) serviceCell.set(parsed);
      await refreshSnapshot(false);
    },
  };

  const commands = echoCommands({
    refused: REFUSED,
    async readEcho() {
      await localReady;
      return echo.getSnapshot();
    },
    async readPref() {
      await localReady;
      return pref.getSnapshot();
    },
    ...coreOps,
  });

  return {
    sources: { echo, pref, recap },
    domainGraph,
    commands,
    pollJob,
  };
}
