import {
  type AppContext,
  cell,
  derive,
  type Happening,
  type Item,
  LIVE_PACK_TYPE,
  type LiveReport,
  livePackBytes,
  localReady,
  newKey,
  type PAGE_SERVICES,
  ref,
  reviewersOf,
} from "@pol/app-kit";
import type { Live, LiveCity, LiveEvent, LiveModel, Room, RoomReport, RoomView, Thought, ViewDoc } from "./model.ts";
import { SAY_MAX } from "./model.ts";
import { finished, isHost, moderates, stage, writes } from "./phase.ts";
import {
  type Asked,
  agreed,
  byNew,
  byTime,
  type Heard,
  missingOf,
  nextAsk,
  pendingOf,
  place,
  primerOf,
  seatOrder,
  thoughtsOf,
} from "./place.ts";
import { Hides, Leans, type Mark, Marks, Reports, type Say, Says, type ViewBody, Views } from "./records.ts";
import { aboutPrompt, buildLivePack, cleanAbout, reportBodyFromPack } from "./report.ts";
import {
  AFTER_END,
  answerOf,
  BACKOFF_MS,
  CALLS_MAX,
  freshOf,
  GAP_MS,
  goneOf,
  learnIn,
  learnOf,
  learnPrompt,
  merge,
  mostViews,
  OUT_TOKENS,
  outOf,
  pick,
  type Step,
  settled,
  sortIn,
  sortPrompt,
  sound,
  stepOf,
  viewsPrompt,
  voicesOf,
} from "./summary.ts";
import { liveUnit } from "./units.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "files", "svc.ai">;

/** What the room rejects with: its source words, which the page says in the person's language (withSaid). */
export const REFUSED = {
  writer: "签到后才能写想法",
  liker: "签到后才能点赞",
  early: "活动开始后才能写想法",
  late: "活动已结束，不能再写想法",
  earlyLike: "活动开始后才能点赞",
  lateLike: "活动已结束，不能再点赞",
  host: "仅发起人可执行此操作",
  mine: "此条由另一位发起人隐藏，仅隐藏者可恢复",
  marked: "此条由另一位发起人标记，仅标记者可撤回",
  dup: "重复要指向本场的另一条想法",
  off: "本场活动未开启现场",
  closed: "这座城已关闭，不能再收入档案馆。",
  empty: "暂无可封存的想法",
  noAi: "尚未启用观点归纳",
  re: "要回应的想法已不可见",
  elsewhere: "这条想法不在本场活动里",
  kind: "只能标为无关或重复",
  ring: "这样标记会让重复绕成一圈",
} as const;

function hostState(e: Happening): LiveEvent["state"] {
  if (e.standing === "cancelled" || e.body.state === "cancelled") return "cancelled";
  return e.body.state === "live" || e.body.state === "ended" ? e.body.state : "";
}

function eventOf(e: Happening, city: string, reviewers: readonly string[], on: boolean): LiveEvent {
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
    approved: new Set(e.approved ?? e.joined),
    here: new Set(e.seen),
    checkin: e.body.checkin === "self" || e.body.checkin === "host",
    ...(on ? { live: true } : {}),
  };
}

function unanswered(x: Thought): Thought {
  const { re: _, ...rest } = x;
  return rest;
}

interface Index {
  readonly leans: ReadonlyMap<string, readonly Item<object>[]>;
  readonly hides: ReadonlyMap<string, readonly Item<object>[]>;
  readonly marks: ReadonlyMap<string, readonly Item<Mark>[]>;
}

function byKey<T>(items: readonly Item<T>[]): Map<string, Item<T>[]> {
  const out = new Map<string, Item<T>[]>();
  for (const item of items) {
    const list = out.get(item.key);
    if (list) list.push(item);
    else out.set(item.key, [item]);
  }
  return out;
}

function markOf(e: LiveEvent, marks: readonly Item<Mark>[] | undefined): Item<Mark> | undefined {
  let best: Item<Mark> | undefined;
  for (const m of marks ?? []) {
    if (!moderates(e, m.by)) continue;
    if (!best || m.at > best.at || (m.at === best.at && m.by > best.by)) best = m;
  }
  return best;
}

