import {
  type AppContext,
  cell,
  derive,
  type Happening,
  type Item,
  LIVE_PACK_TYPE,
  type LiveReport,
  localReady,
  newKey,
  type PAGE_SERVICES,
  ref,
  reviewersOf,
} from "@pol/app-kit";
import { encode, signBytes } from "@pol/zu";
import { liveCommands } from "./commands.ts";
import type { Live, LiveCity, LiveEvent, LiveModel, Room, RoomReport, RoomView, Thought, ViewDoc } from "./model.ts";
import { SAY_MAX } from "./model.ts";
import { PassBox } from "./pass.ts";
import { finished, isHost, moderates, RULES_FROM, stage } from "./phase.ts";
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
  resolveThoughts,
  seatOrder,
  thoughtIds,
  thoughtsOf,
} from "./place.ts";
import { Hides, type Lean, Leans, type Mark, Marks, Reports, type Say, Says, type ViewBody, Views } from "./records.ts";
import { aboutPrompt, buildLivePack, cleanAbout, livePackBytes, reportBodyFromPack } from "./report.ts";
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
  SENT_MAX,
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

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "files" | "data" | "random", "svc.ai" | "svc.live">;

export const REFUSED = {
  writer: "Check in to write thoughts.",
  liker: "Check in to like thoughts.",
  early: "You can write thoughts once the event starts.",
  late: "This event has ended. You can no longer write thoughts.",
  earlyLike: "You can like thoughts once the event starts.",
  lateLike: "This event has ended. You can no longer like thoughts.",
  host: "Only hosts can do this.",
  mine: "Another moderator hid this. Only they can restore it.",
  selfLike: "You cannot like your own thought.",
  hiddenLike: "You cannot like a hidden thought.",
  marked: "Another moderator marked this; only they can remove the mark",
  dup: "A repeat must point to another thought in this room",
  off: "Live isn’t turned on for this event.",
  closed: "This city has closed. You can no longer save to Archive.",
  empty: "No public thoughts to save.",
  noAi: "View summarization isn’t turned on.",
  resident: "Only residents of this city can write thoughts.",
  re: "The thought you are replying to is no longer shown.",
  elsewhere: "This thought is not in this event's room",
  kind: "A thought can only be marked off-topic or a repeat",
  ring: "This mark would make repeats point back to each other",
  noAnon: "Anonymous posting isn’t enabled in this city yet. Switch to Named to post.",
  already: "Your anonymous pass for this event is on another device. Switch to Named to post here.",
} as const;

const KEY_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

function randomBlindKey(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += KEY_ALPHABET[b & 31];
  return out;
}

function errorWord(err: unknown): string | undefined {
  if (err === null || typeof err !== "object") return undefined;
  const o = err as { word?: unknown; err?: unknown };
  if (typeof o.word === "string") return o.word;
  if (typeof o.err === "string") return o.err;
  return undefined;
}

function hostState(e: Happening): LiveEvent["state"] {
  if (e.standing === "cancelled" || e.body.state === "cancelled") return "cancelled";
  return e.body.state === "live" || e.body.state === "ended" ? e.body.state : "";
}

interface RoomEvent extends LiveEvent {
  readonly admitted: ReadonlySet<string>;
  readonly checkedIn: ReadonlySet<string>;
}

const writes = (e: RoomEvent, who: string, residents: ReadonlySet<string>): boolean => {
  if (who === "") return false;
  if (isHost(e, who)) return true;
  if (e.start < RULES_FROM && residents.has(who)) return true;
  return e.admitted.has(who) && (!e.checkin || e.checkedIn.has(who));
};

function eventOf(
  e: Happening,
  city: string,
  reviewers: readonly string[],
  on: boolean,
  who: string,
  residents: ReadonlySet<string>,
): RoomEvent {
  const review = e.standing === "on" || e.standing === "cancelled" ? "ok" : e.standing === "pending" ? "pending" : "no";
  const approved = e.approved ?? e.joined;
  const room: RoomEvent = {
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
    going: e.joined.length,
    approved: approved.length,
    here: e.seen.length,
    amGoing: e.joined.includes(who),
    amApproved: approved.includes(who),
    amHere: e.seen.includes(who),
    admitted: new Set(approved),
    checkedIn: new Set(e.seen),
    canWrite: false,
    checkin: e.body.checkin === "self" || e.body.checkin === "host",
    ...(on ? { live: true } : {}),
  };
  return { ...room, canWrite: writes(room, who, residents) };
}

