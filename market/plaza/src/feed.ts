// 广场's configurable live showcase model:
// - Coordinators and curators configure showcase rules (`_config`), pin & order
//   Hero Bento flagships, and show/hide events or whole recurring series.
// - Smart automation excludes future unstarted flyers from Live Scenes, folds
//   recurring series / duplicate covers so identical posters never repeat, and
//   prioritizes genuine Archive photography (`arc/file` images).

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
import { CONFIG_KEY, SERIES_PREFIX, type ShowChoice } from "./index.ts";
import {
  DEFAULT_CONFIG,
  type ExplicitChoice,
  type Plaza,
  type PlazaCity,
  type PlazaConfig,
  type PlazaEvent,
  type PlazaModel,
  type Pressed,
  type ShowcaseEvent,
  type ShowcasePhoto,
  type ShowcaseResident,
} from "./model.ts";
import { type DeckMaterial, type PlazaCard, type PlazaIndex, type PlazaSitePage, plazaUnit, toResidentAvatar } from "./units.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

/** Maximum candidate events held for presentation and coordinator search/curation. */
export const EVENTS_MAX = 160;
/** Maximum visual frames held per event. */
export const PHOTOS_MAX = 16;
/** Maximum featured resident personal websites held in the snapshot. */
export const RESIDENTS_MAX = 12;
/** Maximum length of a resident's one-line role summary. */
export const ROLE_MAX = 44;

const num = (v: number | undefined): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** Normalizes legacy Zuzalu ChiangMai variants to the canonical `ZuChiangMai` brand name. */
export function displayCityName(signedName: string | undefined, fallbackLabel: string): string {
  const chosen = (signedName ?? fallbackLabel).trim();
  if (/^zuzalu\s*chiang\s*mai$/i.test(chosen)) return "ZuChiangMai";
  return chosen;
}

