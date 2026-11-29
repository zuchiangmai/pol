import {
  type AppContext,
  cell,
  clock,
  derive,
  type Happening,
  type Item,
  localReady,
  Materials,
  newKey,
  type PAGE_SERVICES,
  ref,
  reviewersOf,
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
import { liveUnit } from "./units.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number], "svc.ai">;

/** What the room rejects with: its source words, which the page says in the person's language (withSaid). */
export const REFUSED = {
  resident: "仅本城居民可发表想法",
  host: "仅发起人可执行此操作",
  mine: "此条由另一位发起人隐藏，仅隐藏者可恢复",
  off: "本场活动未开启现场",
} as const;

function hostState(e: Happening): LiveEvent["state"] {
  if (e.standing === "cancelled" || e.body.state === "cancelled") return "cancelled";
  return e.body.state === "live" || e.body.state === "ended" ? e.body.state : "";
}

function eventOf(e: Happening, city: string, reviewers: readonly string[]): LiveEvent {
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
    ...(e.body.live === true ? { live: true } : {}),
  };
}

const moderates = (e: LiveEvent, who: string): boolean => who !== "" && (e.hosts.includes(who) || e.mods.includes(who));

function fold(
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

const json = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (x instanceof Set ? [...x].sort() : x instanceof Map ? [...x.entries()] : x));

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

function kept(was: Live, next: Live): Live {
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
  readonly thoughts: ReadonlyMap<string, readonly Thought[]>;
  readonly hides: readonly Item<object>[];
  readonly views: readonly Item<ViewBody>[];
}

interface Asking {
  busy: boolean;
  tried: number;
  calls: number;
  wait: number;
  asked: Asked;
}

const NO_CITY: LiveCity = { id: "", name: "", resident: false, manage: false };
const EMPTY: Live = { read: false, settled: false, me: "", city: NO_CITY, ai: false, events: new Map(), rooms: new Map() };
const NO_THOUGHTS: readonly Thought[] = [];
const NEVER: Asked = { post: -Infinity, ask: -Infinity, count: null, miss: "" };

