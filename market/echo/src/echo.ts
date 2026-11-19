// What 回声 hands to the view that came with pol (V0.2's echo): the city's
// events that have started, each with its first row (who signed up, who the
// host saw there) and its echoes, read from the records on this device and
// kept in memory, so the view never waits. The app's compartment has no
// clock, no timer and no network; the time is ctx.clock's.
//
// The app's own records: echo/cat (an event's category) and echo/plan (what
// to listen for), each by a coordinator, to the city, keyed by the event's
// ref; only those signed by someone in office now count. What only the
// person should see (the page's look, the coordinator's note) stays on this
// device (ctx.data).
//
// Echoes outside the city were heard by V0.2's echo service. pol has none
// yet: nothing is heard, and the actions that need it fail saying so.

import {
  type AppContext,
  calendar,
  Events,
  type Happening,
  Hidden,
  type Item,
  Joins,
  local,
  Materials,
  newKey,
  type PAGE_SERVICES,
  Reviews,
  readArchive,
  record,
  ref,
  Seen,
  s,
} from "@pol/app-kit";
import {
  CAT_MAX,
  type EchoApi,
  type EchoArchive,
  type EchoCity,
  type EchoEvent,
  type EchoEventData,
  type EchoModel,
  type EchoPlan,
  type EchoPref,
  NOTE_MAX,
} from "@pol/app-kit/views/echo";
import { by7, dayOf, type Heard, points, seatsOf, summary } from "./metrics.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data">;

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

interface Read {
  readonly city: EchoCity;
  readonly coordinators: ReadonlySet<string>;
  /** Events that have started and stand on the calendar, newest first. */
  readonly events: readonly EchoEvent[];
  readonly models: ReadonlyMap<string, EchoModel>;
  readonly archive: EchoArchive;
  readonly plans: ReadonlyMap<string, EchoPlan>;
}

/** An event as V0.2's view reads it. */
function shown(h: Happening, city: string): EchoEvent {
  return {
    id: h.ref,
    polis: city,
    host: h.host,
    title: h.body.title,
    start: h.body.start,
    end: h.body.end > h.body.start ? h.body.end : null,
    tz: undefined,
    place: h.body.place,
    about: h.body.about,
    scope: "",
    cover: "",
    state: h.body.cancelled ? "cancelled" : "",
  };
}

/** The newest record per key among those signed by someone in office. */
function newest<T>(items: readonly Item<T>[], inOffice: ReadonlySet<string>): Map<string, T> {
  const out = new Map<string, T>();
  for (const item of [...items].sort((a, b) => a.at - b.at)) if (inOffice.has(item.by)) out.set(item.key, item.body);
  return out;
}

