// What 活动 hands to the view that came with pol (V0.2's events): every event
// the device knows of, folded as V0.2's views read them (fold.ts), and the
// record actions of V0.2's index.js. Read from the records on this device and
// kept in memory, so the view never waits; ctx.store.watch says when to read
// again. The compartment has no clock, timer or network: time is ctx.clock's.
//
// Who may do what is judged in each action, as V0.2's rules say (EVENTS.md):
// anyone with an identity makes an event and signs up; a host edits, starts,
// ends, cancels, lets people in and checks them in; the first host or a
// curator or coordinator sets the host list; a curator or coordinator reviews.

import {
  type AppContext,
  Decisions,
  Edits,
  type EventBody,
  Events,
  type Guest,
  HostLists,
  hostAt,
  Joins,
  newKey,
  type PAGE_SERVICES,
  Reviews,
  ref,
  reviewersOf,
  Seen,
} from "@pol/app-kit";
import {
  type CheckHow,
  CREW_MAX,
  type Ev,
  type EventsApi,
  type EvFields,
  GUESTS_MAX,
  MODS_MAX,
  type Seen as SeenMarks,
  WHY_MAX,
} from "@pol/app-kit/views/events";
import type { ValueMap } from "@pol/zu";
import { endOf, type Folded, fold } from "./fold.ts";
import { notYet } from "./later.ts";

export type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data">;

/** Where this device keeps the page's choices and what the person has seen (ctx.data types). */
export const PREF = "events/pref";
export const MARKS = "events/marks";

const HOUR = 3_600_000;
const LIVE_GRACE = 12 * HOUR;
const DEFAULT_PREF: Readonly<Record<string, string>> = { when: "up", view: "list", f: "all" };

/** Where an event is now (V0.2's phase, without the run sheet's steps). */
export function phase(e: Ev, now: number): "cancelled" | "ended" | "past" | "live" | "due" | "upcoming" {
  if (e.state === "cancelled" || e.state === "ended") return e.state;
  if (e.state === "live") return now > Math.max(endOf(e), e.stateAt) + LIVE_GRACE ? "past" : "live";
  if (now > endOf(e)) return "past";
  return now >= e.start ? "due" : "upcoming";
}
export const over = (e: Ev, now: number): boolean => {
  const p = phase(e, now);
  return p === "ended" || p === "past" || (e.state === "cancelled" && now > endOf(e));
};

const clip = (text: string, max: number): string => [...text].slice(0, max).join("");

const cleanTags = (list: readonly string[]): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    const tag = clip(x.trim(), 20).trim();
    if (tag === "" || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
    if (out.length === 3) break;
  }
  return out;
};

const people = (list: readonly string[], max: number): string[] => [...new Set(list.filter((x) => x !== ""))].slice(0, max);

/** The record body for these fields over `base` (the event as it is now, or nothing for a new one). */
export function bodyFor(fields: EvFields, base: EventBody | undefined, now: number): EventBody {
  const start = fields.start ?? base?.start ?? now;
  const title = clip((fields.title ?? base?.title ?? "").trim(), 80);
  if (title === "") throw new Error("请填写活动名称");
  const end =
    fields.end === undefined
      ? base?.end !== undefined && base.end > start
        ? base.end
        : start + 3 * HOUR
      : (fields.end ?? start + 3 * HOUR);
  if (!(end > start)) throw new Error("结束时间须晚于开始时间");
  const out: Record<string, unknown> = { ...(base ?? {}) };
  Object.assign(out, {
    title,
    start,
    end,
    place: clip((fields.place ?? base?.place ?? "").trim(), 120),
    about: clip(fields.about ?? base?.about ?? "", 4000),
  });
  if (fields.tz !== undefined) out.tz = clip(fields.tz, 64);
  if (fields.scope !== undefined) out.scope = fields.scope;
  if (fields.agenda !== undefined) {
    out.agenda = fields.agenda.slice(0, 50).map((a) => ({
      at: a.at,
      title: clip(a.title, 120),
      who: clip(a.who, 80),
      ...(a.by === undefined ? {} : { by: a.by }),
      ...(a.use === undefined ? {} : { use: a.use }),
    }));
  }
  for (const key of ["cover", "tint", "motif", "medal"] as const) {
    const value = fields[key];
    if (value !== undefined) {
      if (value === "") delete out[key];
      else out[key] = value;
    }
  }
  if (fields.medal === "") delete out.frame;
  else if (fields.frame !== undefined) out.frame = fields.frame === "badge" ? "badge" : "stamp";
  if (fields.crew !== undefined) out.crew = people(fields.crew, CREW_MAX);
  if (fields.mods !== undefined) out.mods = people(fields.mods, MODS_MAX);
  if (fields.guests !== undefined) {
    const had = new Map((base?.guests ?? []).map((g) => [g.who, g.at]));
    out.guests = people(fields.guests, GUESTS_MAX).map((who): Guest => ({ who, at: had.get(who) ?? now }));
  }
  if (fields.plan !== undefined) {
    if (fields.plan === null) delete out.plan;
    else if (Number.isInteger(fields.plan) && fields.plan >= 1) out.plan = fields.plan;
  }
  if (fields.approve !== undefined) {
    // Turning approval on leaves those already going where they are.
    if (fields.approve && base?.approve !== true) out.approveSince = now;
    out.approve = fields.approve;
  }
  if (fields.tags !== undefined) out.tags = cleanTags(fields.tags);
  return out as unknown as EventBody;
}

