// 广场's model: folds the city's public events, visual frames, upcoming
// schedule, and resident creators from local records into a single reference-
// stable source (`Plaza`), with automatic updates as records sync in (including
// Social Layer automatic intake via `sola/auto`). Curators and coordinators in
// office can pin flagship events to the Hero Bento or hide events from Plaza.

import {
  type AppContext,
  type Material as ArchiveItem,
  derive,
  type FileMaterial,
  fileCid,
  type Happening,
  type Item,
  type PAGE_SERVICES,
  type RecordType,
  ref,
  safeUrl,
  type V02Links,
} from "@pol/app-kit";
import { compareCid } from "@pol/contract/projection";
import type { CityView } from "@pol/device";
import type { ShowChoice } from "./index.ts";
import type { Plaza, PlazaCity, PlazaEvent, PlazaModel, Pressed, ShowcaseEvent, ShowcasePhoto, ShowcaseResident } from "./model.ts";
import { type PlazaCard, plazaUnit, toResidentAvatar } from "./units.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

/** Maximum showcase events held in the snapshot. */
export const EVENTS_MAX = 60;
/** Maximum visual frames held per event. */
export const PHOTOS_MAX = 16;
/** Maximum featured resident cards held in the snapshot. */
export const RESIDENTS_MAX = 8;
/** Maximum length of a resident's one-line role summary. */
export const ROLE_MAX = 44;

const num = (v: number | undefined): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** Normalizes legacy Zuzalu ChiangMai variants to the canonical `ZuChiangMai` brand name. */
export function displayCityName(signedName: string | undefined, fallbackLabel: string): string {
  const chosen = (signedName ?? fallbackLabel).trim();
  if (/^zuzalu\s*chiang\s*mai$/i.test(chosen)) return "ZuChiangMai";
  return chosen;
}

/** First clean clause/line of a bio or direction, trimmed to `max` characters. */
export function conciseRole(direction: string | undefined, bio: string): string {
  const raw = (direction?.trim() || bio.trim()).split(/\r?\n/)[0]?.trim() ?? "";
  if (!raw) return "";
  const firstSentence = raw.split(/[。！？!?；;]/)[0]?.trim() || raw;
  const chars = [...firstSentence.replace(/\s+/g, " ")];
  return chars.length > ROLE_MAX ? `${chars.slice(0, ROLE_MAX).join("")}…` : chars.join("");
}

/** Extracts clean visual frames for an event: archive photos, event coverFile / synced https cover, then doc covers. */
export function photosOfEvent(event: Happening, files: readonly Item<FileMaterial>[]): ShowcasePhoto[] {
  const out: ShowcasePhoto[] = [];
  const seenCids = new Set<string>();
  const seenUrls = new Set<string>();

  const images = files
    .filter((f) => f.body.event === event.ref && f.body.kind === "image" && f.body.file.cid !== "")
    .sort((a, b) => b.at - a.at || (ref(a.by, a.key) < ref(b.by, b.key) ? -1 : 1));

  for (const img of images) {
    const cid = img.body.file.cid;
    if (seenCids.has(cid)) continue;
    seenCids.add(cid);
    out.push({
      id: ref(img.by, img.key),
      cid,
      mime: img.body.file.type,
      url: "",
      w: num(img.body.w),
      h: num(img.body.h),
    });
  }

  if (event.body.coverFile) {
    const cid = fileCid(event.body.coverFile);
    if (cid && !seenCids.has(cid)) {
      seenCids.add(cid);
      out.push({
        id: `${event.ref}#cover`,
        cid,
        mime: event.body.coverFile.mime,
        url: "",
        w: 0,
        h: 0,
      });
    }
  }

  if (event.body.image) {
    const url = safeUrl(event.body.image);
    if (url && !seenUrls.has(url)) {
      seenUrls.add(url);
      out.push({
        id: `${event.ref}#image`,
        cid: "",
        mime: "",
        url,
        w: 0,
        h: 0,
      });
    }
  }

  const docCovers = files
    .filter((f) => f.body.event === event.ref && f.body.kind === "file" && f.body.cover !== undefined && f.body.cover.cid !== "")
    .sort((a, b) => b.at - a.at || (ref(a.by, a.key) < ref(b.by, b.key) ? -1 : 1));

  for (const doc of docCovers) {
    const cover = doc.body.cover;
    if (!cover || seenCids.has(cover.cid)) continue;
    seenCids.add(cover.cid);
    out.push({
      id: ref(doc.by, doc.key),
      cid: cover.cid,
      mime: cover.type,
      url: "",
      w: num(cover.w),
      h: num(cover.h),
    });
  }

  return out.slice(0, PHOTOS_MAX);
}

