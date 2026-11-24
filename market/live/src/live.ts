// 现场's model: the city's events, and each one's room (its thoughts, likes
// and hides, who sits where, the city's summary of it), read from the records
// on this device into one source (model.ts Live); and what people do in a
// room, as actions. The app's compartment has no clock, no timer and no
// network; the time is ctx.clock's. Polling the summary while a room is shown
// needs a timer, so it is the interface plugin's: it calls `poll`.
//
// It reads when the app comes up, and again whenever records change here.
// Only that first reading may ask the city's host for the city's chain
// (ctx.city.refresh); a reading again reads this device alone
// (ctx.city.settled): bringing it in line with the host is the sync service's
// work. A part that did not change keeps its reference, so a component that
// picks it is not drawn again.
//
// The room's views: when the page polls and the summary is stale, the device
// of someone who moderates the event asks the city's AI service (svc.ai,
// optional) with V0.2's prompt (summary.ts) and signs the summary as a
// live/view record; every device draws the newest one a moderator signed.
// Others only read.

import {
  type AppContext,
  cell,
  clock,
  type Happening,
  type Item,
  Materials,
  newKey,
  type PAGE_SERVICES,
  readCalendar,
  ref,
  reviewersOf,
  sliceUnit,
} from "@pol/app-kit";
import type { Live, LiveCity, LiveEvent, LiveModel, Room, RoomView, Thought, ViewDoc } from "./model.ts";
import { SAY_MAX } from "./model.ts";
import { type Asked, agreed, byNew, type Heard, missingOf, nextAsk, pendingOf, place, seatOrder, thoughtsOf } from "./place.ts";
import { Hides, Leans, type Say, Says, type ViewBody, Views } from "./records.ts";
import {
  AFTER_END,
  answerOf,
  BACKOFF_MS,
  CALLS_MAX,
  GAP_MS,
  goneOf,
  merge,
  OUT_TOKENS,
  outOf,
  pick,
  stale,
  viewsPrompt,
} from "./summary.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number], "svc.ai">;

/** What the room rejects with: its source words, which the page says in the person's language (withSaid). */
export const REFUSED = {
  /** Thoughts are residents': someone else writes nothing here. */
  resident: "仅本城居民可发表想法",
  /** Hiding, restoring and collecting are for those who moderate the event. */
  host: "仅主办可执行此操作",
  /** A hide is its signer's own record: another host's stays until they take it back. */
  mine: "此条由另一位主办隐藏，仅隐藏者可恢复",
} as const;

/** Where a host has taken the event: started, ended, cancelled, or not yet (""). */
function hostState(e: Happening): LiveEvent["state"] {
  if (e.standing === "cancelled" || e.body.state === "cancelled") return "cancelled";
  return e.body.state === "live" || e.body.state === "ended" ? e.body.state : "";
}

/**
 * An event of the city's calendar as 现场 reads one. `reviewers`: the curators and coordinators in office, who may
 * hide in any event (V0.2 let those who curate act as hosts); with the moderators the hosts named.
 */
export function eventOf(e: Happening, city: string, reviewers: readonly string[]): LiveEvent {
  const review = e.standing === "on" || e.standing === "cancelled" ? "ok" : e.standing === "pending" ? "pending" : "no";
  return {
    id: e.ref,
    title: e.body.title,
    start: e.body.start,
    end: e.body.end,
    tz: e.body.tz,
    place: e.body.place,
    polis: city,
    scope: e.body.scope ?? "public",
    review,
    state: hostState(e),
    hosts: e.hosts ?? [e.host],
    mods: [...new Set([...(e.body.mods ?? []), ...reviewers])],
    going: new Set(e.joined),
    here: new Set(e.seen),
  };
}

/** Who may hide in this event: its hosts, the moderators they named, and the curators and coordinators in office now. */
export const moderates = (e: LiveEvent, who: string): boolean => who !== "" && (e.hosts.includes(who) || e.mods.includes(who));

