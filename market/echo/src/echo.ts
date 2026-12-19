import {
  type AppContext,
  articleWorkGroupKey,
  cell,
  checkedIn,
  creatorMatches,
  type DomainCalendarSnap,
  derive,
  domainCalendarOf,
  evalPersonCohort,
  foldCohorts,
  type Happening,
  Hidden,
  hostsOf,
  type Item,
  isCreditUrl,
  type Material,
  Materials,
  newKey,
  type PAGE_SERVICES,
  ref,
  resolveCardContacts,
  resolveCityDid,
  reviewersOf,
  sameData,
  localReady as unitReady,
} from "@pol/app-kit";
import { ECHO_CHANNELS, type EchoChannelId, type EchoProviderId } from "@pol/contract/svc/echo";
import { type EchoCommandOps, echoCommands } from "./commands.ts";
import {
  deriveEchoFollowup,
  derivePeopleGraph,
  discoverUntrackedPostAccounts,
  EMPTY_SENTIMENT,
  liveSummaryOf,
  sentimentSummaryOf,
} from "./followup.ts";
import {
  identityKeyOf,
  isPlatformQuery,
  isPublicPlatformHost,
  normalizeAccountInput,
  normalizeStoredHandle,
  toAcctUri,
} from "./identity.ts";
import {
  categoryBandOf,
  cityRipplesOf,
  creatorWorksAndDualOf,
  dayOf,
  foldMentionsForEvent,
  foldMentionsForTarget,
  headlineOf,
  outwardSummaryOf,
  periodSummaryOf,
  platformStatsOf,
  resolveEventStructure,
  retainMetrics,
  timelineAndSpikes,
  turnoutOf,
} from "./metrics.ts";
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
  type EchoIdentityInput,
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
  type EchoUntrackedEvent,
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
  type IdentityBody,
  Judges,
  type LocalNote,
  type MentionBody,
  Mentions,
  Notes,
  Prefs,
  type ProcessStepBody,
  parseUrlLocally,
  postText,
  Seeds,
  type SnapBody,
  type ViewpointBody,
  type WatchBody,
  Watches,
} from "./records.ts";
import { echoUnit } from "./units.ts";

type Ctx = AppContext<
  (typeof PAGE_SERVICES)[number] | "data",
  "svc.echo" | "svc.link" | "svc.ai" | "domain.events" | "domain.card" | "domain.who"
>;

interface LinkFacts {
  readonly at?: number;
  readonly author?: string;
  readonly title?: string;
  readonly quote?: string;
  readonly snap?: SnapBody;
}

export const REFUSED = {
  signIn: "Sign in as a resident of this city to add a link.",
  resident: "Only residents of this city can add Echo links.",
  hostOrCoord: "Only this event’s hosts or this city’s coordinators can do this.",
  creatorOrCoord: "Only this city’s coordinators or the creator linked to this account can do this.",
  coordinator: "Only this city’s coordinators can do this.",
  badUrl: "Enter a link that starts with http:// or https://.",
  badTitle: "Enter a name to track.",
  badReel: "Choose confirmed Instagram Reels and use current play counts.",
  privateEvent: "Private events open only to people with the link aren’t searched on the web.",
  noService: "Echo search isn’t turned on in this city.",
  noAi: "AI isn’t turned on in this city.",
  unknownEvent: "Couldn’t find this event.",
} as const;

const DEFAULT_SOURCES = ["hn", "github", "mastodon"] as const;
const LEGACY_DEFAULT_SOURCES = ["bsky", "hn", "github", "mastodon", "reddit"];

function sourcesOf(saved: readonly string[]): string[] {
  const legacy = saved.length === LEGACY_DEFAULT_SOURCES.length && LEGACY_DEFAULT_SOURCES.every((id) => saved.includes(id));
  return saved.length === 0 || legacy ? [...DEFAULT_SOURCES] : [...saved];
}
const ECHO_CHANNEL_SET: ReadonlySet<string> = new Set(ECHO_CHANNELS);

function handleChannelsOf(handles: readonly { readonly pf: string }[]): string[] {
  return [...new Set(handles.map((h) => h.pf.toLowerCase()).filter((pf) => ECHO_CHANNEL_SET.has(pf)))];
}

const EMPTY_SEED: EchoSeed = {
  cat: "",
  tags: [],
  exclude: [],
  accounts: [],
  links: [],
  queries: [],
  sources: [...DEFAULT_SOURCES],
};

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

