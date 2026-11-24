// 策展's model: the city's events with their reviews, hosts and takings-off,
// the usual places and the log, read from the records on this device into
// one source (model.ts CurateSnap), the tile's count as another, and what a
// curator or a coordinator signs. The app's compartment has no clock, no
// timer and no network; the time is ctx.clock's.
//
// It reads when the app comes up, and again whenever records change here.
// Only that first reading may ask the city's host for the city's chain
// (ctx.city.refresh); a reading again reads this device alone
// (ctx.city.settled): bringing it in line with the host is the sync service's
// work. A part of the snapshot that did not change keeps its reference, and
// so does each event, so a component that picks it is not drawn again.
//
// Offices are judged where records are read, and as they are now (pol's rule,
// as in kinds/events.ts): a review, a host list, a taking-off or a place list
// counts only from someone who is a curator or a coordinator now. Host lists
// and takings-off are the shared records (kinds/events.ts), folded by the
// shared calendar, so what 策展 shows is what every app shows.

import {
  type AppContext,
  calendar,
  cell,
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
  sliceUnit,
  type Tile,
  Trash,
} from "@pol/app-kit";
import {
  type CurateCity,
  type CurateEvent,
  type CurateLog,
  type CurateModel,
  type CurateOffice,
  type CurateSnap,
  type CurateSource,
  PLACE_MAX,
  PLACES_MAX,
  WHY_MAX,
} from "./model.ts";
import { Places } from "./records.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

/** Why nobody reviews, takes off or re-hosts an event the city keeps from V0.2 (zumind 0165: as the old rules were). */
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

/** Whether two readings say the same: maps and sets by their entries in order, objects and arrays by their members. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
    const there = [...b];
    let i = 0;
    for (const [k, v] of a) {
      const [k2, v2] = there[i++] ?? [];
      if (!Object.is(k, k2) || !same(v, v2)) return false;
    }
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
    const there = [...b];
    let i = 0;
    for (const v of a) if (!Object.is(v, there[i++])) return false;
    return true;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** `next`, each event that reads as in `was` kept as `was` had it; `was` itself when nothing changed. */
export function keptWorld(was: ReadonlyMap<string, CurateEvent>, next: ReadonlyMap<string, CurateEvent>): ReadonlyMap<string, CurateEvent> {
  const out = new Map<string, CurateEvent>();
  const order = [...was.keys()];
  let changed = was.size !== next.size;
  let i = 0;
  for (const [id, e] of next) {
    const old = was.get(id);
    const kept = old !== undefined && same(old, e) ? old : e;
    if (kept !== old || order[i] !== id) changed = true;
    out.set(id, kept);
    i += 1;
  }
  return changed ? out : was;
}

/** What one reading found. */
interface Read {
  readonly me: string;
  readonly city: CurateCity | null;
  readonly reviewers: ReadonlySet<string>;
  readonly office: CurateOffice;
  readonly world: ReadonlyMap<string, CurateEvent>;
  readonly log: readonly CurateLog[];
  /** Something written here has not reached the city's host. */
  readonly waiting: boolean;
}

const EMPTY: CurateSnap = { loaded: false, me: "", city: null, office: "", world: new Map(), log: [], online: true };

/** Every version a path has held, read and checked: the history a log is made of. */
async function history<T>(ctx: Ctx, kind: RecordType<T>, to: string): Promise<Item<T>[]> {
  const held = await ctx.store.query({ type: kind.type, to, all: true });
  return held
    .map((h) => kind.parse(h))
    .filter((item): item is Item<T> => item !== undefined)
    .sort(newest);
}

/** What the desktop's tile says: how many of the city's events wait for review, to someone who reviews them. */
function tileOf(s: CurateSnap): Tile {
  if (s.office === "" || s.city === null) return {};
  let waiting = 0;
  for (const e of s.world.values()) if (e.review === "wait" && e.trash === null && e.scope !== "link") waiting += 1;
  return waiting > 0 ? { waiting, label: `${waiting} 场待审核` } : {};
}

