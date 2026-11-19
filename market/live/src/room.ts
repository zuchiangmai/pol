// What 现场 hands to the view that came with pol (V0.2's live page): the
// city's events, each one's thoughts, likes and hides, read from the records
// on this device and kept in memory, so the view never waits. The app's
// compartment has no clock, no timer and no network; the time is ctx.clock's.
// Polling and anything else that needs a timer or the page is the view's side
// (packages/ui/src/views/live/flows.js).
//
// The room's views: when the page pokes and the summary is stale, the device of
// someone who moderates the event asks the city's AI service (svc.ai,
// optional) with V0.2's prompt (summary.ts) and signs the summary as a
// live/view record; every device draws the newest one a moderator signed.
// Others only read. Live captions came through V0.2's relay from a recorder's
// stream; the city has no such service, so there are none.

import {
  type AppContext,
  clock,
  type Happening,
  type Item,
  Materials,
  newKey,
  notYet,
  type PAGE_SERVICES,
  readCalendar,
  ref,
  reviewersOf,
} from "@pol/app-kit";
import {
  agreed,
  type LiveEvent,
  type LiveRoom,
  type LiveState,
  openSays,
  REFUSED,
  SAY_MAX,
  seatOrder,
  type Thought,
  thoughtsOf,
  type ViewDoc,
} from "@pol/app-kit/views/live";
import { type Asked, type Heard, missingOf, nextAsk, pendingOf, place } from "./place.ts";
import { Hides, Leans, Parts, type Say, Says, Takes, type ViewBody, Views } from "./records.ts";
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

/** Live captions came from a recorder's stream through V0.2's relay; the city has no such service. */
const NO_STT = "live captions need a speech-to-text stream the city does not give: there are none";
/** How long a recording may be quiet and still count as on air: a part is five minutes, and a little more (V0.2's QUIET_MS). */
const QUIET_MS = 7 * 60_000;
/** Not here yet: an alias for each event (V0.2's os.alias), under which an unnamed thought is signed. */
const NO_ALIAS = REFUSED.alias;
const NOT_RESIDENT = REFUSED.resident;
const NOT_HOST = REFUSED.host;
const NOT_MINE = REFUSED.mine;

/** Where a host has taken the event: started, ended, cancelled, or not yet (""). */
function hostState(e: Happening): LiveEvent["state"] {
  if (e.standing === "cancelled" || e.body.state === "cancelled") return "cancelled";
  return e.body.state === "live" || e.body.state === "ended" ? e.body.state : "";
}

/**
 * An event of the city's calendar as V0.2's live page reads one. `reviewers`: the curators and coordinators in
 * office, who may hide in any event (V0.2 let those who curate act as hosts); with the moderators the hosts named.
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
    stateAt: 0,
    hosts: e.hosts ?? [e.host],
    mods: [...new Set([...(e.body.mods ?? []), ...reviewers])],
    agenda: (e.body.agenda ?? []).map((a) => ({ at: a.at })),
    // V0.2's 下一环节 presses: pol's events do not record them.
    steps: [],
    going: new Set(e.joined),
    here: new Set(e.seen),
  };
}

/** Who may hide in this event: its host, and the curators and coordinators in office now. */
export const moderates = (e: LiveEvent, who: string): boolean => who !== "" && (e.hosts.includes(who) || e.mods.includes(who));

/**
 * One event's thoughts. A thought counts when a resident wrote it for this
 * event; a like is a live/lean at the thought's ref; a thought is hidden while
 * someone who moderates the event holds a live/hide at its ref.
 */
export function fold(
  e: LiveEvent,
  says: readonly Item<Say>[],
  leans: readonly Item<object>[],
  hides: readonly Item<object>[],
  residents: ReadonlySet<string>,
): LiveState {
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
    const marked = hidden.has(id);
    out.set(id, {
      id,
      by: say.by,
      at: say.at,
      text,
      // pol signs every thought with its writer's own key: each is under their name.
      named: true,
      likes: liked,
      ups: liked.size,
      state: marked ? "hide" : "open",
      // The writer's likes are by the same key, so their thoughts count as theirs; a host's do not (V0.2).
      anon: !moderates(e, say.by),
      marked,
      muted: false,
      pending: say.pending,
    });
  }
  return { says: out };
}

interface Read {
  readonly city: string;
  readonly residents: ReadonlySet<string>;
  readonly world: ReadonlyMap<string, LiveEvent>;
  readonly says: readonly Item<Say>[];
  readonly leans: readonly Item<object>[];
  readonly hides: readonly Item<object>[];
  readonly views: readonly Item<ViewBody>[];
  /** Who records each event, as its hosts named them, by ref. */
  readonly crew: ReadonlyMap<string, readonly string[]>;
  readonly takes: readonly Item<{ readonly event: string; readonly start: number; readonly end?: number }>[];
  readonly parts: readonly Item<{ readonly take: string; readonly t0: number; readonly dur: number }>[];
  readonly states: Map<string, LiveState>;
}

