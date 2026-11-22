// 布告栏's model: the city, its notices and today, read from the records on
// this device into one source (model.ts Board), and the two things a
// coordinator does. The app's compartment has no clock, no timer and no
// network; the time is ctx.clock's.
//
// It reads when the app comes up, and again whenever records change here.
// Only that first reading may ask the city's host for the city's chain
// (ctx.city.refresh); a reading again reads this device alone
// (ctx.city.settled): bringing it in line with the host is the sync service's
// work. A part of the board that did not change keeps its reference, so a
// component that picks it is not drawn again.

import { type AppContext, cell, type Item, newKey, type PAGE_SERVICES, type RecordType, readCalendar, readV02 } from "@pol/app-kit";
import { type Board, type BoardDay, type BoardNotice, type BulletinModel, NOTICE_MAX } from "./model.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

/** A notice as 布告栏 keeps it. The board writes only the text. */
export interface NoticeBody {
  readonly title?: string | undefined;
  readonly text: string;
  readonly pinned?: boolean | undefined;
}

const DAY = 86_400_000;

/** The viewer's day around `now`, in a zone `zone` minutes ahead of UTC. */
export function dayOf(now: number, zone: number): readonly [from: number, to: number] {
  const shift = zone * 60_000;
  const from = Math.floor((now + shift) / DAY) * DAY - shift;
  return [from, from + DAY];
}

/** The text the board shows for a notice: the title, when it has one, on a line above the text. */
export function textOf(body: NoticeBody): string {
  return [body.title ?? "", body.text].filter((part) => part.trim() !== "").join("\n");
}

const EMPTY: Board = {
  city: null,
  can: false,
  residents: 0,
  notices: [],
  programs: [],
  today: { from: 0, to: 0, events: [], joined: 0, posted: 0 },
};

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `next`, with each part that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
export function kept(was: Board, next: Board): Board {
  const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
  const board: Board = {
    city: keep(was.city, next.city),
    can: next.can,
    residents: next.residents,
    notices: keep(was.notices, next.notices),
    programs: keep(was.programs, next.programs),
    today: keep(was.today, next.today),
  };
  return (Object.keys(board) as (keyof Board)[]).every((k) => board[k] === was[k]) ? was : board;
}

export function boardOf(ctx: Ctx, Notices: RecordType<NoticeBody>): BulletinModel {
  const board = cell(EMPTY);
  /** The record key of each notice shown, by the id the board shows it under. */
  let keys: ReadonlyMap<string, string> = new Map();
  let coordinators: ReadonlySet<string> = new Set();
  let opened = false;
  let reading = false;
  let again = false;

  const read = async (): Promise<Board> => {
    const view = opened ? await ctx.city.settled() : await ctx.city.refresh();
    opened = true;
    const now = ctx.clock.now();
    const [from, to] = dayOf(now, ctx.clock.zone());
    coordinators = new Set(view.holders.coordinator);
    const v02 = await readV02(ctx.store, view.did, ["notice/post", "ev/*"]);
    const [real, calendar, roles] = await Promise.all([
      Notices.list(ctx.store, { to: view.did }),
      readCalendar(ctx.store, view, v02),
      ctx.store.query({ type: "city/role", to: view.did }),
    ]);
    // The notices V0.2 showed stay up, as the city keeps them (kinds/v02.ts), until their coordinator posts them again.
    const shown = v02
      .with(Notices, real)
      .filter((n: Item<NoticeBody>) => (n.archived === true || coordinators.has(n.by)) && textOf(n.body) !== "")
      .sort((a, b) => b.at - a.at);
    const ids = new Map<string, string>();
    const notices = shown.map((n): BoardNotice => {
      const id = `${n.by}~${n.key}`;
      if (n.archived === true) return { id, by: n.by, at: n.at, body: { text: textOf(n.body) }, pending: false, archived: true };
      ids.set(id, n.key);
      return { id, by: n.by, at: n.at, body: { text: textOf(n.body) }, pending: n.pending };
    });
    keys = ids;
    // Today's events: those that start today, and those that started before and have not ended.
    const events = calendar
      .filter((e) => e.standing === "on")
      .filter((e) => (e.body.start >= from && e.body.start < to) || (e.body.start < from && (e.body.end ?? e.body.start) > now))
      .map((e) => ({ id: e.ref, start: e.body.start, title: e.body.title, tz: e.body.tz ?? "" }));
    // New residents today: each person once, by the earliest record in which someone else admitted them.
    const residents = new Set(view.residents);
    const first = new Map<string, number>();
    for (const held of roles) {
      const body = (held.body ?? {}) as { who?: unknown; kind?: unknown; ok?: unknown };
      const who = typeof body.who === "string" ? body.who : undefined;
      if (who === undefined || body.kind !== "resident" || body.ok !== true || held.header.by === who || !residents.has(who)) continue;
      const at = Number(held.header.at);
      const had = first.get(who);
      if (had === undefined || at < had) first.set(who, at);
    }
    const today: BoardDay = {
      from,
      to,
      events,
      joined: [...first.values()].filter((at) => at >= from && at < to).length,
      posted: notices.filter((n) => n.at >= from && n.at < to).length,
    };
    const me = view.me;
    return {
      city: { id: view.did, name: view.label },
      can: me !== undefined && coordinators.has(me),
      residents: view.residents.length,
      notices,
      programs: [],
      today,
    };
  };

  const load = async (): Promise<void> => {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      board.set(kept(board.getSnapshot(), await read()));
    } finally {
      reading = false;
    }
    if (again) {
      again = false;
      // Changes keep coming while the city's records arrive: between two readings the page has a moment (200 ms).
      reading = true;
      await ctx.clock.pause?.(200);
      reading = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the board: read again. Read now, as the app comes up.
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "bulletin.board");
  reload();

  const mine = (): boolean => {
    const me = ctx.city.now().me;
    return me !== undefined && coordinators.has(me);
  };

  return {
    sources: { board },
    async post(text) {
      const trimmed = text.trim();
      if (trimmed === "" || [...trimmed].length > NOTICE_MAX) return false;
      if (!mine()) throw new Error("仅协调者可张贴告示");
      await Notices.put(ctx.store, { key: newKey(ctx.clock.now(), trimmed), to: ctx.city.now().did, body: { text: trimmed } });
      await load();
      return true;
    },
    async takeDown(id) {
      const key = keys.get(id);
      if (key === undefined) return false;
      if (!mine()) throw new Error("仅协调者可张贴告示");
      await Notices.remove(ctx.store, { key, to: ctx.city.now().did });
      await load();
      return true;
    },
  };
}