export function echoOf(ctx: Ctx): EchoApi {
  const listeners = new Set<() => void>();
  let read: Read | undefined;
  let reading = false;
  let again = false;
  let pref: EchoPref = { view: "wall", intro: false };
  const notes = new Map<string, string>();

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const load = async (): Promise<void> => {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      const view = await ctx.city.refresh();
      const to = view.did;
      const now = ctx.clock.now();
      const zone = ctx.clock.zone();
      const coordinators = new Set(view.holders.coordinator);
      const [events, joins, seen, reviews, archive, cats, plans, prefs, kept] = await Promise.all([
        Events.list(ctx.store, { to }),
        Joins.list(ctx.store, { to }),
        Seen.list(ctx.store, { to }),
        Reviews.list(ctx.store, { to }),
        readArchive(ctx.store, view),
        Cats.list(ctx.store, { to }),
        Plans.list(ctx.store, { to }),
        Prefs.list(ctx.data),
        Notes.list(ctx.data),
      ]);
      const pref0 = prefs.find((p) => p.key === to)?.value;
      if (pref0) pref = pref0;
      for (const n of kept) notes.set(n.key, n.value.text);
      const catOf = newest(cats, coordinators);
      const planOf = newest(plans, coordinators);
      // The events that have started and stand on the calendar (V0.2: started, not cancelled), newest first.
      const on = calendar(view, events, joins, seen, reviews)
        .filter((h) => h.standing === "on" && h.body.start <= now)
        .sort((a, b) => b.body.start - a.body.start);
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
      const models = new Map<string, EchoModel>();
      const list = on.map((h) => {
        const e = shown(h, to);
        // In the city, V0.2 counted residents taking the event's material further: connecting it to their own
        // channels, commenting, collecting the whole event. pol's archive records none of these yet: none.
        const city: Heard[] = [];
        // Heard outside: only the echo service hears, and pol has none yet.
        const heard: Heard[] = [];
        const pts = points(e, city, heard, zone);
        const mine = joins.filter((j) => j.key === h.ref);
        models.set(e.id, {
          e,
          seats: seatsOf(e.start, mine, h.seen),
          pts,
          sum: summary(pts),
          heard: false,
          cat: catOf.get(h.ref)?.cat ?? "",
        });
        return e;
      });
      read = {
        city: { id: to, name: view.label },
        coordinators,
        events: list,
        models,
        archive: { chans, blocks },
        plans: new Map([...planOf].map(([key, plan]) => [key, { ...plan }])),
      };
    } finally {
      reading = false;
    }
    say();
    if (again) {
      again = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the view: read again.
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "echo.view");

  const mine = (city?: string): boolean => {
    const now = ctx.city.now();
    return now.me !== undefined && (city === undefined || city === now.did) && now.roles.includes("coordinator");
  };
  const guard = (e: EchoEvent): void => {
    if (!mine(e.polis)) throw new Error("回声仅限本城协调者使用");
  };
  const empty: EchoArchive = { chans: new Map(), blocks: new Map() };
  const blank = (e: EchoEvent): EchoModel => {
    const pts = points(e, [], [], ctx.clock.zone());
    return { e, seats: seatsOf(e.start, [], []), pts, sum: summary(pts), heard: false, cat: "" };
  };
  const find = (id: string): EchoEvent | null => read?.events.find((e) => e.id === id) ?? null;
  const needsService = async (): Promise<never> => {
    throw new Error(NO_SERVICE);
  };

  return {
    get me() {
      return ctx.city.now().me ?? "";
    },
    get pref() {
      return pref;
    },
    setPref(key, value) {
      pref = { ...pref, [key]: value };
      const city = ctx.city.now().did;
      void Prefs.put(ctx.data, city, pref).catch(() => undefined);
      say();
    },
    here: () => read?.city ?? null,
    steward: (city) => mine(city),
    eventsIn: (city) => (read?.city.id === city ? read.events : []),
    model: (e) => read?.models.get(e.id) ?? blank(e),
    by7: (m) => by7(m.pts),
    arch: () => read?.archive ?? empty,
    dayOf: (at, e) => dayOf(at, e.start, ctx.clock.zone()),
    // No echo service: nothing it said of the city or of a listening.
    city: () => null,
    job: () => null,
    event(id): EchoEventData | null {
      if (find(id) === null) return null;
      return {
        view: { plan: read?.plans.get(id), note: notes.get(id) ?? "", items: [], runs: [], themes: [], calls: [] },
        at: ctx.clock.now(),
      };
    },
    find,
    loadCity: () => load(),
    loadEvent: () => load(),
    async listen(e, plan) {
      guard(e);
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
    suggest: needsService,
    addLink: needsService,
    saveSettings: needsService,
    // V0.2: Hacker News, Bluesky and Mastodon need no key, so a city can always listen somewhere.
    canHear: () => true,
    coverOf: () => "",
    async note(e, text) {
      guard(e);
      await Notes.put(ctx.data, e.id, { text: text.slice(0, NOTE_MAX) });
      notes.set(e.id, text.slice(0, NOTE_MAX));
      say();
    },
    async setCat(e, cat) {
      guard(e);
      await Cats.put(ctx.store, { key: e.id, to: e.polis, body: { cat: cat.trim().slice(0, CAT_MAX) } });
      await load();
    },
    async keep(e, items, hide) {
      guard(e);
      for (const it of items) {
        if (it.url === undefined) continue;
        const title = (it.title || it.text || it.url).slice(0, 120);
        const key = newKey(ctx.clock.now(), it.url);
        await Materials.put(ctx.store, { key, to: e.polis, body: { kind: "link", title, url: it.url, event: e.id } });
        if (hide) await Hidden.put(ctx.store, { key: ref(ctx.city.now().me ?? "", key), to: e.polis, body: {} });
      }
      await load();
    },
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