/**
 * One event's thoughts. A thought counts when a resident wrote it for this event; a like is a live/lean at the
 * thought's ref; a thought is hidden while someone who moderates the event holds a live/hide at its ref.
 */
export function fold(
  e: LiveEvent,
  says: readonly Item<Say>[],
  leans: readonly Item<object>[],
  hides: readonly Item<object>[],
  residents: ReadonlySet<string>,
): Thought[] {
  const likes = new Map<string, Set<string>>();
  for (const lean of leans) {
    const set = likes.get(lean.key) ?? new Set<string>();
    set.add(lean.by);
    likes.set(lean.key, set);
  }
  const hidden = new Set(hides.filter((h) => moderates(e, h.by)).map((h) => h.key));
  const out = new Map<string, Thought>();
  for (const say of says) {
    if (say.body.event !== e.id || !residents.has(say.by)) continue;
    const id = ref(say.by, say.key);
    const text = say.body.text.trim().slice(0, SAY_MAX);
    if (text === "") continue;
    const liked = likes.get(id) ?? new Set<string>();
    out.set(id, {
      id,
      by: say.by,
      at: say.at,
      text,
      likes: liked,
      ups: liked.size,
      state: hidden.has(id) ? "hide" : "open",
      // The writer's likes are by the same key, so their thoughts count as theirs; a host's do not (V0.2).
      anon: !moderates(e, say.by),
      pending: say.pending,
    });
  }
  return [...out.values()];
}

/**
 * One event's room as the page draws it: its thoughts (all of them, hidden or not), the summary, the person, and what
 * the city's AI is doing for it. Pure: the same give the same room.
 */
export function roomFrom(
  e: LiveEvent,
  thoughts: readonly Thought[],
  view: ViewDoc | null,
  me: string,
  heard: Room["heard"],
  pending: number,
): Room {
  const open = thoughts.filter((x) => x.state === "open").sort(byNew);
  const placed = place(open, view, { here: e.here.size, me });
  const size = new Map(placed.views.map((v) => [v.id, v.n]));
  const views: RoomView[] = seatOrder(view?.views ?? []).map((v) => ({ ...v, n: size.get(v.id) ?? 0, says: thoughtsOf(open, v) }));
  return {
    open,
    hidden: thoughts.filter((x) => x.state === "hide").sort(byNew),
    placed,
    view,
    views,
    agree: agreed(open, view),
    heard,
    pending,
  };
}

/** A value as text, sets and maps as their entries: two parts that read the same are the same. */
const json = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (x instanceof Set ? [...x].sort() : x instanceof Map ? [...x.entries()] : x));

/** `next`, with each entry of a map that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
function keptMap<T>(was: ReadonlyMap<string, T>, next: ReadonlyMap<string, T>): ReadonlyMap<string, T> {
  const out = new Map<string, T>();
  let same = was.size === next.size;
  for (const [id, v] of next) {
    const before = was.get(id);
    const keep = before !== undefined && json(before) === json(v);
    out.set(id, keep ? before : v);
    if (!keep) same = false;
  }
  return same ? was : out;
}

/** `next`, with each part that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
export function kept(was: Live, next: Live): Live {
  const live: Live = {
    read: next.read,
    settled: next.settled,
    me: next.me,
    city: json(was.city) === json(next.city) ? was.city : next.city,
    ai: next.ai,
    events: keptMap(was.events, next.events),
    rooms: keptMap(was.rooms, next.rooms),
  };
  return (Object.keys(live) as (keyof Live)[]).every((k) => live[k] === was[k]) ? was : live;
}

interface Read {
  readonly city: LiveCity;
  readonly me: string;
  readonly residents: ReadonlySet<string>;
  readonly events: ReadonlyMap<string, LiveEvent>;
  /** Each event's thoughts, by its id; an event with none has no entry. */
  readonly thoughts: ReadonlyMap<string, readonly Thought[]>;
  readonly hides: readonly Item<object>[];
  readonly views: readonly Item<ViewBody>[];
}