/** Stable recurring-series key from `src.series` when present, else normalized event title (stripping `@ <venue>` suffix). */
export function seriesKeyOf(e: { readonly title: string; readonly series?: string | undefined }): string {
  const s = e.series?.trim();
  if (s) return `src:${s}`;
  const norm = e.title
    .trim()
    .toLowerCase()
    .replace(/\s+@\s+[^|·]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return norm ? `title:${norm}` : "";
}

/** First clean clause/line of a bio or direction, trimmed to `ROLE_MAX` characters. */
export function conciseRole(direction: string | undefined, bio: string): string {
  const raw = (direction?.trim() || bio.trim()).split(/\r?\n/)[0]?.trim() ?? "";
  if (!raw) return "";
  const firstSentence = raw.split(/[。！？!?；;]/)[0]?.trim() || raw;
  const chars = [...firstSentence.replace(/\s+/g, " ")];
  return chars.length > ROLE_MAX ? `${chars.slice(0, ROLE_MAX).join("")}…` : chars.join("");
}

/** Extracts visual frames for an event (first-uploaded photo leads, or curator's `preferredCover`) and counts Archive photos. */
export function photosOfEvent(
  event: Happening,
  files: readonly Item<FileMaterial>[],
  decks: readonly Item<DeckMaterial>[] = [],
  preferredCover = "",
): { readonly photos: ShowcasePhoto[]; readonly realPhotos: number } {
  const out: ShowcasePhoto[] = [];
  const seenCids = new Set<string>();
  const seenUrls = new Set<string>();

  // Chronological upload order (`a.at - b.at`) so the host/curator's #1 uploaded lead photo comes first.
  const images = files
    .filter((f) => f.body.event === event.ref && f.body.kind === "image" && f.body.file.cid !== "")
    .sort((a, b) => a.at - b.at || (ref(a.by, a.key) < ref(b.by, b.key) ? -1 : 1));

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
  const realPhotos = out.length;

  const deckCovers = decks
    .filter((d) => d.body.event === event.ref && d.body.cover !== undefined && d.body.cover.cid !== "")
    .sort((a, b) => b.at - a.at || (ref(a.by, a.key) < ref(b.by, b.key) ? -1 : 1));

  for (const deck of deckCovers) {
    const cover = deck.body.cover;
    if (!cover || seenCids.has(cover.cid)) continue;
    seenCids.add(cover.cid);
    out.push({
      id: ref(deck.by, deck.key),
      cid: cover.cid,
      mime: cover.type,
      url: "",
      w: num(cover.w),
      h: num(cover.h),
    });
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

  if (preferredCover !== "") {
    const idx = out.findIndex((p) => p.cid === preferredCover || p.url === preferredCover || p.id === preferredCover);
    if (idx > 0) {
      const [chosen] = out.splice(idx, 1);
      if (chosen) out.unshift(chosen);
    }
  }

  return { photos: out.slice(0, PHOTOS_MAX), realPhotos };
}

/** Newest `plaza/show` per key signed by someone currently in office (`curator` or `coordinator`). */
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

/** Resolves `PlazaConfig` from the newest in-office `_config` record, falling back to `DEFAULT_CONFIG`. */
export function configOf(choices: ReadonlyMap<string, Item<ShowChoice>>): PlazaConfig {
  const raw = choices.get(CONFIG_KEY)?.body;
  if (!raw) return DEFAULT_CONFIG;
  return {
    mode: raw.mode ?? DEFAULT_CONFIG.mode,
    media: raw.media ?? DEFAULT_CONFIG.media,
    dedup: raw.dedup ?? DEFAULT_CONFIG.dedup,
    showResidents: raw.showResidents ?? DEFAULT_CONFIG.showResidents,
    showSoon: raw.showSoon ?? DEFAULT_CONFIG.showSoon,
    showStats: raw.showStats ?? DEFAULT_CONFIG.showStats,
  };
}

export interface EventVerdict {
  readonly explicit: ExplicitChoice;
  readonly pinned: boolean;
  readonly pinOrder: number;
}

/** Resolves explicit per-event and per-series curator verdict. */
export function verdictOf(eventId: string, sKey: string, choices: ReadonlyMap<string, Item<ShowChoice>>): EventVerdict {
  const direct = choices.get(eventId);
  if (direct) {
    const { on, pin, order } = direct.body;
    // Legacy `{}` record: explicit curator feature.
    if (on === undefined && pin === undefined && order === undefined) {
      return { explicit: "shown", pinned: true, pinOrder: 900 };
    }
    if (on === false) return { explicit: "hidden", pinned: false, pinOrder: 0 };
    const pinned = pin === true;
    const explicit: ExplicitChoice = on === true || pinned ? "shown" : "auto";
    return { explicit, pinned, pinOrder: pinned ? (order && order > 0 ? order : 900) : 0 };
  }
  if (sKey !== "") {
    const seriesChoice = choices.get(`${SERIES_PREFIX}${sKey}`);
    if (seriesChoice?.body.on === false) {
      return { explicit: "series-hidden", pinned: false, pinOrder: 0 };
    }
  }
  return { explicit: "auto", pinned: false, pinOrder: 0 };
}

const eventOf = (e: Happening): PlazaEvent => ({
  id: e.ref,
  title: e.body.title,
  start: e.body.start,
  end: e.body.end,
  tz: e.body.tz ?? "",
  place: e.body.place,
  state: (e.body.state ?? "") satisfies Pressed,
  seriesKey: seriesKeyOf({ title: e.body.title, series: e.body.src?.series }),
  href: `/events/${e.ref}`,
});

const isPublicEvent = (e: Happening): boolean => e.standing === "on" && e.body.scope !== "link";

/** Whether an event has begun or ended at `now` (future unstarted flyers are excluded from auto Live Scenes). */
export const hasStarted = (e: { readonly start: number; readonly state: Pressed }, now: number): boolean =>
  e.state === "live" || e.state === "ended" || e.start <= now;

/** Primary cover signature (`cid` or `url`) used to collapse identical recurring flyers. */
const coverSigOf = (e: ShowcaseEvent): string => {
  const first = e.photos[0];
  if (!first) return "";
  return first.cid ? `cid:${first.cid}` : first.url ? `url:${first.url}` : "";
};

/**
 * Evaluates which candidate events are presented on the wall under `config` at `now`.
 * Pure and shared by both `feed.ts` and the UI (`page.tsx`) as `now` advances.
 */
export function selectPresented(candidates: readonly ShowcaseEvent[], config: PlazaConfig, now: number): ReadonlySet<string> {
  const shownIds = new Set<string>();
  const usedSeries = new Set<string>();
  const usedCovers = new Set<string>();

  // 1. Explicitly shown / pinned events always appear first.
  const explicitEvents = candidates
    .filter((e) => e.explicit === "shown" || e.pinned)
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && a.pinOrder !== b.pinOrder) return a.pinOrder - b.pinOrder;
      return b.start - a.start || (a.id < b.id ? -1 : 1);
    });

  for (const e of explicitEvents) {
    shownIds.add(e.id);
    if (e.seriesKey) usedSeries.add(e.seriesKey);
    const sig = coverSigOf(e);
    if (sig) usedCovers.add(sig);
  }

  if (config.mode === "manual") return shownIds;

  /** Whether an event carries genuine Archive visuals (`arc/file` photos/docs or `arc/deck` covers), not just a generic poster. */
  const hasArchiveVisual = (e: ShowcaseEvent): boolean =>
    e.realPhotos > 0 || e.photos.some((p) => p.cid !== "" && !p.id.endsWith("#cover"));

  // 2. Smart auto-fill: only past or currently live events (`hasStarted(e, now)`).
  const autoPool = candidates
    .filter((e) => e.explicit === "auto" && hasStarted(e, now))
    .sort((a, b) => {
      const aHasReal = a.realPhotos > 0 ? 2 : hasArchiveVisual(a) ? 1 : 0;
      const bHasReal = b.realPhotos > 0 ? 2 : hasArchiveVisual(b) ? 1 : 0;
      if (aHasReal !== bHasReal) return bHasReal - aHasReal;
      return b.start - a.start || (a.id < b.id ? -1 : 1);
    });

  const anyRealOrExplicit = shownIds.size > 0 || autoPool.some(hasArchiveVisual);
  const anyVisualAtAll = shownIds.size > 0 || autoPool.some((e) => e.photos.length > 0);

  for (const e of autoPool) {
    if (anyVisualAtAll && e.photos.length === 0) continue;
    if (config.media === "photos" && anyRealOrExplicit && e.photos.length > 0 && !hasArchiveVisual(e)) continue;
    if (config.dedup) {
      if (e.seriesKey && usedSeries.has(e.seriesKey)) continue;
      const sig = coverSigOf(e);
      if (sig && usedCovers.has(sig)) continue;
    }
    shownIds.add(e.id);
    if (e.seriesKey) usedSeries.add(e.seriesKey);
    const sig = coverSigOf(e);
    if (sig) usedCovers.add(sig);
  }

  return shownIds;
}