/** What this device knows of asking the city's AI for one event's summary. */
interface Asking {
  busy: boolean;
  /** When it last asked the model, how many times, and until when it waits after a failure. */
  tried: number;
  calls: number;
  wait: number;
  /** What it said last time it failed, for whoever looks. */
  failed: string;
  /** The page's last poke and fetch (place.ts's Asked). */
  asked: Asked;
}

const NONE: ReadonlyMap<string, LiveEvent> = new Map();
const EMPTY: LiveState = { says: new Map() };
/** The city's AI has never been asked. */
const NEVER: Asked = { post: -Infinity, ask: -Infinity, count: null, miss: "" };

export function roomOf(ctx: Ctx): LiveRoom {
  const listeners = new Set<() => void>();
  let read: Read | undefined;
  let reading = false;
  let again = false;
  const asking = new Map<string, Asking>();
  const askingOf = (id: string): Asking => {
    let a = asking.get(id);
    if (!a) {
      a = { busy: false, tried: Number.NEGATIVE_INFINITY, calls: 0, wait: 0, failed: "", asked: NEVER };
      asking.set(id, a);
    }
    return a;
  };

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
      const [calendar, says, leans, hides, views, takes, parts] = await Promise.all([
        readCalendar(ctx.store, view),
        Says.list(ctx.store, { to }),
        Leans.list(ctx.store, { to }),
        Hides.list(ctx.store, { to }),
        Views.list(ctx.store, { to }),
        Takes.list(ctx.store, { to }),
        Parts.list(ctx.store, { to }),
      ]);
      const mods = [...reviewersOf(view)];
      read = {
        city: to,
        residents: new Set(view.residents),
        world: new Map(calendar.map((e) => [e.ref, eventOf(e, to, mods)])),
        says,
        leans,
        hides,
        views,
        crew: new Map(calendar.map((e) => [e.ref, e.body.crew ?? []])),
        takes,
        parts,
        states: new Map(),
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
  ctx.effect(() => stop, "live.room");

  const me = (): string => ctx.city.now().me ?? "";
  const stateOf = (e: LiveEvent): LiveState => {
    if (!read) return EMPTY;
    let s = read.states.get(e.id);
    if (!s) {
      s = fold(e, read.says, read.leans, read.hides, read.residents);
      read.states.set(e.id, s);
    }
    return s;
  };
  const city = (): string => ctx.city.now().did;
  const ai = () => ctx["svc.ai"];
  /** Who records the event, as its hosts named them. */
  const crewOf = (e: LiveEvent): readonly string[] => read?.crew.get(e.id) ?? [];
  /** The newest summary of the room that someone who moderates it signed. */
  const viewOf = (e: LiveEvent): ViewDoc | null => {
    const mine = (read?.views ?? []).filter((v) => v.key === e.id && v.body.event === e.id && moderates(e, v.by));
    const best = mine.sort((a, b) => b.body.t - a.body.t || b.at - a.at)[0];
    return best ? { t: best.body.t, n: best.body.n, views: best.body.views, agree: best.body.agree ?? "" } : null;
  };
  /** What V0.2's server said of the room: off (no AI here, or the room is closed), busy, or idle; how many thoughts it counts. */
  const heardOf = (e: LiveEvent): Heard => {
    const view = viewOf(e);
    const out = outOf(openSays(stateOf(e)));
    const base = { seen: out.length, n: view?.n ?? null, gone: goneOf(view, out).length };
    const open = e.state !== "cancelled" && ctx.clock.now() <= e.end + AFTER_END && askingOf(e.id).calls < CALLS_MAX;
    if (!ai() || !open) return { state: "off", ...base };
    return { state: askingOf(e.id).busy ? "busy" : "idle", ...base };
  };
  /** The room's views written out (V0.2's mapText): each view's name, people, sentence and three most liked thoughts; the undecided; the agreed thought. */
  const mapText = (e: LiveEvent, s: LiveState, view: ViewDoc): string => {
    const open = openSays(s);
    const p = place(open, view, { here: e.here.size, me: me() });
    const size = new Map(p.views.map((v) => [v.id, v.n]));
    const lines = [`${p.total} 人 · ${open.length} 条想法`, ""];
    const quote = (x: Thought): string => `- ${x.text}（${x.ups} 个赞）`;
    for (const v of seatOrder(view.views)) {
      lines.push(`${v.name} · ${size.get(v.id) ?? 0} 人`);
      if (v.say) lines.push(v.say);
      for (const x of thoughtsOf(open, v).slice(0, 3)) lines.push(quote(x));
      lines.push("");
    }
    if (p.undecided) lines.push(`未定 · ${p.undecided} 人`, "");
    const agree = agreed(open, view);
    if (agree) lines.push("共识", quote(agree));
    return lines.join("\n").trim();
  };
  const host = (e: LiveEvent): void => {
    if (!moderates(e, me())) throw new Error(NOT_HOST);
  };
  const write = async (text: string, e: LiveEvent): Promise<void> => {
    const tx = text.trim().slice(0, SAY_MAX);
    if (tx === "") return;
    if (!ctx.city.now().resident) throw new Error(NOT_RESIDENT);
    await Says.put(ctx.store, { key: newKey(ctx.clock.now(), tx), to: city(), body: { event: e.id, text: tx } });
    await load();
  };

  return {
    get me() {
      return me();
    },
    world: () => read?.world ?? NONE,
    stateOf,
    look(id) {
      if (id !== "" && read === undefined) reload();
    },
    onChange(listener) {
      listeners.add(listener);
      if (read === undefined) reload();
      return () => void listeners.delete(listener);
    },
    mine: (_e, id) => id !== "" && id === me(),
    canSay: () => ctx.city.now().resident,
    myAlias: () => me(),
    online: () => read === undefined,
    // As the embassy's and 策展's: read once, or there is no city to read.
    settled: () => read !== undefined || (ctx.city.now().loaded && ctx.city.now().did === ""),
    placed: (e, s) => place(openSays(s), viewOf(e), { here: e.here.size, me: me() }),

    async say(e, text, named) {
      if (text.trim() === "") return;
      if (!named) throw new Error(NO_ALIAS);
      await write(text, e);
    },
    async like(_e, thought, on) {
      const to = city();
      if (on) await Leans.put(ctx.store, { key: thought.id, to, body: {} });
      else await Leans.remove(ctx.store, { key: thought.id, to });
      await load();
    },
    async hide(e, id) {
      host(e);
      await Hides.put(ctx.store, { key: id, to: city(), body: {} });
      await load();
    },
    async restore(e, thought) {
      host(e);
      const by = me();
      const holders = (read?.hides ?? []).filter((h) => h.key === thought.id && moderates(e, h.by)).map((h) => h.by);
      if (holders.includes(by)) await Hides.remove(ctx.store, { key: thought.id, to: city() });
      await load();
      // A hide is its signer's own record: another host's stays until they take it back.
      if (holders.some((who) => who !== by)) throw new Error(NOT_MINE);
    },
    async seed(e, text) {
      host(e);
      await write(text, e);
    },
    async collect(e, picked, map) {
      host(e);
      const to = city();
      let n = 0;
      for (const thought of picked) {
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
          body: { kind: "note", title: `全场 · ${clock(view.t, ctx.clock.zone())}`, text: mapText(e, stateOf(e), view), event: e.id },
        });
        n += 1;
      }
      return n;
    },

    aiOn: () => ai() !== undefined,
    view: (e) => viewOf(e),
    viewState: (e) => heardOf(e).state,
    pending: (e) => pendingOf(heardOf(e)),
    viewOnce: (e) => ({ view: viewOf(e) }),
    tick(id) {
      const e = read?.world.get(id);
      if (!e) return "";
      const open = openSays(stateOf(e));
      const mine = { count: open.length, miss: missingOf(viewOf(e), open).join(",") };
      return nextAsk(heardOf(e), mine, askingOf(id).asked, ctx.clock.now());
    },
    async ask(id, poke) {
      if (read === undefined) await load();
      const e = read?.world.get(id);
      if (!e) return;
      const a = askingOf(id);
      const now = ctx.clock.now();
      const open = openSays(stateOf(e));
      a.asked = poke ? { post: now, ask: now, count: open.length, miss: missingOf(viewOf(e), open).join(",") } : { ...a.asked, ask: now };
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
      say();
      let made = false;
      try {
        const sent = pick(out);
        const got = await service.call("chat", {
          messages: viewsPrompt(e.title, sent, prev ? prev.views.map((v) => v.name) : []),
          json: true,
          max: OUT_TOKENS,
          think: false,
        });
        const answer = answerOf(typeof got.text === "string" ? got.text : "");
        const body = answer ? merge(viewOf(e), answer, sent, out.length, ctx.clock.now()) : undefined;
        if (body) {
          const { agree, ...rest } = body;
          await Views.put(ctx.store, { key: e.id, to: city(), body: { event: e.id, ...rest, ...(agree ? { agree } : {}) } });
          made = true;
          a.failed = "";
        } else a.failed = "AI 没有给出能读的观点";
      } catch (err) {
        a.failed = err instanceof Error ? err.message : String(err);
      } finally {
        a.busy = false;
        if (!made) a.wait = ctx.clock.now() + BACKOFF_MS;
        await load();
      }
    },

    sttOn: () => false,
    onAir(e) {
      // Someone who hosts or records the event has a take running that was heard from lately (V0.2's onAir).
      const now = ctx.clock.now();
      return (read?.takes ?? []).some((t) => {
        if (t.body.event !== e.id || t.body.end !== undefined || !(e.hosts.includes(t.by) || crewOf(e).includes(t.by))) return false;
        const id = ref(t.by, t.key);
        const last = Math.max(
          t.body.start,
          ...(read?.parts ?? []).filter((p) => p.by === t.by && p.body.take === id).map((p) => t.body.start + p.body.t0 + p.body.dur),
        );
        return now - last < QUIET_MS;
      });
    },
    captions() {
      throw notYet(NO_STT);
    },
  };
}
