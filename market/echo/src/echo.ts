// `@pol-market/echo` domain model & write-only actions:
// - Everyone reads confirmed in-city & outward ripples;
// - Any resident pastes external links (`echo/mention`, works offline);
// - Event hosts (`hostsOf`) manage seeds (`echo/seed`), judge candidates (`echo/judge`),
//   revisit snapshots, archive links, and write recap notes;
// - Coordinators additionally run multi-channel discovery (`svc.echo`), view the
//   full-city period pulse, and configure provider API keys and call budgets.

import {
  type AppContext,
  cell,
  checkedIn,
  derive,
  type Happening,
  Hidden,
  hostsOf,
  type Item,
  Materials,
  newKey,
  type PAGE_SERVICES,
  ref,
  reviewersOf,
  sameData,
  localReady as unitReady,
} from "@pol/app-kit";
import type { EchoChannelId, EchoProviderId } from "@pol/contract/svc/echo";
import {
  categoryBandOf,
  cityRipplesOf,
  dayOf,
  foldMentionsForEvent,
  headlineOf,
  outwardSummaryOf,
  periodSummaryOf,
  timelineAndSpikes,
  turnoutOf,
} from "./metrics.ts";
import {
  CAT_MAX,
  type Echo,
  type EchoChannelStatus,
  type EchoCover,
  type EchoEvent,
  type EchoEventReport,
  type EchoJobView,
  type EchoMentionRole,
  type EchoModel,
  type EchoPeriodKey,
  type EchoPref,
  type EchoProviderStatus,
  type EchoSeed,
  type EchoServiceView,
  type EchoVerdict,
  type EchoViewerRole,
  NOTE_MAX,
} from "./model.ts";
import { queriesOf, suggestPrompt, termsOf } from "./plan.ts";
import { Judges, type MentionBody, Mentions, Notes, Prefs, parseUrlLocally, Seeds, type SnapBody } from "./records.ts";
import { echoUnit } from "./units.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data", "svc.echo" | "svc.link" | "svc.ai">;

/** What the city's services say of a link a person added: each part only when they said it. */
interface LinkFacts {
  readonly at?: number;
  readonly author?: string;
  readonly title?: string;
  readonly quote?: string;
  /** A snapshot of the link's numbers, when the answer carried any. */
  readonly snap?: SnapBody;
}

export const REFUSED = {
  signIn: "请先登录本城居民身份后再补充链接",
  resident: "仅本城居民可补充回声链接",
  hostOrCoord: "仅本场发起人或本城协调者可执行此操作",
  coordinator: "仅本城协调者可执行此操作",
  badUrl: "请输入有效的 http(s) 链接",
  privateEvent: "仅限持链接者的私密活动不发起全网检索",
  noService: "本城尚未启用回声检索服务",
  noAi: "本城尚未启用 AI 服务",
  unknownEvent: "未找到该活动",
} as const;

