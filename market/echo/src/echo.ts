// 回声's model: the city's events that have started, each with its first row
// (who signed up, who the host saw there) and its echoes, the archive's
// channels, and the app's own records, read from the records on this device
// into one source (model.ts Echo), and what the person chose for the page
// into another. The app's compartment has no clock, no timer and no network;
// the time is ctx.clock's.
//
// It reads when the app comes up, and again whenever records change here.
// Only that first reading may ask the city's host for the city's chain
// (ctx.city.refresh); a reading again reads this device alone
// (ctx.city.settled): bringing it in line with the host is the sync service's
// work. A part that did not change keeps its reference, so a component that
// picks it is not drawn again.
//
// The app's own records: echo/cat (an event's category) and echo/plan (what
// to listen for), each by a coordinator, to the city, keyed by the event's
// ref; only those signed by someone in office now count. What only the
// person should see (the page's look, the coordinator's note) stays on this
// device (ctx.data).
//
// Echoes outside the city were heard by V0.2's echo service. pol has none
// yet: nothing is heard, and the actions that need it fail saying so. The
// web queries a coordinator previews before listening are written by the
// city's AI (svc.ai, optional) with V0.2's prompt (plan.ts).

import {
  type AppContext,
  calendar,
  cell,
  checkedIn,
  Edits,
  Events,
  FileMaterials,
  type Happening,
  Hidden,
  HostLists,
  hostsOf,
  IntakeGrants,
  type Item,
  Joins,
  local,
  Materials,
  newKey,
  notYet,
  type PAGE_SERVICES,
  Reviews,
  readArchive,
  readV02,
  record,
  ref,
  reviewersOf,
  Seen,
  s,
  sliceUnit,
} from "@pol/app-kit";
import { by7, type Heard, points, seatsOf, summary } from "./metrics.ts";
import {
  CAT_MAX,
  type Echo,
  type EchoCover,
  type EchoDetail,
  type EchoEvent,
  type EchoModel,
  type EchoPlan,
  type EchoPref,
  type EchoTheatre,
  NOTE_MAX,
} from "./model.ts";
import { queriesOf, suggestPrompt } from "./plan.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data", "svc.ai">;

const words = (max: number, count: number) => s.array(s.string(max), count);
export const Cats = record("echo/cat", s.object({ cat: s.string(CAT_MAX) }));
export const Plans = record(
  "echo/plan",
  s.object({
    terms: words(60, 8),
    accounts: words(60, 6),
    links: words(600, 6),
    queries: words(60, 8),
    sources: words(20, 40),
    cat: s.optional(s.string(CAT_MAX)),
  }),
);
const Prefs = local("echo/pref", s.object({ view: s.oneOf("wall", "table"), intro: s.boolean() }));
const Notes = local("echo/note", s.object({ text: s.string(NOTE_MAX) }));

/** Why an action that needs the city's echo service does not run. */
export const NO_SERVICE = "listening outside the city needs the city's echo service, which pol does not have yet";
/** Said when the city does not run its AI. */
export const NO_AI = "本城尚未启用 AI";
/** Said when someone who does not hold the coordinator office asks. */
export const NOT_STEWARD = "回声仅限本城协调者使用";

const EMPTY: Echo = {
  city: null,
  steward: false,
  events: [],
  theatres: new Map(),
  details: new Map(),
  archive: { chans: new Map(), blocks: new Map() },
  covers: new Map(),
  service: null,
  jobs: new Map(),
};

const json = (x: unknown): string => JSON.stringify(x, (_key, value: unknown) => (value instanceof Map ? [...value] : value));
const same = (a: unknown, b: unknown): boolean => json(a) === json(b);
const keep = <T>(was: T, next: T): T => (same(was, next) ? was : next);

/** `next`, each entry that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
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

/** `next`, with each part that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
export function kept(was: Echo, next: Echo): Echo {
  const echo: Echo = {
    city: keep(was.city, next.city),
    steward: next.steward,
    events: keep(was.events, next.events),
    theatres: keptMap(was.theatres, next.theatres),
    details: keptMap(was.details, next.details),
    archive: keep(was.archive, next.archive),
    covers: keep(was.covers, next.covers),
    service: keep(was.service, next.service),
    jobs: keep(was.jobs, next.jobs),
  };
  return (Object.keys(echo) as (keyof Echo)[]).every((k) => echo[k] === was[k]) ? was : echo;
}

/**
 * The event's cover: a picture file the event names itself (`coverFile`, a blob reference, which the events app
 * writes; the shared kind does not list it yet), or the archive's picture its `cover` names by ref (V0.2's way).
 */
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

/** An event as the page reads it. */
function shown(h: Happening, city: string, cover = ""): EchoEvent {
  return {
    id: h.ref,
    polis: city,
    host: h.host,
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
  };
}

