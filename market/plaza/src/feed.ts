// 广场's configurable showcase model:
// - Coordinators and curators configure top order & topic/organizer/personal
//   priority rules (`_config`), pin top Bento events, choose covers, and
//   show/hide events or whole recurring series.
// - Folds Archive photos, PDF/slide decks, recordings (`tape/take`), notes, and
//   links, deduplicating recurring series and excluding future unstarted flyers.

import {
  type AppContext,
  type Material as ArchiveItem,
  derive,
  type FileMaterial,
  fileCid,
  type Happening,
  type Item,
  localReady,
  type PAGE_SERVICES,
  type RecordType,
  ref,
  safeUrl,
  type Take,
  type V02Links,
} from "@pol/app-kit";
import { compareCid } from "@pol/contract/projection";
import type { CityView } from "@pol/device";
import {
  DEFAULT_CONFIG,
  DEFAULT_RULES,
  type ExplicitChoice,
  type Plaza,
  type PlazaCity,
  type PlazaConfig,
  type PlazaEvent,
  type PlazaModel,
  type PlazaRule,
  type Pressed,
  type ShowcaseEvent,
  type ShowcaseMaterial,
  type ShowcasePhoto,
  type ShowcaseResident,
} from "./model.ts";
import { CONFIG_KEY, SERIES_PREFIX, type ShowChoice } from "./records.ts";
import { ruleMatchOf } from "./rules.ts";
import { buildEventSearchText } from "./search.ts";
import { type DeckMaterial, type PlazaCard, type PlazaIndex, type PlazaSitePage, plazaUnit, toResidentAvatar } from "./units.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

/** Maximum candidate events held for presentation and coordinator search/curation. */
export const EVENTS_MAX = 240;
/** Maximum visual frames held per event. */
export const PHOTOS_MAX = 16;
/** Maximum non-photo archive materials held per event for detail view and audio-backed events. */
export const MATERIALS_MAX = 8;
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

/** Total duration of a `tape/take` recording in milliseconds. */
export function takeDurationMs(t: Take): number {
  const seen = new Set<number>();
  let end = 0;
  for (const p of t.body.parts ?? []) {
    if (seen.has(p.n)) continue;
    seen.add(p.n);
    end = Math.max(end, p.t0 + p.dur);
  }
  return end > 0 ? end : Math.max(0, (t.body.end ?? t.body.start) - t.body.start);
}

/** Formats milliseconds as `m:ss` or `h:mm:ss`. */
export function fmtDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  const pad = (n: number): string => (n < 10 ? `0${n}` : `${n}`);
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

