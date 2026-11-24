// 布告栏's model: registers a pure projection unit with ctx.projections, derives
// the board from that unit + ctx.city.source + ctx.clock.day, and exposes two
// write-only coordinator actions. No store.watch, no manual reload, no re-entrancy
// guards: the framework drives every update from store/batch.

import { type AppContext, cell, derive, type Item, newKey, type PAGE_SERVICES, type RecordType } from "@pol/app-kit";
import { type Board, type BoardDay, type BoardNotice, type BulletinModel, NOTICE_MAX } from "./model.ts";
import { bulletinUnit } from "./units.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "projections">;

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
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(bulletinUnit(cityDid, Notices));
  const day = ctx.clock.day ?? cell(dayOf(ctx.clock.now(), ctx.clock.zone()));
  // Ask the host for the city's governance chain once on open; afterwards ctx.city.source updates from store/batch.
  void ctx.city.refresh().catch(() => undefined);

  /** Record key of each live notice shown, keyed by `<by>~<key>`. */
  let keys: ReadonlyMap<string, string> = new Map();
  let last: Board = EMPTY;

  const board = derive([slice, slice.status, ctx.city.source, day], (data, status, view, [from, to]): Board => {
    if (!status.ready) return last;
    const now = ctx.clock.now();
    const coordinators = new Set(view.holders.coordinator);
    const shown = data.notices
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

    const events = data
      .events(view)
      .filter((e) => e.standing === "on")
      .filter((e) => (e.body.start >= from && e.body.start < to) || (e.body.start < from && (e.body.end ?? e.body.start) > now))
      .map((e) => ({ id: e.ref, start: e.body.start, title: e.body.title, tz: e.body.tz ?? "" }));

    const residents = new Set(view.residents);
    let joined = 0;
    for (const [who, at] of data.admittedAt) {
      if (residents.has(who) && at >= from && at < to) joined++;
    }

    const today: BoardDay = {
      from,
      to,
      events,
      joined,
      posted: notices.filter((n) => n.at >= from && n.at < to).length,
    };
    const next: Board = {
      city: { id: view.did, name: view.label },
      can: view.me !== undefined && coordinators.has(view.me),
      residents: view.residents.length,
      notices,
      programs: [],
      today,
    };
    last = kept(last, next);
    return last;
  });

  const mine = (): boolean => {
    const view = ctx.city.source.getSnapshot();
    return view.me !== undefined && view.holders.coordinator.includes(view.me);
  };

  return {
    sources: { board },
    async post(text) {
      const trimmed = text.trim();
      if (trimmed === "" || [...trimmed].length > NOTICE_MAX) return false;
      if (!mine()) throw new Error("仅协调者可张贴告示");
      await Notices.put(ctx.store, { key: newKey(ctx.clock.now(), trimmed), to: ctx.city.now().did, body: { text: trimmed } });
      return true;
    },
    async takeDown(id) {
      // Ensure keys map reflects current board snapshot before lookup.
      board.getSnapshot();
      const key = keys.get(id);
      if (key === undefined) return false;
      if (!mine()) throw new Error("仅协调者可张贴告示");
      await Notices.remove(ctx.store, { key, to: ctx.city.now().did });
      return true;
    },
  };
}
