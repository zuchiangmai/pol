// What 广场 hands to the view that came with pol (V0.2's wall): the city, the
// events coming up, and the events with material, one band each, read from
// the records on this device and kept in memory, so the view never waits.
// The compartment has no clock, no timer and no network; the time is
// ctx.clock's.
//
// Which bands are presented follows pol's rule (see index.ts): while no
// plaza/show from someone in office counts, every band is; once one does,
// only the shown ones are. `marks` says so for every band.

import {
  type AppContext,
  type Material as ArchiveItem,
  type Happening,
  type Item,
  type PAGE_SERVICES,
  type RecordType,
  readArchive,
  readCalendar,
  ref,
} from "@pol/app-kit";
import type { Band, Material, PlazaApi, PlazaState, Soon } from "@pol/app-kit/views/plaza";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

const DAY = 86_400_000;
/** How far ahead the row at the top looks, and how many events it holds (V0.2's SOON_AHEAD, SOON_MAX). */
export const SOON_AHEAD = 21 * DAY;
export const SOON_MAX = 12;
/** At most this many bands, the latest first (V0.2's BAND_MAX). */
export const BAND_MAX = 60;
/** At most this many pieces drawn in one band; the count stays true (V0.2's MATS_MAX). */
export const MATS_MAX = 24;
/** How much of a note is drawn (V0.2's BODY_MAX). */
export const BODY_MAX = 260;

const ORDER = ["image", "deck", "file", "audio", "link", "qa", "text"];

/** The first `max` characters of a text with its spaces folded, "…" when cut. */
export const snip = (text: string, max: number): string => {
  const chars = [...text.trim().replace(/\s+/g, " ")];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
};

/** Where an event stands now, in V0.2's words. pol's events have no host-pressed start or end: time alone decides. */
export function phaseOf(e: Happening, now: number): string {
  if (e.standing === "cancelled") return "cancelled";
  if (now > e.body.end) return "past";
  if (now >= e.body.start) return "due";
  return "upcoming";
}

/** One event's material as the wall draws it: by kind, then newest first; identical links folded into one. */
export function materialsOf(items: readonly Item<ArchiveItem>[]): Material[] {
  const out: Material[] = [];
  const links = new Map<string, Material>();
  for (const item of items) {
    const kind = item.body.kind === "link" ? "link" : "text";
    const title = item.body.title;
    const m: Material = {
      id: ref(item.by, item.key),
      kind,
      title,
      body: kind === "text" ? snip(item.body.text || title, BODY_MAX) : "",
      pic: "",
      w: 0,
      h: 0,
      dur: 0,
      pages: 0,
      site: "",
      n: 1,
      done: false,
      at: item.at,
    };
    if (kind === "link") {
      const key = `${item.body.url ?? ""}\u0000${title}`;
      const was = links.get(key);
      if (was) {
        was.n++;
        continue;
      }
      links.set(key, m);
    }
    out.push(m);
  }
  return out.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || b.at - a.at || (a.id < b.id ? -1 : 1));
}

/** The events on the city's calendar with material, one band each, latest start first. */
export function bandsOf(calendar: readonly Happening[], archive: readonly Item<ArchiveItem>[], now: number): Band[] {
  const byEvent = new Map<string, Item<ArchiveItem>[]>();
  for (const item of archive) {
    const of = item.body.event;
    if (of !== undefined) byEvent.set(of, [...(byEvent.get(of) ?? []), item]);
  }
  const out: Band[] = [];
  for (const e of calendar) {
    if (e.standing !== "on") continue;
    const mats = materialsOf(byEvent.get(e.ref) ?? []);
    if (mats.length === 0) continue;
    out.push({
      id: e.ref,
      title: e.body.title,
      start: e.body.start,
      end: e.body.end,
      tz: "",
      place: e.body.place,
      phase: phaseOf(e, now),
      count: mats.length,
      mats: mats.slice(0, MATS_MAX),
      href: `/events/${e.ref}`,
    });
  }
  return out.sort((a, b) => b.start - a.start || (a.id < b.id ? -1 : 1)).slice(0, BAND_MAX);
}

