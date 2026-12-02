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
import { encode, signBytes } from "@pol/zu";
import type { Live, LiveCity, LiveEvent, LiveModel, Room, RoomReport, RoomView, Thought, ViewDoc } from "./model.ts";
import { SAY_MAX } from "./model.ts";
import { PassBox } from "./pass.ts";
import { type Asked, agreed, byNew, type Heard, missingOf, nextAsk, pendingOf, place, seatOrder, thoughtsOf } from "./place.ts";
import { Hides, type Lean, Leans, Reports, type Say, Says, type ViewBody, Views } from "./records.ts";
import { aboutPrompt, buildLivePack, cleanAbout, reportBodyFromPack } from "./report.ts";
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

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "files" | "data" | "random", "svc.ai" | "svc.live">;

/** What the room rejects with: its source words, which the page says in the person's language (withSaid). */
export const REFUSED = {
  resident: "仅本城居民可发表想法",
  host: "仅发起人可执行此操作",
  mine: "此条由另一位发起人隐藏，仅隐藏者可恢复",
  off: "本场活动未开启现场",
  closed: "这座城已关闭，不能再收入档案馆。",
  empty: "暂无可封存的想法",
  noAi: "尚未启用观点归纳",
  noAnon: "本城尚未启用匿名现场，可切换署名发表",
  already: "已在另一台设备领取本场匿名通行证，可切换署名发表",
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
  leans: readonly Item<Lean>[],
  hides: readonly Item<object>[],
  residents: ReadonlySet<string>,
  me: string,
  mySeat: string,
): Thought[] {
  const likes = new Map<string, Set<string>>();
  for (const lean of leans) {
    if (lean.by === e.polis && typeof lean.body.thought === "string" && typeof lean.body.seat === "string") {
      if (lean.body.event !== undefined && lean.body.event !== e.id) continue;
      if (lean.body.off === true) continue;
      const set = likes.get(lean.body.thought) ?? new Set<string>();
      set.add(lean.body.seat);
      likes.set(lean.body.thought, set);
      continue;
    }
    if (!residents.has(lean.by) || lean.body.off === true) continue;
    const set = likes.get(lean.key) ?? new Set<string>();
    set.add(lean.by);
    likes.set(lean.key, set);
  }
  const hidden = new Set(hides.filter((h) => moderates(e, h.by)).map((h) => h.key));
  const out = new Map<string, Thought>();
  for (const say of says) {
    if (say.body.event !== e.id) continue;
    const cityAnon = say.by === e.polis && say.body.anon === true && typeof say.body.seat === "string" && say.body.seat !== "";
    if (!cityAnon && !residents.has(say.by)) continue;
    const id = ref(say.by, say.key);
    const text = say.body.text.trim().slice(0, SAY_MAX);
    if (text === "") continue;
    const liked = likes.get(id) ?? new Set<string>();
    const by = cityAnon ? (say.body.seat as string) : say.by;
    const isSeed = !cityAnon && say.body.seed === true;
    const isNamed = !cityAnon && say.body.named === true;
    const countsSeat = cityAnon ? true : isSeed || isNamed ? false : !moderates(e, say.by);
    const mine = cityAnon ? mySeat !== "" && by === mySeat : me !== "" && by === me;
    out.set(id, {
      id,
      by,
      at: say.at,
      text,
      likes: liked,
      ups: liked.size,
      state: hidden.has(id) ? "hide" : "open",
      anon: cityAnon,
      seat: countsSeat,
      ...(isSeed ? { seed: true } : {}),
      mine,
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
  report: RoomReport | null = null,
  mySeat = "",
): Room {
  const open = thoughts.filter((x) => x.state === "open").sort(byNew);
  const myIds = mySeat ? (me ? [mySeat, me] : [mySeat]) : me;
  const placed = place(open, view, { here: e.here.size, me: myIds });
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
    report,
    ...(mySeat ? { mySeat } : {}),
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
    anon: next.anon === true,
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
  readonly reports: readonly LiveReport[];
}

interface Asking {
  busy: boolean;
  tried: number;
  calls: number;
  wait: number;
  asked: Asked;
}

const NO_CITY: LiveCity = { id: "", name: "", resident: false, manage: false };
const EMPTY: Live = { read: false, settled: false, me: "", city: NO_CITY, ai: false, anon: false, events: new Map(), rooms: new Map() };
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
  const liveSvc = () => ctx["svc.live"];

  const viewOf = (e: LiveEvent): ViewDoc | null => {
    const mine = (read?.views ?? []).filter((v) => v.key === e.id && v.body.event === e.id && moderates(e, v.by));
    const best = mine.sort((a, b) => b.body.t - a.body.t || b.at - a.at)[0];
    return best ? { t: best.body.t, n: best.body.n, views: best.body.views, agree: best.body.agree ?? "" } : null;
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
      if (e) thoughts.set(id, fold(e, list, data.leans, data.hides, residents, who, passes.seatOf(to, who, id)));
    }
    read = {
      city: { id: to, name: view.label, resident: view.resident, manage: who !== "" && view.holders.coordinator.includes(who) },
      me: who,
      residents,
      events,
      thoughts,
      hides: data.hides,
      views: data.views,
      reports: data.reports,
    };
    const rooms = new Map<string, Room>();
    for (const e of read.events.values()) {
      const heard = heardOf(e);
      const mySeat = passes.seatOf(to, who, e.id);
      rooms.set(
        e.id,
        roomFrom(e, thoughtsOfEvent(e), viewOf(e), read.me, heard.state as Room["heard"], pendingOf(heard), reportOf(e), mySeat),
      );
    }
    last = kept(last, {
      read: true,
      settled: true,
      me: read.me,
      city: read.city,
      ai: ai() !== undefined,
      anon: liveSvc() !== undefined,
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
  const notClosed = (): void => {
    if (ctx.city.source.getSnapshot().closed !== undefined) throw new Error(REFUSED.closed);
  };
  const writeDirect = async (
    text: string,
    e: LiveEvent,
    extra: { readonly named?: boolean; readonly seed?: boolean } = {},
  ): Promise<void> => {
    const tx = text.trim().slice(0, SAY_MAX);
    if (tx === "") return;
    if (!ctx.city.source.getSnapshot().resident) throw new Error(REFUSED.resident);
    const body: Say = {
      event: e.id,
      text: tx,
      ...(extra.named ? { named: true } : {}),
      ...(extra.seed ? { seed: true } : {}),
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
    async say(id, text, options) {
      const tx = text.trim().slice(0, SAY_MAX);
      if (tx === "") return;
      const e = await eventAt(id);
      if (!e) return;
      if (!e.live) throw new Error(REFUSED.off);
      const svc = liveSvc();
      const wantAnon = options?.named === true ? false : options?.named === false ? true : svc !== undefined;
      if (!wantAnon) {
        await writeDirect(tx, e, options?.named ? { named: true } : {});
        return;
      }
      notClosed();
      const pass = await ensurePass(e);
      if (!svc) throw new Error(REFUSED.noAnon);
      const key = randomBlindKey(ctx.random.bytes(16));
      const sig = signBytes(pass.sk, encode({ $type: "live/anon-say", event: e.id, key, text: tx }));
      await svc.call("say", { event: e.id, key, text: tx, pub: pass.pub, token: pass.token, sig });
      await localReady(slice);
    },
    async like(id, thought, on) {
      const e = await eventAt(id);
      if (!e) return;
      if (!e.live) throw new Error(REFUSED.off);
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
      await writeDirect(text, e, { seed: true });
    },
    async seal(id, input) {
      notClosed();
      const e = await eventAt(id);
      if (!e) return;
      host(e);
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
      if (step) await ask(id, step === "post");
    },
  };
}
