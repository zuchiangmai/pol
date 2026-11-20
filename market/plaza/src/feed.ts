// What 广场 hands to the view that came with pol (V0.2's wall): the city, the
// events coming up, and the events with material, one band each, read from
// the records on this device and kept in memory, so the view never waits.
// The compartment has no clock, no timer and no network; the time is
// ctx.clock's.
//
// Which bands are presented follows pol's rule (see index.ts): while no
// plaza/show from someone in office counts, every band is; once one does,
// only the shown ones are. `marks` says so for every band.
//
// Material is the archive's links and notes (arc/item) and its pictures and
// documents (arc/file); a picture is named by its CID for the view to show
// through os.file. The note 录制 writes for a finished take (arc/item at
// tape-<take key>) is a recording, with the take's length, as 档案馆 plays it:
// its text is the recorder's words, not the viewer's.

import {
  type AppContext,
  type Material as ArchiveItem,
  type FileMaterial,
  FileMaterials,
  type Happening,
  Hidden,
  type Item,
  Marks,
  type PAGE_SERVICES,
  type Part,
  Parts,
  type RecordType,
  readArchive,
  readCalendar,
  readV02,
  ref,
  type Take,
  Takes,
} from "@pol/app-kit";
import type { Band, Material, PlazaApi, PlazaState, Soon } from "@pol/app-kit/views/plaza";
import type { CityView } from "@pol/device";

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

/** Where an event stands now, in V0.2's words: what a host pressed (started, ended, cancelled), else the time. */
export function phaseOf(e: Happening, now: number): string {
  if (e.standing === "cancelled" || e.body.state === "cancelled") return "cancelled";
  if (e.body.state === "ended") return "ended";
  if (e.body.state === "live") return now > e.body.end + 12 * 3_600_000 ? "past" : "live";
  if (now > e.body.end) return "past";
  if (now >= e.body.start) return "due";
  return "upcoming";
}

/**
 * The archive's pictures and documents as the city's other pages see them: readArchive's rule for arc/item (the
 * shared kind reads arc/item only), applied to arc/file. What someone in office hid, what its author or a
 * coordinator in office put away, and what its author keeps to themselves are left out.
 */
export async function readFiles(store: Ctx["store"], city: CityView): Promise<Item<FileMaterial>[]> {
  const [files, hidden, marks] = await Promise.all([
    FileMaterials.list(store, { to: city.did }),
    Hidden.list(store, { to: city.did }),
    Marks.list(store, { to: city.did }),
  ]);
  const inOffice = new Set([...city.holders.curator, ...city.holders.coordinator]);
  const coordinators = new Set(city.holders.coordinator);
  const gone = new Set(hidden.filter((h) => inOffice.has(h.by)).map((h) => h.key));
  const authors = new Map(files.map((f) => [ref(f.by, f.key), f.by]));
  for (const mark of marks) {
    if (mark.body.to === "open") continue;
    if (authors.get(mark.key) === mark.by || (coordinators.has(mark.by) && mark.body.to !== "mine")) gone.add(mark.key);
  }
  return files.filter((f) => f.body.private !== true && !gone.has(ref(f.by, f.key)));
}

const num = (v: number | undefined): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * How long each of 录制's takes runs, by the take's ref, as 档案馆 reads it (market/archive fold.ts tapesOf): to the
 * end of its recorder's last file (the first of each number), else from its start to its end. `here` is where a ref
 * is now, `who` the DID a signer writes as now (kinds/v02.ts).
 */
export function takeLengths(
  takes: readonly Take[],
  parts: readonly Part[],
  here: (ref: string) => string = (x) => x,
  who: (did: string) => string = (x) => x,
): Map<string, number> {
  const ends = new Map<string, number>();
  const seen = new Set<string>();
  const recorder = new Map(takes.map((t) => [ref(t.by, t.key), who(t.by)]));
  for (const p of [...parts].sort((a, b) => a.at - b.at || (a.cid < b.cid ? -1 : 1))) {
    const take = here(p.body.take);
    if (recorder.get(take) !== who(p.by) || seen.has(`${take} ${p.body.n}`)) continue;
    seen.add(`${take} ${p.body.n}`);
    ends.set(take, Math.max(ends.get(take) ?? 0, p.body.t0 + p.body.dur));
  }
  const out = new Map<string, number>();
  for (const t of takes) {
    const id = ref(t.by, t.key);
    const end = ends.get(id) ?? 0;
    out.set(id, end > 0 ? end : Math.max(0, (t.body.end ?? t.body.start) - t.body.start));
  }
  return out;
}

/** The recordings among the archive's notes: each note 录制 wrote for a take that is read, by the note's ref, with the take's length. */
export function recordingsOf(
  items: readonly Item<ArchiveItem>[],
  lengths: ReadonlyMap<string, number>,
  here: (ref: string) => string = (x) => x,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const item of items) {
    if (item.body.kind === "link" || !item.key.startsWith("tape-")) continue;
    const length = lengths.get(here(ref(item.by, item.key.slice(5))));
    if (length !== undefined) out.set(ref(item.by, item.key), length);
  }
  return out;
}