export function liveOf(ctx: Ctx): LiveModel {
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(liveUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  const askTick = cell(0);
  const bump = (): void => askTick.set(askTick.getSnapshot() + 1);
  let read: Read | undefined;
  let last: Live = EMPTY;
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

  const viewOf = (e: LiveEvent): ViewDoc | null => {
    const mine = (read?.views ?? []).filter((v) => v.key === e.id && v.body.event === e.id && moderates(e, v.by));
    const best = mine.sort((a, b) => b.body.t - a.body.t || b.at - a.at)[0];
    return best ? { t: best.body.t, n: best.body.n, views: best.body.views, agree: best.body.agree ?? "" } : null;
  };
  const thoughtsOfEvent = (e: LiveEvent): readonly Thought[] => read?.thoughts.get(e.id) ?? NO_THOUGHTS;
  const openOf = (e: LiveEvent): Thought[] => thoughtsOfEvent(e).filter((x) => x.state === "open");
  const heardOf = (e: LiveEvent): Heard => {
    const view = viewOf(e);
    const out = outOf(openOf(e));
    const base = { seen: out.length, n: view?.n ?? null, gone: goneOf(view, out).length };
    const a = asking.get(e.id);
    const open = e.state !== "cancelled" && ctx.clock.now() <= e.end + AFTER_END && (a?.calls ?? 0) < CALLS_MAX;
    if (!ai() || !open) return { state: "off", ...base };
    return { state: a?.busy ? "busy" : "idle", ...base };
  };

  const live = derive([slice, slice.status, ctx.city.source, askTick], (data, status, view): Live => {
    if (!status.ready) return last;
    const to = view.did;
    if (to === "") {
      if (!read && view.loaded) {
        last = { ...last, settled: true };
      }
      return last;
    }
    const calendar = data.calendar(view);
    const mods = [...reviewersOf(view)];
    const residents = new Set(view.residents);
    const who = view.me ?? "";
    const events = new Map(calendar.map((e) => [e.ref, eventOf(e, to, mods)]));
    const byEvent = new Map<string, Item<Say>[]>();
    for (const say of data.says) {
      const list = byEvent.get(say.body.event);
      if (list) list.push(say);
      else byEvent.set(say.body.event, [say]);
    }
    const thoughts = new Map<string, readonly Thought[]>();
    for (const [id, list] of byEvent) {
      const e = events.get(id);
      if (e) thoughts.set(id, fold(e, list, data.leans, data.hides, residents));
    }
    read = {
      city: { id: to, name: view.label, resident: view.resident, manage: who !== "" && view.holders.coordinator.includes(who) },
      me: who,
      residents,
      events,
      thoughts,
      hides: data.hides,
      views: data.views,
    };
    const rooms = new Map<string, Room>();
    for (const e of read.events.values()) {
      const heard = heardOf(e);
      rooms.set(e.id, roomFrom(e, thoughtsOfEvent(e), viewOf(e), read.me, heard.state as Room["heard"], pendingOf(heard)));
    }
    last = kept(last, {
      read: true,
      settled: true,
      me: read.me,
      city: read.city,
      ai: ai() !== undefined,
      events: read.events,
      rooms,
    });
    return last;
  });

  const me = (): string => ctx.city.source.getSnapshot().me ?? "";
  const city = (): string => ctx.city.source.getSnapshot().did;
  const eventAt = async (id: string): Promise<LiveEvent | undefined> => {
    await localReady(slice);
    live.getSnapshot();
    return read?.events.get(id);
  };
  const host = (e: LiveEvent): void => {
    if (!moderates(e, me())) throw new Error(REFUSED.host);
  };
  const write = async (text: string, e: LiveEvent): Promise<void> => {
    const tx = text.trim().slice(0, SAY_MAX);
    if (tx === "") return;
    if (!ctx.city.source.getSnapshot().resident) throw new Error(REFUSED.resident);
    await Says.put(ctx.store, { key: newKey(ctx.clock.now(), tx), to: city(), body: { event: e.id, text: tx } });
    await localReady(slice);
  };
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
    bump();
    if (!poke || !moderates(e, me()) || heardOf(e).state !== "idle" || ctx.city.source.getSnapshot().closed !== undefined) return;
    const out = outOf(open);
    const prev = viewOf(e);
    if (a.calls >= CALLS_MAX || now - a.tried < GAP_MS || now < a.wait || !stale(prev, out, now)) return;
    const service = ai();
    if (!service) return;
    a.busy = true;
    a.tried = now;
    a.calls += 1;
    bump();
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
    } finally {
      a.busy = false;
      if (!made) a.wait = ctx.clock.now() + BACKOFF_MS;
      await localReady(slice);
      bump();
    }
  };

  return {
    sources: { live },
    async say(id, text) {
      if (text.trim() === "") return;
      const e = await eventAt(id);
      if (!e) return;
      if (!e.live) throw new Error(REFUSED.off);
      await write(text, e);
    },
    async like(id, thought, on) {
      const e = await eventAt(id);
      if (!e) return;
      if (!e.live) throw new Error(REFUSED.off);
      const to = city();
      if (on) await Leans.put(ctx.store, { key: thought, to, body: {} });
      else await Leans.remove(ctx.store, { key: thought, to });
      await localReady(slice);
    },
    async hide(id, thought) {
      const e = await eventAt(id);
      if (!e) return;
      host(e);
      await Hides.put(ctx.store, { key: thought, to: city(), body: {} });
      await localReady(slice);
    },
    async restore(id, thought) {
      const e = await eventAt(id);
      if (!e) return;
      host(e);
      const by = me();
      const holders = (read?.hides ?? []).filter((h) => h.key === thought && moderates(e, h.by)).map((h) => h.by);
      if (holders.includes(by)) await Hides.remove(ctx.store, { key: thought, to: city() });
      await localReady(slice);
      if (holders.some((who) => who !== by)) throw new Error(REFUSED.mine);
    },
    async seed(id, text) {
      const e = await eventAt(id);
      if (!e) return;
      host(e);
      if (!e.live) throw new Error(REFUSED.off);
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
        await Materials.put(ctx.store, {
          key: newKey(ctx.clock.now(), thought.id),
          to,
          body: { kind: "note", title: thought.text.slice(0, 60), text: thought.text, event: e.id },
        });
        n += 1;
      }
      const view = viewOf(e);
      if (map && view) {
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
