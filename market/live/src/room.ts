// What 现场 hands to the view that came with pol (V0.2's live page): the
// city's events, each one's thoughts, likes and hides, read from the records
// on this device and kept in memory, so the view never waits. The app's
// compartment has no clock, no timer and no network; the time is ctx.clock's.
// Polling the city's AI and anything else that needs a timer or the page is
// the view's side (packages/ui/src/views/live/flows.js).

import { type AppContext, type Happening, type Item, Materials, newKey, type PAGE_SERVICES, readCalendar, ref } from "@pol/app-kit";
import { type LiveEvent, type LiveRoom, type LiveState, openSays, SAY_MAX, type Thought } from "@pol/app-kit/views/live";
import { type Asked, type Heard, missingOf, nextAsk, place } from "./place.ts";
import { Hides, Leans, type Say, Says } from "./records.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

/** Not here yet: the city's AI that summarises the room (V0.2's /live/view), and speech-to-text for captions. */
const NO_AI = "the city's AI service is not carried yet: the room's views cannot be summarised";
const NO_STT = "the city's speech-to-text service is not carried yet: there are no captions";
/** Not here yet: an alias for each event (V0.2's os.alias), under which an unnamed thought is signed. */
const NO_ALIAS = "匿名发布要用这一场的化名，pol 还没有化名；请选「署名」发布";
const NOT_RESIDENT = "本城居民才能发表。";
const NOT_HOST = "只有主办能这样做";
const NOT_MINE = "这条是另一位主办隐藏的，只有隐藏的人能恢复";

/** An event of the city's calendar as V0.2's live page reads one. */
export function eventOf(e: Happening, city: string, mods: readonly string[]): LiveEvent {
  const review = e.standing === "on" || e.standing === "cancelled" ? "ok" : e.standing === "pending" ? "pending" : "no";
  return {
    id: e.ref,
    title: e.body.title,
    start: e.body.start,
    end: e.body.end,
    tz: undefined,
    place: e.body.place,
    polis: city,
    scope: "public",
    review,
    state: e.standing === "cancelled" ? "cancelled" : "",
    stateAt: 0,
    hosts: [e.host],
    mods,
    agenda: [],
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
  readonly states: Map<string, LiveState>;
}

const NONE: ReadonlyMap<string, LiveEvent> = new Map();
const EMPTY: LiveState = { says: new Map() };
/** The city's AI has said nothing: there is no summary. */
const UNHEARD: Heard = { state: "", seen: null, n: null, gone: 0 };
/** The city's AI has never been asked. */
const NEVER: Asked = { post: -Infinity, ask: -Infinity, count: null, miss: "" };

export function roomOf(ctx: Ctx): LiveRoom {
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
      const [calendar, says, leans, hides] = await Promise.all([
        readCalendar(ctx.store, view),
        Says.list(ctx.store, { to }),
        Leans.list(ctx.store, { to }),
        Hides.list(ctx.store, { to }),
      ]);
      const mods = [...new Set([...view.holders.curator, ...view.holders.coordinator])];
      read = {
        city: to,
        residents: new Set(view.residents),
        world: new Map(calendar.map((e) => [e.ref, eventOf(e, to, mods)])),
        says,
        leans,
        hides,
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
    myAlias: () => me(),
    online: () => read === undefined,
    placed: (e, s) => place(openSays(s), null, { here: e.here.size, me: me() }),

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
      if (map) throw new Error(NO_AI);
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
      return n;
    },

    aiOn: () => false,
    view: () => null,
    viewState: () => "",
    pending: () => 0,
    viewOnce: () => ({ view: null }),
    tick(id) {
      const e = read?.world.get(id);
      if (!e) return "";
      const open = openSays(stateOf(e));
      const mine = { count: open.length, miss: missingOf(null, open).join(",") };
      return nextAsk(UNHEARD, mine, NEVER, ctx.clock.now());
    },
    async ask() {
      throw new Error(NO_AI);
    },

    sttOn: () => false,
    onAir: () => false,
    captions() {
      throw new Error(NO_STT);
    },
  };
}