function endsOf(next: (id: string) => string | undefined): (id: string) => string | null {
  const memo = new Map<string, string | null>();
  return (id) => {
    const path: string[] = [];
    const on = new Set<string>();
    let at = id;
    let end: string | null;
    for (;;) {
      const known = memo.get(at);
      if (known !== undefined) {
        end = known;
        break;
      }
      if (on.has(at)) {
        end = null;
        break;
      }
      path.push(at);
      on.add(at);
      const to = next(at);
      if (to === undefined) {
        end = at;
        break;
      }
      at = to;
    }
    for (const k of path) memo.set(k, end);
    return end;
  };
}

function ringsOf(ids: Iterable<string>, next: (id: string) => string | undefined): Set<string> {
  const rings = new Set<string>();
  const done = new Set<string>();
  for (const id of ids) {
    const path: string[] = [];
    const at = new Map<string, number>();
    let x: string | undefined = id;
    while (x !== undefined && !done.has(x) && !at.has(x)) {
      at.set(x, path.length);
      path.push(x);
      x = next(x);
    }
    const from = x === undefined ? undefined : at.get(x);
    if (from !== undefined) for (const k of path.slice(from)) rings.add(k);
    for (const k of path) done.add(k);
  }
  return rings;
}

function fold(e: LiveEvent, says: readonly Item<Say>[], index: Index, residents: ReadonlySet<string>): Thought[] {
  const out = new Map<string, Thought>();
  const marked = new Map<string, Mark>();
  for (const say of says) {
    if (say.body.event !== e.id || !writes(e, say.by, residents)) continue;
    const id = ref(say.by, say.key);
    const text = say.body.text.trim().slice(0, SAY_MAX);
    if (text === "") continue;
    const liked = new Set<string>();
    for (const lean of index.leans.get(id) ?? []) if (writes(e, lean.by, residents)) liked.add(lean.by);
    const hidden = (index.hides.get(id) ?? []).some((h) => moderates(e, h.by));
    const mark = markOf(e, index.marks.get(id));
    if (mark) marked.set(id, mark.body);
    out.set(id, {
      id,
      by: say.by,
      at: say.at,
      text,
      likes: liked,
      ups: liked.size,
      state: hidden ? "hide" : "open",
      own: !isHost(e, say.by),
      pending: say.pending,
      ...(say.body.re === undefined ? {} : { re: say.body.re }),
    });
  }
  const endOf = endsOf((id) => {
    const m = marked.get(id);
    return m?.as === "dup" && m.of !== undefined && out.has(m.of) ? m.of : undefined;
  });
  const rings = ringsOf(out.keys(), (id) => {
    const re = out.get(id)?.re;
    return re !== undefined && out.has(re) ? re : undefined;
  });
  return [...out.values()].map((said) => {
    const x = said.re === undefined || (out.has(said.re) && !rings.has(said.id)) ? said : unanswered(said);
    const as = marked.get(x.id)?.as;
    if (as === "off") return { ...x, mark: "off" };
    if (as !== "dup") return x;
    const end = endOf(x.id);
    return end === null || end === x.id ? x : { ...x, mark: "dup", dupOf: end };
  });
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
  report: RoomReport | null = null,
): Room {
  const open = thoughts.filter((x) => x.state === "open").sort(byNew);
  const placed = place(open, view, { here: e.here.size, me });
  const size = new Map(placed.views.map((v) => [v.id, v.n]));
  const views: RoomView[] = seatOrder(view?.views ?? []).map((v) => ({ ...v, n: size.get(v.id) ?? 0, says: thoughtsOf(open, v) }));
  const aside = new Set(view?.off ?? []);
  const named = new Set(view?.views.flatMap((v) => v.of) ?? []);
  const left = view?.loose === undefined ? undefined : new Set(view.loose);
  const tailOf = (x: Thought): string => x.id.slice(-8);
  const free = (x: Thought): boolean => x.mark === undefined;
  const fits = (x: Thought, at: number): boolean => (left ? left.has(tailOf(x)) : x.at <= at);
  return {
    open,
    flow: [...open].sort(byTime),
    hidden: thoughts.filter((x) => x.state === "hide").sort(byNew),
    placed,
    view,
    views,
    agree: agreed(open, view),
    off: open.filter((x) => x.mark === "off" || (view !== null && free(x) && aside.has(tailOf(x)))),
    loose: view ? open.filter((x) => free(x) && x.own && fits(x, view.t) && !aside.has(tailOf(x)) && !named.has(tailOf(x))) : [],
    primer: primerOf(thoughts, open.filter(free), me),
    voices: voicesOf(outOf(open), view),
    heard,
    pending,
    report,
  };
}