/** Builds candidate showcase events with `shown` computed at `now`. */
export function eventsOf(
  calendar: readonly Happening[],
  archive: readonly Item<ArchiveItem>[],
  files: readonly Item<FileMaterial>[] = [],
  choices: ReadonlyMap<string, Item<ShowChoice>> = new Map(),
  config: PlazaConfig = DEFAULT_CONFIG,
  now = Number.POSITIVE_INFINITY,
  decks: readonly Item<DeckMaterial>[] = [],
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
  const deckCounts = new Map<string, number>();
  for (const d of decks) {
    const ev = d.body.event;
    if (ev !== undefined) deckCounts.set(ev, (deckCounts.get(ev) ?? 0) + 1);
  }

  const raw: ShowcaseEvent[] = [];
  for (const e of calendar) {
    if (!isPublicEvent(e)) continue;
    const chosenCover = choices.get(e.ref)?.body.cover ?? "";
    const { photos, realPhotos } = photosOfEvent(e, files, decks, chosenCover);
    const count = (itemCounts.get(e.ref) ?? 0) + (fileCounts.get(e.ref) ?? 0) + (deckCounts.get(e.ref) ?? 0);
    if (photos.length === 0 && count === 0) continue;
    const base = eventOf(e);
    const { explicit, pinned, pinOrder } = verdictOf(e.ref, base.seriesKey, choices);
    const people = Math.max(e.seen.length, e.joined.length);
    raw.push({
      ...base,
      photos,
      realPhotos,
      count,
      people,
      pinned,
      pinOrder,
      explicit,
      shown: false,
    });
  }

  // Prioritize pinned, explicitly shown, real-photo events, and started events before far-future recurring clones.
  const sorted = raw
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && a.pinOrder !== b.pinOrder) return a.pinOrder - b.pinOrder;
      const aExp = a.explicit === "shown" ? 1 : 0;
      const bExp = b.explicit === "shown" ? 1 : 0;
      if (aExp !== bExp) return bExp - aExp;
      const aReal = a.realPhotos > 0 ? 1 : 0;
      const bReal = b.realPhotos > 0 ? 1 : 0;
      if (aReal !== bReal) return bReal - aReal;
      const aPast = hasStarted(a, now) ? 1 : 0;
      const bPast = hasStarted(b, now) ? 1 : 0;
      if (aPast !== bPast) return bPast - aPast;
      return b.start - a.start || (a.id < b.id ? -1 : 1);
    })
    .slice(0, EVENTS_MAX);

  const presented = selectPresented(sorted, config, now);
  return sorted.map((e) => (presented.has(e.id) ? { ...e, shown: true } : e));
}

