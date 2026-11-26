// 布告栏's pure derivation and coordinator write helpers, plugged into `defineApp`
// in `src/index.ts`. No manual subscriptions, no re-entrancy locks, and no host
// waits on the read path.

import { type DeriveEnv, dayBounds, type Item, keepUnchanged } from "@pol/app-kit";
import type { Board, BoardDay, BoardNotice } from "./model.ts";
import type { NoticeBody } from "./records.ts";
import type { BulletinSlice } from "./units.ts";

export type { NoticeBody } from "./records.ts";

/** The viewer's day around `now`, in a zone `zone` minutes ahead of UTC. */
export const dayOf = dayBounds;

/** The text the board shows for a notice: the title, when it has one, on a line above the text. */
export function textOf(body: NoticeBody): string {
  return [body.title ?? "", body.text].filter((part) => part.trim() !== "").join("\n");
}

export const EMPTY_BOARD: Board = {
  city: null,
  can: false,
  residents: 0,
  notices: [],
  programs: [],
  today: { from: 0, to: 0, events: [], joined: 0, posted: 0 },
};

export const kept = keepUnchanged<Board>;

/** Pure synchronous computation of `Board` from the folded slice and local environment. */
export function computeBoard(data: BulletinSlice, env: DeriveEnv): Board {
  const {
    city: view,
    now,
    day: [from, to],
  } = env;
  const coordinators = new Set(view.holders.coordinator);
  const shown = data.notices
    .filter((n: Item<NoticeBody>) => (n.archived === true || coordinators.has(n.by)) && textOf(n.body) !== "")
    .sort((a, b) => b.at - a.at);

  const notices = shown.map((n): BoardNotice => {
    const id = `${n.by}~${n.key}`;
    if (n.archived === true) return { id, by: n.by, at: n.at, body: { text: textOf(n.body) }, pending: false, archived: true };
    return { id, by: n.by, at: n.at, body: { text: textOf(n.body) }, pending: n.pending };
  });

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

  return {
    city: { id: view.did, name: view.label },
    can: view.me !== undefined && coordinators.has(view.me),
    residents: view.residents.length,
    notices,
    programs: [],
    today,
  };
}