/** The newest record per key among those signed by someone in office. */
function newest<T>(items: readonly Item<T>[], inOffice: ReadonlySet<string>): Map<string, T> {
  const out = new Map<string, T>();
  for (const item of [...items].sort((a, b) => a.at - b.at)) if (inOffice.has(item.by)) out.set(item.key, item.body);
  return out;
}

export function echoOf(ctx: Ctx): EchoModel {
  const echo = cell(EMPTY);
  const pref = cell<EchoPref>({ view: "wall", intro: false });
  /** The title of every event of the city, by ref (V0.2's sibling titles), and each event's speakers (its run sheet). */
  let titles: ReadonlyMap<string, string> = new Map();
  let speakers: ReadonlyMap<string, readonly string[]> = new Map();
  let opened = false;
  let running: Promise<void> | undefined;
  let queued: Promise<void> | undefined;

  const read = async (): Promise<Echo> => {
    const view = opened ? await ctx.city.settled() : await ctx.city.refresh();
    opened = true;
    const to = view.did;
    const now = ctx.clock.now();
    const zone = ctx.clock.zone();
    const coordinators = new Set(view.holders.coordinator);
    // With what the city keeps from V0.2 for the hosts who have not signed it again (kinds/v02.ts).
    const v02 = await readV02(ctx.store, to, ["ev/*", "arc/item"]);
    const [realEvents, realJoins, seen, reviews, edits, realHosts, archive, files, cats, plans, prefs, notes, grants] = await Promise.all([
      Events.list(ctx.store, { to }),
      Joins.list(ctx.store, { to }),
      Seen.list(ctx.store, { to }),
      Reviews.list(ctx.store, { to }),
      Edits.list(ctx.store, { to }),
      HostLists.list(ctx.store, { to }),
      readArchive(ctx.store, view, v02),
      FileMaterials.list(ctx.store, { to }),
      Cats.list(ctx.store, { to }),
      Plans.list(ctx.store, { to }),
      Prefs.list(ctx.data),
      Notes.list(ctx.data),
      IntakeGrants.list(ctx.store, { to }),
    ]);
    const chosen = prefs.find((p) => p.key === to)?.value;
    if (chosen) pref.set(keep(pref.getSnapshot(), chosen));
    const noteOf = new Map(notes.map((n) => [n.key, n.value.text]));
    const catOf = newest(cats, coordinators);
    const planOf = newest(plans, coordinators);
    // The events that have started and stand on the calendar (V0.2: started, not cancelled), newest first.
    const events = v02.with(Events, realEvents);
    const joins = v02.with(Joins, realJoins);
    const hosts = v02.with(HostLists, realHosts);
    const all = calendar(view, events, joins, seen, reviews, {
      edits,
      hosts,
      links: v02.links,
      listedBefore: (event) => v02.listedBefore(event),
      grants,
    });
    const on = all.filter((h) => h.standing === "on" && h.body.start <= now).sort((a, b) => b.body.start - a.body.start);
    // Each event's channel in the archive: the items that belong to it.
    const chans = new Map<string, { list: { block: string }[] }>();
    const blocks = new Map<string, { url?: string | undefined }>();
    for (const item of archive) {
      const id = ref(item.by, item.key);
      blocks.set(id, { url: item.body.url });
      if (item.body.event === undefined) continue;
      const chan = chans.get(item.body.event) ?? { list: [] };
      chan.list.push({ block: id });
      chans.set(item.body.event, chan);
    }
    // Who a host checked in, and how (scanned or by hand): each host's word as the events kind reads it.
    const reviewers = reviewersOf(view);
    const byRef = new Map(events.map((x) => [ref(x.by, x.key), x]));
    const checks = (h: Happening): { who: string; how?: "scan" | "manual" | undefined }[] => {
      const item = byRef.get(h.ref);
      if (!item) return h.seen.map((who) => ({ who }));
      return [...checkedIn(item, seen, hostsOf(item, hosts, reviewers)).values()].map((x) => ({ who: x.body.who, how: x.body.how }));
    };
    const pictures = new Map(
      files.filter((f) => f.body.kind === "image").map((f) => [ref(f.by, f.key), { cid: f.body.file.cid, type: f.body.file.type }]),
    );
    const covers = new Map<string, EchoCover>();
    const theatres = new Map<string, EchoTheatre>();
    const details = new Map<string, EchoDetail>();
    const list = on.map((h) => {
      const cover = coverOf(h, pictures);
      if (cover) covers.set(h.ref, cover);
      const e = shown(h, to, cover?.cid ?? "");
      // In the city, V0.2 counted residents taking the event's material further: connecting it to their own
      // channels, commenting, collecting the whole event. pol's archive records none of these yet: none.
      const city: Heard[] = [];
      // Heard outside: only the echo service hears, and pol has none yet.
      const heard: Heard[] = [];
      const pts = points(e, city, heard, zone);
      const mine = joins.filter((j) => j.key === h.ref);
      theatres.set(e.id, {
        e,
        seats: seatsOf(e.start, mine, checks(h)),
        pts,
        sum: summary(pts),
        s7: by7(pts),
        heard: false,
        cat: catOf.get(h.ref)?.cat ?? "",
      });
      const plan = planOf.get(h.ref);
      details.set(e.id, {
        ...(plan ? { plan: { ...plan } } : {}),
        note: noteOf.get(h.ref) ?? "",
        items: [],
        runs: [],
        themes: [],
        calls: [],
      });
      return e;
    });
    titles = new Map(all.map((h) => [h.ref, h.body.title]));
    speakers = new Map(
      on.map((h) => [h.ref, [...new Set((h.body.agenda ?? []).map((a) => a.who.trim().slice(0, 40)).filter((x) => x !== ""))].slice(0, 6)]),
    );
    const me = view.me;
    return {
      city: { id: to, name: view.label },
      steward: me !== undefined && view.roles.includes("coordinator"),
      events: list,
      theatres,
      details,
      archive: { chans, blocks },
      covers,
      // No echo service: nothing it said of the city or of a listening.
      service: null,
      jobs: new Map(),
    };
  };

  const runOnce = (): Promise<void> => {
    const p = (async () => {
      echo.set(kept(echo.getSnapshot(), await read()));
    })().finally(() => {
      if (running === p) running = undefined;
    });
    running = p;
    return p;
  };
  const load = (): Promise<void> => {
    if (!running) return runOnce();
    queued ??= running.then(() => {
      queued = undefined;
      return runOnce();
    });
    return queued;
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the page: projection unit + city source drive reloads.
  const cityDid = ctx.city.now().did;
  const records = ctx.projections.register(
    sliceUnit("echo.records", [
      { to: cityDid, type: "ev/*" },
      { to: cityDid, type: "arc/*" },
      { to: cityDid, type: "echo/*" },
      { to: cityDid, type: "sola/auto" },
      { to: cityDid, type: "v02/link" },
    ]),
  );
  const stopRecords = records.subscribe(reload);
  const stopCity = ctx.city.source.subscribe(reload);
  ctx.effect(
    () => () => {
      stopRecords();
      stopCity();
    },
    "echo.model",
  );
  reload();

  /** The event as last read, for a coordinator of its city now; refused for anyone else. */
  const mine = (id: string): EchoEvent => {
    const now = ctx.city.now();
    if (now.me === undefined || !now.roles.includes("coordinator")) throw new Error(NOT_STEWARD);
    const e = echo.getSnapshot().events.find((x) => x.id === id);
    if (!e) throw new Error(`回声 has read no event ${id}`);
    if (e.polis !== now.did) throw new Error(NOT_STEWARD);
    return e;
  };
  const needsService = async (): Promise<never> => {
    throw notYet(NO_SERVICE);
  };

  return {
    sources: { echo, pref },
    async setPref(key, value) {
      const next = { ...pref.getSnapshot(), [key]: value };
      pref.set(next);
      await Prefs.put(ctx.data, ctx.city.now().did, next);
    },
    async setCat(id, cat) {
      const e = mine(id);
      await Cats.put(ctx.store, { key: e.id, to: e.polis, body: { cat: cat.trim().slice(0, CAT_MAX) } });
      await load();
    },
    async note(id, text) {
      const e = mine(id);
      await Notes.put(ctx.data, e.id, { text: text.slice(0, NOTE_MAX) });
      await load();
    },
    async keep(id, items, hide) {
      const e = mine(id);
      for (const it of items) {
        if (it.url === undefined) continue;
        const title = (it.title || it.text || it.url).slice(0, 120);
        const key = newKey(ctx.clock.now(), it.url);
        await Materials.put(ctx.store, { key, to: e.polis, body: { kind: "link", title, url: it.url, event: e.id } });
        if (hide) await Hidden.put(ctx.store, { key: ref(ctx.city.now().me ?? "", key), to: e.polis, body: {} });
      }
      await load();
    },
    async listen(id, plan: EchoPlan) {
      const e = mine(id);
      // The plan is the coordinator's decision of what to listen for: kept, so the sheet opens with it again.
      await Plans.put(ctx.store, {
        key: e.id,
        to: e.polis,
        body: {
          terms: [...plan.terms],
          accounts: [...plan.accounts],
          links: [...plan.links],
          queries: [...plan.queries],
          sources: [...plan.sources],
          ...(plan.cat ? { cat: plan.cat } : {}),
        },
      });
      await load();
      return needsService();
    },
    stop: needsService,
    verdict: needsService,
    async suggest(id, terms) {
      const e = mine(id);
      if (e.scope === "link") throw new Error("仅限持链接者的活动不统计");
      const ai = ctx["svc.ai"];
      if (!ai) throw new Error(NO_AI);
      const others = [...titles].filter(([key]) => key !== e.id).map(([, title]) => title);
      const messages = suggestPrompt(e, terms, speakers.get(e.id) ?? [], others);
      const answer = await ai.call("chat", { messages, max: 800, think: true });
      return queriesOf(answer.text);
    },
    addLink: needsService,
    saveSettings: needsService,
  };
}