interface Marks {
  review: SeenMarks;
  join: SeenMarks;
}

export function eventsOf(ctx: Ctx): EventsApi {
  const listeners = new Set<() => void>();
  let read: Folded | undefined;
  let reading = false;
  let again = false;
  let pref: Record<string, string> = { ...DEFAULT_PREF };
  let marks: Marks | undefined;
  const empty = new Map<string, Ev>();

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const me = (): string => ctx.city.now().me ?? "";
  const to = (): string => ctx.city.now().did;
  const now = (): number => ctx.clock.now();

  const loadMarks = async (): Promise<void> => {
    if (marks) return;
    const [prefs, kept] = await Promise.all([ctx.data.read(PREF), ctx.data.read(MARKS)]);
    const mine = prefs.find((x) => x.key === "pref")?.value as Record<string, string> | undefined;
    if (mine) pref = { ...DEFAULT_PREF, ...mine };
    const at = now();
    const of = (key: string): SeenMarks => (kept.find((x) => x.key === key)?.value as SeenMarks | undefined) ?? { since: at, ids: {} };
    marks = { review: of("review"), join: of("join") };
  };

  const load = async (): Promise<void> => {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      const city = await ctx.city.refresh();
      const q = { to: city.did };
      const [events, edits, hosts, joins, decisions, seen, reviews] = await Promise.all([
        Events.list(ctx.store, q),
        Edits.list(ctx.store, q),
        HostLists.list(ctx.store, q),
        Joins.list(ctx.store, q),
        Decisions.list(ctx.store, q),
        Seen.list(ctx.store, q),
        Reviews.list(ctx.store, q),
        loadMarks(),
      ]);
      read = fold(city, { events, edits, hosts, joins, decisions, seen, reviews });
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
  ctx.effect(() => stop, "events.world");

  /** The event as it is now, read again from what was folded (the view may hold an older copy). */
  const fresh = (e: Ev): Ev => {
    const x = read?.world.get(e.id);
    if (!x) throw new Error("没有这场活动");
    return x;
  };
  const isHost = (e: Ev, who = me()): boolean => who !== "" && hostAt(read?.turns.get(e.id) ?? [], who);
  const mustHost = (e: Ev): Ev => {
    const x = fresh(e);
    if (!isHost(x)) throw new Error("只有主办能这样做");
    return x;
  };
  const reviewer = (who = me()): boolean => who !== "" && reviewersOf(ctx.city.now()).has(who);
  const mustMe = (): string => {
    const who = me();
    if (who === "") throw new Error("请先登录");
    return who;
  };

  /** Writes the event as a host leaves it: the first host rewrites the event, a co-host signs their own edit. */
  const write = async (e: Ev, body: EventBody): Promise<void> => {
    if (me() === e.host) await Events.put(ctx.store, { key: e.key, to: e.polis, body });
    else await Edits.put(ctx.store, { key: e.id, to: e.polis, body });
  };
  const change = async (e: Ev, patch: EvFields): Promise<void> => {
    const x = mustHost(e);
    const base = read?.bodies.get(x.id);
    await write(x, bodyFor(patch, base, now()));
  };
  const keepMarks = (key: "review" | "join"): void => {
    if (!marks) return;
    void ctx.data.write(MARKS, key, marks[key] as unknown as ValueMap).catch(() => undefined);
  };

  const make = async (fields: EvFields): Promise<{ id: string; key: string }> => {
    const who = mustMe();
    const at = now();
    const body = bodyFor(fields, undefined, at);
    const key = newKey(at, body.title);
    await Events.put(ctx.store, { key, to: to(), body });
    return { id: ref(who, key), key };
  };

  const check = async (e: Ev, who: string, undo: boolean): Promise<void> => {
    await Seen.put(ctx.store, {
      key: `${e.key}~${who}`,
      to: e.polis,
      body: undo ? { who, event: e.id, undo: true } : { who, event: e.id, how: "manual" },
    });
  };

  const decisionMark = (e: Ev, who: string): string | null => {
    if (isHost(e, who)) return null;
    const p = e.people.get(who);
    if (p?.status === "going" && p.okAt !== null && p.okBy !== who) return `ok:${p.okAt}`;
    if (p?.status === "rejected" && p.noAt !== null && p.noBy !== who) return `no:${p.noAt}`;
    return null;
  };

  const api: EventsApi = {
    get me() {
      return me();
    },
    get pref() {
      return pref;
    },
    setPref(key, value) {
      pref = { ...pref, [key]: value };
      void ctx.data.write(PREF, "pref", pref).catch(() => undefined);
    },
    world: () => read?.world ?? empty,
    gone: (id) => read?.gone.has(id) ?? false,
    curates: (cityId) => cityId !== null && cityId === to() && reviewer(),
    online: () => true,
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    load: reload,
    look(id) {
      if (id !== "") api.seeReview(id);
    },
    reviewSeen: () => marks?.review ?? { since: 0, ids: {} },
    joinSeen: () => marks?.join ?? { since: 0, ids: {} },
    seeReview(id) {
      const e = read?.world.get(id);
      if (!e || !marks) return;
      let moved = false;
      if (e.reviewRec !== "" && isHost(e) && e.reviewAt >= marks.review.since && marks.review.ids[id] !== e.reviewRec) {
        marks.review = { ...marks.review, ids: { ...marks.review.ids, [id]: e.reviewRec } };
        keepMarks("review");
        moved = true;
      }
      const mark = decisionMark(e, me());
      if (mark !== null && marks.join.ids[id] !== mark) {
        marks.join = { ...marks.join, ids: { ...marks.join.ids, [id]: mark } };
        keepMarks("join");
        moved = true;
      }
      if (moved) say();
    },
    hostPicks: (e) => [...new Set([...ctx.city.now().residents, ...e.going.keys()])].filter((who) => who !== ""),
    walkIns: (e) => ctx.city.now().residents.filter((who) => !e.people.has(who) && !isHost(e, who)),
    refused: () => new Set(),
    coverOf: () => "",

    async create(fields) {
      const { id } = await make(fields);
      await load();
      return id;
    },
    async copy(e, fields) {
      const like = fresh(e);
      const start = fields.start ?? like.start;
      const shift = start - like.start;
      const { id } = await make({
        ...(like.agenda.length ? { agenda: like.agenda.map((a) => ({ ...a, at: a.at + shift })) } : {}),
        ...(like.tint ? { tint: like.tint } : {}),
        ...(like.motif ? { motif: like.motif } : {}),
        ...(like.plan !== null ? { plan: like.plan } : {}),
        ...(like.approve ? { approve: true } : {}),
        ...(like.tags.length ? { tags: like.tags } : {}),
        scope: like.scope,
        ...fields,
      });
      const others = like.hosts.filter((x) => x !== me());
      if (others.length) await HostLists.put(ctx.store, { key: id, to: to(), body: { hosts: [me(), ...others] } });
      await load();
      return id;
    },
    async edit(e, patch) {
      await change(e, patch);
      await load();
    },
    async state(e, target) {
      const x = mustHost(e);
      const base = read?.bodies.get(x.id);
      if (!base) throw new Error("没有这场活动");
      const rest: Record<string, unknown> = { ...base };
      delete rest.state;
      delete rest.cancelled;
      if (target === "cancelled") Object.assign(rest, { state: "cancelled", cancelled: true });
      else if (target === "live" || target === "ended" || target === "removed") rest.state = target;
      else if (target !== "upcoming") throw new Error(`no such state: ${target}`);
      await write(x, rest as unknown as EventBody);
      await load();
    },
    async setHosts(e, hosts) {
      const x = fresh(e);
      const who = mustMe();
      if (!(who === x.host && isHost(x)) && !reviewer()) throw new Error("只有首位主办或本城的策展人、协调者能改主办名单");
      await HostLists.put(ctx.store, { key: x.id, to: x.polis, body: { hosts: [...new Set(hosts)] } });
      await load();
    },
    async hostNow(e) {
      await load();
      const x = read?.world.get(e.id);
      return x !== undefined && isHost(x);
    },
    async join(e) {
      mustMe();
      const x = fresh(e);
      const at = now();
      if (x.state === "cancelled") throw new Error("活动已取消");
      if (over(x, at)) throw new Error("活动已结束");
      if (at >= x.start) throw new Error("活动已开始，报名已截止");
      const p = x.people.get(me());
      if (p && (p.status === "going" || p.status === "pending" || p.status === "checked")) return;
      if (x.cap !== null && x.going.size >= x.cap && !x.approve) throw new Error("人数已满");
      await Joins.put(ctx.store, { key: x.id, to: x.polis, body: {} });
      await load();
    },
    async leave(e) {
      mustMe();
      await Joins.remove(ctx.store, { key: e.id, to: e.polis });
      await load();
    },
    async decide(e, whos, ok, why = "") {
      const x = mustHost(e);
      const said = ok ? "" : clip(why.trim(), WHY_MAX);
      for (const who of whos) {
        await Decisions.put(ctx.store, {
          key: `${x.id}~${who}`,
          to: x.polis,
          body: { event: x.id, who, ok, ...(said === "" ? {} : { why: said }) },
        });
      }
      await load();
    },
    async checkIn(e, who, how: CheckHow = {}) {
      if (how.ticket !== undefined) notYet("tickets");
      let x = mustHost(e);
      if (how.add && !x.going.has(who)) {
        if (x.guests.length >= GUESTS_MAX) throw new Error(`没有报名。直接加的人已满 ${GUESTS_MAX} 个，不能再加入并签到`);
        await change(x, { guests: [...x.guests, who] });
        await load();
        x = fresh(x);
      }
      if (how.ok) {
        await Decisions.put(ctx.store, { key: `${x.id}~${who}`, to: x.polis, body: { event: x.id, who, ok: true } });
      }
      await check(x, who, false);
      await load();
      return true;
    },
    async checkInMany(e, whos) {
      const x = mustHost(e);
      for (const who of whos) await check(x, who, false);
      await load();
      return true;
    },
    async undoCheck(e, who) {
      await check(mustHost(e), who, true);
      await load();
      return true;
    },
    async uncheck(e, who) {
      await check(mustHost(e), who, true);
      await load();
    },
    async uncheckMany(e, whos) {
      const x = mustHost(e);
      for (const who of whos) await check(x, who, true);
      await load();
    },
    async review(e, ok, why = "") {
      if (!reviewer()) throw new Error("只有本城的策展人、协调者能审核活动");
      const said = ok ? "" : clip(why.trim(), 400);
      await Reviews.put(ctx.store, { key: e.id, to: e.polis, body: { ok, ...(said === "" ? {} : { why: said }) } });
      await load();
    },

    ticket: async () => notYet("tickets"),
    readTicket: async () => notYet("tickets"),
    uploadCover: async () => notYet("files"),
    covers: async () => notYet("files"),
    medals: async () => notYet("ai"),
    badge: async () => notYet("badges"),
    linkCard: async () => notYet("links"),
    places: async () => notYet("geo"),
    importFrom: async () => notYet("calendars"),
    pushTo: async () => notYet("cities"),
  };
  return api;
}