/** Approved public events not ended at `now`, soonest first, excluding hidden events/series and stale multi-week spans. */
export function comingOf(
  calendar: readonly Happening[],
  now: number,
  choices: ReadonlyMap<string, Item<ShowChoice>> = new Map(),
): PlazaEvent[] {
  const hour = 3_600_000;
  return calendar
    .filter((e) => {
      if (!isPublicEvent(e) || e.body.end < now) return false;
      if (e.body.state !== "live" && e.body.end - e.body.start > 36 * hour && now >= e.body.start + 12 * hour) return false;
      return true;
    })
    .map(eventOf)
    .filter((e) => {
      const v = verdictOf(e.id, e.seriesKey, choices).explicit;
      return v !== "hidden" && v !== "series-hidden";
    })
    .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
}

const STARTER_LINE = /^(hello,?\s+and\s+welcome\b|about\s*$)/i;

/** Extracts a concise subtitle from a personal website's home `site/page` markdown text. */
export function pageRoleOf(text: string | undefined): string {
  if (!text) return "";
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/[\uFFFC\uFFFD]/g, "").trim();
    if (!line || line.startsWith("#") || line.startsWith("![") || line.startsWith("---")) continue;
    const stripped = line.replace(/^[*_>\-\s]+|[*_]+$/g, "").trim();
    if (!stripped || STARTER_LINE.test(stripped)) continue;
    const cleaned = stripped.replace(/^hi\s+there!?\s*i['’]m\s+[^-–—]+[-–—]\s*/i, "").trim();
    return conciseRole(cleaned, "");
  }
  return "";
}

const prettyHandle = (h: string): string => (/^[0-9a-f]{16}$/.test(h) ? "" : h.charAt(0).toUpperCase() + h.slice(1));

/**
 * Resident scholars, builders, and creators who published personal websites (`site/index`)
 * in the city (falling back to non-test `site/card` only when the city has zero `site/index` yet).
 */