const EMPTY_SEED: EchoSeed = {
  cat: "",
  tags: [],
  accounts: [],
  links: [],
  queries: [],
  sources: ["bsky", "hn", "github", "mastodon", "reddit"],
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
  reports: new Map(),
  periods: {
    "30d": EMPTY_PERIOD("30d"),
    "90d": EMPTY_PERIOD("90d"),
    all: EMPTY_PERIOD("all"),
  },
  categories: [],
  covers: new Map(),
  service: null,
  jobs: new Map(),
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

export function kept(was: Echo, next: Echo): Echo {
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
    reports: keptMap(was.reports, next.reports),
    periods: keepRef(was.periods, next.periods),
    categories: keepRef(was.categories, next.categories),
    covers: keepRef(was.covers, next.covers),
    service: keepRef(was.service, next.service),
    jobs: keptMap(was.jobs, next.jobs),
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

export function echoOf(ctx: Ctx): EchoModel {
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(echoUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  const pref = cell<EchoPref>({ period: "30d", sort: "start", intro: false });
  const notesCell = cell<ReadonlyMap<string, string>>(new Map());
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
      notesCell.set(new Map(notes.map((n) => [n.key, n.value.text])));
    })
    .catch(() => undefined);

  let siblingTitles: ReadonlyMap<string, string> = new Map();
  let last: Echo = EMPTY;

  const echo = derive(
    [slice, slice.status, ctx.city.source, notesCell, serviceCell, jobsCell],
    (data, status, view, noteOf, svcState, jobs): Echo => {
      if (!status.ready) return last;
      const to = view.did;
      const now = ctx.clock.now();
      const zone = ctx.clock.zone();
      const me = view.me;
      const residents = new Set(view.residents);
      const coordinators = new Set(view.holders.coordinator);
      const reviewers = reviewersOf(view);
      const isSteward = me !== undefined && view.roles.includes("coordinator");

      // Garden handle lookup per resident (newest claim)
      const gardenHandleByDid = new Map<string, string>();
      for (const gn of [...data.gardenNames].sort((a, b) => a.at - b.at)) {
        if (residents.has(gn.by)) gardenHandleByDid.set(gn.by, gn.key);
      }

      const allCalendar = data.calendar(view);
      const standingOn = allCalendar.filter((h) => h.standing === "on").sort((a, b) => b.body.start - a.body.start);

      const archiveItems = data.archive(view);
      const archiveFiles = data.archiveFiles(view);
      const byEventArchiveNotes = new Map<string, { ref: string; kind: "link" | "note"; url?: string; at: number }[]>();
      for (const item of archiveItems) {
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

      const covers = new Map<string, EchoCover>();
      const prelimReports: {
        h: Happening;
        event: EchoEvent;
        canManage: boolean;
        seed: EchoSeed;
        turnout: EchoEventReport["turnout"];
        city: EchoEventReport["city"];
        mentions: EchoEventReport["mentions"];
        confirmed: EchoEventReport["confirmed"];
        pending: EchoEventReport["pending"];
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
        const hostTurns = evItem ? hostsOf(evItem, data.hosts, reviewers) : undefined;
        const evHosts = hostTurns ? (hostTurns.at(-1)?.hosts ?? [h.host]) : (h.hosts ?? [h.host]);
        const managers = new Set([...evHosts, ...coordinators]);
        const canManage = me !== undefined && managers.has(me);
        if (me !== undefined && evHosts.includes(me)) hostsAnyEvent = true;

        const ev = eventOf(h, to, evHosts, coordinators, now, cover?.cid ?? "");

        // Fold seed (newest valid `echo/seed` by a manager, falling back to legacy `echo/plan` and `echo/cat`)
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
          accounts: latestSeed?.accounts ?? legacyPlan?.accounts ?? EMPTY_SEED.accounts,
          links: latestSeed?.links ?? legacyPlan?.links ?? EMPTY_SEED.links,
          queries: latestSeed?.queries ?? legacyPlan?.queries ?? EMPTY_SEED.queries,
          sources: latestSeed?.sources ?? legacyPlan?.sources ?? EMPTY_SEED.sources,
        };

        const evJoins = data.joins.filter((j) => j.key === h.ref);
        const evChecks =
          evItem && hostTurns
            ? [...checkedIn(evItem, data.seen, hostTurns).values()].map((x) => ({
                who: x.body.who,
                how: x.body.how,
              }))
            : h.seen.map((who) => ({ who }));
        const turnout = turnoutOf(ev.start, evJoins, evChecks, zone);

        const moderators = new Set([...evHosts, ...(h.body.mods ?? []), ...reviewers]);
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
          postNotes: data.postNotes,
        });

        const mentions = foldMentionsForEvent({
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

        const confirmed = mentions.filter((m) => m.verdict === "y");
        const pending = mentions.filter((m) => m.verdict === "u");
        const excludedCount = mentions.filter((m) => m.verdict === "n").length;
        const outward = outwardSummaryOf(mentions);
        const ageDays = dayOf(now, ev.start, zone);
        const { timeline, before7Count, after30Count, spikes } = timelineAndSpikes(
          ev.start,
          ageDays,
          zone,
          confirmed,
          computedCity.timestamps,
        );

        prelimReports.push({
          h,
          event: ev,
          canManage,
          seed,
          turnout,
          city: computedCity.ripples,
          mentions,
          confirmed,
          pending,
          excludedCount,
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
          mentions: p.mentions,
          confirmed: p.confirmed,
          pending: p.pending,
          excludedCount: p.excludedCount,
          outward: p.outward,
          timeline: p.timeline,
          before7Count: p.before7Count,
          after30Count: p.after30Count,
          spikes: p.spikes,
          band,
          headline,
          note: noteOf.get(p.event.id) ?? "",
          ageDays: p.ageDays,
        });
      }

      const startedReports = prelimReports
        .filter((p) => p.event.started)
        .map((p) => reports.get(p.event.id))
        .filter((r): r is EchoEventReport => r !== undefined);

      const startedEvents = startedReports.map((r) => r.event);
      const myEvents = prelimReports
        .filter((p) => me !== undefined && (p.event.hosts.includes(me) || p.h.joined.includes(me) || p.h.seen.includes(me)))
        .map((p) => p.event);

      const viewerRole: EchoViewerRole = isSteward
        ? "coordinator"
        : hostsAnyEvent
          ? "host"
          : me !== undefined && residents.has(me)
            ? "resident"
            : "visitor";

      siblingTitles = new Map(allCalendar.map((h) => [h.ref, h.body.title]));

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
        reports,
        periods: {
          "30d": periodSummaryOf("30d", now, startedReports),
          "90d": periodSummaryOf("90d", now, startedReports),
          all: periodSummaryOf("all", now, startedReports),
        },
        categories: [...categoriesSet].sort(),
        covers,
        service: svcState,
        jobs,
      });
      return last;
    },
  );

  const requireReport = (eventId: string): EchoEventReport => {
    const r = echo.getSnapshot().reports.get(eventId);
    if (!r) throw new Error(REFUSED.unknownEvent);
    return r;
  };

  const requireManager = (eventId: string): EchoEventReport => {
    const view = ctx.city.source.getSnapshot();
    const r = requireReport(eventId);
    if (!view.me || !r.canManage || r.event.polis !== view.did) {
      throw new Error(REFUSED.hostOrCoord);
    }
    return r;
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

  /** The person's own mention of a link for an event, as this device holds it. */
  const ownMention = (eventId: string, key: string): Item<MentionBody> | undefined => {
    const me = ctx.city.source.getSnapshot().me;
    return slice.getSnapshot().mentions.find((m) => m.by === me && m.key === key && m.body.of === eventId);
  };

  /** What the city's services say of a link: `svc.echo` when the city runs it, else `svc.link`; undefined when neither answers. */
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

  /**
   * Fills in what the city's services say of a link the person added, into their own mention of it as it stands then:
   * only what the mention lacks, and one more snapshot when the answer carries numbers. Nothing when no service answers.
   */
  const describeLink = async (eventId: string, polis: string, key: string, url: string): Promise<void> => {
    const facts = await inspectLink(url);
    const held = facts && ownMention(eventId, key);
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

  return {
    sources: { echo, pref },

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
      const cleanList = (arr: readonly string[] | undefined, maxLen: number, maxCount: number): string[] =>
        [...new Set((arr ?? []).map((x) => x.trim().slice(0, maxLen)).filter(Boolean))].slice(0, maxCount);
      const cat = (patch.cat !== undefined ? patch.cat : cur.cat).trim().slice(0, CAT_MAX);
      const tags = cleanList(patch.tags ?? cur.tags, 60, 8);
      const accounts = cleanList(
        (patch.accounts ?? cur.accounts).map((a) => a.replace(/^@/, "")),
        60,
        8,
      );
      const links = cleanList(patch.links ?? cur.links, 600, 8);
      const queries = cleanList(patch.queries ?? cur.queries, 80, 8);
      const sources = cleanList(patch.sources ?? cur.sources, 24, 30);

      await Seeds.put(ctx.store, {
        key: r.event.id,
        to: r.event.polis,
        body: {
          ...(cat ? { cat } : {}),
          ...(tags.length > 0 ? { tags } : {}),
          ...(accounts.length > 0 ? { accounts } : {}),
          ...(links.length > 0 ? { links } : {}),
          ...(queries.length > 0 ? { queries } : {}),
          ...(sources.length > 0 ? { sources } : {}),
        },
      });
      await unitReady(slice);
    },

    async addLink(eventId, rawUrl) {
      await unitReady(slice);
      const view = ctx.city.source.getSnapshot();
      if (!view.me) throw new Error(REFUSED.signIn);
      if (!view.residents.includes(view.me) && !view.roles.includes("coordinator")) {
        throw new Error(REFUSED.resident);
      }
      const r = requireReport(eventId);
      const parsed = parseUrlLocally(rawUrl);
      if (!parsed) throw new Error(REFUSED.badUrl);

      // Kept on this device first, from the link alone, and under the key this device works out: what the city's
      // services say of the link is filled in after (describeLink), when they answer, and never moves it.
      if (!ownMention(r.event.id, parsed.key)) {
        const body: MentionBody = { of: r.event.id, url: parsed.url, pf: parsed.pf, via: "hand", snaps: [{ at: ctx.clock.now() }] };
        await Mentions.put(ctx.store, { key: parsed.key, to: r.event.polis, body });
        await unitReady(slice);
      }
      void describeLink(r.event.id, r.event.polis, parsed.key, parsed.url).catch(() => undefined);
    },

    async judge(eventId, keys, verdict: EchoVerdict, role?: EchoMentionRole) {
      await unitReady(slice);
      const r = requireManager(eventId);
      for (const mKey of keys) {
        if (!mKey) continue;
        await Judges.put(ctx.store, {
          key: `${r.event.id}~${mKey}`,
          to: r.event.polis,
          body: {
            v: verdict,
            ...(role ? { role } : {}),
          },
        });
      }
      await unitReady(slice);
    },

    async revisit(eventId) {
      await unitReady(slice);
      const r = requireManager(eventId);
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      const batch = r.confirmed.slice(0, 20).map((m) => ({ key: m.key, url: m.url, pf: m.pf }));
      if (batch.length === 0) return 0;
      const res = await svcEcho.call("revisit", { items: batch });
      const now = ctx.clock.now();
      let updated = 0;
      for (const it of res.items) {
        const key = String(it.key ?? "");
        const prev = r.mentions.find((m) => m.key === key);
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
        const existingRecords = slice.getSnapshot().mentions.filter((m) => m.body.of === r.event.id && m.key === key);
        const priorSnaps = existingRecords.flatMap((rec) => rec.body.snaps ?? []).sort((a, b) => a.at - b.at);
        const merged = [...priorSnaps, freshSnap].slice(-8);
        await Mentions.put(ctx.store, {
          key,
          to: r.event.polis,
          body: {
            of: r.event.id,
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
            snaps: merged,
          },
        });
        updated += 1;
      }
      await unitReady(slice);
      return updated;
    },

    async keep(eventId, keys, hide) {
      await unitReady(slice);
      const r = requireManager(eventId);
      const selected = new Set(keys);
      const me = ctx.city.source.getSnapshot().me ?? "";
      for (const m of r.confirmed) {
        if (!selected.has(m.key) || m.archived) continue;
        const title = (m.title || m.quote || m.author || m.url).slice(0, 120);
        const itemKey = newKey(ctx.clock.now(), m.url);
        await Materials.put(ctx.store, {
          key: itemKey,
          to: r.event.polis,
          body: {
            kind: "link",
            title,
            url: m.url,
            event: r.event.id,
            ...(m.quote ? { about: m.quote.slice(0, 1000) } : {}),
            ...(m.author ? { sharer: { who: m.author.slice(0, 40), url: m.url.slice(0, 500) } } : {}),
          },
        });
        if (hide && me) {
          await Hidden.put(ctx.store, { key: ref(me, itemKey), to: r.event.polis, body: {} });
        }
      }
      await unitReady(slice);
    },

    async saveNote(eventId, text) {
      await localReady;
      await unitReady(slice);
      const r = requireManager(eventId);
      const cut = text.slice(0, NOTE_MAX);
      await Notes.put(ctx.data, r.event.id, { text: cut });
      const next = new Map(notesCell.getSnapshot());
      next.set(r.event.id, cut);
      notesCell.set(next);
    },

    async publishNote(eventId, title, text) {
      await unitReady(slice);
      const r = requireManager(eventId);
      const cleanText = text.trim().slice(0, NOTE_MAX);
      if (!cleanText) return;
      const cleanTitle = (title.trim() || `${r.event.title} · 复盘手记`).slice(0, 120);
      const itemKey = newKey(ctx.clock.now(), `echo-note:${r.event.id}`);
      await Materials.put(ctx.store, {
        key: itemKey,
        to: r.event.polis,
        body: {
          kind: "note",
          title: cleanTitle,
          text: cleanText,
          event: r.event.id,
        },
      });
      await unitReady(slice);
    },

    async suggest(eventId, terms) {
      await unitReady(slice);
      const r = requireManager(eventId);
      if (r.event.scope === "link") throw new Error(REFUSED.privateEvent);
      const others = [...siblingTitles].filter(([k]) => k !== r.event.id).map(([, t]) => t);
      const ai = ctx["svc.ai"];
      if (!ai) {
        return terms.length > 0 ? [...terms].slice(0, 8) : termsOf(r.event.title, others);
      }
      const messages = suggestPrompt(r.event, terms, r.event.speakers, others);
      const answer = await ai.call("chat", { messages, max: 800, think: true });
      const parsed = queriesOf(answer.text);
      return parsed.length > 0 ? parsed : termsOf(r.event.title, others);
    },

    async listen(eventId, seed, maxCalls) {
      await unitReady(slice);
      requireCoordinator();
      const r = requireReport(eventId);
      if (r.event.scope === "link") throw new Error(REFUSED.privateEvent);
      // Persist seed first so team & hosts share the exact search terms and category
      await this.saveSeed(eventId, seed);
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      const endMs = r.event.end;
      const res = await svcEcho.call("start", {
        event: r.event.id,
        title: r.event.title,
        start: r.event.start,
        ...(endMs !== null ? { end: endMs } : {}),
        ...(r.event.place ? { place: r.event.place } : {}),
        ...(r.event.about ? { about: r.event.about.slice(0, 500) } : {}),
        ...(r.event.speakers.length > 0 ? { speakers: [...r.event.speakers] } : {}),
        terms: seed.tags.length > 0 ? [...seed.tags] : [r.event.title],
        accounts: [...seed.accounts],
        links: [...seed.links],
        queries: [...seed.queries],
        channels: seed.sources.length > 0 ? [...seed.sources] : ["bsky", "hn", "github", "mastodon", "reddit"],
        max: Math.max(1, Math.min(200, Math.round(maxCalls))),
      });
      upsertJob(parseJobView(res.job));
    },

    async stop(eventId) {
      requireCoordinator();
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) throw new Error(REFUSED.noService);
      const res = await svcEcho.call("stop", { event: eventId });
      upsertJob(parseJobView(res.job));
    },

    async pollJob(eventId) {
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) return;
      try {
        const res = await svcEcho.call("job", { event: eventId });
        upsertJob(parseJobView(res.job));
      } catch {
        // Ignore transient polling failures
      }
    },

    async refreshService() {
      const svcEcho = ctx["svc.echo"];
      if (!svcEcho) return;
      try {
        const st = await svcEcho.call("state", {});
        serviceCell.set(parseServiceState(st));
      } catch {
        // Non-residents or offline devices silently keep `service: null`
      }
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
}