const hostDomainOf = (url: string): string => /^https?:\/\/([^/?#:]+)/i.exec(url)?.[1]?.replace(/^www\./i, "") ?? "";

const isUncutFullTake = (title: string, durMs: number): boolean => durMs > 3 * 3_600_000 || /\(full\)|全程录音/i.test(title);

const cleanTakeNoteTitle = (raw: string): string =>
  raw
    .trim()
    .replace(/^(?:recording|录音)\s*[·•:-]\s*/i, "")
    .trim();

/** Extracts non-photo archive materials (recordings, slide decks/PDFs, notes, links) attached to an event. */
export function materialsOfEvent(
  eventRef: string,
  items: readonly Item<ArchiveItem>[],
  files: readonly Item<FileMaterial>[],
  decks: readonly Item<DeckMaterial>[],
  takes: readonly Take[],
): { readonly materials: ShowcaseMaterial[]; readonly uniqueCount: number } {
  const out: ShowcaseMaterial[] = [];
  const takeKeys = new Set<string>();
  const eventHref = `/events/${eventRef}`;

  const evItems = items
    .filter((it) => it.body.event === eventRef)
    .sort((a, b) => b.at - a.at || (ref(a.by, a.key) < ref(b.by, b.key) ? -1 : 1));

  const noteTitleByTake = new Map<string, string>();
  for (const it of evItems) {
    if (!it.key.startsWith("tape-")) continue;
    const tKey = it.key.slice(5);
    if (noteTitleByTake.has(tKey)) continue;
    const cleaned = cleanTakeNoteTitle(it.body.title);
    if (cleaned !== "") noteTitleByTake.set(tKey, cleaned);
  }

  const evTakes = takes
    .filter((t) => t.body.event === eventRef)
    .map((t) => {
      const dur = takeDurationMs(t);
      const title = noteTitleByTake.get(t.key) || t.body.title.trim() || "录音";
      return { take: t, dur, title };
    })
    .sort((a, b) => {
      const aFull = isUncutFullTake(a.title, a.dur) ? 1 : 0;
      const bFull = isUncutFullTake(b.title, b.dur) ? 1 : 0;
      if (aFull !== bFull) return aFull - bFull;
      return a.take.at - b.take.at || (ref(a.take.by, a.take.key) < ref(b.take.by, b.take.key) ? -1 : 1);
    });

  for (const { take, dur, title } of evTakes) {
    takeKeys.add(take.key);
    out.push({
      id: ref(take.by, take.key),
      kind: "audio",
      title,
      meta: dur > 0 ? fmtDuration(dur) : "",
      href: eventHref,
    });
  }

  const evDecks = decks
    .filter((d) => d.body.event === eventRef)
    .sort((a, b) => b.at - a.at || (ref(a.by, a.key) < ref(b.by, b.key) ? -1 : 1));
  for (const d of evDecks) {
    out.push({
      id: ref(d.by, d.key),
      kind: "deck",
      title: d.body.title.trim(),
      meta: d.body.pages > 0 ? `${d.body.pages}p` : "PDF",
      href: eventHref,
    });
  }

  const evDocs = files
    .filter((f) => f.body.event === eventRef && f.body.kind === "file")
    .sort((a, b) => b.at - a.at || (ref(a.by, a.key) < ref(b.by, b.key) ? -1 : 1));
  for (const doc of evDocs) {
    const pages = num(doc.body.pages);
    out.push({
      id: ref(doc.by, doc.key),
      kind: "deck",
      title: doc.body.title.trim(),
      meta: pages > 0 ? `${pages}p` : "PDF",
      href: eventHref,
    });
  }

  const seenLinks = new Set<string>();
  let extraItemCount = 0;

  for (const it of evItems) {
    if (it.key.startsWith("tape-") && takeKeys.has(it.key.slice(5))) continue;
    extraItemCount += 1;
    if (it.body.kind === "link") {
      const url = it.body.url ? safeUrl(it.body.url) : undefined;
      const dedupKey = url ?? it.body.title.trim().toLowerCase();
      if (dedupKey && seenLinks.has(dedupKey)) continue;
      if (dedupKey) seenLinks.add(dedupKey);
      out.push({
        id: ref(it.by, it.key),
        kind: "link",
        title: it.body.title.trim() || (url ? hostDomainOf(url) : ""),
        meta: it.body.site?.trim() || (url ? hostDomainOf(url) : ""),
        href: url ?? eventHref,
      });
    } else {
      const firstLine =
        (it.body.text ?? "")
          .split(/\r?\n/)
          .find((l) => l.trim() !== "")
          ?.trim() ?? "";
      out.push({
        id: ref(it.by, it.key),
        kind: "note",
        title: it.body.title.trim() || conciseRole(firstLine, ""),
        meta: "",
        href: eventHref,
      });
    }
  }

  const imgCount = files.filter((f) => f.body.event === eventRef && f.body.kind === "image").length;
  const uniqueCount = imgCount + evDocs.length + evDecks.length + evTakes.length + extraItemCount;
  return { materials: out.slice(0, MATERIALS_MAX), uniqueCount };
}

/** Maximum pinned slots in the top Hero Bento. */
export const HERO_PINS_MAX = 3;

const isPosterTitle = (title: string): boolean => /^(?:poster|海报|flyer|banner)\b/i.test(title.trim());

const stageFrameTier = (w: number, h: number): number => {
  if (w <= 0 || h <= 0 || w < h * 1.12) return 0;
  // Standard 4:3 / 3:2 / 16:10 full-stage frames (1.12..1.52) keep full speaker headroom in wide Hero cards.
  return w <= h * 1.52 ? 2 : 1;
};

/**
 * Extracts visual frames for an event and counts genuine Archive scene photos.
 * Full-stage landscape photos lead ahead of tight panoramic crops and portrait backdrops,
 * while portrait A4 document/transcript pages are excluded from visual covers.
 */
export function photosOfEvent(
  event: Happening,
  files: readonly Item<FileMaterial>[],
  decks: readonly Item<DeckMaterial>[] = [],
  preferredCover = "",
): { readonly photos: ShowcasePhoto[]; readonly realPhotos: number } {
  const out: ShowcasePhoto[] = [];
  const seenCids = new Set<string>();
  const seenUrls = new Set<string>();

  const images = files
    .filter((f) => f.body.event === event.ref && f.body.kind === "image" && f.body.file.cid !== "")
    .sort((a, b) => {
      const aNonPoster = isPosterTitle(a.body.title) ? 0 : 1;
      const bNonPoster = isPosterTitle(b.body.title) ? 0 : 1;
      if (aNonPoster !== bNonPoster) return bNonPoster - aNonPoster;
      const aTier = stageFrameTier(num(a.body.w), num(a.body.h));
      const bTier = stageFrameTier(num(b.body.w), num(b.body.h));
      if (aTier !== bTier) return bTier - aTier;
      return a.at - b.at || (ref(a.by, a.key) < ref(b.by, b.key) ? -1 : 1);
    });

  for (const img of images) {
    const cid = img.body.file.cid;
    if (seenCids.has(cid)) continue;
    seenCids.add(cid);
    const title = img.body.title.trim();
    out.push({
      id: ref(img.by, img.key),
      cid,
      mime: img.body.file.type,
      url: "",
      w: num(img.body.w),
      h: num(img.body.h),
      ...(title ? { title } : {}),
      real: true,
    });
  }
  const realPhotos = out.length;

  // Include landscape presentation slide covers (`w >= h`), skipping portrait A4 transcript pages (`w < h`).
  const deckCovers = decks
    .filter((d) => {
      const c = d.body.cover;
      if (d.body.event !== event.ref || !c || c.cid === "") return false;
      const w = num(c.w);
      const h = num(c.h);
      return w === 0 || h === 0 || w >= h;
    })
    .sort((a, b) => b.at - a.at || (ref(a.by, a.key) < ref(b.by, b.key) ? -1 : 1));

  for (const deck of deckCovers) {
    const cover = deck.body.cover;
    if (!cover || seenCids.has(cover.cid)) continue;
    seenCids.add(cover.cid);
    const title = deck.body.title.trim();
    out.push({
      id: ref(deck.by, deck.key),
      cid: cover.cid,
      mime: cover.type,
      url: "",
      w: num(cover.w),
      h: num(cover.h),
      ...(title ? { title } : {}),
      real: false,
    });
  }

  // Include landscape document slide covers (`w > h`), skipping portrait A4 text transcripts (`453x640`).
  const docCovers = files
    .filter((f) => {
      const c = f.body.cover;
      if (f.body.event !== event.ref || f.body.kind !== "file" || !c || c.cid === "") return false;
      const w = num(c.w);
      const h = num(c.h);
      return w > 0 && h > 0 && w > h;
    })
    .sort((a, b) => b.at - a.at || (ref(a.by, a.key) < ref(b.by, b.key) ? -1 : 1));

  for (const doc of docCovers) {
    const cover = doc.body.cover;
    if (!cover || seenCids.has(cover.cid)) continue;
    seenCids.add(cover.cid);
    const title = doc.body.title.trim();
    out.push({
      id: ref(doc.by, doc.key),
      cid: cover.cid,
      mime: cover.type,
      url: "",
      w: num(cover.w),
      h: num(cover.h),
      ...(title ? { title } : {}),
      real: false,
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
        real: false,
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
        real: false,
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
    rules: raw.rules ?? DEFAULT_RULES,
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

const eventOf = (
  e: Happening,
  names: ReadonlyMap<string, string> = new Map(),
  cardNames: ReadonlyMap<string, string> = new Map(),
): PlazaEvent => {
  const srcHost = e.body.src?.host?.trim() || e.body.srcHosts?.[0]?.name?.trim() || "";
  const residentName = cardNames.get(e.host) || names.get(e.host) || "";
  const organizer = srcHost || residentName;
  const group = e.body.src?.group?.trim() || e.body.src?.gid?.trim() || "";
  const residentHosted = e.body.src === undefined;
  const tags = e.body.tags && e.body.tags.length > 0 ? e.body.tags : undefined;
  return {
    id: e.ref,
    title: e.body.title,
    start: e.body.start,
    end: e.body.end,
    tz: e.body.tz ?? "",
    place: e.body.place,
    state: (e.body.state ?? "") satisfies Pressed,
    seriesKey: seriesKeyOf({ title: e.body.title, series: e.body.src?.series }),
    href: `/events/${e.ref}`,
    host: e.host,
    ...(organizer ? { organizer } : {}),
    ...(group ? { group } : {}),
    residentHosted,
    ...(tags ? { tags } : {}),
  };
};

const isPublicEvent = (e: Happening): boolean => e.standing === "on" && e.body.scope !== "link";

/** Whether an event has begun or ended at `now` (future unstarted flyers are excluded from auto showcase). */
export const hasStarted = (e: { readonly start: number; readonly state: Pressed }, now: number): boolean =>
  e.state === "live" || e.state === "ended" || e.start <= now;

/** Primary cover signature (`cid` or `url`) used to collapse identical recurring flyers. */
const coverSigOf = (e: ShowcaseEvent): string => {
  const first = e.photos[0];
  if (!first) return "";
  return first.cid ? `cid:${first.cid}` : first.url ? `url:${first.url}` : "";
};

const hasRichMedia = (e: ShowcaseEvent): boolean =>
  e.photos.length > 0 || (e.materials ?? []).some((m) => m.kind === "audio" || m.kind === "deck");

/** True when an event carries genuine Archive records (scene photos, slide decks, documents, recordings, notes, or links). */
export const inMaterialLibrary = (e: ShowcaseEvent): boolean =>
  e.realPhotos > 0 || e.count > 0 || (e.materials?.length ?? 0) > 0 || e.photos.some((p) => p.cid !== "" && !p.id.endsWith("#cover"));

/**
 * Evaluates which candidate events are presented on the wall under `config` at `now`.
 * Pure and shared by both `feed.ts` and the UI (`page.tsx`) as `now` advances.
 */
export function selectPresented(candidates: readonly ShowcaseEvent[], config: PlazaConfig, now: number): ReadonlySet<string> {
  const shownIds = new Set<string>();
  const usedSeries = new Set<string>();
  const usedCovers = new Set<string>();
  const rules: readonly PlazaRule[] = config.rules ?? DEFAULT_RULES;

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

  const anyLibraryRich = shownIds.size > 0 || candidates.some((e) => hasStarted(e, now) && inMaterialLibrary(e) && hasRichMedia(e));

  // 2. Active operator priority rules: admit matching past/live events from the Material Library (or flyers when `media === "covers"`).
  const rulePool = candidates
    .filter((e) => e.explicit === "auto" && hasStarted(e, now))
    .map((e) => ({ e, rank: ruleMatchOf(e, rules).rank }))
    .filter((x) => Number.isFinite(x.rank) && hasRichMedia(x.e) && (config.media === "covers" || !anyLibraryRich || inMaterialLibrary(x.e)))
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      const aReal = a.e.realPhotos > 0 ? 2 : hasArchiveVisual(a.e) ? 1 : 0;
      const bReal = b.e.realPhotos > 0 ? 2 : hasArchiveVisual(b.e) ? 1 : 0;
      if (aReal !== bReal) return bReal - aReal;
      return b.e.start - a.e.start || (a.e.id < b.e.id ? -1 : 1);
    });

  for (const { e } of rulePool) {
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

  // 3. Smart auto-fill for remaining past/live events.
  const autoPool = candidates
    .filter((e) => e.explicit === "auto" && !shownIds.has(e.id) && hasStarted(e, now))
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

/** Builds candidate showcase events with `shown` and `ruleId` computed at `now`. */
export function eventsOf(
  calendar: readonly Happening[],
  archive: readonly Item<ArchiveItem>[],
  files: readonly Item<FileMaterial>[] = [],
  choices: ReadonlyMap<string, Item<ShowChoice>> = new Map(),
  config: PlazaConfig = DEFAULT_CONFIG,
  now = Number.POSITIVE_INFINITY,
  decks: readonly Item<DeckMaterial>[] = [],
  takes: readonly Take[] = [],
  names: ReadonlyMap<string, string> = new Map(),
  cardNames: ReadonlyMap<string, string> = new Map(),
): ShowcaseEvent[] {
  const rules: readonly PlazaRule[] = config.rules ?? DEFAULT_RULES;
  const raw: ShowcaseEvent[] = [];

  for (const e of calendar) {
    if (!isPublicEvent(e)) continue;
    const chosenCover = choices.get(e.ref)?.body.cover ?? "";
    const { photos, realPhotos } = photosOfEvent(e, files, decks, chosenCover);
    const { materials, uniqueCount } = materialsOfEvent(e.ref, archive, files, decks, takes);
    if (photos.length === 0 && uniqueCount === 0) continue;
    const base = eventOf(e, names, cardNames);
    const { explicit, pinned, pinOrder } = verdictOf(e.ref, base.seriesKey, choices);
    const { ruleId } = ruleMatchOf(base, rules);
    const searchText = buildEventSearchText(e, archive, files, decks, takes);
    const people = Math.max(e.seen.length, e.joined.length);
    raw.push({
      ...base,
      photos,
      ...(materials.length > 0 ? { materials } : {}),
      realPhotos,
      count: uniqueCount,
      people,
      pinned,
      pinOrder,
      explicit,
      shown: false,
      ...(ruleId ? { ruleId } : {}),
      ...(searchText ? { searchText } : {}),
    });
  }

  // Prioritize pinned, explicitly shown, started, Material Library, rule-matched, and real-photo events before flyer-only clones.
  const sorted = raw
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && a.pinOrder !== b.pinOrder) return a.pinOrder - b.pinOrder;
      const aExp = a.explicit === "shown" ? 1 : 0;
      const bExp = b.explicit === "shown" ? 1 : 0;
      if (aExp !== bExp) return bExp - aExp;
      const aPast = hasStarted(a, now) ? 1 : 0;
      const bPast = hasStarted(b, now) ? 1 : 0;
      if (aPast !== bPast) return bPast - aPast;
      const aLib = inMaterialLibrary(a) ? 1 : 0;
      const bLib = inMaterialLibrary(b) ? 1 : 0;
      if (config.media === "photos" && aLib !== bLib) return bLib - aLib;
      const aRank = ruleMatchOf(a, rules).rank;
      const bRank = ruleMatchOf(b, rules).rank;
      if (aRank !== bRank) return aRank - bRank;
      const aReal = a.realPhotos > 0 ? 1 : 0;
      const bReal = b.realPhotos > 0 ? 1 : 0;
      if (aReal !== bReal) return bReal - aReal;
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
  names: ReadonlyMap<string, string> = new Map(),
  cardNames: ReadonlyMap<string, string> = new Map(),
): PlazaEvent[] {
  const hour = 3_600_000;
  return calendar
    .filter((e) => {
      if (!isPublicEvent(e) || e.body.end < now) return false;
      if (e.body.state !== "live" && e.body.end - e.body.start > 36 * hour && now >= e.body.start + 12 * hour) return false;
      return true;
    })
    .map((e) => eventOf(e, names, cardNames))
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

const EMPTY: Plaza = { loaded: false, city: null, config: DEFAULT_CONFIG, coming: [], events: [], residents: [], mine: false };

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
    ...(next.loaded !== undefined ? { loaded: next.loaded } : {}),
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
    const takes = data.takes(city);
    offices = new Set([...city.holders.curator, ...city.holders.coordinator]);
    const activeChoices = choicesOf(data.shows, offices);
    choices = activeChoices;
    const config = configOf(activeChoices);

    const cardNames = new Map<string, string>();
    for (const c of [...data.cards].sort((a, b) => b.at - a.at)) {
      const did = data.links.did(c.by);
      const n = c.body.name.trim();
      if (n && !cardNames.has(did)) cardNames.set(did, n);
    }

    const takeKeySet = new Set(takes.map((t) => t.key));
    const nonDupArchiveCount = archive.filter((it) => !(it.key.startsWith("tape-") && takeKeySet.has(it.key.slice(5)))).length;

    const publicHeldOrNear = calendar.filter((e) => isPublicEvent(e) && e.body.start <= now + 21 * 86_400_000);
    const residents = residentsOf(data.cards, data.names, data.links, city, data.indexes, data.pages);
    const residentCount = Math.max(city.residents.length, residents.length);
    const citySummary: PlazaCity = {
      id: city.did,
      name: displayCityName(data.cityName, city.label),
      count: residentCount,
      eventsTotal: publicHeldOrNear.length,
      worksTotal: nonDupArchiveCount + files.length + decks.length + takes.length + residents.length,
    };

    const next: Plaza = {
      loaded: true,
      city: citySummary,
      config,
      coming: comingOf(calendar, now, activeChoices, data.names, cardNames),
      events: eventsOf(calendar, archive, files, activeChoices, config, now, decks, takes, data.names, cardNames),
      residents,
      mine: city.me !== undefined && offices.has(city.me),
    };
    last = kept(last, next);
    return last;
  });

  async function ensureOffice(): Promise<string | undefined> {
    await localReady(slice);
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
      await localReady(slice);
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
          if (rank <= HERO_PINS_MAX) {
            await Shows.put(ctx.store, {
              key: p.id,
              to,
              body: { on: true, pin: true, order: rank++, ...(pPrev?.cover ? { cover: pPrev.cover } : {}) },
            });
          } else {
            await Shows.put(ctx.store, {
              key: p.id,
              to,
              body: { on: true, pin: false, ...(pPrev?.cover ? { cover: pPrev.cover } : {}) },
            });
          }
        }
      } else {
        await Shows.put(ctx.store, {
          key: id,
          to,
          body: { on: true, pin: false, ...(prev?.cover ? { cover: prev.cover } : {}) },
        });
      }
      await localReady(slice);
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
      await localReady(slice);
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
      await localReady(slice);
      return true;
    },

    async configure(patch) {
      const to = await ensureOffice();
      if (!to) return false;
      const current = configOf(choices);
      const next: PlazaConfig = { ...current, ...patch };
      await Shows.put(ctx.store, { key: CONFIG_KEY, to, body: next });
      await localReady(slice);
      return true;
    },
  };
}