export function residentsOf(
  cards: readonly Item<PlazaCard>[],
  names: ReadonlyMap<string, string>,
  links: V02Links,
  city: CityView,
  indexes: readonly Item<PlazaIndex>[] = [],
  pages: readonly Item<PlazaSitePage>[] = [],
): ShowcaseResident[] {
  const residentSet = new Set(city.residents);
  const newestCard = new Map<string, Item<PlazaCard>>();
  for (const c of [...cards].sort((a, b) => b.at - a.at)) {
    const did = links.did(c.by);
    if (!newestCard.has(did)) newestCard.set(did, c);
  }

  const newestIndex = new Map<string, Item<PlazaIndex>>();
  for (const idx of [...indexes].sort((a, b) => b.at - a.at)) {
    const did = links.did(idx.by);
    if (!newestIndex.has(did)) newestIndex.set(did, idx);
  }
  const liveSites = new Map<string, Item<PlazaIndex>>();
  for (const [did, idx] of newestIndex) {
    if (idx.body.off !== true) liveSites.set(did, idx);
  }

  const pagesByDid = new Map<string, Item<PlazaSitePage>[]>();
  for (const p of [...pages].sort((a, b) => b.at - a.at)) {
    const did = links.did(p.by);
    const list = pagesByDid.get(did) ?? [];
    list.push(p);
    pagesByDid.set(did, list);
  }

  const requireSite = liveSites.size > 0;
  const candidateDids = requireSite ? [...liveSites.keys()] : [...newestCard.keys()];
  const rawList: (ShowcaseResident & { readonly richScore: number })[] = [];

  for (const did of candidateDids) {
    const siteIdx = liveSites.get(did);
    const card = newestCard.get(did);
    const isResident = residentSet.has(did) || siteIdx?.archived === true || card?.archived === true;
    if (!isResident) continue;

    const handle = names.get(did) ?? "";
    if (requireSite && !handle) continue;

    const rawName = (card?.body.name.trim() || prettyHandle(handle)).trim();
    if (!rawName || /^test\d*$/i.test(rawName)) continue;

    const ownerPages = pagesByDid.get(did) ?? [];
    const rootKey = siteIdx?.body.root;
    const homePage =
      (rootKey ? ownerPages.find((p) => p.key === rootKey) : undefined) ?? ownerPages.find((p) => p.body.home) ?? ownerPages[0];
    const role = conciseRole(card?.body.direction, card?.body.bio ?? "") || pageRoleOf(homePage?.body.text);
    const avatar = toResidentAvatar(card?.body.avatar);
    const at = Math.max(siteIdx?.at ?? 0, card?.at ?? 0);
    const hasCustomHandle = handle !== "" && !/^[0-9a-f]{16}$/.test(handle);
    const richScore = (role ? 5 : 0) + (avatar ? 2 : 0) + (hasCustomHandle ? 3 : 0) + (card ? 1 : 0);

    rawList.push({
      did,
      name: rawName,
      role,
      href: handle ? `/@${handle}` : "",
      ...(avatar ? { avatar } : {}),
      at,
      richScore,
    });
  }

  // Deduplicate if the same scholar published both a full Garden and a bare static placeholder.
  rawList.sort((a, b) => b.richScore - a.richScore || b.at - a.at || (a.did < b.did ? -1 : 1));
  const seenIdentity = new Set<string>();
  const out: ShowcaseResident[] = [];
  for (const item of rawList) {
    const compactName = item.name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, "");
    if (compactName && seenIdentity.has(compactName)) continue;
    if (!item.role && compactName.length >= 4 && [...seenIdentity].some((s) => s.includes(compactName))) continue;
    if (compactName) seenIdentity.add(compactName);
    const { richScore: _, ...clean } = item;
    out.push(clean);
    if (out.length >= RESIDENTS_MAX) break;
  }
  return out;
}

