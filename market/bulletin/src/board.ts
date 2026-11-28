// 布告栏's model: registers a pure projection unit with `ctx.projections`,
// derives `board` synchronously from `(slice, city, day)` with `keepFields`,
// and exposes write-only coordinator actions.

import {
  type AppContext,
  cell,
  dayBounds,
  derive,
  type Item,
  keepFields,
  localReady,
  newKey,
  type PAGE_SERVICES,
  type RecordType,
  refusal,
} from "@pol/app-kit";
import { type Board, type BoardDay, type BoardNotice, type BulletinModel, NOTICE_MAX } from "./model.ts";
import type { NoticeBody } from "./records.ts";
import { bulletinUnit } from "./units.ts";

export type { NoticeBody } from "./records.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

/** The viewer's day around `now`, in a zone `zone` minutes ahead of UTC. */
export const dayOf = dayBounds;

/** The text the board shows for a notice: the title, when it has one, on a line above the text. */
export function textOf(body: NoticeBody): string {
  return [body.title ?? "", body.text].filter((part) => part.trim() !== "").join("\n");
}

export const EMPTY_BOARD: Board = {
  loaded: false,
  city: null,
  can: false,
  residents: 0,
  notices: [],
  programs: [],
  today: { from: 0, to: 0, events: [], joined: 0, posted: 0 },
};

export const kept = keepFields<Board>;

export function boardOf(ctx: Ctx, Notices: RecordType<NoticeBody>): BulletinModel {
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(bulletinUnit(cityDid, Notices));
  const day = ctx.clock.day ?? cell(dayBounds(ctx.clock.now(), ctx.clock.zone()));
  // Ask the host for the city's governance chain once on open; afterwards ctx.city.source updates from store/batch.
  void ctx.city.refresh().catch(() => undefined);

  /** Record key of each live notice shown, keyed by `<by>~<key>`. */
  let keys: ReadonlyMap<string, string> = new Map();
  let last: Board = EMPTY_BOARD;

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
      loaded: true,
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

  const guardCoordinator = (): string => {
    const view = ctx.city.source.getSnapshot();
    const who = view.me ?? "";
    if (who !== "" && !view.holders.coordinator.includes(who)) {
      throw refusal("仅协调者可张贴告示");
    }
    return view.did;
  };

  return {
    sources: { board },
    async post(text) {
      const trimmed = text.trim();
      if (trimmed === "" || [...trimmed].length > NOTICE_MAX) return false;
      const to = guardCoordinator();
      await Notices.put(ctx.store, { key: newKey(ctx.clock.now(), trimmed), to, body: { text: trimmed } });
      return true;
    },
    async takeDown(id) {
      await localReady(slice);
      board.getSnapshot();
      const key = keys.get(id);
      if (key === undefined) return false;
      const to = guardCoordinator();
      await Notices.remove(ctx.store, { key, to });
      return true;
    },
  };
}
