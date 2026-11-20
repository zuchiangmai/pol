// What 策展 hands to the view that came with pol (V0.2's curate): the city's
// events with their reviews, hosts and takings-off, the usual places and the
// log, read from the records on this device and kept in memory, so the view
// never waits. The compartment has no clock, no timer and no network; the time
// is ctx.clock's.
//
// Offices are judged where records are read, and as they are now (pol's rule,
// as in kinds/events.ts): a review, a host list, a taking-off or a place list
// counts only from someone who is a curator or a coordinator now. Host lists
// and takings-off are the shared records (kinds/events.ts), folded by the
// shared calendar, so what 策展 shows is what every app shows.

import {
  type AppContext,
  calendar,
  Edits,
  type EventBody,
  Events,
  fileCid,
  HostLists,
  IntakeGrants,
  type Item,
  Joins,
  type PAGE_SERVICES,
  parseRef,
  type RecordType,
  Reviews,
  readV02,
  refusal,
  Seen,
  Trash,
} from "@pol/app-kit";
import {
  type CurateCity,
  type CurateDesk,
  type CurateEvent,
  type CurateLog,
  type CurateSource,
  PLACE_MAX,
  PLACES_MAX,
  WHY_MAX,
} from "@pol/app-kit/views/curate";
import { Places } from "./records.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

/** Why nobody reviews, takes off or re-hosts an event the city keeps from V0.2 (the view says the same). */
export const ARCHIVED = "这场活动来自旧版，主办还没有升级，保持旧版的审核结果。";

/** V0.2's cleanPlaces: trimmed, cut to PLACE_MAX, each once, at most PLACES_MAX. */
export const cleanPlaces = (list: readonly string[]): string[] =>
  [...new Set(list.map((x) => x.trim().slice(0, PLACE_MAX)).filter((x) => x !== ""))].slice(0, PLACES_MAX);

/** Where an event taken in came from, in V0.2's shape; null for the city's own. */
const sourceOf = (body: EventBody): CurateSource | null =>
  body.src
    ? {
        from: body.src.from,
        id: body.src.id,
        url: body.src.url ?? "",
        group: body.src.group ?? "",
        host: body.src.host ?? "",
        series: body.src.series ?? "",
      }
    : null;

/** Newest first; the same moment by CID, so every device picks the same one. */
const newest = <T>(a: Item<T>, b: Item<T>): number => b.at - a.at || (a.cid < b.cid ? 1 : -1);

interface Read {
  readonly city: CurateCity;
  readonly reviewers: ReadonlySet<string>;
  readonly world: ReadonlyMap<string, CurateEvent>;
  readonly log: readonly CurateLog[];
  /** Something written here has not reached the city's host. */
  readonly waiting: boolean;
}

/** Every version a path has held, read and checked: the history a log is made of. */
async function history<T>(ctx: Ctx, kind: RecordType<T>, to: string): Promise<Item<T>[]> {
  const held = await ctx.store.query({ type: kind.type, to, all: true });
  return held
    .map((h) => kind.parse(h))
    .filter((item): item is Item<T> => item !== undefined)
    .sort(newest);
}