export interface CurationState {
  readonly shown: boolean;
  readonly pinned: boolean;
}

/** Newest `plaza/show` per event key signed by someone currently in office (`curator` or `coordinator`). */
export function choicesOf(shows: readonly Item<ShowChoice>[], offices: ReadonlySet<string>): Map<string, Item<ShowChoice>> {
  const newest = new Map<string, Item<ShowChoice>>();
  for (const s of shows) {
    if (!offices.has(s.by)) continue;
    const had = newest.get(s.key);
    if (!had || s.at > had.at || (s.at === had.at && compareCid(s.cid, had.cid) > 0)) {
      newest.set(s.key, s);
    }
  }
  return newest;
}

/** Resolves curation state for one event; uncurated events default to `{ shown: true, pinned: false }`. */
export function curationOf(choice: Item<ShowChoice> | undefined): CurationState {
  if (!choice) return { shown: true, pinned: false };
  const { on, pin } = choice.body;
  // Legacy `{}` records (neither `on` nor `pin` set) were explicit curator selections: keep them shown and featured.
  if (on === undefined && pin === undefined) return { shown: true, pinned: true };
  const shown = on !== false;
  return { shown, pinned: shown && pin === true };
}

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

const isPublicEvent = (e: Happening): boolean => e.standing === "on" && e.body.scope !== "link";

/** Approved public events with visual frames or archive items, ordered for showcase presentation. */
export function eventsOf(
  calendar: readonly Happening[],
  archive: readonly Item<ArchiveItem>[],
  files: readonly Item<FileMaterial>[] = [],
  choices: ReadonlyMap<string, Item<ShowChoice>> = new Map(),
): ShowcaseEvent[] {
  const itemCounts = new Map<string, number>();
  for (const item of archive) {
    const ev = item.body.event;
    if (ev !== undefined) itemCounts.set(ev, (itemCounts.get(ev) ?? 0) + 1);
  }
  const fileCounts = new Map<string, number>();
  for (const f of files) {
    const ev = f.body.event;
    if (ev !== undefined) fileCounts.set(ev, (fileCounts.get(ev) ?? 0) + 1);
  }

  const out: ShowcaseEvent[] = [];
  for (const e of calendar) {
    if (!isPublicEvent(e)) continue;
    const photos = photosOfEvent(e, files);
    const count = (itemCounts.get(e.ref) ?? 0) + (fileCounts.get(e.ref) ?? 0);
    if (photos.length === 0 && count === 0) continue;
    const { shown, pinned } = curationOf(choices.get(e.ref));
    const people = Math.max(e.seen.length, e.joined.length);
    out.push({
      ...eventOf(e),
      photos,
      count,
      people,
      pinned,
      shown,
    });
  }

  return out
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      const aVis = a.photos.length > 0 ? 1 : 0;
      const bVis = b.photos.length > 0 ? 1 : 0;
      if (aVis !== bVis) return bVis - aVis;
      return b.start - a.start || (a.id < b.id ? -1 : 1);
    })
    .slice(0, EVENTS_MAX);
}

/** Approved public events that had not ended at `now`, soonest first. */
export function comingOf(calendar: readonly Happening[], now: number): PlazaEvent[] {
  return calendar
    .filter((e) => isPublicEvent(e) && e.body.end >= now)
    .map(eventOf)
    .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
}