const json = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (x instanceof Set ? [...x].sort() : x instanceof Map ? [...x.entries()] : x));

const sameThought = (a: Thought, b: Thought): boolean =>
  a.id === b.id &&
  a.by === b.by &&
  a.at === b.at &&
  a.text === b.text &&
  a.ups === b.ups &&
  a.state === b.state &&
  a.own === b.own &&
  a.pending === b.pending &&
  a.re === b.re &&
  a.mark === b.mark &&
  a.dupOf === b.dupOf &&
  a.likes.size === b.likes.size &&
  [...a.likes].every((who) => b.likes.has(who));

const sameList = <T>(a: readonly T[] | undefined, b: readonly T[]): boolean =>
  a !== undefined && a.length === b.length && a.every((x, i) => x === b[i]);

interface Made {
  readonly e: LiveEvent;
  readonly thoughts: readonly Thought[];
  readonly view: string;
  readonly report: string;
  readonly me: string;
  readonly heard: Room["heard"];
  readonly pending: number;
  readonly room: Room;
}

function keptMap<T>(was: ReadonlyMap<string, T>, next: ReadonlyMap<string, T>): ReadonlyMap<string, T> {
  const out = new Map<string, T>();
  let same = was.size === next.size;
  for (const [id, v] of next) {
    const before = was.get(id);
    const keep = before !== undefined && (before === v || json(before) === json(v));
    out.set(id, keep ? before : v);
    if (!keep) same = false;
  }
  return same ? was : out;
}

function kept(was: Live, next: Live): Live {
  const live: Live = {
    read: next.read,
    settled: next.settled,
    syncing: next.syncing,
    me: next.me,
    city: json(was.city) === json(next.city) ? was.city : next.city,
    ai: next.ai,
    events: keptMap(was.events, next.events),
    rooms: next.rooms.size === was.rooms.size && [...next.rooms].every(([id, r]) => was.rooms.get(id) === r) ? was.rooms : next.rooms,
  };
  return (Object.keys(live) as (keyof Live)[]).every((k) => live[k] === was[k]) ? was : live;
}

interface Read {
  readonly city: LiveCity;
  readonly me: string;
  readonly events: ReadonlyMap<string, LiveEvent>;
  readonly thoughts: ReadonlyMap<string, readonly Thought[]>;
  readonly index: Index;
  readonly views: readonly Item<ViewBody>[];
  readonly reports: readonly LiveReport[];
}

interface Asking {
  busy: boolean;
  tried: number;
  calls: number;
  wait: number;
  asked: Asked;
  redo: boolean;
  learnt: string;
}

const NO_CITY: LiveCity = { id: "", name: "", resident: false, manage: false };
const EMPTY: Live = { read: false, settled: false, syncing: false, me: "", city: NO_CITY, ai: false, events: new Map(), rooms: new Map() };
const NO_THOUGHTS: readonly Thought[] = [];
const NEVER: Asked = { post: -Infinity, ask: -Infinity, count: null, miss: "" };

const reportKeyOf = (eventRef: string): string => eventRef.replace(/[^A-Za-z0-9._:~-]/g, "_").slice(0, 480);