/** The events on the calendar that have not ended and start within SOON_AHEAD, nearest first. */
export function soonOf(calendar: readonly Happening[], now: number): Soon[] {
  return calendar
    .filter((e) => e.standing === "on" && e.body.end >= now && e.body.start <= now + SOON_AHEAD)
    .map((e) => ({
      id: e.ref,
      title: e.body.title,
      start: e.body.start,
      tz: "",
      place: e.body.place,
      phase: phaseOf(e, now),
      href: `/events/${e.ref}`,
    }))
    .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1))
    .slice(0, SOON_MAX);
}

/** Whether each band is presented: once anyone in office has shown an event, only the shown ones; until then, all. */
export function marksOf(bands: readonly Band[], shown: ReadonlyMap<string, ReadonlySet<string>>): Map<string, boolean> {
  return new Map(bands.map((b) => [b.id, shown.size === 0 || shown.has(b.id)]));
}

interface Read {
  readonly city: { id: string; name: string; count: number };
  readonly calendar: readonly Happening[];
  readonly archive: readonly Item<ArchiveItem>[];
  /** The refs shown by someone in office, with who showed each. */
  readonly shown: ReadonlyMap<string, ReadonlySet<string>>;
  readonly offices: ReadonlySet<string>;
}

const EMPTY: PlazaState = { city: null, soon: [], bands: [], marks: new Map(), mine: false };

export function plazaOf(ctx: Ctx, Shows: RecordType<object>): PlazaApi {
  const listeners = new Set<() => void>();
  let read: Read | undefined;
  let reading = false;
  let again = false;
  // The state last drawn, kept while the records and the minute are the same.
  let state: { read: Read; minute: number; me: string | undefined; value: PlazaState } | undefined;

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
      const city = await ctx.city.refresh();
      const [calendar, archive, shows] = await Promise.all([
        readCalendar(ctx.store, city),
        readArchive(ctx.store, city),
        Shows.list(ctx.store, { to: city.did }),
      ]);
      const offices = new Set([...city.holders.curator, ...city.holders.coordinator]);
      const shown = new Map<string, Set<string>>();
      for (const show of shows) {
        if (!offices.has(show.by)) continue;
        shown.set(show.key, new Set([...(shown.get(show.key) ?? []), show.by]));
      }
      read = { city: { id: city.did, name: city.label, count: city.residents.length }, calendar, archive, shown, offices };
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
  ctx.effect(() => stop, "plaza.feed");

  const me = (): string | undefined => ctx.city.now().me;
  const mine = (): boolean => {
    const who = me();
    return who !== undefined && (read?.offices.has(who) ?? false);
  };

  const view = (): PlazaState => {
    if (read === undefined) return EMPTY;
    const now = ctx.clock.now();
    const minute = Math.floor(now / 60_000);
    if (state?.read === read && state.minute === minute && state.me === me()) return state.value;
    const bands = bandsOf(read.calendar, read.archive, now);
    const value: PlazaState = {
      city: read.city,
      soon: soonOf(read.calendar, now),
      bands,
      marks: marksOf(bands, read.shown),
      mine: mine(),
    };
    state = { read, minute, me: me(), value };
    return value;
  };

  return {
    get me() {
      return me() ?? "";
    },
    view,
    async show(id, on) {
      if (!mine() || read === undefined) return false;
      const to = ctx.city.now().did;
      const who = me();
      const { shown } = read;
      if (on) {
        if (shown.has(id)) return true;
        await Shows.put(ctx.store, { key: id, to, body: {} });
      } else if (shown.size === 0) {
        // Nothing chosen yet, so every band is presented: leaving one out is choosing all the others.
        const others = view()
          .bands.map((b) => b.id)
          .filter((other) => other !== id);
        if (others.length === 0) return false;
        for (const other of others) await Shows.put(ctx.store, { key: other, to, body: {} });
      } else {
        const by = shown.get(id);
        if (by === undefined) return true;
        // A show is taken back by removing it, and only its signer can: one shown by someone else stays.
        if ([...by].some((other) => other !== who)) return false;
        await Shows.remove(ctx.store, { key: id, to });
      }
      await load();
      return true;
    },
    open() {
      reload();
      return () => undefined;
    },
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
