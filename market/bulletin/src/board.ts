// What 布告栏 hands to the view that came with pol (V0.2's board): the city,
// its notices, and today, read from the records on this device and kept in
// memory, so the view never waits. The app's compartment has no clock, no
// timer and no network; the time is ctx.clock's.

import { type AppContext, type Item, newKey, type PAGE_SERVICES, type RecordType, readCalendar, readV02 } from "@pol/app-kit";
import { type BoardCity, type BoardDay, type BoardNotice, type BulletinBoard, NOTICE_MAX } from "@pol/app-kit/views/bulletin";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

/** A notice as 布告栏 keeps it. V0.2's board writes only the text. */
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

/** The text V0.2's board shows for a notice: the title, when it has one, on a line above the text. */
export function textOf(body: NoticeBody): string {
  return [body.title ?? "", body.text].filter((part) => part.trim() !== "").join("\n");
}

interface Read {
  readonly city: BoardCity;
  readonly coordinators: ReadonlySet<string>;
  readonly residents: number;
  readonly notices: readonly BoardNotice[];
  readonly events: BoardDay["events"];
  readonly joined: number;
  /** The record key of each notice shown, by the id the view knows it by. */
  readonly keys: ReadonlyMap<string, string>;
}

export function boardOf(ctx: Ctx, Notices: RecordType<NoticeBody>): BulletinBoard {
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
      const now = ctx.clock.now();
      const [from, to] = dayOf(now, ctx.clock.zone());
      const coordinators = new Set(view.holders.coordinator);
      const v02 = await readV02(ctx.store, view.did, ["notice/post", "ev/*"]);
      const [real, calendar, roles] = await Promise.all([
        Notices.list(ctx.store, { to: view.did }),
        readCalendar(ctx.store, view, v02),
        ctx.store.query({ type: "city/role", to: view.did }),
      ]);
      // The notices V0.2 showed stay up, as the city keeps them (kinds/v02.ts), until their coordinator posts them again.
      const all = v02.with(Notices, real);
      const shown = all
        .filter((n: Item<NoticeBody>) => (n.archived === true || coordinators.has(n.by)) && textOf(n.body) !== "")
        .sort((a, b) => b.at - a.at);
      const keys = new Map<string, string>();
      const notices = shown.map((n): BoardNotice => {
        const id = `${n.by}~${n.key}`;
        if (n.archived === true) return { id, by: n.by, at: n.at, body: { text: textOf(n.body) }, pending: false, archived: true };
        keys.set(id, n.key);
        return { id, by: n.by, at: n.at, body: { text: textOf(n.body) }, pending: n.pending };
      });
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
      const joined = [...first.values()].filter((at) => at >= from && at < to).length;
      read = {
        city: { id: view.did, name: view.label },
        coordinators,
        residents: view.residents.length,
        notices,
        events,
        joined,
        keys,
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
  ctx.effect(() => stop, "bulletin.board");

  const mine = (): boolean => {
    const me = ctx.city.now().me;
    return me !== undefined && read !== undefined && read.coordinators.has(me);
  };

  return {
    get me() {
      return ctx.city.now().me;
    },
    city: () => read?.city ?? null,
    can: () => mine(),
    programs: () => [],
    load: reload,
    count: () => read?.residents ?? 0,
    notices: () => read?.notices ?? [],
    today() {
      const now = ctx.clock.now();
      const [from, to] = dayOf(now, ctx.clock.zone());
      const notices = read?.notices ?? [];
      return {
        from,
        to,
        events: read?.events ?? [],
        joined: read?.joined ?? 0,
        posted: notices.filter((n) => n.at >= from && n.at < to).length,
      };
    },
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async post(text) {
      const trimmed = text.trim();
      if (trimmed === "" || [...trimmed].length > NOTICE_MAX) return false;
      if (!mine()) throw new Error("仅协调者可张贴告示");
      await Notices.put(ctx.store, { key: newKey(ctx.clock.now(), trimmed), to: ctx.city.now().did, body: { text: trimmed } });
      await load();
      return true;
    },
    async takeDown(notice) {
      const key = read?.keys.get(notice.id);
      if (key === undefined) return false;
      if (!mine()) throw new Error("仅协调者可张贴告示");
      await Notices.remove(ctx.store, { key, to: ctx.city.now().did });
      await load();
      return true;
    },
  };
}