const EMPTY: Echo = {
  loaded: false,
  city: null,
  me: undefined,
  viewerRole: "visitor",
  steward: false,
  aiAvailable: false,
  echoServiceAvailable: false,
  events: [],
  myEvents: [],
  untrackedEvents: [],
  residents: [],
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

const json = (x: unknown): string => JSON.stringify(x, (_k, v: unknown) => (v instanceof Map ? [...v] : v));
const same = (a: unknown, b: unknown): boolean => json(a) === json(b);
const keepRef = <T>(was: T, next: T): T => (same(was, next) ? was : next);

function keptMap<V>(was: ReadonlyMap<string, V>, next: ReadonlyMap<string, V>): ReadonlyMap<string, V> {
  const out = new Map<string, V>();
  let changed = was.size !== next.size;
  const before = [...was.keys()];
  let i = 0;
  for (const [key, value] of next) {
    const old = was.get(key);
    const kept = old !== undefined && same(old, value) ? old : value;
    if (kept !== old || before[i] !== key) changed = true;
    out.set(key, kept);
    i += 1;
  }
  return changed ? out : was;
}

function kept(was: Echo, next: Echo): Echo {
  const out: Echo = {
    ...(next.loaded !== undefined ? { loaded: next.loaded } : {}),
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
    covers: keepRef(was.covers, next.covers),
    service: keepRef(was.service, next.service),
    jobs: keptMap(was.jobs, next.jobs),
    ...(next.accounts !== undefined ? { accounts: keepRef(was.accounts ?? [], next.accounts) } : {}),
    ...(next.contents !== undefined ? { contents: keepRef(was.contents ?? [], next.contents) } : {}),
    ...(next.topics !== undefined ? { topics: keepRef(was.topics ?? [], next.topics) } : {}),
    ...(next.people !== undefined ? { people: keepRef(was.people ?? [], next.people) } : {}),
    ...(next.sentiment !== undefined ? { sentiment: keepRef(was.sentiment ?? EMPTY_SENTIMENT, next.sentiment) } : {}),
    ...(next.discoveredAccounts !== undefined
      ? { discoveredAccounts: keepRef(was.discoveredAccounts ?? [], next.discoveredAccounts) }
      : {}),
  };
  return (Object.keys(out) as (keyof Echo)[]).every((k) => out[k] === was[k]) ? was : out;
}

function coverOf(h: Happening, pictures: ReadonlyMap<string, EchoCover>): EchoCover | undefined {
  const file = (h.body as { coverFile?: unknown }).coverFile;
  if (file !== null && typeof file === "object") {
    const blob = file as { $type?: unknown; ref?: unknown; mime?: unknown };
    if (blob.$type === "blob" && blob.ref !== null && blob.ref !== undefined && typeof blob.mime === "string") {
      return { cid: String(blob.ref), type: blob.mime };
    }
  }
  return h.body.cover ? pictures.get(h.body.cover) : undefined;
}

function eventOf(
  h: Happening,
  city: string,
  hosts: readonly string[],
  coordinators: ReadonlySet<string>,
  now: number,
  cover = "",
): EchoEvent {
  const speakers = [...new Set((h.body.agenda ?? []).map((a) => a.who.trim().slice(0, 40)).filter((x) => x !== ""))].slice(0, 8);
  return {
    id: h.ref,
    polis: city,
    host: h.host,
    hosts,
    selfHosted: !coordinators.has(h.host),
    title: h.body.title,
    start: h.body.start,
    end: h.body.end > h.body.start ? h.body.end : null,
    tz: h.body.tz,
    place: h.body.place,
    about: h.body.about,
    scope: h.body.scope === "link" ? "link" : "",
    cover,
    state:
      h.body.cancelled || h.body.state === "cancelled"
        ? "cancelled"
        : h.body.state === "live" || h.body.state === "ended"
          ? h.body.state
          : "",
    started: h.body.start <= now,
    speakers,
  };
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

function parseServiceState(raw: Record<string, unknown>): EchoServiceView {
  const rawCh = Array.isArray(raw.channels) ? raw.channels : [];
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
  const rawProv = Array.isArray(raw.providers) ? raw.providers : [];
  const providers: EchoProviderStatus[] = [];
  for (const x of rawProv) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    const id = String(o.id ?? "") as EchoProviderId;
    const status = o.status === "ok" || o.status === "invalid" ? o.status : "missing";
    const from = o.from === "city" || o.from === "host" ? o.from : "";
    providers.push({ id, status, from });
  }
  const capsObj = raw.caps && typeof raw.caps === "object" ? (raw.caps as Record<string, unknown>) : {};
  const usageObj = raw.usage && typeof raw.usage === "object" ? (raw.usage as Record<string, unknown>) : {};
  return {
    channels,
    providers,
    ...(Array.isArray(raw.audiences) ? { audiences: raw.audiences.flatMap(parseAccountAudience) } : {}),
    ...(Array.isArray(raw.sync) ? { sync: raw.sync.flatMap(parseAccountSync) } : {}),
    caps: {
      run: Number(capsObj.run ?? 40),
      month: Number(capsObj.month ?? 400),
    },
    usage: {
      month: String(usageObj.month ?? ""),
      calls: Number(usageObj.calls ?? 0),
    },
  };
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
      ...(typeof c.why === "string" && c.why ? { why: c.why } : {}),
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
    ...(typeof o.error === "string" && o.error ? { error: o.error } : {}),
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
    out.push({
      id,
      stance: vp.stance,
      title,
      ...(desc ? { desc } : {}),
    });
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

function recapNote(value: LocalNote | undefined) {
  if (!value) return { note: "" };
  const { text, ...noteCredits } = value;
  return { note: text, noteCredits };
}

export function echoOf(ctx: Ctx): EchoModel {
  const cityDid = ctx.city.now().did;
  const sharedCalendar = domainCalendarOf(ctx["domain.events"]);
  const calendarSource = sharedCalendar ?? cell<DomainCalendarSnap>({ ready: true, happenings: [] });
  const slice = ctx.projections.register(echoUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  const pref = cell<EchoPref>({ period: "30d", sort: "start", intro: false });
  const notesCell = cell<ReadonlyMap<string, LocalNote>>(new Map());
  const serviceCell = cell<EchoServiceView | null>(null);
  const jobsCell = cell<ReadonlyMap<string, EchoJobView>>(new Map());

  const localReady = Promise.all([Prefs.list(ctx.data), Notes.list(ctx.data)])
    .then(([prefs, notes]) => {
      const chosen = prefs.find((p) => p.key === cityDid)?.value;
      if (chosen) {
        pref.set(
          keepRef(pref.getSnapshot(), {
            period: chosen.period ?? "30d",
            sort: chosen.sort ?? "start",
            intro: chosen.intro ?? false,
          }),
        );
      }
      notesCell.set(new Map(notes.map((n) => [n.key, n.value])));
    })
    .catch(() => undefined);

  let siblingTitles: ReadonlyMap<string, string> = new Map();
  let last: Echo = EMPTY;

  const echo = derive(
    [slice, slice.status, ctx.city.source, notesCell, serviceCell, jobsCell, calendarSource],
    (data, status, view, noteOf, svcState, jobs, cal): Echo => {
      if (!status.ready || (sharedCalendar !== undefined && !cal.ready)) return last;
      const to = view.did;
      const now = ctx.clock.now();
      const zone = ctx.clock.zone();
      const me = view.me;
      const residents = new Set(view.residents);
      const coordinators = new Set(view.holders.coordinator);
      const reviewers = reviewersOf(view);
      const isSteward = me !== undefined && view.roles.includes("coordinator");

      const gardenHandleByDid = new Map<string, string>();
      for (const gn of [...data.gardenNames].sort((a, b) => a.at - b.at)) {
        const by = resolveCityDid(view, gn.by);
        if (residents.has(by)) gardenHandleByDid.set(by, gn.key);
      }

      const allCalendar = sharedCalendar ? cal.happenings : data.calendar(view);
      const standingOn = allCalendar.filter((h) => h.standing === "on").sort((a, b) => b.body.start - a.body.start);

      const postNotes = data.visiblePosts(view, allCalendar);
      const archiveItems = data.archive(view);
      const archiveFiles = data.archiveFiles(view);
      const archiveDecks = data.archiveDecks(view);
      const archiveArticles = data.archiveArticles(view);
      const byEventArchiveNotes = new Map<string, { ref: string; kind: Material["kind"]; url?: string; at: number }[]>();
      const allCityArchivedUrls = new Set<string>();
      for (const item of archiveItems) {
        if (item.body.kind === "link" && item.body.url) {
          const p = parseUrlLocally(item.body.url);
          allCityArchivedUrls.add(p ? p.url : item.body.url.trim());
        }
        if (!item.body.event) continue;
        const arr = byEventArchiveNotes.get(item.body.event) ?? [];
        arr.push({
          ref: ref(item.by, item.key),
          kind: item.body.kind,
          ...(item.body.url ? { url: item.body.url } : {}),
          at: item.at,
        });
        byEventArchiveNotes.set(item.body.event, arr);
      }
      const byEventArchiveFiles = new Map<string, { ref: string; at: number }[]>();
      for (const f of archiveFiles) {
        if (!f.body.event) continue;
        const arr = byEventArchiveFiles.get(f.body.event) ?? [];
        arr.push({ ref: ref(f.by, f.key), at: f.at });
        byEventArchiveFiles.set(f.body.event, arr);
      }
      const takeEventByRef = new Map<string, string>();
      for (const t of data.takes) {
        if (t.body.event) takeEventByRef.set(ref(t.by, t.key), t.body.event);
      }
      const deckEventByRef = new Map<string, string>();
      const byEventArchiveDecks = new Map<string, { ref: string; title?: string; at: number }[]>();
      for (const d of archiveDecks) {
        const dRef = ref(d.by, d.key);
        const evRef = d.body.event || (d.body.take ? takeEventByRef.get(d.body.take) : undefined);
        if (!evRef) continue;
        deckEventByRef.set(dRef, evRef);
        const arr = byEventArchiveDecks.get(evRef) ?? [];
        arr.push({ ref: dRef, ...(d.body.title ? { title: d.body.title } : {}), at: d.at });
        byEventArchiveDecks.set(evRef, arr);
      }
      const byEventArticleGroups = new Map<string, Map<string, { workKey: string; refs: string[]; title?: string; at: number }>>();
      for (const a of archiveArticles) {
        if (a.by === to && a.body.lang === "" && !a.body.title && !a.body.kind && !a.body.work && a.key.endsWith("-orig")) continue;
        const evRef = a.body.event || (a.body.deck ? deckEventByRef.get(a.body.deck) : undefined);
        if (!evRef) continue;
        const workKey = articleWorkGroupKey(a);
        const aRef = ref(a.by, a.key);
        let groups = byEventArticleGroups.get(evRef);
        if (!groups) {
          groups = new Map();
          byEventArticleGroups.set(evRef, groups);
        }
        const existing = groups.get(workKey);
        if (existing) {
          existing.refs.push(aRef);
          if (!existing.title && a.body.title) existing.title = a.body.title;
          if (a.at < existing.at) existing.at = a.at;
        } else {
          groups.set(workKey, {
            workKey,
            refs: [aRef],
            ...(a.body.title ? { title: a.body.title } : {}),
            at: a.at,
          });
        }
      }

      const pictures = new Map(
        data.files.filter((f) => f.body.kind === "image").map((f) => [ref(f.by, f.key), { cid: f.body.file.cid, type: f.body.file.type }]),
      );
      const eventItemsByRef = new Map(data.events.map((x) => [ref(x.by, x.key), x]));
      const evHostsByRef = new Map<string, readonly string[]>();

      const covers = new Map<string, EchoCover>();
      const triggeredEventIds = new Set<string>();
      const prelimReports: {
        h: Happening;
        event: EchoEvent;
        canManage: boolean;
        seed: EchoSeed;
        turnout: EchoEventReport["turnout"];
        city: EchoEventReport["city"];
        steps: readonly EchoProcessStep[];
        viewpoints: readonly EchoViewpoint[];
        platformStats: EchoEventReport["platformStats"];
        mentions: EchoEventReport["mentions"];
        confirmed: EchoEventReport["confirmed"];
        pending: EchoEventReport["pending"];
        excluded: readonly EchoEventReport["mentions"][number][];
        excludedCount: number;
        outward: EchoEventReport["outward"];
        timeline: EchoEventReport["timeline"];
        before7Count: number;
        after30Count: number;
        spikes: EchoEventReport["spikes"];
        ageDays: number;
      }[] = [];

      let hostsAnyEvent = false;

      for (const h of standingOn) {
        const cover = coverOf(h, pictures);
        if (cover) covers.set(h.ref, cover);
        const evItem = eventItemsByRef.get(h.ref);
        const hostTurns = evItem ? hostsOf(evItem, data.hosts, reviewers, undefined, undefined, view.seatDids) : undefined;
        const evHosts = [
          ...new Set((hostTurns ? (hostTurns.at(-1)?.hosts ?? [h.host]) : (h.hosts ?? [h.host])).map((d) => resolveCityDid(view, d))),
        ];
        evHostsByRef.set(h.ref, evHosts);
        const managers = new Set([...evHosts, ...coordinators]);
        const canManage = me !== undefined && managers.has(me);
        if (me !== undefined && evHosts.includes(me)) hostsAnyEvent = true;

        const ev = eventOf(h, to, evHosts, coordinators, now, cover?.cid ?? "");

        const validSeeds = data.seeds.filter((s) => s.key === h.ref && managers.has(s.by)).sort((a, b) => a.at - b.at);
        const latestSeed = validSeeds.at(-1)?.body;
        const legacyPlan = data.plans
          .filter((p) => p.key === h.ref && coordinators.has(p.by))
          .sort((a, b) => a.at - b.at)
          .at(-1)?.body;
        const legacyCat = data.cats
          .filter((c) => c.key === h.ref && coordinators.has(c.by))
          .sort((a, b) => a.at - b.at)
          .at(-1)?.body;

        const seed: EchoSeed = {
          cat: latestSeed?.cat ?? legacyCat?.cat ?? legacyPlan?.cat ?? "",
          tags: latestSeed?.tags ?? legacyPlan?.terms ?? EMPTY_SEED.tags,
          exclude: latestSeed?.exclude ?? [],
          accounts: latestSeed?.accounts ?? legacyPlan?.accounts ?? EMPTY_SEED.accounts,
          links: latestSeed?.links ?? legacyPlan?.links ?? EMPTY_SEED.links,
          queries: latestSeed?.queries ?? legacyPlan?.queries ?? EMPTY_SEED.queries,
          sources: latestSeed?.sources ?? legacyPlan?.sources ?? EMPTY_SEED.sources,
          ...(latestSeed?.steps ? { steps: latestSeed.steps } : {}),
          ...(latestSeed?.viewpoints ? { viewpoints: latestSeed.viewpoints } : {}),
        };

        const evJoins = data.joins.filter((j) => j.key === h.ref);
        const evChecks =
          evItem && hostTurns
            ? [...checkedIn(evItem, data.seen, hostTurns, view).values()].map((x) => ({
                who: x.body.who,
                how: x.body.how,
              }))
            : h.seen.map((who) => ({ who }));
        const turnout = turnoutOf(ev.start, evJoins, evChecks, zone);

        const moderators = new Set([...evHosts, ...(h.body.mods ?? []).map((m) => resolveCityDid(view, m)), ...reviewers]);
        const computedCity = cityRipplesOf(ev, {
          residents,
          moderators,
          gardenHandleByDid,
          liveSays: data.liveSays,
          liveLeans: data.liveLeans,
          liveHides: data.liveHides,
          takes: data.takes,
          archiveNotes: byEventArchiveNotes.get(h.ref) ?? [],
          archiveFiles: byEventArchiveFiles.get(h.ref) ?? [],
          archiveDecks: byEventArchiveDecks.get(h.ref) ?? [],
          archiveArticles: [...(byEventArticleGroups.get(h.ref)?.values() ?? [])],
          arcComments: data.arcComments,
          arcConnects: data.arcConnects,
          sitePages: data.sitePages,
          postNotes,
        });

        const rawMentions = foldMentionsForEvent({
          cityDid: to,
          event: ev,
          zone,
          seed,
          managers,
          mentions: data.mentions,
          judges: data.judges,
          archivedUrls: computedCity.archivedUrls,
          postReceipts: computedCity.postReceipts,
        });

        const rawConfirmed = rawMentions.filter((m) => m.verdict === "y");
        const pending = rawMentions.filter((m) => m.verdict === "u");
        const excluded = rawMentions.filter((m) => m.verdict === "n");

        const hostDraft = data.drafts
          .filter((d) => d.key === h.ref && (d.by === to || managers.has(d.by)))
          .sort((a, b) => a.at - b.at)
          .at(-1)?.body;

        const structured = resolveEventStructure(rawConfirmed, seed.steps, seed.viewpoints, hostDraft, ev.start, zone);
        const confirmedByKey = new Map(structured.confirmed.map((m) => [m.key, m]));
        const mentions = rawMentions.map((m) => confirmedByKey.get(m.key) ?? m);
        if (
          latestSeed !== undefined ||
          legacyPlan !== undefined ||
          legacyCat !== undefined ||
          hostDraft !== undefined ||
          mentions.length > 0 ||
          jobs.has(h.ref)
        ) {
          triggeredEventIds.add(h.ref);
        }

        const outward = outwardSummaryOf(mentions);
        const ageDays = dayOf(now, ev.start, zone);
        const { timeline, before7Count, after30Count, spikes } = timelineAndSpikes(
          ev.start,
          ageDays,
          zone,
          structured.confirmed,
          computedCity.timestamps,
        );
        const platformStats = platformStatsOf(structured.confirmed, false);

        prelimReports.push({
          h,
          event: ev,
          canManage,
          seed,
          turnout,
          city: computedCity.ripples,
          steps: structured.steps,
          viewpoints: structured.viewpoints,
          platformStats,
          mentions,
          confirmed: structured.confirmed,
          pending,
          excluded,
          excludedCount: excluded.length,
          outward,
          timeline,
          before7Count,
          after30Count,
          spikes,
          ageDays,
        });
      }

      const maturePeers = prelimReports
        .filter((p) => p.event.started && p.ageDays >= 7)
        .map((p) => ({
          id: p.event.id,
          cat: p.seed.cat,
          came: p.turnout.came,
          cityTotal: p.city.total,
          mentions7d: p.outward.mentions7d,
        }));

      const reports = new Map<string, EchoEventReport>();
      const categoriesSet = new Set<string>();
      for (const p of prelimReports) {
        if (p.seed.cat) categoriesSet.add(p.seed.cat);
        const band = categoryBandOf({ id: p.event.id, cat: p.seed.cat }, maturePeers);
        const headline = headlineOf(p.event.started, p.turnout, p.city, p.outward);
        reports.set(p.event.id, {
          event: p.event,
          canManage: p.canManage,
          seed: p.seed,
          turnout: p.turnout,
          city: p.city,
          steps: p.steps,
          viewpoints: p.viewpoints,
          ...(p.platformStats ? { platformStats: p.platformStats } : {}),
          mentions: p.mentions,
          confirmed: p.confirmed,
          pending: p.pending,
          excluded: p.excluded,
          excludedCount: p.excludedCount,
          outward: p.outward,
          timeline: p.timeline,
          before7Count: p.before7Count,
          after30Count: p.after30Count,
          spikes: p.spikes,
          band,
          headline,
          ...recapNote(noteOf.get(p.event.id)),
          ageDays: p.ageDays,
          sentiment: sentimentSummaryOf(p.confirmed.filter((m) => m.role !== "own")),
          liveSummary: liveSummaryOf(p.confirmed, p.viewpoints),
        });
      }

      const watchReports = new Map<string, EchoWatchView>();
      const watchSummaries: EchoWatchSummary[] = [];
      const coveredEventRefs = new Set<string>();

      const cohortsFolded = foldCohorts(view, {
        badges: data.badgeDefs,
        grants: data.badgeGrants,
        cohorts: data.cohortDefs,
        events: allCalendar,
        now,
      });
      const badgeOptions = cohortsFolded.badges.map((b) => ({ id: `badge:${b.slug}`, title: b.title }));

      const cardNameByDid = new Map<string, string>();
      const cardAccountsByDid = new Map<string, EchoCreatorHandle[]>();
      const latestCardByDid = new Map<string, (typeof data.siteCards)[number]>();
      for (const c of [...data.siteCards].sort((a, b) => a.at - b.at)) {
        const by = resolveCityDid(view, c.by);
        if (!residents.has(by) && !coordinators.has(by)) continue;
        if (c.key === "main" || !latestCardByDid.has(by)) latestCardByDid.set(by, c);
      }
      for (const [did, c] of latestCardByDid) {
        if (c.body.name?.trim()) cardNameByDid.set(did, c.body.name.trim());
        const handles: EchoCreatorHandle[] = [];
        const seenKeys = new Set<string>();
        for (const contact of resolveCardContacts(c.body.links)) {
          let norm: ReturnType<typeof normalizeAccountInput> | undefined;
          if (contact.mode === "open") {
            norm = normalizeAccountInput(contact.href);
          } else if (contact.mode === "copy" && (contact.kind === "x" || contact.kind === "github" || contact.kind === "telegram")) {
            norm = normalizeAccountInput(`${contact.kind}:${contact.value}`);
          }
          const nh = norm?.handle;
          if (!nh || nh.pf === "web") continue;
          const k = identityKeyOf(nh.pf, nh.handle);
          if (seenKeys.has(k)) continue;
          seenKeys.add(k);
          handles.push({ ...nh, trust: "self" });
        }
        if (handles.length > 0) cardAccountsByDid.set(did, handles);
      }

      const identitiesByKey = new Map<string, Item<IdentityBody>[]>();
      for (const idItem of data.identities) {
        const by = resolveCityDid(view, idItem.by);
        if (by !== to && !coordinators.has(by) && !residents.has(by)) continue;
        const list = identitiesByKey.get(idItem.key) ?? [];
        list.push(idItem);
        identitiesByKey.set(idItem.key, list);
      }
      const explicitIdentities: {
        readonly pf: string;
        readonly handle: string;
        readonly acct: string;
        readonly id?: string;
        readonly url?: string;
        readonly actorDid?: string;
        readonly actorName?: string;
        readonly trust: "self" | "steward" | "observed";
      }[] = [];
      for (const records of identitiesByKey.values()) {
        const sorted = [...records].sort((a, b) => a.at - b.at);
        const hasAuthoritative = sorted.some((r) => {
          const by = resolveCityDid(view, r.by);
          const actor = r.body.actorDid ? resolveCityDid(view, r.body.actorDid) : undefined;
          return by === to || coordinators.has(by) || (actor !== undefined && actor === by);
        });
        const candidates = hasAuthoritative
          ? sorted.filter((r) => {
              const by = resolveCityDid(view, r.by);
              const actor = r.body.actorDid ? resolveCityDid(view, r.body.actorDid) : undefined;
              return by === to || coordinators.has(by) || (actor !== undefined && actor === by);
            })
          : sorted;
        const latestId = candidates.at(-1);
        if (!latestId || latestId.body.off === true) continue;
        const by = resolveCityDid(view, latestId.by);
        const actorDid = latestId.body.actorDid ? resolveCityDid(view, latestId.body.actorDid) : undefined;
        const std = normalizeStoredHandle(latestId.body);
        explicitIdentities.push({
          pf: std.pf,
          handle: std.handle,
          acct: std.acct ?? toAcctUri(std.pf, std.handle),
          ...(std.id ? { id: std.id } : {}),
          ...(std.url ? { url: std.url } : {}),
          ...(actorDid ? { actorDid } : {}),
          ...(latestId.body.actorName ? { actorName: latestId.body.actorName } : {}),
          trust: actorDid !== undefined && actorDid === by ? "self" : "steward",
        });
      }

      const curators = new Set(view.holders.curator);
      const inviters = new Set(view.holders.inviter);
      const allKnownPeopleDids = new Set([...residents, ...coordinators, ...curators, ...inviters]);
      const rolesByDid = new Map<string, readonly string[]>();
      for (const did of allKnownPeopleDids) {
        const rs: string[] = [];
        if (coordinators.has(did)) rs.push("coordinator");
        if (curators.has(did)) rs.push("curator");
        if (inviters.has(did)) rs.push("inviter");
        if (residents.has(did)) rs.push("resident");
        for (const b of cohortsFolded.badges) {
          if (evalPersonCohort({ op: "atom", id: `badge:${b.slug}` }, cohortsFolded, did)) {
            rs.push(`badge:${b.slug}`);
          }
        }
        rolesByDid.set(did, rs);
      }

      const personMatchesRole = (did: string, roleToken: string): boolean => {
        const trimmed = roleToken.trim();
        if (!trimmed) return false;
        const clean = trimmed.replace(/^city:/, "");
        if (clean === "coordinator") return coordinators.has(did);
        if (clean === "curator") return curators.has(did);
        if (clean === "inviter") return inviters.has(did);
        if (clean === "builder") return coordinators.has(did) || curators.has(did) || inviters.has(did);
        if (clean === "resident") return residents.has(did);
        if (trimmed.startsWith("badge:")) {
          return evalPersonCohort({ op: "atom", id: `badge:${trimmed.slice(6)}` }, cohortsFolded, did);
        }
        if (trimmed.startsWith("cohort:")) {
          return evalPersonCohort({ op: "ref", cohort: trimmed.slice(7) }, cohortsFolded, did);
        }
        return false;
      };

      const watchesByKey = new Map<string, Item<WatchBody>[]>();
      for (const w of data.watches) {
        const list = watchesByKey.get(w.key) ?? [];
        list.push(w);
        watchesByKey.set(w.key, list);
      }

      for (const [watchKey, rawRecords] of watchesByKey) {
        const isAuthorizedSigner = (item: Item<WatchBody>): boolean => {
          const by = resolveCityDid(view, item.by);
          if (coordinators.has(by)) return true;
          if (item.body.kind === "event") {
            const linkedHosts = item.body.eventRef ? (evHostsByRef.get(item.body.eventRef) ?? []) : [];
            return linkedHosts.includes(by);
          }
          const targetDid = item.body.did ? resolveCityDid(view, item.body.did) : undefined;
          return residents.has(by) && (targetDid === undefined || targetDid === by);
        };

        const valid = rawRecords.filter(isAuthorizedSigner).sort((a, b) => a.at - b.at);
        const first = valid[0];
        if (!first) continue;

        const ownerDid = resolveCityDid(view, first.by);
        const scoped = valid.filter((item) => {
          const by = resolveCityDid(view, item.by);
          if (coordinators.has(by)) return true;
          if (first.body.kind === "creator") {
            if (item.body.kind !== "creator") return false;
            const firstTarget = first.body.did ? resolveCityDid(view, first.body.did) : undefined;
            const itemTarget = item.body.did ? resolveCityDid(view, item.body.did) : undefined;
            if (itemTarget !== undefined && itemTarget !== firstTarget && itemTarget !== by) return false;
            return by === ownerDid || (firstTarget !== undefined && by === firstTarget);
          }
          const linkedRef = first.body.eventRef;
          const linkedHosts = linkedRef ? (evHostsByRef.get(linkedRef) ?? []) : [];
          return linkedHosts.includes(by);
        });

        const latestWatch = scoped.at(-1);
        if (!latestWatch || latestWatch.body.off === true) continue;
        const body = latestWatch.body;

        if (body.kind === "event") {
          const linkedRep = body.eventRef ? reports.get(body.eventRef) : undefined;
          if (body.eventRef) coveredEventRefs.add(body.eventRef);
          const evHosts = body.eventRef ? (evHostsByRef.get(body.eventRef) ?? []) : [];
          const managers = new Set([...coordinators, ...evHosts]);
          const canManage = me !== undefined && (isSteward || managers.has(me));
          const canAddLink = me !== undefined && (isSteward || residents.has(me));

          const rawMentions = foldMentionsForTarget({
            cityDid: to,
            targetId: watchKey,
            start: body.start,
            zone,
            ownAccounts: linkedRep?.seed.accounts ?? [],
            hostDids: evHosts,
            managers,
            mentions: data.mentions,
            judges: data.judges,
            archivedUrls: allCityArchivedUrls,
          });

          const rawConfirmed = rawMentions.filter((m) => m.verdict === "y");
          const pending = rawMentions.filter((m) => m.verdict === "u");
          const excluded = rawMentions.filter((m) => m.verdict === "n");
          const hostDraft = data.drafts
            .filter((d) => d.key === watchKey && (d.by === to || managers.has(d.by)))
            .sort((a, b) => a.at - b.at)
            .at(-1)?.body;

          const structured = resolveEventStructure(rawConfirmed, body.steps, body.viewpoints, hostDraft, body.start, zone);
          const confirmedByKey = new Map(structured.confirmed.map((m) => [m.key, m]));
          const mentions = rawMentions.map((m) => confirmedByKey.get(m.key) ?? m);
          const outward = outwardSummaryOf(mentions);
          const ageDays = dayOf(now, body.start, zone);
          const { timeline, spikes } = timelineAndSpikes(body.start, ageDays, zone, structured.confirmed, []);
          const platformStats = platformStatsOf(structured.confirmed, false);
          const headline = linkedRep
            ? linkedRep.headline
            : structured.confirmed.length > 0
              ? `已收录 ${structured.confirmed.length} 篇帖子，覆盖 ${platformStats.length} 个平台、${structured.viewpoints.length} 派不同观点。`
              : "已建立事件追踪单，可在下方单子内直接贴入链接或发起多渠道扫描。";

          const viewObj: EchoEventWatchView = {
            kind: "event",
            id: watchKey,
            polis: to,
            title: body.title,
            about: body.about ?? linkedRep?.event.about ?? "",
            start: body.start,
            end: body.end ?? linkedRep?.event.end ?? null,
            tz: linkedRep?.event.tz,
            place: body.place ?? linkedRep?.event.place ?? "",
            speakers: body.speakers ?? linkedRep?.event.speakers ?? [],
            cat: body.cat ?? linkedRep?.seed.cat ?? "",
            ...(body.eventRef ? { eventRef: body.eventRef } : {}),
            canManage,
            canAddLink,
            terms: body.terms,
            exclude: body.exclude ?? [],
            accounts: linkedRep?.seed.accounts ?? [],
            links: linkedRep?.seed.links ?? [],
            queries: body.queries ?? [],
            sources: body.sources && body.sources.length > 0 ? body.sources : [...DEFAULT_SOURCES],
            steps: structured.steps,
            viewpoints: structured.viewpoints,
            platformStats,
            mentions,
            confirmed: structured.confirmed,
            pending,
            excluded,
            excludedCount: excluded.length,
            outward,
            timeline,
            spikes,
            ...(linkedRep ? { turnout: linkedRep.turnout, city: linkedRep.city, band: linkedRep.band } : {}),
            headline,
            ...recapNote(noteOf.get(watchKey)),
            ageDays,
            sentiment: sentimentSummaryOf(structured.confirmed.filter((m) => m.role !== "own")),
            liveSummary: liveSummaryOf(structured.confirmed, structured.viewpoints),
          };
          watchReports.set(watchKey, viewObj);
          watchSummaries.push({
            id: watchKey,
            kind: "event",
            title: body.title,
            sub: body.place || "事件追踪",
            count: structured.confirmed.length,
            unsure: pending.length,
            spark: outward.spark7d,
            sortAt: Math.max(body.start, latestWatch.at),
            ...(body.eventRef ? { eventRef: body.eventRef } : {}),
          });
        } else {
          const creatorDid = body.did ? resolveCityDid(view, body.did) : undefined;
          const stewardDids = (body.stewards ?? []).map((d) => resolveCityDid(view, d)).filter((d) => allKnownPeopleDids.has(d));
          const stewardRoles = body.stewardRoles ?? [];
          const roleHolders: string[] = [];
          if (stewardRoles.length > 0 || body.stewardCohort) {
            for (const candDid of allKnownPeopleDids) {
              if (
                stewardRoles.some((rt) => personMatchesRole(candDid, rt)) ||
                (body.stewardCohort !== undefined && evalPersonCohort(body.stewardCohort, cohortsFolded, candDid))
              ) {
                roleHolders.push(candDid);
              }
            }
          }
          const managers = new Set([
            ...coordinators,
            ...(allKnownPeopleDids.has(ownerDid) ? [ownerDid] : []),
            ...(creatorDid && residents.has(creatorDid) ? [creatorDid] : []),
            ...stewardDids,
            ...roleHolders,
          ]);
          const canEditProfile = me !== undefined && (isSteward || me === ownerDid || (creatorDid !== undefined && me === creatorDid));
          const canManage = me !== undefined && (canEditProfile || managers.has(me));
          const canAddLink = canManage;

          const mergedHandles: EchoCreatorHandle[] = [];
          const seenHandleKeys = new Set<string>();
          const pushHandle = (rawH: EchoCreatorHandle) => {
            if (mergedHandles.length >= 24) return;
            const std = normalizeStoredHandle(rawH);
            if (!std.pf || !std.handle) return;
            const hk = identityKeyOf(std.pf, std.handle);
            if (seenHandleKeys.has(hk)) return;
            seenHandleKeys.add(hk);
            mergedHandles.push(std);
          };
          for (const h of body.handles) pushHandle(h);
          if (body.memberCohort) {
            for (const memberDid of allKnownPeopleDids) {
              if (!evalPersonCohort(body.memberCohort, cohortsFolded, memberDid)) continue;
              for (const ch of cardAccountsByDid.get(memberDid) ?? []) pushHandle(ch);
              for (const ex of explicitIdentities) {
                if (ex.actorDid === memberDid) pushHandle(ex);
              }
            }
          }
          const cleanDomains = (body.domains ?? []).filter((d) => !isPublicPlatformHost(d));

          const creatorPostReceipts = creatorDid
            ? postNotes.flatMap((n) => {
                const credited = creatorMatches(n.body.creator, creatorDid, view);
                const ownAccount = n.by === creatorDid;
                if (!credited && !ownAccount) return [];
                return (n.body.receipts ?? []).flatMap((r) => {
                  if (!isCreditUrl(r.url)) return [];
                  const handle = r.handle?.toLowerCase().replace(/^@/, "");
                  if (
                    !credited &&
                    (!handle || !mergedHandles.some((h) => h.pf === r.platform && h.handle.toLowerCase().replace(/^@/, "") === handle))
                  )
                    return [];
                  return [
                    {
                      post: { ref: ref(n.by, n.key), credited },
                      by: n.by,
                      at: n.at,
                      text: postText(n.body).slice(0, 180),
                      platform: r.platform,
                      url: r.url,
                      ...(r.handle ? { handle: r.handle } : {}),
                    },
                  ];
                });
              })
            : [];

          const rawMentions = foldMentionsForTarget({
            cityDid: to,
            targetId: watchKey,
            start: null,
            zone,
            ownAccounts: [],
            creatorAccounts: mergedHandles,
            ownDomains: cleanDomains,
            managers,
            mentions: data.mentions,
            judges: data.judges,
            archivedUrls: allCityArchivedUrls,
            postReceipts: creatorPostReceipts,
          });

          const rawConfirmed = rawMentions.filter((m) => m.verdict === "y");
          const pending = rawMentions.filter((m) => m.verdict === "u");
          const excluded = rawMentions.filter((m) => m.verdict === "n");
          const creatorDraft = data.drafts
            .filter((d) => d.key === watchKey && (d.by === to || managers.has(d.by)))
            .sort((a, b) => a.at - b.at)
            .at(-1)?.body;
          const creatorFold = creatorWorksAndDualOf(rawConfirmed, zone);
          const confirmedByKey = new Map(creatorFold.confirmed.map((m) => [m.key, m]));
          const mentions = rawMentions.map((m) => confirmedByKey.get(m.key) ?? m);
          const outward = outwardSummaryOf([...creatorFold.ownPosts, ...creatorFold.externalPosts, ...pending]);
          const platformStats = platformStatsOf(creatorFold.externalPosts, true);
          const ownCount = creatorFold.ownPosts.length;
          const externalCount = creatorFold.externalPosts.length;
          const ampRatio = ownCount > 0 ? Math.round((externalCount / ownCount) * 10) / 10 : null;
          const latestPostAt = creatorFold.confirmed.reduce((mx, p) => Math.max(mx, p.at ?? 0), 0);

          const viewObj: EchoCreatorWatchView = {
            kind: "creator",
            id: watchKey,
            polis: to,
            ownerDid,
            title: body.title,
            about: body.about ?? "",
            roleLabel: body.roleLabel ?? "创作者",
            ...(creatorDid ? { did: creatorDid } : {}),
            handles: mergedHandles,
            domains: cleanDomains,
            ...(stewardDids.length > 0 ? { stewards: stewardDids } : {}),
            ...(stewardRoles.length > 0 ? { stewardRoles } : {}),
            ...(body.stewardCohort ? { stewardCohort: body.stewardCohort } : {}),
            ...(body.memberCohort ? { memberCohort: body.memberCohort } : {}),
            canManage,
            canEditProfile,
            canAddLink,
            terms: body.terms.filter((t) => !isPlatformQuery(t)),
            exclude: body.exclude ?? [],
            queries: (body.queries ?? []).filter((q) => !isPlatformQuery(q)),
            sources: body.sources && body.sources.length > 0 ? body.sources : [...DEFAULT_SOURCES],
            ownPosts: creatorFold.ownPosts,
            externalPosts: creatorFold.externalPosts,
            ownCount,
            externalCount,
            ampRatio,
            works: creatorFold.works,
            dailyDual: creatorFold.dailyDual,
            platformStats,
            mentions,
            confirmed: creatorFold.confirmed,
            pending,
            excluded,
            excludedCount: excluded.length,
            outward,
            ...recapNote(noteOf.get(watchKey)),
            sentiment: sentimentSummaryOf(creatorFold.externalPosts),
            liveSummary: liveSummaryOf(creatorFold.externalPosts, creatorDraft?.viewpoints),
          };
          watchReports.set(watchKey, viewObj);
          watchSummaries.push({
            id: watchKey,
            kind: "creator",
            title: body.title,
            sub: `${ownCount} 原发 · ${externalCount} 回声`,
            count: creatorFold.confirmed.length,
            unsure: pending.length,
            spark: creatorFold.spark,
            sortAt: Math.max(latestWatch.at, latestPostAt),
            ...(creatorDid ? { did: creatorDid } : {}),
          });
        }
      }

      const untrackedEvents: EchoUntrackedEvent[] = [];
      for (const rep of reports.values()) {
        if (coveredEventRefs.has(rep.event.id) || watchReports.has(rep.event.id)) continue;
        const canAddLink = me !== undefined && (isSteward || residents.has(me));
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
          canAddLink,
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
          ...(rep.noteCredits ? { noteCredits: rep.noteCredits } : {}),
          ageDays: rep.ageDays,
          ...(rep.sentiment ? { sentiment: rep.sentiment } : {}),
          ...(rep.liveSummary ? { liveSummary: rep.liveSummary } : {}),
        };
        watchReports.set(rep.event.id, evView);
        if (triggeredEventIds.has(rep.event.id)) {
          watchSummaries.push({
            id: rep.event.id,
            kind: "event",
            title: rep.event.title,
            sub: rep.event.place || rep.seed.cat || "本城活动",
            count: rep.confirmed.length,
            unsure: rep.pending.length,
            spark: rep.outward.spark7d,
            sortAt: rep.event.start,
            eventRef: rep.event.id,
          });
        } else if (rep.event.state !== "cancelled") {
          untrackedEvents.push({
            id: rep.event.id,
            title: rep.event.title,
            start: rep.event.start,
            end: rep.event.end,
            tz: rep.event.tz,
            place: rep.event.place,
            about: rep.event.about,
            scope: rep.event.scope,
            speakers: rep.event.speakers,
            canManage: rep.canManage,
            came: rep.turnout.came,
            registered: rep.turnout.registered,
          });
        }
      }

      untrackedEvents.sort((a, b) => b.start - a.start || a.id.localeCompare(b.id));
      watchSummaries.sort((a, b) => b.sortAt - a.sortAt || a.id.localeCompare(b.id));

      const isActiveEvent = (id: string): boolean => triggeredEventIds.has(id) || coveredEventRefs.has(id);

      const startedReports = prelimReports
        .filter((p) => p.event.started && isActiveEvent(p.event.id))
        .map((p) => reports.get(p.event.id))
        .filter((r): r is EchoEventReport => r !== undefined);

      const startedEvents = startedReports.map((r) => r.event);
      const myEvents = prelimReports
        .filter(
          (p) =>
            isActiveEvent(p.event.id) &&
            me !== undefined &&
            (p.event.hosts.includes(me) || p.h.joined.includes(me) || p.h.seen.includes(me)),
        )
        .map((p) => p.event);

      const residentOptions: EchoResidentOption[] = [...residents]
        .sort((a, b) => {
          const ha = gardenHandleByDid.get(a);
          const hb = gardenHandleByDid.get(b);
          if (ha && !hb) return -1;
          if (!ha && hb) return 1;
          return (ha ?? a).localeCompare(hb ?? b);
        })
        .map((did) => {
          const handle = gardenHandleByDid.get(did);
          const name = cardNameByDid.get(did) || view.openSeats?.[did];
          return { did, ...(handle ? { handle } : {}), ...(name ? { name } : {}) };
        });

      const viewerRole: EchoViewerRole = isSteward
        ? "coordinator"
        : hostsAnyEvent
          ? "host"
          : me !== undefined && residents.has(me)
            ? "resident"
            : "visitor";

      siblingTitles = new Map(allCalendar.map((h) => [h.ref, h.body.title]));
      const followup = deriveEchoFollowup(watchReports, reports);
      const peopleGraph = derivePeopleGraph({
        residents: residentOptions,
        rolesByDid,
        cardAccountsByDid,
        explicitIdentities,
        watchReports,
        eventReports: reports,
      });
      const visiblePostReceipts = postNotes
        .filter((n) => isSteward || (me !== undefined && resolveCityDid(view, n.by) === me))
        .flatMap((n) => (n.body.receipts ?? []).filter((r) => isCreditUrl(r.url)));
      const discoveredAccounts = discoverUntrackedPostAccounts(visiblePostReceipts, followup.accounts);

      last = kept(last, {
        loaded: true,
        city: { id: to, name: view.label },
        me,
        viewerRole,
        steward: isSteward,
        aiAvailable: Boolean(ctx["svc.ai"]),
        echoServiceAvailable: Boolean(ctx["svc.echo"]),
        events: startedEvents,
        myEvents,
        untrackedEvents,
        residents: residentOptions,
        badgeOptions,
        reports,
        watches: watchSummaries,
        watchReports,
        periods: {
          "30d": periodSummaryOf("30d", now, startedReports),
          "90d": periodSummaryOf("90d", now, startedReports),
          all: periodSummaryOf("all", now, startedReports),
        },
        categories: [...categoriesSet].sort(),
        covers,
        service: svcState,
        jobs,
        accounts: followup.accounts,
        contents: followup.contents,
        topics: followup.topics,
        people: peopleGraph.people,
        sentiment: followup.sentiment,
        discoveredAccounts,
      });
      return last;
    },
  );

  let lastDomain: EchoDomainSnapshot = { accountsByDid: {}, people: [], eventEchoes: {}, workEchoes: {} };
  const domainGraph = derive([echo], (snap): EchoDomainSnapshot => {
    if (snap.loaded !== true) return lastDomain;
    const people = snap.people ?? [];
    const accountsByDid: Record<string, readonly EchoCreatorHandle[]> = {};
    for (const p of people) {
      if (p.did && p.identities.length > 0) accountsByDid[p.did] = p.identities;
    }
    const eventEchoes: Record<
      string,
      { readonly mentions: number; readonly authors: number; readonly eng: number; readonly views: number }
    > = {};
    for (const [id, r] of snap.reports) {
      eventEchoes[id] = {
        mentions: r.outward.mentions,
        authors: r.outward.authors,
        eng: r.outward.eng,
        views: r.outward.views,
      };
    }
    const workEchoes: Record<string, { readonly replies: number; readonly eng: number; readonly views: number }> = {};
    for (const c of snap.contents ?? []) {
      workEchoes[c.url] = { replies: c.replyCount, eng: c.eng + c.replyEng, views: c.views ?? 0 };
    }
    lastDomain = keepRef(lastDomain, { accountsByDid, people, eventEchoes, workEchoes });
    return lastDomain;
  });

  let lastRecap: EchoRecap = { loaded: false, rows: new Map() };
  const recap = derive([echo, slice, slice.status, ctx.city.source, calendarSource], (snap, data, status, view, cal): EchoRecap => {
    if (snap.loaded !== true || !status.ready || (sharedCalendar !== undefined && !cal.ready)) return lastRecap;
    const rows = new Map<string, EchoRecapRow>();
    if (snap.echoServiceAvailable) {
      const happenings = sharedCalendar ? cal.happenings : data.calendar(view);
      for (const h of happenings) {
        const report = snap.reports.get(h.ref);
        if (report)
          rows.set(h.ref, { event: h.ref, inCity: report.city.total, outside: report.outward.mentions, pending: report.pending.length });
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
    if (!view.me || !r.canManage || r.event.polis !== view.did) {
      throw new Error(REFUSED.hostOrCoord);
    }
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
    const next = new Map(jobsCell.getSnapshot());
    next.set(job.event, job);
    jobsCell.set(next);
  };

  const ownMention = (targetId: string, key: string): Item<MentionBody> | undefined => {
    const me = ctx.city.source.getSnapshot().me;
    return slice.getSnapshot().mentions.find((m) => m.by === me && m.key === key && m.body.of === targetId);
  };

  const inspectItem = async (url: string) => (await ctx["svc.echo"]?.call("inspect", { url }))?.item;
  const factsOf = (it: NonNullable<Awaited<ReturnType<typeof inspectItem>>>): LinkFacts => {
    const pairs: [string, number][] = (it.metrics ?? []).map((m) => [m.kind.slice(0, 16), Number(m.count)]);
    const snap: SnapBody = {
      at: ctx.clock.now(),
      ...(pairs.length > 0 ? { n: pairs } : {}),
      ...(it.views !== undefined ? { views: Number(it.views) } : {}),
      ...(it.floor === true ? { floor: true } : {}),
      ...(it.gone === true ? { gone: true } : {}),
    };
    return {
      ...(it.at !== undefined ? { at: Number(it.at) } : {}),
      ...(typeof it.author === "string" && it.author ? { author: it.author.slice(0, 120) } : {}),
      ...(typeof it.title === "string" && it.title ? { title: it.title.slice(0, 200) } : {}),
      ...(typeof it.text === "string" && it.text ? { quote: it.text.slice(0, 300) } : {}),
      ...(Object.keys(snap).length > 1 ? { snap } : {}),
    };
  };
  const inspectLink = async (url: string): Promise<LinkFacts | undefined> => {
    const it = await inspectItem(url);
    if (it) return factsOf(it);
    const link = ctx["svc.link"];
    if (!link) return undefined;
    const card = await link.call("card", { url });
    return {
      ...(typeof card.site === "string" && card.site && card.site !== "Instagram" ? { author: card.site.slice(0, 120) } : {}),
      ...(typeof card.title === "string" && card.title ? { title: card.title.slice(0, 200) } : {}),
      ...(typeof card.desc === "string" && card.desc ? { quote: card.desc.slice(0, 300) } : {}),
    };
  };

  const enrich = (was: MentionBody, facts: LinkFacts): MentionBody => {
    const instagram = was.pf === "ins";
    const freshAuthor = facts.author && !(instagram && facts.author === "Instagram") ? facts.author : undefined;
    return {
      ...was,
      ...((instagram || was.at === undefined) && facts.at !== undefined ? { at: facts.at } : {}),
      ...((instagram || !was.author) && freshAuthor ? { author: freshAuthor } : {}),
      ...((instagram || !was.title) && facts.title ? { title: facts.title } : {}),
      ...((instagram || !was.quote) && facts.quote ? { quote: facts.quote } : {}),
      ...(facts.snap ? { snaps: [...(was.snaps ?? []), retainMetrics(was.snaps?.at(-1), facts.snap)].slice(-8) } : {}),
    };
  };
  const describeLink = async (targetId: string, polis: string, key: string, url: string): Promise<void> => {
    const facts = await inspectLink(url);
    const held = facts && ownMention(targetId, key);
    if (!facts || !held) return;
    const was = held.body;
    const body = enrich(was, facts);
    if (sameData(body, was)) return;
    await Mentions.put(ctx.store, { key, to: polis, body });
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
      await unitReady(slice);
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
      await unitReady(slice);
    },

    async saveWatch(input: EchoWatchInput, existingId?: string) {
      await unitReady(slice);
      const view = ctx.city.source.getSnapshot();
      const me = view.me;
      const isSteward = Boolean(me && view.roles.includes("coordinator"));
      const isResident = Boolean(me && view.residents.includes(me));
      const title = input.title.trim().slice(0, 120);
      if (!title) throw new Error(REFUSED.badTitle);

      if (existingId) {
        const existing = requireWatch(existingId);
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
      const watchKey = existingId ?? `w-${newKey(ctx.clock.now(), title)}`;

      if (input.kind === "event") {
        const linkedReport = input.eventRef ? echo.getSnapshot().reports.get(input.eventRef) : undefined;
        if (linkedReport?.event.scope === "link") throw new Error(REFUSED.privateEvent);
        if (!isSteward) {
          if (!me || !linkedReport?.canManage) throw new Error(REFUSED.hostOrCoord);
        }
        const prevWatch = slice
          .getSnapshot()
          .watches.filter((w) => w.key === watchKey && w.body.kind === "event")
          .sort((a, b) => a.at - b.at)
          .at(-1)?.body;
        const prevEv = prevWatch?.kind === "event" ? prevWatch : undefined;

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
          ...(prevEv?.steps ? { steps: prevEv.steps } : {}),
          ...(prevEv?.viewpoints ? { viewpoints: prevEv.viewpoints } : {}),
        };
        await Watches.put(ctx.store, { key: watchKey, to: view.did, body });
      } else {
        const rawDid = input.did?.trim().slice(0, 120);
        const targetDid = rawDid ? resolveCityDid(view, rawDid) : undefined;
        if (!isSteward) {
          if (!isResident || !me || (targetDid !== undefined && targetDid !== me)) {
            throw new Error(REFUSED.creatorOrCoord);
          }
        }
        const handles = cleanHandles(input.handles);
        const safeHandles = handles.length > 0 || targetDid || input.memberCohort ? handles : [{ pf: "web", handle: title.slice(0, 60) }];
        const creatorSources =
          input.sources && input.sources.length > 0
            ? sources
            : cleanStrings([...handleChannelsOf(safeHandles), ...DEFAULT_SOURCES], 24, 30);
        const domains = cleanStrings(input.domains, 120, 8).filter((d) => !isPublicPlatformHost(d));
        const stewards = cleanStrings(input.stewards, 120, 16);
        const stewardRoles = cleanStrings(input.stewardRoles, 64, 12);
        const body: WatchBody = {
          kind: "creator",
          title,
          ...(about ? { about } : {}),
          ...(input.roleLabel?.trim() ? { roleLabel: input.roleLabel.trim().slice(0, 40) } : {}),
          ...(targetDid ? { did: targetDid } : {}),
          handles: safeHandles,
          ...(domains.length > 0 ? { domains } : {}),
          ...(stewards.length > 0 ? { stewards } : {}),
          ...(stewardRoles.length > 0 ? { stewardRoles } : {}),
          ...(input.stewardCohort ? { stewardCohort: input.stewardCohort } : {}),
          ...(input.memberCohort ? { memberCohort: input.memberCohort } : {}),
          terms: terms.filter((t) => !isPlatformQuery(t)),
          ...(exclude.length > 0 ? { exclude } : {}),
          ...(queries.length > 0 ? { queries: queries.filter((q) => !isPlatformQuery(q)) } : {}),
          ...(creatorSources.length > 0 ? { sources: creatorSources } : {}),
        };
        await Watches.put(ctx.store, { key: watchKey, to: view.did, body });
      }

      await unitReady(slice);
      return watchKey;
    },

    async deleteWatch(targetId) {
      await unitReady(slice);
      const view = ctx.city.source.getSnapshot();
      const w = requireWatch(targetId);
      const canDelete =
        w.kind === "creator" ? Boolean(w.canEditProfile ?? w.canManage) : Boolean(view.me && view.roles.includes("coordinator"));
      if (!view.me || !canDelete || w.polis !== view.did) {
        throw new Error(w.kind === "creator" ? REFUSED.creatorOrCoord : REFUSED.coordinator);
      }
      const prev = slice
        .getSnapshot()
        .watches.filter((x) => x.key === targetId)
        .sort((a, b) => a.at - b.at)
        .at(-1);
      if (!prev) throw new Error(REFUSED.unknownEvent);
      await Watches.put(ctx.store, {
        key: targetId,
        to: w.polis,
        body: { ...prev.body, off: true },
      });
      await unitReady(slice);
    },

    async bindIdentity(input: EchoIdentityInput) {
      await unitReady(slice);
      const view = ctx.city.source.getSnapshot();
      const me = view.me;
      if (!me) throw new Error(REFUSED.signIn);
      const isSteward = view.roles.includes("coordinator");
      if (!isSteward && !view.residents.includes(me)) throw new Error(REFUSED.resident);
      const norm = normalizeAccountInput(input.acct || input.url || "");
      const h = norm.handle;
      if (!h) throw new Error(REFUSED.badUrl);
      const acct = h.acct ?? toAcctUri(h.pf, h.handle);
      const key = identityKeyOf(h.pf, h.handle);
      const actorDid = input.actorDid?.trim() ? resolveCityDid(view, input.actorDid.trim()) : undefined;
      const actorName = input.actorName?.trim().slice(0, 120);
      const url = (input.url?.trim() || h.url || "").slice(0, 600);
      const extId = (input.id?.trim() || h.id || "").slice(0, 160);
      const body: IdentityBody = {
        pf: h.pf,
        handle: h.handle,
        acct,
        ...(extId ? { id: extId } : {}),
        ...(url ? { url } : {}),
        ...(actorDid ? { actorDid } : {}),
        ...(actorName ? { actorName } : {}),
        ...(h.mode ? { mode: h.mode } : {}),
        trust: actorDid !== undefined && actorDid === me ? "self" : "steward",
        ...(input.off ? { off: true } : {}),
      };
      await Identities.put(ctx.store, { key, to: view.did, body });
      await unitReady(slice);
      return { acct, key };
    },

    async saveEventStructure(targetId, patch) {
      await unitReady(slice);
      const w = requireWatchManager(targetId);
      if (w.kind !== "event") throw new Error(REFUSED.hostOrCoord);

      const steps = patch.steps !== undefined ? cleanSteps(patch.steps) : cleanSteps(w.steps);
      const viewpoints = patch.viewpoints !== undefined ? cleanViewpoints(patch.viewpoints) : cleanViewpoints(w.viewpoints);

      const explicitWatch = slice
        .getSnapshot()
        .watches.filter((x) => x.key === targetId && x.body.kind === "event")
        .sort((a, b) => a.at - b.at)
        .at(-1);

      if (explicitWatch && explicitWatch.body.kind === "event") {
        const body: WatchBody = {
          ...explicitWatch.body,
          ...(steps.length > 0 ? { steps } : {}),
          ...(viewpoints.length > 0 ? { viewpoints } : {}),
        };
        await Watches.put(ctx.store, { key: targetId, to: w.polis, body });
        await unitReady(slice);
        return;
      }

      await this.saveSeed(targetId, { steps, viewpoints });
    },

    async addLink(targetId, rawUrl, opts?: EchoAddLinkOptions) {
      await unitReady(slice);
      const view = ctx.city.source.getSnapshot();
      if (!view.me) throw new Error(REFUSED.signIn);
      const w = requireWatch(targetId);

      if (w.kind === "creator") {
        if (!w.canAddLink) {
          throw new Error(REFUSED.creatorOrCoord);
        }
      } else if (!view.residents.includes(view.me) && !view.roles.includes("coordinator")) {
        throw new Error(REFUSED.resident);
      }

      const parsed = parseUrlLocally(rawUrl);
      if (!parsed) throw new Error(REFUSED.badUrl);

      const selected =
        parsed.pf === "ins" && opts?.role === "own" && w.kind === "creator"
          ? w.handles.find((h) => h.pf === parsed.pf && identityKeyOf(h.pf, h.handle) === opts.accountKey)
          : undefined;
      if (!ownMention(w.id, parsed.key)) {
        const body: MentionBody = {
          of: w.id,
          url: parsed.url,
          pf: parsed.pf,
          via: "hand",
          ...(selected ? { author: selected.handle } : {}),
          ...(opts?.role ? { role: opts.role } : {}),
          ...(opts?.stance ? { stance: opts.stance } : {}),
          ...(opts?.step ? { step: opts.step.slice(0, 32) } : {}),
          ...(opts?.topic ? { topic: opts.topic.slice(0, 32) } : {}),
          ...(opts?.replyTo ? { replyTo: opts.replyTo.slice(0, 200) } : {}),
          snaps: [{ at: ctx.clock.now() }],
        };
        await Mentions.put(ctx.store, { key: parsed.key, to: w.polis, body });
        await unitReady(slice);
      }
      void describeLink(w.id, w.polis, parsed.key, parsed.url).catch(() => undefined);
    },

    async judge(targetId, keys, verdict: EchoVerdict, role?: EchoMentionRole, meta?: EchoJudgeMeta) {
      await unitReady(slice);
      const w = requireWatchManager(targetId);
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
      }
      await unitReady(slice);
    },

    async importReelPlays(targetId, items) {
      await unitReady(slice);
      const w = requireWatchManager(targetId);
      if (w.kind !== "creator" || !items.length || items.length > 100) throw new Error(REFUSED.badReel);
      const me = ctx.city.source.getSnapshot().me;
      const now = ctx.clock.now();
      const records = slice.getSnapshot().mentions;
      const accounts = new Set(w.handles.map((h) => identityKeyOf(h.pf, h.handle)));
      const seen = new Set<string>();
      const writes = new Map<string, MentionBody>();
      for (const { key, plays, at } of items) {
        if (seen.has(key) || !Number.isSafeInteger(plays) || plays < 0 || !Number.isSafeInteger(at) || at <= 0 || at > now + 60_000)
          throw new Error(REFUSED.badReel);
        seen.add(key);
        const post = w.ownPosts.find((p) => p.key === key && p.pf === "ins");
        const city = records.find((m) => m.key === key && m.by === w.polis && (m.body.of === w.id || m.body.targets?.includes(w.id)))?.body;
        if (
          !post ||
          !city ||
          city.via !== "search" ||
          city.pf !== "ins" ||
          city.kind !== "post" ||
          city.role !== "own" ||
          city.ai !== "y" ||
          !city.author ||
          !accounts.has(identityKeyOf("ins", post.coauthor || city.author)) ||
          !city.at ||
          at < city.at
        )
          throw new Error(REFUSED.badReel);
        const parsed = parseUrlLocally(city.url);
        if (
          parsed?.pf !== "ins" ||
          parsed.key !== key ||
          !/^\/(?:[a-zA-Z0-9._]{1,30}\/)?reel\/[a-zA-Z0-9_-]+\/?$/.test(new URL(parsed.url).pathname)
        )
          throw new Error(REFUSED.badReel);
        const held = records.find((m) => m.by === me && m.key === key)?.body;
        if (held && (held.of !== w.id || held.targets?.some((t) => t !== w.id) || held.via !== "search" || held.pf !== "ins"))
          throw new Error(REFUSED.badReel);
        const known = held?.snaps?.find((s) => s.at === at && s.views !== undefined);
        if (known) {
          if (known.views !== plays) throw new Error(REFUSED.badReel);
          continue;
        }
        if (at < (post.lastSnapAt ?? 0) && post.views !== undefined) throw new Error(REFUSED.badReel);
        if (post.lastSnapAt === at && post.views !== undefined) {
          if (post.views !== plays) throw new Error(REFUSED.badReel);
          continue;
        }
        const { targets: _targets, snaps: _snaps, ...source } = city;
        const prior = held?.snaps ?? [];
        const snaps = [...prior.slice(-7), { at, views: plays }].sort((a, b) => a.at - b.at);
        writes.set(key, { ...source, of: w.id, snaps });
      }
      for (const [key, body] of writes) {
        if (ctx.city.source.getSnapshot().me !== me || requireWatchManager(targetId).polis !== w.polis)
          throw new Error(REFUSED.creatorOrCoord);
        await Mentions.put(ctx.store, { key, to: w.polis, body });
      }
      if (writes.size) await unitReady(slice);
      return writes.size;
    },

    async revisit(targetId) {
      await unitReady(slice);
      const w = requireWatchManager(targetId);
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      const batch = w.confirmed.slice(0, 20).map((m) => ({ key: m.key, url: m.url, pf: m.pf }));
      if (batch.length === 0) return 0;
      const res = await svcEcho.call("revisit", { items: batch });
      let updated = 0;
      for (const it of res.items) {
        const key = String(it.key ?? "");
        if (!batch.some((p) => p.key === key)) continue;
        const records = slice.getSnapshot().mentions.filter((m) => m.key === key);
        const held = ownMention(w.id, key);
        const city = records.find((m) => m.by === w.polis && (m.body.of === w.id || m.body.targets?.includes(w.id)));
        const original = held ?? city;
        if (!original || (!held && records.some((m) => m.by === ctx.city.source.getSnapshot().me))) continue;
        const body = enrich(original.body, factsOf(it));
        if (sameData(original.body, body)) continue;
        await Mentions.put(ctx.store, { key, to: w.polis, body });
        updated += 1;
      }
      await unitReady(slice);
      return updated;
    },

    async keep(targetId, keys, hide, credits) {
      if (keys.length !== 1 && (credits.creator || credits.creditText)) throw new Error("Choose a single link to credit.");
      await unitReady(slice);
      const w = requireWatchManager(targetId);
      const selected = new Set(keys);
      const me = ctx.city.source.getSnapshot().me ?? "";
      const eventField = w.kind === "event" ? (w.eventRef ?? (echo.getSnapshot().reports.has(w.id) ? w.id : undefined)) : undefined;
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
      }
      await unitReady(slice);
    },

    async saveNote(targetId, text, credits, from) {
      await localReady;
      await unitReady(slice);
      const w = requireWatchManager(targetId);
      const cut = text.slice(0, NOTE_MAX);
      const note = { text: cut, ...credits, ...(from?.length ? { from: [...new Set(from)] } : {}) };
      await Notes.put(ctx.data, w.id, note);
      const next = new Map(notesCell.getSnapshot());
      next.set(w.id, note);
      notesCell.set(next);
    },

    async publishNote(targetId, title, text, credits, from) {
      await unitReady(slice);
      const w = requireWatchManager(targetId);
      const cleanText = text.trim().slice(0, NOTE_MAX);
      if (!cleanText) return;
      const cleanTitle = (title.trim() || `${w.title} · Debrief`).slice(0, 120);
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
      await unitReady(slice);
    },

    async suggest(targetId, terms) {
      await unitReady(slice);
      const w = requireWatchManager(targetId);
      const linkedReport = echo.getSnapshot().reports.get(targetId);
      if (linkedReport?.event.scope === "link") throw new Error(REFUSED.privateEvent);
      const others = [...siblingTitles].filter(([k]) => k !== w.id).map(([, t]) => t);
      const ai = ctx["svc.ai"];
      if (!ai) {
        return terms.length > 0 ? [...terms].slice(0, 8) : termsOf(w.title, others);
      }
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
      await unitReady(slice);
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
      await unitReady(slice);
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
      if (!view.roles.includes("coordinator")) {
        requireWatchManager(targetId);
      }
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
        serviceCell.set(parseServiceState(st));
      } catch {}
    },

    async setProviderKey(providerName, key) {
      requireCoordinator();
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      await svcEcho.call("key", { provider: providerName, key });
      const st = await svcEcho.call("state", {});
      serviceCell.set(parseServiceState(st));
    },

    async saveCaps(run, month) {
      requireCoordinator();
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      await svcEcho.call("caps", { run: Math.round(run), month: Math.round(month) });
      const st = await svcEcho.call("state", {});
      serviceCell.set(parseServiceState(st));
    },
  };

  const calendarReady = async (): Promise<void> => {
    if (!sharedCalendar || sharedCalendar.getSnapshot().ready) return;
    await new Promise<void>((resolve) => {
      const off = sharedCalendar.subscribe(() => {
        if (!sharedCalendar.getSnapshot().ready) return;
        off();
        resolve();
      });
    });
  };

  const commands = echoCommands({
    refused: REFUSED,
    async readEcho() {
      await Promise.all([localReady, unitReady(slice), calendarReady()]);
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