/** What this device knows of asking the city's AI for one event's summary. */
interface Asking {
  busy: boolean;
  /** When it last asked the model, how many times, and until when it waits after a failure. */
  tried: number;
  calls: number;
  wait: number;
  /** The page's last poke and look (place.ts's Asked). */
  asked: Asked;
}

const NO_CITY: LiveCity = { id: "", name: "", resident: false, manage: false };
const EMPTY: Live = { read: false, settled: false, me: "", city: NO_CITY, ai: false, events: new Map(), rooms: new Map() };
const NO_THOUGHTS: readonly Thought[] = [];
/** The city's AI has never been asked. */
const NEVER: Asked = { post: -Infinity, ask: -Infinity, count: null, miss: "" };

export function liveOf(ctx: Ctx): LiveModel {
  const live = cell(EMPTY);
  let read: Read | undefined;
  let opened = false;
  let running: Promise<void> | undefined;
  let queued: Promise<void> | undefined;
  const asking = new Map<string, Asking>();
  const askingOf = (id: string): Asking => {
    let a = asking.get(id);
    if (!a) {
      a = { busy: false, tried: Number.NEGATIVE_INFINITY, calls: 0, wait: 0, asked: NEVER };
      asking.set(id, a);
    }
    return a;
  };
  const ai = () => ctx["svc.ai"];

  /** The newest summary of the room that someone who moderates it signed. */
  const viewOf = (e: LiveEvent): ViewDoc | null => {
    const mine = (read?.views ?? []).filter((v) => v.key === e.id && v.body.event === e.id && moderates(e, v.by));
    const best = mine.sort((a, b) => b.body.t - a.body.t || b.at - a.at)[0];
    return best ? { t: best.body.t, n: best.body.n, views: best.body.views, agree: best.body.agree ?? "" } : null;
  };
  const thoughtsOfEvent = (e: LiveEvent): readonly Thought[] => read?.thoughts.get(e.id) ?? NO_THOUGHTS;
  const openOf = (e: LiveEvent): Thought[] => thoughtsOfEvent(e).filter((x) => x.state === "open");
  /** What V0.2's server said of the room: off (no AI here, or the room is closed), busy, or idle; how many thoughts it counts. */
  const heardOf = (e: LiveEvent): Heard => {
    const view = viewOf(e);
    const out = outOf(openOf(e));
    const base = { seen: out.length, n: view?.n ?? null, gone: goneOf(view, out).length };
    const a = asking.get(e.id);
    const open = e.state !== "cancelled" && ctx.clock.now() <= e.end + AFTER_END && (a?.calls ?? 0) < CALLS_MAX;
    if (!ai() || !open) return { state: "off", ...base };
    return { state: a?.busy ? "busy" : "idle", ...base };
  };

  /** The snapshot of what was read, as of now. */
  const publish = (): void => {
    if (!read) return;
    const rooms = new Map<string, Room>();
    for (const e of read.events.values()) {
      const heard = heardOf(e);
      rooms.set(e.id, roomFrom(e, thoughtsOfEvent(e), viewOf(e), read.me, heard.state as Room["heard"], pendingOf(heard)));
    }
    live.set(
      kept(live.getSnapshot(), {
        read: true,
        settled: true,
        me: read.me,
        city: read.city,
        ai: ai() !== undefined,
        events: read.events,
        rooms,
      }),
    );
  };

  const readAll = async (): Promise<Read> => {
    const view = opened ? await ctx.city.settled() : await ctx.city.refresh();
    opened = true;
    const to = view.did;
    const [calendar, says, leans, hides, views] = await Promise.all([
      readCalendar(ctx.store, view),
      Says.list(ctx.store, { to }),
      Leans.list(ctx.store, { to }),
      Hides.list(ctx.store, { to }),
      Views.list(ctx.store, { to }),
    ]);
    const mods = [...reviewersOf(view)];
    const residents = new Set(view.residents);
    const me = view.me ?? "";
    const events = new Map(calendar.map((e) => [e.ref, eventOf(e, to, mods)]));
    // Each event's records, gathered once, then folded.
    const byEvent = new Map<string, Item<Say>[]>();
    for (const say of says) {
      const list = byEvent.get(say.body.event);
      if (list) list.push(say);
      else byEvent.set(say.body.event, [say]);
    }
    const thoughts = new Map<string, readonly Thought[]>();
    for (const [id, list] of byEvent) {
      const e = events.get(id);
      if (e) thoughts.set(id, fold(e, list, leans, hides, residents));
    }
    return {
      city: { id: to, name: view.label, resident: view.resident, manage: me !== "" && view.holders.coordinator.includes(me) },
      me,
      residents,
      events,
      thoughts,
      hides,
      views,
    };
  };

  const runOnce = (): Promise<void> => {
    const p = (async () => {
      read = await readAll();
      publish();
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
  const reload = (): void =>
    void load().catch(() => {
      // Nothing could be read. With no city to read, nothing ever will be: the page may say no event is on.
      const city = ctx.city.now();
      if (!read && city.loaded && city.did === "") live.set({ ...live.getSnapshot(), settled: true });
    });

  // Records change behind the page: projection unit + city source drive reloads.
  const cityDid = ctx.city.now().did;
  const records = ctx.projections.register(
    sliceUnit("live.records", [
      { to: cityDid, type: "ev/*" },
      { to: cityDid, type: "live/*" },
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
    "live.room",
  );
  reload();

  const me = (): string => ctx.city.now().me ?? "";
  const city = (): string => ctx.city.now().did;
  /** The event, once read; an event not read is nothing to act in. */
  const eventAt = async (id: string): Promise<LiveEvent | undefined> => {
    if (read === undefined) await load();
    return read?.events.get(id);
  };
  const host = (e: LiveEvent): void => {
    if (!moderates(e, me())) throw new Error(REFUSED.host);
  };
  const write = async (text: string, e: LiveEvent): Promise<void> => {
    const tx = text.trim().slice(0, SAY_MAX);
    if (tx === "") return;
    if (!ctx.city.now().resident) throw new Error(REFUSED.resident);
    await Says.put(ctx.store, { key: newKey(ctx.clock.now(), tx), to: city(), body: { event: e.id, text: tx } });
    await load();
  };
  /** The room's views written out (V0.2's mapText): each view's name, people, sentence and three most liked thoughts; the undecided; the agreed thought. */
  const mapText = (e: LiveEvent, view: ViewDoc): string => {
    const r = roomFrom(e, thoughtsOfEvent(e), view, me(), "off", 0);
    const lines = [`${r.placed.total} 人 · ${r.open.length} 条想法`, ""];
    const quote = (x: Thought): string => `- ${x.text}（${x.ups} 个赞）`;
    for (const v of r.views) {
      lines.push(`${v.name} · ${v.n} 人`);
      if (v.say) lines.push(v.say);
      for (const x of v.says.slice(0, 3)) lines.push(quote(x));
      lines.push("");
    }
    if (r.placed.undecided) lines.push(`未定 · ${r.placed.undecided} 人`, "");
    if (r.agree) lines.push("共识", quote(r.agree));
    return lines.join("\n").trim();
  };

  const ask = async (id: string, poke: boolean): Promise<void> => {
    const e = await eventAt(id);
    if (!e) return;
    const a = askingOf(id);
    const now = ctx.clock.now();
    const open = openOf(e);
    a.asked = poke ? { post: now, ask: now, count: open.length, miss: missingOf(viewOf(e), open).join(",") } : { ...a.asked, ask: now };
    // What the page draws of the room goes by the time: say it as of now.
    publish();
    // Only the device of someone who moderates the room asks the model: the summary is signed by them.
    if (!poke || !moderates(e, me()) || heardOf(e).state !== "idle") return;
    const out = outOf(open);
    const prev = viewOf(e);
    if (a.calls >= CALLS_MAX || now - a.tried < GAP_MS || now < a.wait || !stale(prev, out, now)) return;
    const service = ai();
    if (!service) return;
    a.busy = true;
    a.tried = now;
    a.calls += 1;
    publish();
    let made = false;
    try {
      const sent = pick(out);
      const got = await service.call("chat", {
        messages: viewsPrompt(e.title, sent, prev ? prev.views.map((v) => v.name) : []),
        json: true,
        max: OUT_TOKENS,
        think: false,
      });
      const answer = answerOf(got.text);
      const body = answer ? merge(viewOf(e), answer, sent, out.length, ctx.clock.now()) : undefined;
      if (body) {
        const { agree, ...rest } = body;
        await Views.put(ctx.store, { key: e.id, to: city(), body: { event: e.id, ...rest, ...(agree ? { agree } : {}) } });
        made = true;
      }
    } catch {
      // The city's AI said no: the room stays as it was, and it is asked again after a while.
    } finally {
      a.busy = false;
      if (!made) a.wait = ctx.clock.now() + BACKOFF_MS;
      await load();
    }
  };

  return {
    sources: { live },
    async say(id, text) {
      if (text.trim() === "") return;
      const e = await eventAt(id);
      if (e) await write(text, e);
    },
    async like(id, thought, on) {
      if (!(await eventAt(id))) return;
      const to = city();
      if (on) await Leans.put(ctx.store, { key: thought, to, body: {} });
      else await Leans.remove(ctx.store, { key: thought, to });
      await load();
    },
    async hide(id, thought) {
      const e = await eventAt(id);
      if (!e) return;
      host(e);
      await Hides.put(ctx.store, { key: thought, to: city(), body: {} });
      await load();
    },
    async restore(id, thought) {
      const e = await eventAt(id);
      if (!e) return;
      host(e);
      const by = me();
      const holders = (read?.hides ?? []).filter((h) => h.key === thought && moderates(e, h.by)).map((h) => h.by);
      if (holders.includes(by)) await Hides.remove(ctx.store, { key: thought, to: city() });
      await load();
      // A hide is its signer's own record: another host's stays until they take it back.
      if (holders.some((who) => who !== by)) throw new Error(REFUSED.mine);
    },
    async seed(id, text) {
      const e = await eventAt(id);
      if (!e) return;
      host(e);
      await write(text, e);
    },
    async collect(id, picked, map) {
      const e = await eventAt(id);
      if (!e) return 0;
      host(e);
      const to = city();
      const open = new Map(openOf(e).map((x) => [x.id, x]));
      let n = 0;
      for (const thought of picked.map((x) => open.get(x)).filter((x) => x !== undefined)) {
        // V0.2 kept each thought as a question with its likes; pol's archive keeps a note.
        await Materials.put(ctx.store, {
          key: newKey(ctx.clock.now(), thought.id),
          to,
          body: { kind: "note", title: thought.text.slice(0, 60), text: thought.text, event: e.id },
        });
        n += 1;
      }
      const view = viewOf(e);
      if (map && view) {
        // The room's views as text (V0.2's mapText), one note under the event.
        await Materials.put(ctx.store, {
          key: newKey(ctx.clock.now(), `${e.id}-map`),
          to,
          body: { kind: "note", title: `全场 · ${clock(view.t, ctx.clock.zone())}`, text: mapText(e, view), event: e.id },
        });
        n += 1;
      }
      return n;
    },
    ask,
    async poll(id) {
      const e = await eventAt(id);
      if (!e) return;
      const open = openOf(e);
      const step = nextAsk(
        heardOf(e),
        { count: open.length, miss: missingOf(viewOf(e), open).join(",") },
        askingOf(id).asked,
        ctx.clock.now(),
      );
      if (step) await ask(id, step === "post");
    },
  };
}