export function deskOf(ctx: Ctx): CurateModel {
  const snap = cell(EMPTY);
  const tile = cell<Tile>({});
  let read: Read | undefined;
  let opened = false;
  let running: Promise<void> | undefined;
  let queued: Promise<void> | undefined;

  const readNow = async (): Promise<Read> => {
    const view = opened ? await ctx.city.settled() : await ctx.city.refresh();
    opened = true;
    const me = view.me ?? "";
    const to = view.did;
    const reviewers = new Set([...view.holders.curator, ...view.holders.coordinator]);
    const office: CurateOffice = view.holders.coordinator.includes(me) ? "coordinator" : view.holders.curator.includes(me) ? "curator" : "";
    if (to === "") return { me, city: null, reviewers, office: "", world: new Map(), log: [], waiting: false };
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

    const waiting = [...reviews, ...hostLists, ...trash, ...places].some((r: Item<unknown>) => r.by === me && r.pending);
    return { me, city, reviewers, office, world, log, waiting };
  };

  /** Hands the page what was read; each part that reads as before keeps its reference, and nothing is said when none changed. */
  const publish = (r: Read): void => {
    const was = snap.getSnapshot();
    const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
    const next: CurateSnap = {
      loaded: true,
      me: r.me,
      city: keep(was.city, r.city),
      office: r.office,
      world: keptWorld(was.world, r.world),
      log: keep(was.log, r.log),
      online: !r.waiting,
    };
    const changed = (Object.keys(next) as (keyof CurateSnap)[]).some((k) => next[k] !== was[k]);
    if (changed) snap.set(next);
    const said = tileOf(changed ? next : was);
    if (!same(said, tile.getSnapshot())) tile.set(said);
  };

  const runOnce = (): Promise<void> => {
    const p = (async () => {
      read = await readNow();
      publish(read);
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
    sliceUnit("curate.records", [
      { to: cityDid, type: "ev/*" },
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
    "curate.desk",
  );
  reload();

  /** Refuses in the step that does it: only a curator or a coordinator now signs for 策展, in the city this device is in. */
  const office = (): string => {
    const now = ctx.city.now();
    const me = now.me ?? "";
    if (me === "" || !read?.reviewers.has(me) || read.city === null || read.city.id !== now.did) throw new Error("仅协调者和策展人可访问");
    return now.did;
  };
  /** Refuses in the step that does it: what the city keeps from V0.2 stays as V0.2 left it. */
  const open = (e: CurateEvent): void => {
    if (e.archived === true || read?.world.get(e.id)?.archived === true) throw new Error(ARCHIVED);
  };
  const judge = async (list: readonly CurateEvent[], body: { ok: boolean; why?: string }): Promise<boolean> => {
    const to = office();
    for (const e of list) open(e);
    for (const e of list) await Reviews.put(ctx.store, { key: e.id, to, body });
    await load();
    return true;
  };
  const setPlaces = async (list: readonly string[]): Promise<boolean> => {
    const to = office();
    await Places.put(ctx.store, { key: "list", to, body: { places: cleanPlaces(list) } });
    await load();
    return true;
  };
  const places = (): readonly string[] => read?.city?.places ?? [];

  return {
    sources: { curate: snap },
    tile,
    pass: async (list) => (list.length === 0 ? false : judge(list, { ok: true })),
    async decline(list, why) {
      if (list.length === 0) return false;
      const said = why.trim().slice(0, WHY_MAX);
      return judge(list, said === "" ? { ok: false } : { ok: false, why: said });
    },
    async bin(e, on) {
      const to = office();
      open(e);
      await Trash.put(ctx.store, { key: e.id, to, body: { on } });
      await load();
      return true;
    },
    async setHosts(e, hosts) {
      const to = office();
      open(e);
      const list = [...new Set(hosts)].filter((who) => who !== "");
      if (list.length === 0) return false;
      await HostLists.put(ctx.store, { key: e.id, to, body: { hosts: list } });
      await load();
      return true;
    },
    async addPlace(name) {
      const v = name.trim().slice(0, PLACE_MAX);
      if (v === "" || places().includes(v)) return false;
      if (places().length >= PLACES_MAX) throw refusal("常用地点最多 {n} 个", { n: PLACES_MAX });
      return setPlaces([...places(), v]);
    },
    removePlace: (name) => setPlaces(places().filter((x) => x !== name)),
  };
}