function unanswered(x: Thought): Thought {
  const { re: _, ...rest } = x;
  return rest;
}

interface Index {
  readonly leans: ReadonlyMap<string, readonly Item<Lean>[]>;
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

function leansOf(leans: readonly Item<Lean>[], city: string): Map<string, Item<Lean>[]> {
  const out = new Map<string, Item<Lean>[]>();
  for (const lean of leans) {
    const k = lean.by === city && lean.body.thought !== undefined && lean.body.seat !== undefined ? lean.body.thought : lean.key;
    const list = out.get(k);
    if (list) list.push(lean);
    else out.set(k, [lean]);
  }
  return out;
}

function likersOf(e: RoomEvent, leans: readonly Item<Lean>[] | undefined, residents: ReadonlySet<string>): Set<string> {
  const liked = new Set<string>();
  for (const lean of leans ?? []) {
    if (lean.body.off === true) continue;
    if (lean.by === e.polis && lean.body.seat !== undefined) {
      if (lean.body.event === undefined || lean.body.event === e.id) liked.add(lean.body.seat);
    } else if (writes(e, lean.by, residents)) liked.add(lean.by);
  }
  return liked;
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

function fold(
  e: RoomEvent,
  says: readonly Item<Say>[],
  index: Index,
  residents: ReadonlySet<string>,
  me: string,
  mySeat: string,
): Thought[] {
  const out = new Map<string, Thought>();
  const marked = new Map<string, Mark>();
  for (const say of says) {
    if (say.body.event !== e.id) continue;
    const seat = say.by === e.polis && say.body.anon === true ? (say.body.seat ?? "") : "";
    const cityAnon = seat !== "";
    if (!cityAnon && !writes(e, say.by, residents)) continue;
    const id = ref(say.by, say.key);
    const text = say.body.text
      .trim()
      .slice(0, SAY_MAX)
      .replace(/(?:\r?\n){3,}/g, "\n\n");
    if (text === "") continue;
    const liked = likersOf(e, index.leans.get(id), residents);
    const hidden = (index.hides.get(id) ?? []).some((h) => moderates(e, h.by));
    const mark = markOf(e, index.marks.get(id));
    if (mark) marked.set(id, mark.body);
    const by = cityAnon ? seat : say.by;
    const isNamed = !cityAnon && say.body.named === true;
    const own = cityAnon || (!isNamed && !isHost(e, say.by));
    const mine = cityAnon ? mySeat !== "" && seat === mySeat : me !== "" && say.by === me;
    out.set(id, {
      id,
      by,
      at: say.at,
      text,
      likes: liked,
      ups: liked.size,
      state: hidden ? "hide" : "open",
      own,
      anon: cityAnon,
      mine,
      liked: (me !== "" && liked.has(me)) || (mySeat !== "" && liked.has(mySeat)),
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

export function roomFrom(
  e: LiveEvent,
  thoughts: readonly Thought[],
  view: ViewDoc | null,
  me: string,
  heard: Room["heard"],
  pending: number,
  report: RoomReport | null = null,
  mySeat = "",
): Room {
  const open = thoughts.filter((x) => x.state === "open").sort(byNew);
  const myIds = mySeat ? (me ? [mySeat, me] : [mySeat]) : me;
  const placed = place(thoughts, view, { here: e.here, me: myIds });
  const size = new Map(placed.views.map((v) => [v.id, v.n]));
  const views: RoomView[] = seatOrder(view?.views ?? []).map((v) => ({ ...v, n: size.get(v.id) ?? 0, says: thoughtsOf(thoughts, v) }));
  const resolve = resolveThoughts(thoughts);
  const aside = thoughtIds(resolve, view?.off ?? []);
  const named = thoughtIds(resolve, view?.views.flatMap((v) => v.of) ?? []);
  const left = view?.loose === undefined ? undefined : thoughtIds(resolve, view.loose);
  const free = (x: Thought): boolean => x.mark === undefined;
  const fits = (x: Thought, at: number): boolean => (left ? left.has(x.id) : x.at <= at);
  return {
    open,
    flow: [...open].sort(byTime),
    hidden: thoughts.filter((x) => x.state === "hide").sort(byNew),
    placed,
    view,
    views,
    agree: agreed(thoughts, view, placed.of),
    off: open.filter((x) => x.mark === "off" || (view !== null && free(x) && x.own && aside.has(x.id))),
    loose: view ? open.filter((x) => free(x) && x.own && fits(x, view.t) && !aside.has(x.id) && !named.has(x.id)) : [],
    primer: primerOf(thoughts, open.filter(free), me, mySeat),
    voices: voicesOf(outOf(thoughts), view),
    heard,
    pending,
    report,
    ...(mySeat ? { mySeat } : {}),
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
  a.anon === b.anon &&
  a.mine === b.mine &&
  a.liked === b.liked &&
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
  readonly mySeat: string;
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
    anon: next.anon === true,
    events: keptMap(was.events, next.events),
    rooms: next.rooms.size === was.rooms.size && [...next.rooms].every(([id, r]) => was.rooms.get(id) === r) ? was.rooms : next.rooms,
  };
  return (Object.keys(live) as (keyof Live)[]).every((k) => live[k] === was[k]) ? was : live;
}

interface Read {
  readonly city: LiveCity;
  readonly me: string;
  readonly events: ReadonlyMap<string, RoomEvent>;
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
  failures: number;
  redo: boolean;
  inputs: Map<string, string>;
}

const NO_CITY: LiveCity = { id: "", name: "", resident: false, manage: false };
const EMPTY: Live = {
  read: false,
  settled: false,
  syncing: false,
  me: "",
  city: NO_CITY,
  ai: false,
  anon: false,
  events: new Map(),
  rooms: new Map(),
};
const NO_THOUGHTS: readonly Thought[] = [];
const NEVER: Asked = { post: -Infinity, ask: -Infinity, count: null, miss: "" };

const reportKeyOf = (eventRef: string): string => eventRef.replace(/[^A-Za-z0-9._:~-]/g, "_").slice(0, 480);

export function liveOf(ctx: Ctx): LiveModel {
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(liveUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  const askTick = cell(0);
  const bump = (): void => askTick.set(askTick.getSnapshot() + 1);
  const passes = new PassBox(ctx.data, ctx.random, bump);

  ctx.on?.("services/changed", (svcName) => {
    if (svcName === "ai" || svcName === "live") bump();
  });

  let read: Read | undefined;
  let last: Live = EMPTY;
  let known: ReadonlyMap<string, Thought> = new Map();
  let made: ReadonlyMap<string, Made> = new Map();
  const asking = new Map<string, Asking>();
  const askingOf = (id: string): Asking => {
    let a = asking.get(id);
    if (!a) {
      a = { busy: false, tried: Number.NEGATIVE_INFINITY, calls: 0, wait: 0, asked: NEVER, failures: 0, redo: false, inputs: new Map() };
      asking.set(id, a);
    }
    return a;
  };
  const ai = () => ctx["svc.ai"];
  const liveSvc = () => ctx["svc.live"];

  const viewsOf = (e: LiveEvent): Item<ViewBody>[] =>
    (read?.views ?? []).filter((v) => v.key === e.id && v.body.event === e.id && moderates(e, v.by) && sound(v.body, v.at));
  const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const viewOf = (e: LiveEvent): ViewDoc | null => {
    const best = viewsOf(e).sort((a, b) => b.body.t - a.body.t || b.at - a.at || compare(a.by, b.by) || compare(a.key, b.key))[0];
    if (!best) return null;
    const { t, n, views, agree, off, loose, full, most, last, readThrough } = best.body;
    return {
      t,
      n,
      views,
      agree: agree ?? "",
      off: off ?? [],
      ...(loose === undefined ? {} : { loose }),
      ...(full === undefined ? {} : { full }),
      ...(most === undefined ? {} : { most }),
      ...(readThrough === undefined ? {} : { readThrough }),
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
    const out = outOf(thoughtsOfEvent(e));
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
    const residents = new Set(view.residents);
    const events = keptMap(
      read?.events ?? new Map(),
      new Map(calendar.map((e) => [e.ref, eventOf(e, to, mods, caps.get(e.ref)?.live.enabled === true, who, residents)])),
    );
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
    const index: Index = { leans: leansOf(data.leans, to), hides: byKey(data.hides), marks: byKey(data.marks) };
    for (const [id, list] of byEvent) {
      const e = events.get(id);
      if (!e) continue;
      const folded = fold(e, list, index, residents, who, passes.seatOf(to, who, id)).map(same);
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
      const mySeat = passes.seatOf(to, who, e.id);
      const key = { view: json(doc), report: json(report) };
      const was = made.get(e.id);
      const same =
        was !== undefined &&
        was.e === e &&
        was.thoughts === said &&
        was.me === read.me &&
        was.mySeat === mySeat &&
        was.heard === state &&
        was.pending === pending &&
        was.view === key.view &&
        was.report === key.report;
      const room = same ? was.room : roomFrom(e, said, doc, read.me, state, pending, report, mySeat);
      making.set(e.id, { e, thoughts: said, ...key, me: read.me, mySeat, heard: state, pending, room });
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
      anon: liveSvc() !== undefined,
      events: new Map([...events].map(([id, { admitted: _admitted, checkedIn: _checkedIn, ...event }]) => [id, event])),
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
    if (who !== "" && !e.canWrite) throw new Error(refused);
  };
  const when = (e: LiveEvent, early: string, late: string): void => {
    const at = stage(e, ctx.clock.now());
    if (at === "early") throw new Error(early);
    if (at === "over") throw new Error(late);
  };
  const inRoom = (e: LiveEvent, thought: string): Thought => {
    const target = thoughtsOfEvent(e).find((x) => x.id === thought);
    if (!target) throw new Error(REFUSED.elsewhere);
    return target;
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
  const write = async (text: string, e: LiveEvent, extra: { readonly named?: boolean; readonly re?: string } = {}): Promise<void> => {
    const tx = text.trim().slice(0, SAY_MAX);
    if (tx === "") return;
    const body: Say = {
      event: e.id,
      text: tx,
      ...(extra.re === undefined ? {} : { re: extra.re }),
      ...(extra.named ? { named: true } : {}),
    };
    await Says.put(ctx.store, { key: newKey(ctx.clock.now(), tx), to: city(), body });
    await localReady(slice);
  };

  const ensurePass = async (e: LiveEvent) => {
    const svc = liveSvc();
    if (!svc) throw new Error(REFUSED.noAnon);
    const snap = ctx.city.source.getSnapshot();
    if (!snap.resident || !snap.me) throw new Error(REFUSED.resident);
    try {
      return await passes.ensure(svc, snap.did, snap.me, e.id);
    } catch (err) {
      if (errorWord(err) === "already") throw new Error(REFUSED.already);
      if (errorWord(err) === "off") throw new Error(REFUSED.off);
      if (errorWord(err) === "closed") throw new Error(REFUSED.closed);
      throw err;
    }
  };

  const ask = async (id: string, poke: boolean): Promise<void> => {
    const e = await eventAt(id);
    if (!e) return;
    const a = askingOf(id);
    const now = ctx.clock.now();
    const open = openOf(e);
    a.asked = poke
      ? { post: now, ask: now, count: open.length, miss: missingOf(viewOf(e), thoughtsOfEvent(e)).join(",") }
      : { ...a.asked, ask: now };
    bump();
    if (!poke || !e.live || !moderates(e, me()) || heardOf(e).state !== "idle" || ctx.city.source.getSnapshot().closed !== undefined)
      return;
    const out = outOf(thoughtsOfEvent(e));
    const prev = viewOf(e);
    if (a.calls >= CALLS_MAX || now - a.tried < GAP_MS || now < a.wait) return;
    const most = mostViews(voicesOf(out, prev));
    const done = finished(e, now);
    const wanted = stepOf(prev, out, now, e.end, done);
    const step: Step = wanted === "sort" && a.redo ? "whole" : wanted;
    const locked = settled(prev, e.end, done);
    const batch = step === "whole" ? pick(out) : step === "sort" ? freshOf(prev, out).slice(0, SENT_MAX) : [];
    const phase = step === "whole" && done ? "final" : step;
    const fingerprint = (items: readonly { readonly id: string }[]): string => JSON.stringify(items.map((x) => x.id));
    const input = fingerprint(batch);
    const due = step !== "" && a.inputs.get(phase) !== input;
    const learnable = (v: ViewDoc | null) => (locked ? [] : learnOf(v, out, most));
    const left = learnable(prev);
    if (!due && (left.length === 0 || a.inputs.get("learn") === fingerprint(left))) return;
    const service = ai();
    if (!service) return;
    a.busy = true;
    a.tried = now;
    bump();
    let made = false;
    let attempted = false;
    const chat = async (
      step: string,
      input: string,
      messages: { role: string; content: string }[],
    ): Promise<Record<string, unknown> | undefined> => {
      attempted = true;
      a.calls += 1;
      const got = await service.call("chat", { messages, json: true, max: OUT_TOKENS, think: false });
      a.inputs.set(step, input);
      return answerOf(got.text);
    };
    try {
      let body: ViewDoc | undefined;
      if (due && step === "whole") {
        const sent = batch;
        const answer = await chat(phase, input, viewsPrompt(e.title, sent, prev ? prev.views.map((v) => v.name) : [], most, out));
        body = answer ? merge(prev, answer, sent, out.length, ctx.clock.now(), most) : undefined;
        if (body) a.redo = false;
        if (body && prev?.readThrough) body = { ...body, readThrough: prev.readThrough };
        if (body && done) body = { ...body, last: true };
      } else if (due && step === "sort" && prev) {
        const fresh = batch;
        const answer = await chat(phase, input, sortPrompt(e.title, prev, out, fresh));
        body = answer ? sortIn(prev, answer, fresh, out.length, ctx.clock.now()) : undefined;
        if (!body) a.redo = true;
        const through = fresh.at(-1);
        if (body && through && out.length > SENT_MAX) body = { ...body, readThrough: { at: through.at, id: through.id } };
      }
      const base = step === "whole" ? undefined : (body ?? prev);
      const loose = learnable(base ?? null);
      if (base && loose.length > 0 && a.inputs.get("learn") !== fingerprint(loose) && a.calls < CALLS_MAX) {
        try {
          const answer = await chat("learn", fingerprint(loose), learnPrompt(e.title, base, loose, most - base.views.length, out));
          if (answer) {
            body = learnIn(base, answer, loose, out.length, ctx.clock.now(), most) ?? body;
            made = Array.isArray(answer.views);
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
      if (made) {
        a.failures = 0;
        a.wait = 0;
      } else if (attempted) {
        a.failures += 1;
        a.wait = ctx.clock.now() + BACKOFF_MS * 2 ** Math.min(a.failures - 1, 4);
      }
      await localReady(slice);
      bump();
    }
  };

  const coreOps: Omit<LiveModel, "sources" | "commands"> = {
    async say(id, text, options) {
      const tx = text.trim().slice(0, SAY_MAX);
      if (tx === "") return;
      const e = await eventAt(id);
      if (!e) return;
      if (!e.live) throw new Error(REFUSED.off);
      when(e, REFUSED.early, REFUSED.late);
      writer(e, REFUSED.writer);
      const re = options?.re;
      if (re !== undefined && !openOf(e).some((x) => x.id === re)) throw new Error(REFUSED.re);
      const svc = liveSvc();
      const wantAnon = options?.named === true ? false : options?.named === false ? true : svc !== undefined;
      if (!wantAnon) {
        await write(tx, e, { ...(options?.named ? { named: true } : {}), ...(re === undefined ? {} : { re }) });
        return;
      }
      notClosed();
      const pass = await ensurePass(e);
      if (!svc) throw new Error(REFUSED.noAnon);
      const key = randomBlindKey(ctx.random.bytes(16));
      const action = { $type: "live/anon-say", event: e.id, key, text: tx, ...(re === undefined ? {} : { re }) };
      const sig = signBytes(pass.sk, encode(action));
      await svc.call("say", { event: e.id, key, text: tx, ...(re === undefined ? {} : { re }), pub: pass.pub, token: pass.token, sig });
      await localReady(slice);
    },
    async like(id, thought, on) {
      const e = await eventAt(id);
      if (!e) return;
      const target = inRoom(e, thought);
      if (!e.live) throw new Error(REFUSED.off);
      when(e, REFUSED.earlyLike, REFUSED.lateLike);
      writer(e, REFUSED.liker);
      if (target.by === me() || target.mine === true) throw new Error(REFUSED.selfLike);
      if (target.state === "hide") throw new Error(REFUSED.hiddenLike);
      const svc = liveSvc();
      if (svc && ctx.city.source.getSnapshot().resident) {
        notClosed();
        const pass = await ensurePass(e);
        const at = passes.nextLikeAt(e.id, thought, ctx.clock.now());
        const sig = signBytes(pass.sk, encode({ $type: "live/anon-lean", event: e.id, thought, on, at }));
        await svc.call("like", { event: e.id, thought, on, at, pub: pass.pub, token: pass.token, sig });
        await localReady(slice);
        return;
      }
      const to = city();
      if (on) await Leans.put(ctx.store, { key: thought, to, body: {} });
      else await Leans.remove(ctx.store, { key: thought, to });
      await localReady(slice);
    },
    async prepare(id) {
      const svc = liveSvc();
      if (!svc) return;
      const snap = ctx.city.source.getSnapshot();
      if (!snap.resident || !snap.me || snap.closed !== undefined) return;
      const e = await eventAt(id);
      if (!e?.live || e.state === "cancelled") return;
      await passes.ensure(svc, snap.did, snap.me, e.id).catch(() => undefined);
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
    async seal(id, input) {
      notClosed();
      const e = await eventAt(id);
      if (!e) return;
      host(e);
      if (!e.live) throw new Error(REFUSED.off);
      const open = openOf(e);
      if (open.length === 0) throw new Error(REFUSED.empty);
      const pack = buildLivePack(e, thoughtsOfEvent(e), viewOf(e), ctx.clock.now());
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
      const pack = buildLivePack(e, thoughtsOfEvent(e), viewOf(e), ctx.clock.now());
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
        { count: open.length, miss: missingOf(viewOf(e), thoughtsOfEvent(e)).join(",") },
        askingOf(id).asked,
        ctx.clock.now(),
      );
      const now = ctx.clock.now();
      if (viewsOf(e).some((v) => v.by !== me() && Math.abs(now - v.at) < GAP_MS)) return;
      const due = moderates(e, me()) && stepOf(viewOf(e), outOf(thoughtsOfEvent(e)), now, e.end, finished(e, now)) !== "";
      if (step || due) await ask(id, step === "post" || due);
    },
  };

  const commands = liveCommands({
    refused: REFUSED,
    async readLive() {
      await localReady(slice);
      return live.getSnapshot();
    },
    async exportPack(eventId) {
      const e = await eventAt(eventId);
      if (!e) return undefined;
      return buildLivePack(e, thoughtsOfEvent(e), viewOf(e), ctx.clock.now());
    },
    say: coreOps.say,
    like: coreOps.like,
    hide: coreOps.hide,
    restore: coreOps.restore,
    mark: coreOps.mark,
    unmark: coreOps.unmark,
    seal: coreOps.seal,
    draftAbout: coreOps.draftAbout,
    ask: coreOps.ask,
  });

  return {
    sources: { live },
    commands,
    ...coreOps,
  };
}