/** Resident scholars, builders, and creators with published personal cards in the city. */
export function residentsOf(
  cards: readonly Item<PlazaCard>[],
  names: ReadonlyMap<string, string>,
  links: V02Links,
  city: CityView,
): ShowcaseResident[] {
  const residentSet = new Set(city.residents);
  const byDid = new Map<string, ShowcaseResident>();

  for (const c of [...cards].sort((a, b) => b.at - a.at)) {
    const did = links.did(c.by);
    if (byDid.has(did)) continue;
    const isResident = residentSet.has(did) || c.archived === true;
    if (!isResident) continue;
    const name = c.body.name.trim();
    if (!name) continue;
    const handle = names.get(did);
    const avatar = toResidentAvatar(c.body.avatar);
    byDid.set(did, {
      did,
      name,
      role: conciseRole(c.body.direction, c.body.bio),
      href: handle ? `/@${handle}` : "",
      ...(avatar ? { avatar } : {}),
      at: c.at,
    });
  }

  return [...byDid.values()]
    .sort((a, b) => {
      const aRich = (a.role ? 2 : 0) + (a.href ? 1 : 0);
      const bRich = (b.role ? 2 : 0) + (b.href ? 1 : 0);
      if (aRich !== bRich) return bRich - aRich;
      return b.at - a.at || (a.did < b.did ? -1 : 1);
    })
    .slice(0, RESIDENTS_MAX);
}

const EMPTY: Plaza = { city: null, coming: [], events: [], residents: [], mine: false };

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Preserves reference identity for every unchanged part and item of `Plaza`. */
export function kept(was: Plaza, next: Plaza): Plaza {
  const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
  const oldEvents = new Map(was.events.map((e) => [e.id, e]));
  const events = next.events.map((e) => {
    const had = oldEvents.get(e.id);
    return had !== undefined && same(had, e) ? had : e;
  });
  const oldRes = new Map(was.residents.map((r) => [r.did, r]));
  const residents = next.residents.map((r) => {
    const had = oldRes.get(r.did);
    return had !== undefined && same(had, r) ? had : r;
  });
  const plaza: Plaza = {
    city: keep(was.city, next.city),
    coming: keep(was.coming, next.coming),
    events: events.length === was.events.length && events.every((e, i) => e === was.events[i]) ? was.events : events,
    residents: residents.length === was.residents.length && residents.every((r, i) => r === was.residents[i]) ? was.residents : residents,
    mine: next.mine,
  };
  return (Object.keys(plaza) as (keyof Plaza)[]).every((k) => plaza[k] === was[k]) ? was : plaza;
}

export function plazaOf(ctx: Ctx, Shows: RecordType<ShowChoice>): PlazaModel {
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(plazaUnit(cityDid, Shows));
  void ctx.city.refresh().catch(() => undefined);

  let choices: ReadonlyMap<string, Item<ShowChoice>> = new Map();
  let offices: ReadonlySet<string> = new Set();
  let last: Plaza = EMPTY;

  const plaza = derive([slice, slice.status, ctx.city.source], (data, status, city): Plaza => {
    if (!status.ready) return last;
    const calendar = data.calendar(city);
    const archive = data.archive(city);
    const files = data.files(city);
    offices = new Set([...city.holders.curator, ...city.holders.coordinator]);
    const activeChoices = choicesOf(data.shows, offices);
    choices = activeChoices;

    const publicEvents = calendar.filter(isPublicEvent);
    const residents = residentsOf(data.cards, data.names, data.links, city);
    const citySummary: PlazaCity = {
      id: city.did,
      name: displayCityName(data.cityName, city.label),
      count: city.residents.length,
      eventsTotal: publicEvents.length,
      worksTotal: archive.length + files.length + residents.length,
    };

    const next: Plaza = {
      city: citySummary,
      coming: comingOf(calendar, ctx.clock.now()),
      events: eventsOf(calendar, archive, files, activeChoices),
      residents,
      mine: city.me !== undefined && offices.has(city.me),
    };
    last = kept(last, next);
    return last;
  });

  async function writeChoice(id: string, patch: { readonly on?: boolean; readonly pin?: boolean }): Promise<boolean> {
    await slice.settled();
    plaza.getSnapshot();
    const me = ctx.city.source.getSnapshot().me;
    if (me === undefined || !offices.has(me)) return false;
    const to = ctx.city.source.getSnapshot().did;
    const prev = curationOf(choices.get(id));
    const on = patch.on ?? prev.shown;
    const pin = on ? (patch.pin ?? prev.pinned) : false;
    await Shows.put(ctx.store, { key: id, to, body: { on, pin } });
    await slice.settled();
    return true;
  }

  return {
    sources: { plaza },
    show(id, on) {
      return writeChoice(id, { on });
    },
    pin(id, on) {
      return writeChoice(id, { on: true, pin: on });
    },
  };
}
