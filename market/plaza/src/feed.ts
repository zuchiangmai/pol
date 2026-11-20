// 广场's model: the city, its events that are on and the material each left
// behind, read from the records on this device into one source (model.ts
// Plaza), and the one thing a curator or a coordinator does: choose what is
// presented. The app's compartment has no clock, no timer and no network;
// the time is ctx.clock's, and what it decides on the wall is the page's.
//
// It reads when the app comes up, and again whenever records change here.
// Only that first reading may ask the city's host for the city's chain
// (ctx.city.refresh); a reading again reads this device alone
// (ctx.city.settled): bringing it in line with the host is the sync service's
// work. A part of the plaza that did not change keeps its reference, so a
// component that picks it is not drawn again.
//
// Which bands are presented follows pol's rule (see index.ts): while no
// plaza/show from someone in office counts, every band is; once one does,
// only the shown ones are.
//
// Material is the archive's links and notes (arc/item) and its pictures and
// documents (arc/file); a picture is named by its CID, for the page to show.
// The note 录制 writes for a finished take (arc/item at tape-<take key>) is a
// recording, with the take's length, as 档案馆 plays it: its text is the
// recorder's words, not the viewer's.

import {
  type AppContext,
  type Material as ArchiveItem,
  cell,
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
import type { CityView } from "@pol/device";
import type { Band, Material, Plaza, PlazaEvent, PlazaModel, Pressed } from "./model.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

/** At most this many bands, the latest first (V0.2's BAND_MAX). */
export const BAND_MAX = 60;
/** At most this many pieces held for one band; the count stays true (V0.2's MATS_MAX). */
export const MATS_MAX = 24;
/** How much of a note is held (V0.2's BODY_MAX). */
export const BODY_MAX = 260;

const ORDER = ["image", "file", "audio", "link", "text"];

/** The first `max` characters of a text with its spaces folded, "…" when cut. */
export const snip = (text: string, max: number): string => {
  const chars = [...text.trim().replace(/\s+/g, " ")];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
};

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
  const links = new Map<string, { n: number }>();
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
      at: f.at,
    });
  }
  for (const item of items) {
    const id = ref(item.by, item.key);
    const length = item.body.kind === "link" ? undefined : recordings.get(id);
    const kind = item.body.kind === "link" ? "link" : length !== undefined ? "audio" : "text";
    const title = item.body.title;
    const pic = kind === "link" ? item.body.pic : undefined;
    const m = {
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
      at: item.at,
    } satisfies Material;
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

/** An event as the plaza holds it. */
const eventOf = (e: Happening): PlazaEvent => ({
  id: e.ref,
  title: e.body.title,
  start: e.body.start,
  end: e.body.end,
  tz: e.body.tz ?? "",
  place: e.body.place,
  state: (e.body.state ?? "") satisfies Pressed,
  href: `/events/${e.ref}`,
});

/**
 * The events on the city's calendar with material, one band each, latest start first. `shown` is the refs shown by
 * someone in office: once there is one, only those bands are presented; until then, all.
 */
export function bandsOf(
  calendar: readonly Happening[],
  archive: readonly Item<ArchiveItem>[],
  files: readonly Item<FileMaterial>[] = [],
  recordings: ReadonlyMap<string, number> = new Map(),
  shown: ReadonlyMap<string, unknown> = new Map(),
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
    out.push({ ...eventOf(e), count: mats.length, mats: mats.slice(0, MATS_MAX), shown: shown.size === 0 || shown.has(e.ref) });
  }
  return out.sort((a, b) => b.start - a.start || (a.id < b.id ? -1 : 1)).slice(0, BAND_MAX);
}

/** The events on the calendar that are on and had not ended at `now`, soonest first. */
export function comingOf(calendar: readonly Happening[], now: number): PlazaEvent[] {
  return calendar
    .filter((e) => e.standing === "on" && e.body.end >= now)
    .map(eventOf)
    .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
}

const EMPTY: Plaza = { city: null, coming: [], bands: [], mine: false };

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `next`, with each part that reads the same as in `was` kept as `was` had it, each band too; `was` itself when nothing changed. */
export function kept(was: Plaza, next: Plaza): Plaza {
  const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
  const old = new Map(was.bands.map((b) => [b.id, b]));
  const bands = next.bands.map((b) => {
    const had = old.get(b.id);
    return had !== undefined && same(had, b) ? had : b;
  });
  const plaza: Plaza = {
    city: keep(was.city, next.city),
    coming: keep(was.coming, next.coming),
    bands: bands.length === was.bands.length && bands.every((b, i) => b === was.bands[i]) ? was.bands : bands,
    mine: next.mine,
  };
  return (Object.keys(plaza) as (keyof Plaza)[]).every((k) => plaza[k] === was[k]) ? was : plaza;
}

export function plazaOf(ctx: Ctx, Shows: RecordType<object>): PlazaModel {
  const plaza = cell(EMPTY);
  /** The refs shown by someone in office, with who showed each, as last read. */
  let shown: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  let offices: ReadonlySet<string> = new Set();
  let opened = false;
  let reading = false;
  let again = false;

  const read = async (): Promise<Plaza> => {
    const city = opened ? await ctx.city.settled() : await ctx.city.refresh();
    opened = true;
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
    offices = new Set([...city.holders.curator, ...city.holders.coordinator]);
    const by = new Map<string, Set<string>>();
    for (const show of shows) {
      if (!offices.has(show.by)) continue;
      by.set(show.key, new Set([...(by.get(show.key) ?? []), show.by]));
    }
    shown = by;
    return {
      city: { id: city.did, name: city.label, count: city.residents.length },
      coming: comingOf(calendar, ctx.clock.now()),
      bands: bandsOf(calendar, archive, files, recordings, by),
      mine: city.me !== undefined && offices.has(city.me),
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
      plaza.set(kept(plaza.getSnapshot(), await read()));
    } finally {
      reading = false;
    }
    if (again) {
      again = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the plaza: read again. Read now, as the app comes up.
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "plaza.feed");
  reload();

  return {
    sources: { plaza },
    async show(id, on) {
      const me = ctx.city.now().me;
      if (me === undefined || !offices.has(me)) return false;
      const to = ctx.city.now().did;
      if (on) {
        if (shown.has(id)) return true;
        await Shows.put(ctx.store, { key: id, to, body: {} });
      } else if (shown.size === 0) {
        // Nothing chosen yet, so every band is presented: leaving one out is choosing all the others.
        const others = plaza
          .getSnapshot()
          .bands.map((b) => b.id)
          .filter((other) => other !== id);
        if (others.length === 0) return false;
        for (const other of others) await Shows.put(ctx.store, { key: other, to, body: {} });
      } else {
        const signers = shown.get(id);
        if (signers === undefined) return true;
        // A show is taken back by removing it, and only its signer can: one shown by someone else stays.
        if ([...signers].some((other) => other !== me)) return false;
        await Shows.remove(ctx.store, { key: id, to });
      }
      await load();
      return true;
    },
  };
}