/** One event's material as the wall draws it: by kind, then newest first; identical links folded into one; 录制's notes as recordings. */
export function materialsOf(
  items: readonly Item<ArchiveItem>[],
  files: readonly Item<FileMaterial>[] = [],
  recordings: ReadonlyMap<string, number> = new Map(),
): Material[] {
  const out: Material[] = [];
  const links = new Map<string, Material>();
  for (const f of files) {
    const image = f.body.kind === "image";
    const pic = image ? { cid: f.body.file.cid, type: f.body.file.type } : f.body.cover;
    out.push({
      id: ref(f.by, f.key),
      kind: image ? "image" : "file",
      title: f.body.title,
      body: "",
      pic: pic?.cid ?? "",
      picType: pic?.type ?? "",
      w: num(image ? f.body.w : f.body.cover?.w),
      h: num(image ? f.body.h : f.body.cover?.h),
      dur: 0,
      pages: num(f.body.pages),
      site: "",
      url: "",
      n: 1,
      done: false,
      at: f.at,
    });
  }
  for (const item of items) {
    const id = ref(item.by, item.key);
    const length = item.body.kind === "link" ? undefined : recordings.get(id);
    const kind = item.body.kind === "link" ? "link" : length !== undefined ? "audio" : "text";
    const title = item.body.title;
    const pic = kind === "link" ? item.body.pic : undefined;
    const m: Material = {
      id,
      kind,
      title,
      body: kind === "text" ? snip(item.body.text || title, BODY_MAX) : "",
      pic: pic?.cid ?? "",
      picType: pic?.type ?? "",
      w: num(pic?.w),
      h: num(pic?.h),
      dur: length ?? 0,
      pages: 0,
      site: kind === "link" ? (item.body.site ?? "") : "",
      url: kind === "link" ? (item.body.url ?? "") : "",
      n: 1,
      done: false,
      at: item.at,
    };
    if (kind === "link") {
      // The same address and the same card are one (V0.2's): a card fetched for one and not the other stays apart.
      const key = `${item.body.url ?? ""}\u0000${title}\u0000${m.pic}`;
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
export function bandsOf(
  calendar: readonly Happening[],
  archive: readonly Item<ArchiveItem>[],
  now: number,
  files: readonly Item<FileMaterial>[] = [],
  recordings: ReadonlyMap<string, number> = new Map(),
): Band[] {
  const byEvent = new Map<string, Item<ArchiveItem>[]>();
  for (const item of archive) {
    const of = item.body.event;
    if (of !== undefined) byEvent.set(of, [...(byEvent.get(of) ?? []), item]);
  }
  const filesOf = new Map<string, Item<FileMaterial>[]>();
  for (const f of files) {
    const of = f.body.event;
    if (of !== undefined) filesOf.set(of, [...(filesOf.get(of) ?? []), f]);
  }
  const out: Band[] = [];
  for (const e of calendar) {
    if (e.standing !== "on") continue;
    const mats = materialsOf(byEvent.get(e.ref) ?? [], filesOf.get(e.ref) ?? [], recordings);
    if (mats.length === 0) continue;
    out.push({
      id: e.ref,
      title: e.body.title,
      start: e.body.start,
      end: e.body.end,
      tz: e.body.tz ?? "",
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
      tz: e.body.tz ?? "",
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
  readonly files: readonly Item<FileMaterial>[];
  /** 录制's notes among the archive's, with their takes' lengths (recordingsOf). */
  readonly recordings: ReadonlyMap<string, number>;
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
      // What the city keeps from V0.2 is read once, for the calendar and the archive both (kinds/v02.ts).
      const v02 = await readV02(ctx.store, city.did, ["ev/*", "arc/item", "tape/take", "tape/part"]);
      const [calendar, archive, files, shows, takes, parts] = await Promise.all([
        readCalendar(ctx.store, city, v02),
        readArchive(ctx.store, city, v02),
        readFiles(ctx.store, city),
        Shows.list(ctx.store, { to: city.did }),
        Takes.list(ctx.store, { to: city.did }),
        Parts.list(ctx.store, { to: city.did }),
      ]);
      const here = (x: string): string => v02.here(x);
      const lengths = takeLengths(v02.with(Takes, takes), v02.with(Parts, parts), here, (did) => v02.links.did(did));
      const recordings = recordingsOf(archive, lengths, here);
      const offices = new Set([...city.holders.curator, ...city.holders.coordinator]);
      const shown = new Map<string, Set<string>>();
      for (const show of shows) {
        if (!offices.has(show.by)) continue;
        shown.set(show.key, new Set([...(shown.get(show.key) ?? []), show.by]));
      }
      read = {
        city: { id: city.did, name: city.label, count: city.residents.length },
        calendar,
        archive,
        files,
        recordings,
        shown,
        offices,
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
    const bands = bandsOf(read.calendar, read.archive, now, read.files, read.recordings);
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
