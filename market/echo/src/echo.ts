import {
  type AppContext,
  cell,
  checkedIn,
  creatorMatches,
  type DomainCalendarSnap,
  derive,
  domainCalendarOf,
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
  resolveCityDid,
  reviewersOf,
  sameData,
  localReady as unitReady,
} from "@pol/app-kit";
import { ECHO_CHANNELS, type EchoChannelId, type EchoProviderId } from "@pol/contract/svc/echo";
import { type EchoCommandOps, echoCommands } from "./commands.ts";
import { deriveEchoFollowup, discoverUntrackedPostAccounts, EMPTY_SENTIMENT, liveSummaryOf, sentimentSummaryOf } from "./followup.ts";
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
  timelineAndSpikes,
  turnoutOf,
} from "./metrics.ts";
import {
  CAT_MAX,
  type Echo,
  type EchoAddLinkOptions,
  type EchoChannelStatus,
  type EchoCover,
  type EchoCreatorWatchView,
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

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data", "svc.echo" | "svc.link" | "svc.ai" | "domain.events">;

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

function cleanHandles(handles: readonly CreatorHandleBody[] | undefined): CreatorHandleBody[] {
  const out: CreatorHandleBody[] = [];
  for (const h of (handles ?? []).slice(0, 16)) {
    const pf = h.pf.trim().slice(0, 24);
    const handle = h.handle.trim().replace(/^@/, "").slice(0, 120);
    const url = h.url?.trim().slice(0, 600);
    if (!pf || !handle) continue;
    out.push({ pf, handle, ...(url ? { url } : {}) });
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

      const watchesByKey = new Map<string, Item<WatchBody>[]>();
      for (const w of data.watches) {
        const list = watchesByKey.get(w.key) ?? [];
        list.push(w);
        watchesByKey.set(w.key, list);
      }

      for (const [watchKey, rawRecords] of watchesByKey) {
        const isAuthorizedSigner = (item: Item<WatchBody>): boolean => {
          if (coordinators.has(item.by)) return true;
          if (item.body.kind === "event") {
            const linkedHosts = item.body.eventRef ? (evHostsByRef.get(item.body.eventRef) ?? []) : [];
            return linkedHosts.includes(item.by);
          }
          const targetDid = item.body.did ? resolveCityDid(view, item.body.did) : undefined;
          return residents.has(item.by) && targetDid !== undefined && targetDid === item.by;
        };

        const valid = rawRecords.filter(isAuthorizedSigner).sort((a, b) => a.at - b.at);
        const first = valid[0];
        if (!first) continue;

        const scoped = valid.filter((item) => {
          if (coordinators.has(item.by)) return true;
          if (first.body.kind === "creator") {
            if (item.body.kind !== "creator") return false;
            const firstTarget = first.body.did ? resolveCityDid(view, first.body.did) : undefined;
            const itemTarget = item.body.did ? resolveCityDid(view, item.body.did) : undefined;
            return itemTarget === firstTarget && item.by === firstTarget;
          }
          const linkedRef = first.body.eventRef;
          const linkedHosts = linkedRef ? (evHostsByRef.get(linkedRef) ?? []) : [];
          return linkedHosts.includes(item.by);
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
          const managers = new Set([...coordinators, ...(creatorDid && residents.has(creatorDid) ? [creatorDid] : [])]);
          const canManage = me !== undefined && (isSteward || managers.has(me));
          const canAddLink = canManage;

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
                    (!handle || !body.handles.some((h) => h.pf === r.platform && h.handle.toLowerCase().replace(/^@/, "") === handle))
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
            ownAccounts: body.handles.map((h) => h.handle),
            ownDomains: body.domains ?? [],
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
            title: body.title,
            about: body.about ?? "",
            roleLabel: body.roleLabel ?? "创作者",
            ...(creatorDid ? { did: creatorDid } : {}),
            handles: body.handles,
            domains: body.domains ?? [],
            canManage,
            canAddLink,
            terms: body.terms,
            exclude: body.exclude ?? [],
            queries: body.queries ?? [],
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
          const name = view.openSeats?.[did];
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
        sentiment: followup.sentiment,
        discoveredAccounts,
      });
      return last;
    },
  );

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

  const inspectLink = async (url: string): Promise<LinkFacts | undefined> => {
    const svcEcho = ctx["svc.echo"];
    if (svcEcho) {
      const it = (await svcEcho.call("inspect", { url })).item;
      const pairs: [string, number][] = Array.isArray(it.metrics)
        ? it.metrics.map((m) => [String(m.kind).slice(0, 16), Number(m.count)])
        : [];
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
    }
    const link = ctx["svc.link"];
    if (!link) return undefined;
    const card = await link.call("card", { url });
    return {
      ...(typeof card.site === "string" && card.site ? { author: card.site.slice(0, 120) } : {}),
      ...(typeof card.title === "string" && card.title ? { title: card.title.slice(0, 200) } : {}),
      ...(typeof card.desc === "string" && card.desc ? { quote: card.desc.slice(0, 300) } : {}),
    };
  };

  const describeLink = async (targetId: string, polis: string, key: string, url: string): Promise<void> => {
    const facts = await inspectLink(url);
    const held = facts && ownMention(targetId, key);
    if (!facts || !held) return;
    const was = held.body;
    const body: MentionBody = {
      ...was,
      ...(was.at === undefined && facts.at !== undefined ? { at: facts.at } : {}),
      ...(!was.author && facts.author ? { author: facts.author } : {}),
      ...(!was.title && facts.title ? { title: facts.title } : {}),
      ...(!was.quote && facts.quote ? { quote: facts.quote } : {}),
      ...(facts.snap ? { snaps: [...(was.snaps ?? []), facts.snap].slice(-8) } : {}),
    };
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
        requireWatchManager(existingId);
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
        const targetDid = input.did?.trim().slice(0, 120);
        if (!isSteward) {
          if (!isResident || !me || !targetDid || targetDid !== me) {
            throw new Error(REFUSED.creatorOrCoord);
          }
        }
        const handles = cleanHandles(input.handles);
        const safeHandles = handles.length > 0 || targetDid ? handles : [{ pf: "web", handle: title.slice(0, 60) }];
        const creatorSources =
          input.sources && input.sources.length > 0
            ? sources
            : cleanStrings([...handleChannelsOf(safeHandles), ...DEFAULT_SOURCES], 24, 30);
        const domains = cleanStrings(input.domains, 120, 8);
        const body: WatchBody = {
          kind: "creator",
          title,
          ...(about ? { about } : {}),
          ...(input.roleLabel?.trim() ? { roleLabel: input.roleLabel.trim().slice(0, 40) } : {}),
          ...(targetDid ? { did: targetDid } : {}),
          handles: safeHandles,
          ...(domains.length > 0 ? { domains } : {}),
          terms,
          ...(exclude.length > 0 ? { exclude } : {}),
          ...(queries.length > 0 ? { queries } : {}),
          ...(creatorSources.length > 0 ? { sources: creatorSources } : {}),
        };
        await Watches.put(ctx.store, { key: watchKey, to: view.did, body });
      }

      await unitReady(slice);
      return watchKey;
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
        const creatorDid = w.did ? resolveCityDid(view, w.did) : undefined;
        const isCreatorSelf = view.residents.includes(view.me) && creatorDid !== undefined && creatorDid === view.me;
        if (!view.roles.includes("coordinator") && !isCreatorSelf) {
          throw new Error(REFUSED.creatorOrCoord);
        }
      } else if (!view.residents.includes(view.me) && !view.roles.includes("coordinator")) {
        throw new Error(REFUSED.resident);
      }

      const parsed = parseUrlLocally(rawUrl);
      if (!parsed) throw new Error(REFUSED.badUrl);

      if (!ownMention(w.id, parsed.key)) {
        const body: MentionBody = {
          of: w.id,
          url: parsed.url,
          pf: parsed.pf,
          via: "hand",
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

    async revisit(targetId) {
      await unitReady(slice);
      const w = requireWatchManager(targetId);
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      const batch = w.confirmed.slice(0, 20).map((m) => ({ key: m.key, url: m.url, pf: m.pf }));
      if (batch.length === 0) return 0;
      const res = await svcEcho.call("revisit", { items: batch });
      const now = ctx.clock.now();
      let updated = 0;
      for (const it of res.items) {
        const key = String(it.key ?? "");
        const prev = w.mentions.find((m) => m.key === key);
        if (!prev) continue;
        const pairs: [string, number][] = Array.isArray(it.metrics)
          ? it.metrics.map((m) => [String(m.kind).slice(0, 16), Number(m.count)])
          : [];
        const freshSnap: SnapBody = {
          at: now,
          ...(pairs.length > 0 ? { n: pairs } : {}),
          ...(it.views !== undefined ? { views: Number(it.views) } : {}),
          ...(it.floor === true ? { floor: true } : {}),
          ...(it.gone === true ? { gone: true } : {}),
        };
        const existingRecords = slice.getSnapshot().mentions.filter((m) => m.body.of === w.id && m.key === key);
        const priorSnaps = existingRecords.flatMap((rec) => rec.body.snaps ?? []).sort((a, b) => a.at - b.at);
        const merged = [...priorSnaps, freshSnap].slice(-8);
        await Mentions.put(ctx.store, {
          key,
          to: w.polis,
          body: {
            of: w.id,
            url: prev.url,
            pf: prev.pf,
            ...(prev.at !== undefined ? { at: prev.at } : {}),
            ...(prev.author ? { author: prev.author } : typeof it.author === "string" ? { author: it.author.slice(0, 120) } : {}),
            role: prev.role,
            ...(prev.title ? { title: prev.title } : typeof it.title === "string" ? { title: it.title.slice(0, 200) } : {}),
            ...(prev.quote ? { quote: prev.quote } : {}),
            via: prev.via === "post" ? "hand" : prev.via,
            ...(prev.q ? { q: prev.q } : {}),
            ...(prev.ai ? { ai: prev.ai } : {}),
            ...(prev.stance ? { stance: prev.stance } : {}),
            ...(prev.step ? { step: prev.step } : {}),
            ...(prev.topic ? { topic: prev.topic } : {}),
            ...(prev.replyTo ? { replyTo: prev.replyTo } : {}),
            snaps: merged,
          },
        });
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
      requireCoordinator();
      const w = requireWatch(watchId);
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
              links: w.handles.map((h) => h.url ?? "").filter(Boolean),
              queries: [...w.queries],
              channels: [...new Set([...handleChannelsOf(w.handles), ...sourcesOf(w.sources)])],
              max: Math.max(1, Math.min(200, Math.round(maxCalls))),
            });

      upsertJob(parseJobView(res.job));
    },

    async stop(targetId) {
      requireCoordinator();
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
    commands,
    pollJob,
  };
}