const EMPTY: Plaza = { city: null, config: DEFAULT_CONFIG, coming: [], events: [], residents: [], mine: false };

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
    config: keep(was.config, next.config),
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
    const now = ctx.clock.now();
    const calendar = data.calendar(city);
    const archive = data.archive(city);
    const files = data.files(city);
    const decks = data.decks(city);
    offices = new Set([...city.holders.curator, ...city.holders.coordinator]);
    const activeChoices = choicesOf(data.shows, offices);
    choices = activeChoices;
    const config = configOf(activeChoices);

    const publicHeldOrNear = calendar.filter((e) => isPublicEvent(e) && e.body.start <= now + 21 * 86_400_000);
    const residents = residentsOf(data.cards, data.names, data.links, city, data.indexes, data.pages);
    const residentCount = Math.max(city.residents.length, residents.length);
    const citySummary: PlazaCity = {
      id: city.did,
      name: displayCityName(data.cityName, city.label),
      count: residentCount,
      eventsTotal: publicHeldOrNear.length,
      worksTotal: archive.length + files.length + decks.length + residents.length,
    };

    const next: Plaza = {
      city: citySummary,
      config,
      coming: comingOf(calendar, now, activeChoices),
      events: eventsOf(calendar, archive, files, activeChoices, config, now, decks),
      residents,
      mine: city.me !== undefined && offices.has(city.me),
    };
    last = kept(last, next);
    return last;
  });

  async function ensureOffice(): Promise<string | undefined> {
    await slice.settled();
    plaza.getSnapshot();
    const me = ctx.city.source.getSnapshot().me;
    if (me === undefined || !offices.has(me)) return undefined;
    return ctx.city.source.getSnapshot().did;
  }

  return {
    sources: { plaza },
    async show(id, on, hideSeries = false) {
      const to = await ensureOffice();
      if (!to) return false;
      const target = plaza.getSnapshot().events.find((e) => e.id === id);
      const sKey = target?.seriesKey ?? "";
      const prev = choices.get(id)?.body;
      if (!on) {
        await Shows.put(ctx.store, {
          key: id,
          to,
          body: { on: false, pin: false, ...(prev?.cover ? { cover: prev.cover } : {}) },
        });
        if (hideSeries && sKey !== "") {
          await Shows.put(ctx.store, { key: `${SERIES_PREFIX}${sKey}`, to, body: { on: false } });
        }
      } else {
        await Shows.put(ctx.store, {
          key: id,
          to,
          body: {
            on: true,
            pin: prev?.pin === true,
            ...(prev?.order ? { order: prev.order } : {}),
            ...(prev?.cover ? { cover: prev.cover } : {}),
          },
        });
        if (sKey !== "" && choices.get(`${SERIES_PREFIX}${sKey}`)?.body.on === false) {
          await Shows.put(ctx.store, { key: `${SERIES_PREFIX}${sKey}`, to, body: { on: true } });
        }
      }
      await slice.settled();
      return true;
    },

    async pin(id, on) {
      const to = await ensureOffice();
      if (!to) return false;
      const prev = choices.get(id)?.body;
      const pinnedNow = plaza
        .getSnapshot()
        .events.filter((e) => e.pinned && e.id !== id)
        .sort((a, b) => a.pinOrder - b.pinOrder || b.start - a.start);
      if (on) {
        await Shows.put(ctx.store, {
          key: id,
          to,
          body: { on: true, pin: true, order: 1, ...(prev?.cover ? { cover: prev.cover } : {}) },
        });
        let rank = 2;
        for (const p of pinnedNow) {
          const pPrev = choices.get(p.id)?.body;
          await Shows.put(ctx.store, {
            key: p.id,
            to,
            body: { on: true, pin: true, order: rank++, ...(pPrev?.cover ? { cover: pPrev.cover } : {}) },
          });
        }
      } else {
        await Shows.put(ctx.store, {
          key: id,
          to,
          body: { on: true, pin: false, ...(prev?.cover ? { cover: prev.cover } : {}) },
        });
      }
      await slice.settled();
      return true;
    },

    async movePin(id, dir) {
      const to = await ensureOffice();
      if (!to) return false;
      const list = plaza
        .getSnapshot()
        .events.filter((e) => e.pinned)
        .sort((a, b) => a.pinOrder - b.pinOrder || b.start - a.start || (a.id < b.id ? -1 : 1));
      const idx = list.findIndex((e) => e.id === id);
      const swapIdx = idx + dir;
      if (idx < 0 || swapIdx < 0 || swapIdx >= list.length) return false;
      const reordered = [...list];
      const [moved] = reordered.splice(idx, 1);
      if (!moved) return false;
      reordered.splice(swapIdx, 0, moved);
      let rank = 1;
      for (const item of reordered) {
        const iPrev = choices.get(item.id)?.body;
        await Shows.put(ctx.store, {
          key: item.id,
          to,
          body: { on: true, pin: true, order: rank++, ...(iPrev?.cover ? { cover: iPrev.cover } : {}) },
        });
      }
      await slice.settled();
      return true;
    },

    async setCover(id, cover) {
      const to = await ensureOffice();
      if (!to) return false;
      const prev = choices.get(id)?.body;
      await Shows.put(ctx.store, {
        key: id,
        to,
        body: {
          ...(prev?.on !== undefined ? { on: prev.on } : { on: true }),
          ...(prev?.pin !== undefined ? { pin: prev.pin } : {}),
          ...(prev?.order ? { order: prev.order } : {}),
          cover,
        },
      });
      await slice.settled();
      return true;
    },

    async configure(patch) {
      const to = await ensureOffice();
      if (!to) return false;
      const current = configOf(choices);
      const next: PlazaConfig = { ...current, ...patch };
      await Shows.put(ctx.store, { key: CONFIG_KEY, to, body: next });
      await slice.settled();
      return true;
    },
  };
}