export function deskOf(ctx: Ctx): CurateDesk {
  const listeners = new Set<() => void>();
  let read: Read | undefined;
  let reading = false;
  let again = false;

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
      const reviewers = new Set([...view.holders.curator, ...view.holders.coordinator]);
      const [real, realJoins, seen, reviews, reviewLog, edits, realHosts, trash, trashLog, places, v02, grants] = await Promise.all([
        Events.list(ctx.store, { to }),
        Joins.list(ctx.store, { to }),
        Seen.list(ctx.store, { to }),
        Reviews.list(ctx.store, { to }),
        history(ctx, Reviews, to),
        Edits.list(ctx.store, { to }),
        HostLists.list(ctx.store, { to }),
        Trash.list(ctx.store, { to }),
        history(ctx, Trash, to),
        Places.list(ctx.store, { to, key: "list" }),
        readV02(ctx.store, to, ["ev/*"]),
        IntakeGrants.list(ctx.store, { to }),
      ]);
      // With what the city keeps from V0.2 for the hosts who have not signed it again (kinds/v02.ts): as V0.2 left it.
      const events = v02.with(Events, real);
      const joins = v02.with(Joins, realJoins);
      const hostLists = v02.with(HostLists, realHosts);
      const counted = <T>(list: readonly Item<T>[]): Item<T>[] => list.filter((r) => reviewers.has(r.by));
      // The usual places: the newest list by someone in office; until there is one, the list V0.2 left (kinds/v02.ts).
      const kept =
        counted(places).sort(newest)[0] ??
        v02
          .with(Places, places)
          .filter((p) => p.archived === true)
          .sort(newest)[0];
      const city: CurateCity = {
        id: to,
        name: view.label,
        logo: "",
        places: kept ? cleanPlaces(kept.body.places) : [],
        members: new Set(view.residents),
      };

      // Standing, the reason, the hosts, the body as its hosts left it, who is coming and whether a reviewer took it off
      // are the calendar's, as every app reads it; 策展 keeps the events taken off, to put them back.
      const standing = new Map(
        calendar(view, events, joins, seen, reviews, {
          edits,
          hosts: hostLists,
          trash,
          keepBinned: true,
          links: v02.links,
          listedBefore: (event) => v02.listedBefore(event),
          grants,
        }).map((h) => [h.ref, h]),
      );
      const lastReview = new Map<string, Item<{ readonly ok: boolean; readonly why?: string }>>();
      for (const r of counted(reviews).sort(newest)) if (!lastReview.has(r.key)) lastReview.set(r.key, r);
      const everOk = new Set(
        counted(reviewLog)
          .filter((r) => r.body.ok)
          .map((r) => r.key),
      );

      const world = new Map<string, CurateEvent>();
      for (const item of events) {
        const h = standing.get(`${item.by}~${item.key}`);
        if (!h) continue;
        const { body } = h;
        const review = lastReview.get(h.ref);
        const selfListed = reviewers.has(h.host);
        const state = h.standing === "declined" ? "no" : h.standing === "pending" ? "wait" : "ok";
        world.set(h.ref, {
          id: h.ref,
          host: h.host,
          by: h.host,
          at: h.at,
          title: body.title,
          about: body.about,
          place: body.place,
          start: body.start,
          end: body.end > body.start ? body.end : null,
          tz: body.tz ?? "",
          scope: body.scope ?? "public",
          polis: to,
          state: body.cancelled === true || body.state === "cancelled" ? "cancelled" : "",
          stateAt: 0,
          agenda: [...(body.agenda ?? [])],
          steps: [],
          cover: body.coverFile ? fileCid(body.coverFile) : (body.cover ?? ""),
          coverType: body.coverFile?.mime ?? "",
          image: body.src ? (body.image ?? "") : "",
          tint: body.tint ?? "",
          review: state,
          why: state === "no" ? (h.why ?? "") : "",
          reviewBy: review?.by ?? "",
          reviewAt: review?.at ?? 0,
          everListed: selfListed || everOk.has(h.ref) || h.archived === true || v02.listedBefore(item),
          trash: h.binned ?? null,
          src: sourceOf(body),
          autoBy: "",
          hosts: [...(h.hosts ?? [h.host])],
          going: new Map(h.joined.map((who) => [who, joins.find((j) => j.by === who && j.key === h.ref)?.at ?? 0])),
          pending: item.pending,
          ...(h.archived ? { archived: true } : {}),
        });
      }

      // 记录: what was signed with the office. A review that says no is 撤回 when the event had been on the calendar before it.
      const title = (id: string): string => world.get(id)?.title ?? "";
      const log: CurateLog[] = [];
      for (const r of counted(reviewLog)) {
        const host = parseRef(r.key)?.by ?? "";
        const before = reviewers.has(host) || counted(reviewLog).some((o) => o.key === r.key && o.body.ok && o.at < r.at);
        log.push({
          kind: "review",
          id: r.cid,
          at: r.at,
          by: r.by,
          ok: r.body.ok,
          off: !r.body.ok && before,
          ev: r.key,
          title: title(r.key),
          why: r.body.ok ? "" : (r.body.why ?? ""),
        });
      }
      for (const r of counted(trashLog)) {
        if (!world.has(r.key)) continue;
        log.push({ kind: "trash", id: r.cid, at: r.at, by: r.by, on: r.body.on, ev: r.key, title: title(r.key) });
      }
      if (kept) log.push({ kind: "place", id: kept.cid, at: kept.at, by: kept.by, n: city.places.length });
      log.sort((a, b) => b.at - a.at);

      const me = view.me;
      const mineWaiting = [...reviews, ...hostLists, ...trash, ...places].some((r: Item<unknown>) => r.by === me && r.pending);
      read = { city, reviewers, world, log, waiting: mineWaiting };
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
  ctx.effect(() => stop, "curate.desk");

  const me = (): string => ctx.city.now().me ?? "";
  const may = (who: string): boolean => who !== "" && read !== undefined && read.reviewers.has(who);
  const mine = (): CurateCity[] => (read && may(me()) ? [read.city] : []);
  /** Refuses in the step that does it: only a curator or a coordinator signs for 策展. */
  const office = (c: CurateCity): string => {
    if (!may(me()) || c.id !== ctx.city.now().did) throw new Error("仅协调者和策展人可访问");
    return c.id;
  };
  const world = (): ReadonlyMap<string, CurateEvent> => read?.world ?? new Map();

  /** Refuses in the step that does it: what the city keeps from V0.2 stays as V0.2 left it. */
  const open = (e: CurateEvent): void => {
    if (e.archived === true || read?.world.get(e.id)?.archived === true) throw new Error(ARCHIVED);
  };
  const judge = async (c: CurateCity, list: readonly CurateEvent[], body: { ok: boolean; why?: string }): Promise<boolean> => {
    const to = office(c);
    for (const e of list) open(e);
    for (const e of list) await Reviews.put(ctx.store, { key: e.id, to, body });
    await load();
    return true;
  };
  const setPlaces = async (c: CurateCity, list: readonly string[]): Promise<boolean> => {
    const to = office(c);
    await Places.put(ctx.store, { key: "list", to, body: { places: cleanPlaces(list) } });
    await load();
    return true;
  };

  return {
    get me() {
      return me();
    },
    load: reload,
    // As the embassy's: read once, or there is no city to read.
    settled: () => read !== undefined || (ctx.city.now().loaded && ctx.city.now().did === ""),
    mine,
    reviews: (c, who = me()) => c !== null && c.id === read?.city.id && may(who),
    world,
    cityEvents: (_c, w = world()) => [...w.values()].filter((e) => e.trash === null && e.scope !== "link"),
    binned: (_c, w = world()) => [...w.values()].filter((e) => e.trash !== null).sort((a, b) => (b.trash?.at ?? 0) - (a.trash?.at ?? 0)),
    pass: async (c, list) => (list.length === 0 ? false : judge(c, list, { ok: true })),
    decline: async (c, list, why) => {
      if (list.length === 0) return false;
      const said = why.trim().slice(0, WHY_MAX);
      return judge(c, list, said === "" ? { ok: false } : { ok: false, why: said });
    },
    async bin(c, e, on, series = false) {
      const to = office(c);
      open(e);
      await Trash.put(ctx.store, { key: e.id, to, body: series ? { on, series: true } : { on } });
      await load();
      return true;
    },
    laterInSeries: () => [],
    async setHosts(c, e, hosts) {
      const to = office(c);
      open(e);
      const list = [...new Set(hosts)].filter((who) => who !== "");
      if (list.length === 0) return false;
      await HostLists.put(ctx.store, { key: e.id, to, body: { hosts: list } });
      await load();
      return true;
    },
    async addPlace(c, name) {
      const v = name.trim().slice(0, PLACE_MAX);
      if (v === "" || c.places.includes(v)) return false;
      if (c.places.length >= PLACES_MAX) throw refusal("常用地点最多 {n} 个", { n: PLACES_MAX });
      return setPlaces(c, [...c.places, v]);
    },
    removePlace: (c, name) =>
      setPlaces(
        c,
        c.places.filter((x) => x !== name),
      ),
    logOf: () => [...(read?.log ?? [])],
    online: () => !(read?.waiting ?? false),
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    pick(id) {
      const all = mine();
      return all.find((c) => c.id === id) ?? all[0] ?? null;
    },
    follow: () => {},
    coverOf(e) {
      if (e.cover !== "" && e.coverType !== "") return { cid: e.cover, type: e.coverType };
      return e.src !== null && e.image !== "" ? { url: e.image } : null;
    },
  };
}