export function liveOf(ctx: Ctx): LiveModel {
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(liveUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  const askTick = cell(0);
  const bump = (): void => askTick.set(askTick.getSnapshot() + 1);
  let read: Read | undefined;
  let last: Live = EMPTY;
  let known: ReadonlyMap<string, Thought> = new Map();
  let made: ReadonlyMap<string, Made> = new Map();
  const asking = new Map<string, Asking>();
  const askingOf = (id: string): Asking => {
    let a = asking.get(id);
    if (!a) {
      a = { busy: false, tried: Number.NEGATIVE_INFINITY, calls: 0, wait: 0, asked: NEVER, redo: false, learnt: "" };
      asking.set(id, a);
    }
    return a;
  };
  const ai = () => ctx["svc.ai"];

  const viewOf = (e: LiveEvent): ViewDoc | null => {
    const mine = (read?.views ?? []).filter((v) => v.key === e.id && v.body.event === e.id && moderates(e, v.by) && sound(v.body, v.at));
    const best = mine.sort((a, b) => b.body.t - a.body.t || b.at - a.at)[0];
    if (!best) return null;
    const { t, n, views, agree, off, loose, full, most, last } = best.body;
    return {
      t,
      n,
      views,
      agree: agree ?? "",
      off: off ?? [],
      ...(loose === undefined ? {} : { loose }),
      ...(full === undefined ? {} : { full }),
      ...(most === undefined ? {} : { most }),
      ...(last === true ? { last } : {}),
    };
  };
  const reportOf = (e: LiveEvent): RoomReport | null => {
    const mine = (read?.reports ?? []).filter((r) => r.body.event === e.id && moderates(e, r.by));
    const best = mine.sort((a, b) => b.body.archivedAt - a.body.archivedAt || b.at - a.at)[0];
    return best
      ? {
          by: best.by,
          key: best.key,
          title: best.body.title,
          about: best.body.about ?? "",
          archivedAt: best.body.archivedAt,
          pending: best.pending,
        }
      : null;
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
    const caps = data.capabilities(view);
    const mods = [...reviewersOf(view)];
    const who = view.me ?? "";
    const events = keptMap(
      last.events,
      new Map(calendar.map((e) => [e.ref, eventOf(e, to, mods, caps.get(e.ref)?.live.enabled === true)])),
    );
    const residents = new Set(view.residents);
    const byEvent = new Map<string, Item<Say>[]>();
    for (const say of data.says) {
      const list = byEvent.get(say.body.event);
      if (list) list.push(say);
      else byEvent.set(say.body.event, [say]);
    }
    const thoughts = new Map<string, readonly Thought[]>();
    const seen = new Map<string, Thought>();
    const same = (x: Thought): Thought => {
      const was = known.get(x.id);
      const out = was !== undefined && sameThought(was, x) ? was : x;
      seen.set(x.id, out);
      return out;
    };
    const index: Index = { leans: byKey(data.leans), hides: byKey(data.hides), marks: byKey(data.marks) };
    for (const [id, list] of byEvent) {
      const e = events.get(id);
      if (!e) continue;
      const folded = fold(e, list, index, residents).map(same);
      const before = read?.thoughts.get(id);
      thoughts.set(id, before && sameList(before, folded) ? before : folded);
    }
    known = seen;
    read = {
      city: { id: to, name: view.label, resident: view.resident, manage: who !== "" && view.holders.coordinator.includes(who) },
      me: who,
      events,
      thoughts,
      index,
      views: data.views,
      reports: data.reports,
    };
    const rooms = new Map<string, Room>();
    const making = new Map<string, Made>();
    for (const e of read.events.values()) {
      const heard = heardOf(e);
      const state = heard.state as Room["heard"];
      const pending = pendingOf(heard);
      const said = thoughtsOfEvent(e);
      const doc = viewOf(e);
      const report = reportOf(e);
      const key = { view: json(doc), report: json(report) };
      const was = made.get(e.id);
      const same =
        was !== undefined &&
        was.e === e &&
        was.thoughts === said &&
        was.me === read.me &&
        was.heard === state &&
        was.pending === pending &&
        was.view === key.view &&
        was.report === key.report;
      const room = same ? was.room : roomFrom(e, said, doc, read.me, state, pending, report);
      making.set(e.id, { e, thoughts: said, ...key, me: read.me, heard: state, pending, room });
      rooms.set(e.id, room);
    }
    made = making;
    last = kept(last, {
      read: true,
      settled: true,
      syncing: status.syncing === true,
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
  const writer = (e: LiveEvent, refused: string): void => {
    const who = me();
    if (who !== "" && !writes(e, who, new Set(ctx.city.source.getSnapshot().residents))) throw new Error(refused);
  };
  const when = (e: LiveEvent, early: string, late: string): void => {
    const at = stage(e, ctx.clock.now());
    if (at === "early") throw new Error(early);
    if (at === "over") throw new Error(late);
  };
  const inRoom = (e: LiveEvent, thought: string): void => {
    if (!thoughtsOfEvent(e).some((x) => x.id === thought)) throw new Error(REFUSED.elsewhere);
  };
  const ringsBack = (e: LiveEvent, thought: string, of: string): boolean => {
    const seen = new Set<string>();
    let at: string | undefined = of;
    while (at !== undefined && !seen.has(at)) {
      if (at === thought) return true;
      seen.add(at);
      const m: Mark | undefined = markOf(e, read?.index.marks.get(at))?.body;
      at = m?.as === "dup" ? m.of : undefined;
    }
    return false;
  };
  const notClosed = (): void => {
    if (ctx.city.source.getSnapshot().closed !== undefined) throw new Error(REFUSED.closed);
  };
  const write = async (text: string, e: LiveEvent, re?: string): Promise<void> => {
    const tx = text.trim().slice(0, SAY_MAX);
    if (tx === "") return;
    const body = re === undefined ? { event: e.id, text: tx } : { event: e.id, text: tx, re };
    await Says.put(ctx.store, { key: newKey(ctx.clock.now(), tx), to: city(), body });
    await localReady(slice);
  };

  const ask = async (id: string, poke: boolean): Promise<void> => {
    const e = await eventAt(id);
    if (!e) return;
    const a = askingOf(id);
    const now = ctx.clock.now();
    const open = openOf(e);
    a.asked = poke ? { post: now, ask: now, count: open.length, miss: missingOf(viewOf(e), open).join(",") } : { ...a.asked, ask: now };
    bump();
    if (!poke || !e.live || !moderates(e, me()) || heardOf(e).state !== "idle" || ctx.city.source.getSnapshot().closed !== undefined)
      return;
    const out = outOf(open);
    const prev = viewOf(e);
    if (a.calls >= CALLS_MAX || now - a.tried < GAP_MS || now < a.wait) return;
    const most = mostViews(voicesOf(out, prev));
    const done = finished(e, now);
    const due = stepOf(prev, out, now, e.end, done);
    const step: Step = due === "sort" && a.redo ? "whole" : due;
    const locked = settled(prev, e.end, done);
    const learnable = (v: ViewDoc | null): string => {
      const left = locked ? [] : learnOf(v, out, most);
      const key = left.map((x) => x.id).join(",");
      return key === a.learnt ? "" : key;
    };
    if (step === "" && learnable(prev) === "") return;
    const service = ai();
    if (!service) return;
    a.busy = true;
    a.tried = now;
    bump();
    let made = false;
    const chat = async (messages: { role: string; content: string }[]): Promise<Record<string, unknown> | undefined> => {
      a.calls += 1;
      const got = await service.call("chat", { messages, json: true, max: OUT_TOKENS, think: false });
      return answerOf(got.text);
    };
    try {
      let body: ViewDoc | undefined;
      if (step === "whole") {
        const sent = pick(out);
        const answer = await chat(viewsPrompt(e.title, sent, prev ? prev.views.map((v) => v.name) : [], most, out));
        body = answer ? merge(prev, answer, sent, out.length, ctx.clock.now(), most) : undefined;
        if (body) a.redo = false;
        if (body && done) body = { ...body, last: true };
      } else if (step === "sort" && prev) {
        const fresh = pick(freshOf(prev, out));
        const answer = await chat(sortPrompt(e.title, prev, out, fresh));
        body = answer ? sortIn(prev, answer, fresh, out.length, ctx.clock.now()) : undefined;
        if (!body) a.redo = true;
      }
      const base = step === "whole" ? undefined : (body ?? prev);
      const key = base ? learnable(base) : "";
      if (base && key !== "" && a.calls < CALLS_MAX) {
        const left = learnOf(base, out, most);
        try {
          const answer = await chat(learnPrompt(e.title, base, left, most - base.views.length, out));
          a.learnt = key;
          if (answer) {
            body = learnIn(base, answer, left, out.length, ctx.clock.now(), most) ?? body;
            if (step === "") made = true;
          }
        } catch {}
      }
      if (body) {
        const { agree, off, loose, ...rest } = body;
        await Views.put(ctx.store, {
          key: e.id,
          to: city(),
          body: {
            event: e.id,
            ...rest,
            ...(agree ? { agree } : {}),
            ...(off?.length ? { off: [...off] } : {}),
            ...(loose === undefined ? {} : { loose: [...loose] }),
          },
        });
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
    async say(id, text, re) {
      if (text.trim() === "") return;
      const e = await eventAt(id);
      if (!e) return;
      if (!e.live) throw new Error(REFUSED.off);
      when(e, REFUSED.early, REFUSED.late);
      writer(e, REFUSED.writer);
      if (re !== undefined && !openOf(e).some((x) => x.id === re)) throw new Error(REFUSED.re);
      await write(text, e, re);
    },
    async like(id, thought, on) {
      const e = await eventAt(id);
      if (!e) return;
      inRoom(e, thought);
      if (!e.live) throw new Error(REFUSED.off);
      when(e, REFUSED.earlyLike, REFUSED.lateLike);
      writer(e, REFUSED.liker);
      const to = city();
      if (on) await Leans.put(ctx.store, { key: thought, to, body: {} });
      else await Leans.remove(ctx.store, { key: thought, to });
      await localReady(slice);
    },
    async hide(id, thought) {
      const e = await eventAt(id);
      if (!e) return;
      inRoom(e, thought);
      host(e);
      await Hides.put(ctx.store, { key: thought, to: city(), body: {} });
      await localReady(slice);
    },
    async restore(id, thought) {
      const e = await eventAt(id);
      if (!e) return;
      inRoom(e, thought);
      host(e);
      const by = me();
      const holders = (read?.index.hides.get(thought) ?? []).filter((h) => moderates(e, h.by)).map((h) => h.by);
      if (holders.includes(by)) await Hides.remove(ctx.store, { key: thought, to: city() });
      await localReady(slice);
      if (holders.some((who) => who !== by)) throw new Error(REFUSED.mine);
    },
    async mark(id, thought, as, of) {
      const e = await eventAt(id);
      if (!e) return;
      if (as !== "off" && as !== "dup") throw new Error(REFUSED.kind);
      inRoom(e, thought);
      host(e);
      let body: Mark = { as: "off" };
      if (as === "dup") {
        if (of === undefined || of === thought || !thoughtsOfEvent(e).some((x) => x.id === of)) throw new Error(REFUSED.dup);
        if (ringsBack(e, thought, of)) throw new Error(REFUSED.ring);
        body = { as, of };
      }
      await Marks.put(ctx.store, { key: thought, to: city(), body });
      await localReady(slice);
    },
    async unmark(id, thought) {
      const e = await eventAt(id);
      if (!e) return;
      inRoom(e, thought);
      host(e);
      const by = me();
      const holders = (read?.index.marks.get(thought) ?? []).filter((m) => moderates(e, m.by)).map((m) => m.by);
      if (holders.includes(by)) await Marks.remove(ctx.store, { key: thought, to: city() });
      await localReady(slice);
      if (holders.some((who) => who !== by)) throw new Error(REFUSED.marked);
    },
    async seed(id, text) {
      const e = await eventAt(id);
      if (!e) return;
      if (!isHost(e, me())) throw new Error(REFUSED.host);
      if (!e.live) throw new Error(REFUSED.off);
      if (stage(e, ctx.clock.now()) === "over") throw new Error(REFUSED.late);
      await write(text, e);
    },
    async seal(id, input) {
      notClosed();
      const e = await eventAt(id);
      if (!e) return;
      host(e);
      if (!e.live) throw new Error(REFUSED.off);
      const open = openOf(e);
      if (open.length === 0) throw new Error(REFUSED.empty);
      const pack = buildLivePack(e, open, viewOf(e), ctx.clock.now());
      const stored = await ctx.files.put(livePackBytes(pack), LIVE_PACK_TYPE);
      const prev = reportOf(e);
      const title = input?.title ?? prev?.title ?? "现场讨论";
      const about = input?.about ?? prev?.about ?? "";
      await Reports.put(ctx.store, {
        key: reportKeyOf(e.id),
        to: city(),
        body: reportBodyFromPack(pack, title, about, stored),
      });
      await localReady(slice);
    },
    async draftAbout(id) {
      notClosed();
      const e = await eventAt(id);
      if (!e) return "";
      host(e);
      if (!e.live) throw new Error(REFUSED.off);
      const service = ai();
      if (!service) throw new Error(REFUSED.noAi);
      const pack = buildLivePack(e, openOf(e), viewOf(e), ctx.clock.now());
      const got = await service.call("chat", {
        messages: aboutPrompt(e.title, pack),
        json: false,
        max: 160,
        think: false,
      });
      return cleanAbout(got.text);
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
      const now = ctx.clock.now();
      const whole = moderates(e, me()) && stepOf(viewOf(e), outOf(open), now, e.end, finished(e, now)) === "whole";
      if (step || whole) await ask(id, step === "post" || whole);
    },
  };
}
