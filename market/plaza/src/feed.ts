import {
  type AppContext,
  type Material as ArchiveItem,
  cell,
  cleanManuscript,
  coordinatorAt,
  type DomainCalendarSnap,
  deriveKept,
  domainCalendarOf,
  type FileMaterial,
  fileCid,
  fromUtf8,
  type Happening,
  type Item,
  keepSame,
  localReady,
  type Manuscript,
  type PAGE_SERVICES,
  type RecordType,
  recordCodeMap,
  recordSlug,
  ref,
  resolveCityDid,
  resolveEventInitiators,
  type Source,
  safeUrl,
  type Take,
  type V02Links,
} from "@pol/app-kit";
import { compareCid } from "@pol/contract/projection";
import type { CityView } from "@pol/device";
import { plazaCommands } from "./commands.ts";
import {
  DEFAULT_CONFIG,
  DEFAULT_RULES,
  type ExplicitChoice,
  type Plaza,
  type PlazaArticlePreview,
  type PlazaCity,
  type PlazaConfig,
  type PlazaEvent,
  type PlazaHidden,
  type PlazaModel,
  type PlazaRule,
  type PlazaWork,
  type Pressed,
  type ShowcaseEvent,
  type ShowcaseMaterial,
  type ShowcasePhoto,
  type ShowcaseResident,
} from "./model.ts";
import { CONFIG_KEY, SERIES_PREFIX, type ShowChoice, WORK_PREFIX } from "./records.ts";
import { ruleMatchOf } from "./rules.ts";
import { buildEventSearchText } from "./search.ts";
import {
  type ArchiveDomainSnap,
  type DeckMaterial,
  domainArchiveOf,
  type PlazaCard,
  type PlazaIndex,
  type PlazaSitePage,
  plazaUnit,
  projectDomainArchive,
  takeDurationMs,
  toResidentAvatar,
} from "./units.ts";

import { visibleWorks } from "./works.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number], "files" | "domain.events" | "domain.archive">;

const MAX_PREVIEW_CACHE = 128;
const MAX_ARTICLE_CACHE = 64;
const UNCAPTIONED_FIGURE_SENTINEL = "__plaza_uncaptioned_figure__";

export function cleanPlazaManuscript(raw: unknown, maxPages = Number.POSITIVE_INFINITY): Manuscript | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const source = raw as Record<string, unknown>;
  if (source.lang !== undefined && typeof source.lang !== "string") return null;
  if (!Array.isArray(source.sections)) return null;
  const photoAliases = new Map<string, string>();
  let aliasSeq = 0;
  const normalizedSections = source.sections.map((sec) => {
    if (sec === null || typeof sec !== "object" || Array.isArray(sec)) return sec;
    const secMap = sec as Record<string, unknown>;
    if (!Array.isArray(secMap.paragraphs)) return sec;
    const paragraphs = secMap.paragraphs.map((para) => {
      if (para === null || typeof para !== "object" || Array.isArray(para)) return para;
      const pMap = para as Record<string, unknown>;
      if (pMap.kind !== "figure") return para;
      const rawText = typeof pMap.text === "string" ? pMap.text.trim() : typeof pMap.caption === "string" ? pMap.caption.trim() : "";
      let rawPhoto = typeof pMap.photo === "string" ? pMap.photo.trim() : "";
      if (rawPhoto && !/^[a-f0-9]{64}$/.test(rawPhoto) && /^[A-Za-z0-9_-]{4,200}$/.test(rawPhoto)) {
        const alias = `f${String(++aliasSeq).padStart(63, "0")}`;
        photoAliases.set(alias, rawPhoto);
        rawPhoto = alias;
      }
      return {
        ...pMap,
        text: rawText === "" ? UNCAPTIONED_FIGURE_SENTINEL : typeof pMap.text === "string" ? pMap.text : rawText,
        ...(rawPhoto ? { photo: rawPhoto } : {}),
      };
    });
    return { ...secMap, paragraphs };
  });
  const cleaned = cleanManuscript({ ...source, sections: normalizedSections }, maxPages);
  if (!cleaned) return null;
  const sections = cleaned.sections.map((sec) => ({
    ...sec,
    paragraphs: sec.paragraphs.map((p) => {
      if (p.kind !== "figure") return p;
      const restoredText = p.text === UNCAPTIONED_FIGURE_SENTINEL ? "" : p.text;
      const restoredPhoto = p.photo ? (photoAliases.get(p.photo) ?? p.photo) : undefined;
      if (restoredText === p.text && restoredPhoto === p.photo) return p;
      return {
        ...p,
        text: restoredText,
        ...(restoredPhoto ? { photo: restoredPhoto } : {}),
      };
    }),
  }));
  return { ...cleaned, sections };
}

export function parseArticleManuscript(bytes: Uint8Array, maxPages = Number.POSITIVE_INFINITY): Manuscript | null {
  const text = fromUtf8(bytes);
  if (text === undefined) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  return cleanPlazaManuscript(raw, maxPages);
}

export function parseArticlePreview(bytes: Uint8Array, fallbackHeading = ""): PlazaArticlePreview | null {
  const manuscript = parseArticleManuscript(bytes);
  if (!manuscript) return null;
  const title = manuscript.title?.trim() || undefined;
  const heading = title || fallbackHeading;
  const lead = manuscript.lead?.trim() ?? "";
  const paragraphs = manuscript.sections.flatMap((s) => s.paragraphs);
  const opening = paragraphs.find((p) => !p.kind && p.text.trim())?.text;
  const excerpt = Array.from(lead.length >= 18 ? lead : opening || lead)
    .slice(0, 240)
    .join("");
  const joined = [heading, lead, ...manuscript.sections.map((s) => s.title), ...paragraphs.map((p) => p.text)].join(" ");
  const cjk = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g;
  const characters = joined.match(cjk)?.length ?? 0;
  const words = joined.replace(cjk, " ").match(/\S+/g)?.length ?? 0;
  const minutes = Math.max(1, Math.round(characters / 420 + words / 210));
  return {
    ...(title ? { title } : {}),
    ...(manuscript.subtitle ? { subtitle: manuscript.subtitle } : {}),
    excerpt,
    sections: manuscript.sections.length,
    minutes,
  };
}

const PHOTOS_MAX = 16;
const MATERIALS_MAX = 8;
const RESIDENTS_MAX = 12;
const ROLE_MAX = 44;

const num = (v: number | undefined): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

export function displayCityName(signedName: string | undefined, fallbackLabel: string): string {
  const chosen = (signedName ?? fallbackLabel).trim();
  if (/^zuzalu\s*chiang\s*mai$/i.test(chosen)) return "ZuChiangMai";
  return chosen;
}

function seriesKeyOf(e: { readonly title: string; readonly series?: string | undefined }): string {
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

export function conciseRole(direction: string | undefined, bio: string): string {
  const raw = (direction?.trim() || bio.trim()).split(/\r?\n/)[0]?.trim() ?? "";
  if (!raw) return "";
  const firstSentence = raw.split(/[。！？!?；;]/)[0]?.trim() || raw;
  const chars = [...firstSentence.replace(/\s+/g, " ")];
  return chars.length > ROLE_MAX ? `${chars.slice(0, ROLE_MAX).join("")}…` : chars.join("");
}

function fmtDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  const pad = (n: number): string => (n < 10 ? `0${n}` : `${n}`);
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

const hostDomainOf = (url: string): string => /^https?:\/\/([^/?#:]+)/i.exec(url)?.[1]?.replace(/^www\./i, "") ?? "";

const isUncutFullTake = (title: string, durMs: number): boolean => durMs > 3 * 3_600_000 || /\(full\)|全程录音/i.test(title);

const cleanRecordingTitle = (raw: string): string =>
  raw
    .trim()
    .replace(/^(?:recording|录音)\s*[·•:-]\s*/i, "")
    .trim();

type WhoOf = (by: string) => string;

const NOBODY: WhoOf = () => "";

const whoOn = (who: string): { readonly who?: string } => (who ? { who } : {});

function materialsOfEvent(
  eventRef: string,
  eventTitle: string,
  items: readonly Item<ArchiveItem>[],
  files: readonly Item<FileMaterial>[],
  decks: readonly Item<DeckMaterial>[],
  takes: readonly Take[],
  codes?: ReadonlyMap<string, string>,
  whoOf: WhoOf = NOBODY,
  standaloneRecaps: readonly PlazaWork[] = [],
): { readonly materials: ShowcaseMaterial[]; readonly recordings: number; readonly uniqueCount: number } {
  const out: ShowcaseMaterial[] = [];
  const takeRefs = new Set<string>();
  const eventHref = `/events/${recordSlug(eventRef, eventTitle, codes)}`;

  const evItems = items
    .filter((it) => it.body.event === eventRef)
    .sort((a, b) => b.at - a.at || (ref(a.by, a.key) < ref(b.by, b.key) ? -1 : 1));

  const titleByTake = new Map<string, string>();
  for (const it of evItems) {
    if (!it.key.startsWith("tape-")) continue;
    const tKey = ref(it.by, it.key.slice(5));
    if (titleByTake.has(tKey)) continue;
    const cleaned = cleanRecordingTitle(it.body.title);
    if (cleaned !== "") titleByTake.set(tKey, cleaned);
  }

  const evTakes = takes
    .filter((t) => t.body.event === eventRef)
    .map((t) => {
      const dur = takeDurationMs(t);
      const title = titleByTake.get(ref(t.by, t.key)) || t.body.title.trim() || "Recording";
      return { take: t, dur, title };
    })
    .sort((a, b) => {
      const aFull = isUncutFullTake(a.title, a.dur) ? 1 : 0;
      const bFull = isUncutFullTake(b.title, b.dur) ? 1 : 0;
      if (aFull !== bFull) return aFull - bFull;
      return a.take.at - b.take.at || (ref(a.take.by, a.take.key) < ref(b.take.by, b.take.key) ? -1 : 1);
    });

  for (const { take, dur, title } of evTakes) {
    takeRefs.add(ref(take.by, take.key));
    out.push({
      id: ref(take.by, take.key),
      kind: "audio",
      title,
      meta: dur > 0 ? fmtDuration(dur) : "",
      href: eventHref,
      ...whoOn(whoOf(take.by)),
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
      ...whoOn(whoOf(d.by)),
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
      ...whoOn(whoOf(doc.by)),
    });
  }

  const seenLinks = new Set<string>();
  let extraItemCount = 0;

  for (const it of evItems) {
    if (it.key.startsWith("tape-") && takeRefs.has(ref(it.by, it.key.slice(5)))) continue;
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
        ...whoOn(whoOf(it.by)),
      });
    } else {
      const firstLine =
        (it.body.text ?? "")
          .split(/\r?\n/)
          .find((l) => l.trim() !== "")
          ?.trim() ?? "";
      out.push({
        id: ref(it.by, it.key),
        kind: it.body.kind === "note" ? "text" : it.body.kind,
        title: it.body.title.trim() || conciseRole(firstLine, ""),
        meta: "",
        href: eventHref,
        ...whoOn(whoOf(it.by)),
      });
    }
  }

  for (const recap of standaloneRecaps) {
    out.push({
      id: recap.id,
      kind: "text",
      title: recap.title.trim(),
      meta: "",
      href: recap.kind === "article" && recap.primaryPath ? recap.primaryPath : eventHref,
    });
  }

  const imgCount = files.filter((f) => f.body.event === eventRef && f.body.kind === "image").length;
  const videoCount = files.filter((f) => f.body.event === eventRef && f.body.kind === "video").length;
  const uniqueCount = imgCount + videoCount + evDocs.length + evDecks.length + evTakes.length + extraItemCount + standaloneRecaps.length;
  return { materials: out.slice(0, MATERIALS_MAX), recordings: evTakes.length, uniqueCount };
}

const HERO_PINS_MAX = 3;

const isPosterTitle = (title: string): boolean => /^(?:poster|海报|flyer|banner)\b/i.test(title.trim());

const stageFrameTier = (w: number, h: number): number => {
  if (w <= 0 || h <= 0 || w < h * 1.12) return 0;
  return w <= h * 1.52 ? 2 : 1;
};

function photosOfEvent(
  event: Happening,
  files: readonly Item<FileMaterial>[],
  decks: readonly Item<DeckMaterial>[] = [],
  preferredCover = "",
  whoOf: WhoOf = NOBODY,
  standaloneRecaps: readonly PlazaWork[] = [],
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
      ...whoOn(whoOf(img.by)),
    });
  }
  const realPhotos = out.length;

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
      ...whoOn(whoOf(deck.by)),
    });
  }

  const docCovers = files
    .filter((f) => {
      const c = f.body.cover;
      if (f.body.event !== event.ref || (f.body.kind !== "file" && f.body.kind !== "video") || !c || c.cid === "") return false;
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
      ...whoOn(whoOf(doc.by)),
    });
  }

  for (const recap of standaloneRecaps) {
    const cover = recap.cover;
    if (!cover?.cid || seenCids.has(cover.cid)) continue;
    const w = num(cover.w);
    const h = num(cover.h);
    if (w > 0 && h > 0 && w < h) continue;
    seenCids.add(cover.cid);
    const title = recap.title.trim();
    out.push({
      id: recap.id,
      cid: cover.cid,
      mime: cover.mime,
      url: "",
      w,
      h,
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

function choicesOf(shows: readonly Item<ShowChoice>[], offices: ReadonlySet<string>, city: CityView): Map<string, Item<ShowChoice>> {
  const newest = new Map<string, Item<ShowChoice>>();
  for (const s of shows) {
    if (s.key.startsWith(WORK_PREFIX) ? !coordinatorAt(city, s.by, s.at) : !offices.has(s.by)) continue;
    const had = newest.get(s.key);
    if (!had || s.at > had.at || (s.at === had.at && compareCid(s.cid, had.cid) > 0)) {
      newest.set(s.key, s);
    }
  }
  return newest;
}

function configOf(choices: ReadonlyMap<string, Item<ShowChoice>>): PlazaConfig {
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

interface EventVerdict {
  readonly explicit: ExplicitChoice;
  readonly pinned: boolean;
  readonly pinOrder: number;
}

function verdictOf(eventId: string, sKey: string, choices: ReadonlyMap<string, Item<ShowChoice>>): EventVerdict {
  const direct = choices.get(eventId);
  if (direct) {
    const { on, pin, order } = direct.body;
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
  codes?: ReadonlyMap<string, string>,
  city?: Pick<CityView, "did" | "label" | "seatDids">,
): PlazaEvent => {
  const initiators = resolveEventInitiators(e, city);
  const firstAccount = initiators.find((x): x is Extract<typeof x, { readonly kind: "account" }> => x.kind === "account");
  const primary = firstAccount?.did ?? "";
  const organizer =
    initiators
      .map((init) => (init.kind === "account" ? cardNames.get(init.did) || names.get(init.did) || "" : init.name))
      .find((label) => label !== "") ?? "";
  const group = e.body.src?.group?.trim() || e.body.src?.gid?.trim() || "";
  const residentHosted = initiators.some((x) => x.kind === "account");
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
    href: `/events/${recordSlug(e.ref, e.body.title, codes)}`,
    host: primary,
    ...(organizer ? { organizer } : {}),
    ...(group ? { group } : {}),
    residentHosted,
    ...(tags ? { tags } : {}),
  };
};

const isPublicEvent = (e: Happening): boolean => e.standing === "on" && e.body.scope !== "link";

function hiddenOf(calendar: readonly Happening[], choices: ReadonlyMap<string, Item<ShowChoice>>): PlazaHidden[] {
  const out: PlazaHidden[] = [];
  for (const e of calendar) {
    if (!isPublicEvent(e)) continue;
    const v = verdictOf(e.ref, seriesKeyOf({ title: e.body.title, series: e.body.src?.series }), choices).explicit;
    if (v === "hidden" || v === "series-hidden") out.push({ id: e.ref, series: v === "series-hidden" });
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const hasStarted = (e: { readonly start: number; readonly state: Pressed }, now: number): boolean =>
  e.state === "live" || e.state === "ended" || e.start <= now;

const coverSigOf = (e: ShowcaseEvent): string => {
  const first = e.photos[0];
  if (!first) return "";
  return first.cid ? `cid:${first.cid}` : first.url ? `url:${first.url}` : "";
};

const hasRichMedia = (e: ShowcaseEvent): boolean =>
  e.photos.length > 0 || (e.materials ?? []).some((m) => m.kind === "audio" || m.kind === "deck");

const inMaterialLibrary = (e: ShowcaseEvent): boolean =>
  e.realPhotos > 0 || e.count > 0 || (e.materials?.length ?? 0) > 0 || e.photos.some((p) => p.cid !== "" && !p.id.endsWith("#cover"));

function selectPresented(candidates: readonly ShowcaseEvent[], config: PlazaConfig, now: number): ReadonlySet<string> {
  const shownIds = new Set<string>();
  const usedSeries = new Set<string>();
  const usedCovers = new Set<string>();
  const rules: readonly PlazaRule[] = config.rules ?? DEFAULT_RULES;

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

  const hasArchiveVisual = (e: ShowcaseEvent): boolean =>
    e.realPhotos > 0 || e.photos.some((p) => p.cid !== "" && !p.id.endsWith("#cover"));

  const anyLibraryRich = shownIds.size > 0 || candidates.some((e) => hasStarted(e, now) && inMaterialLibrary(e) && hasRichMedia(e));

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

function eventsOf(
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
  whoOf: WhoOf = NOBODY,
  standaloneRecaps: readonly PlazaWork[] = [],
  city?: Pick<CityView, "did" | "label" | "seatDids">,
): ShowcaseEvent[] {
  const rules: readonly PlazaRule[] = config.rules ?? DEFAULT_RULES;
  const codes = recordCodeMap(calendar.map((e) => e.ref));
  const raw: ShowcaseEvent[] = [];
  const byEvent = <T extends { readonly body: { readonly event?: string } }>(records: readonly T[]) => {
    const result = new Map<string, T[]>();
    for (const record of records) {
      const event = record.body.event;
      if (!event) continue;
      const list = result.get(event);
      if (list) list.push(record);
      else result.set(event, [record]);
    }
    return (id: string) => result.get(id) ?? [];
  };
  const eventFiles = byEvent(files);
  const eventDecks = byEvent(decks);
  const eventTakes = byEvent(takes);
  const eventItems = byEvent(archive);
  const recapsByEvent = new Map<string, PlazaWork[]>();
  for (const r of standaloneRecaps) {
    if (!r.eventId) continue;
    const list = recapsByEvent.get(r.eventId);
    if (list) list.push(r);
    else recapsByEvent.set(r.eventId, [r]);
  }
  const eventRecaps = (id: string) => recapsByEvent.get(id) ?? [];

  for (const e of calendar) {
    if (!isPublicEvent(e)) continue;
    const chosenCover = choices.get(e.ref)?.body.cover ?? "";
    const evRecaps = eventRecaps(e.ref);
    const { photos, realPhotos } = photosOfEvent(e, eventFiles(e.ref), eventDecks(e.ref), chosenCover, whoOf, evRecaps);
    const { materials, recordings, uniqueCount } = materialsOfEvent(
      e.ref,
      e.body.title,
      eventItems(e.ref),
      eventFiles(e.ref),
      eventDecks(e.ref),
      eventTakes(e.ref),
      codes,
      whoOf,
      evRecaps,
    );
    if (photos.length === 0 && uniqueCount === 0) continue;
    const base = eventOf(e, names, cardNames, codes, city);
    const { explicit, pinned, pinOrder } = verdictOf(e.ref, base.seriesKey, choices);
    const { ruleId } = ruleMatchOf(base, rules);
    const searchText = buildEventSearchText(e, eventItems(e.ref), eventFiles(e.ref), eventDecks(e.ref), eventTakes(e.ref), evRecaps);
    const people = Math.max(e.seen.length, e.joined.length);
    raw.push({
      ...base,
      photos,
      ...(materials.length > 0 ? { materials } : {}),
      realPhotos,
      count: uniqueCount,
      ...(recordings > 0 ? { recordings } : {}),
      people,
      pinned,
      pinOrder,
      explicit,
      shown: false,
      ...(ruleId ? { ruleId } : {}),
      ...(searchText ? { searchText } : {}),
    });
  }

  const sorted = raw.sort((a, b) => {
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
  });

  const presented = selectPresented(sorted, config, now);
  return sorted.map((e) => (presented.has(e.id) ? { ...e, shown: true } : e));
}

function comingOf(
  calendar: readonly Happening[],
  now: number,
  choices: ReadonlyMap<string, Item<ShowChoice>> = new Map(),
  names: ReadonlyMap<string, string> = new Map(),
  cardNames: ReadonlyMap<string, string> = new Map(),
  city?: Pick<CityView, "did" | "label" | "seatDids">,
): PlazaEvent[] {
  const hour = 3_600_000;
  const codes = recordCodeMap(calendar.map((e) => e.ref));
  return calendar
    .filter((e) => {
      if (!isPublicEvent(e) || e.body.end < now) return false;
      if (e.body.state !== "live" && e.body.end - e.body.start > 36 * hour && now >= e.body.start + 12 * hour) return false;
      return true;
    })
    .map((e) => eventOf(e, names, cardNames, codes, city))
    .filter((e) => {
      const v = verdictOf(e.id, e.seriesKey, choices).explicit;
      return v !== "hidden" && v !== "series-hidden";
    })
    .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
}

const STARTER_LINE = /^(hello,?\s+and\s+welcome\b|about\s*$)/i;

function pageRoleOf(text: string | undefined): string {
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

function residentsOf(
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

function stableRows<T>(before: readonly T[], after: readonly T[], key: (row: T) => string): readonly T[] {
  const rows = new Map(before.map((row) => [key(row), row]));
  const next = after.map((row) => {
    const previous = rows.get(key(row));
    return previous === undefined ? row : keepSame(previous, row);
  });
  return next.length === before.length && next.every((row, i) => row === before[i]) ? before : next;
}

function kept(was: Plaza, next: Plaza): Plaza {
  if (was === next) return was;
  const seatDids = next.seatDids !== undefined ? (keepSame(was.seatDids, next.seatDids) ?? next.seatDids) : undefined;
  const plaza: Plaza = {
    ...next,
    ...(seatDids !== undefined ? { seatDids } : {}),
    city: keepSame(was.city, next.city),
    config: keepSame(was.config, next.config),
    coming: keepSame(was.coming, next.coming),
    events: stableRows(was.events, next.events, (e) => e.id),
    works: stableRows<PlazaWork>(was.works ?? [], next.works ?? [], (w) => w.id),
    residents: stableRows(was.residents, next.residents, (r) => r.did),
    hidden: keepSame(was.hidden ?? [], next.hidden ?? []),
  };
  return Boolean(plaza.syncing) === Boolean(was.syncing) && (Object.keys(plaza) as (keyof Plaza)[]).every((k) => plaza[k] === was[k])
    ? was
    : plaza;
}

export function plazaOf(ctx: Ctx, Shows: RecordType<ShowChoice>): PlazaModel {
  const cityDid = ctx.city.now().did;
  const sharedCalendar = domainCalendarOf(ctx["domain.events"]);
  const calendarSource = sharedCalendar ?? cell<DomainCalendarSnap>({ ready: true, happenings: [] });
  const sharedArchive = domainArchiveOf(ctx["domain.archive"]);
  const archiveSource = sharedArchive ?? cell<ArchiveDomainSnap | undefined>(undefined);
  const slice = ctx.projections.register(
    plazaUnit(cityDid, Shows, {
      includeEvents: sharedCalendar === undefined,
      includeArchive: sharedArchive === undefined,
    }),
  );
  void ctx.city.refresh().catch(() => undefined);

  let disposed = false;
  const barrierStops = new Set<() => void>();
  ctx.effect(
    () => () => {
      disposed = true;
      for (const stop of barrierStops) stop();
      barrierStops.clear();
    },
    "plaza.barriers",
  );

  const waitSourceReady = async <T>(source: Source<T>, isReady: (value: T) => boolean): Promise<void> => {
    if (disposed || isReady(source.getSnapshot())) return;
    await new Promise<void>((resolve) => {
      if (disposed || isReady(source.getSnapshot())) {
        resolve();
        return;
      }
      const finish = (): void => {
        barrierStops.delete(finish);
        stop();
        resolve();
      };
      const stop = source.subscribe(() => {
        if (disposed || isReady(source.getSnapshot())) finish();
      });
      barrierStops.add(finish);
    });
  };

  const readyAll = async (): Promise<void> => {
    await Promise.all([
      localReady(slice),
      sharedCalendar ? waitSourceReady(sharedCalendar, (c) => c.ready) : Promise.resolve(),
      sharedArchive ? waitSourceReady(sharedArchive, (a) => a.read) : Promise.resolve(),
    ]);
  };

  let choices: ReadonlyMap<string, Item<ShowChoice>> = new Map();
  let offices: ReadonlySet<string> = new Set();

  const plaza = deriveKept(
    EMPTY,
    [slice, slice.status, ctx.city.source, calendarSource, archiveSource],
    (last, data, status, city, cal, arc): Plaza => {
      if (!status.ready || (sharedCalendar !== undefined && !cal.ready) || (sharedArchive !== undefined && !arc?.read)) return last;
      const now = ctx.clock.now();
      const calendar = sharedCalendar ? cal.happenings : data.calendar(city);
      const visibleCalendar = calendar.filter((e) => !e.binned && (e.body.scope !== "polis" || city.resident));
      const siteRouting = data.routing(city);
      const domainArc = sharedArchive && arc ? projectDomainArchive(arc, city, data.links, siteRouting) : undefined;
      const calHint = sharedCalendar ? cal : { ready: true, happenings: calendar };
      const archive = domainArc ? domainArc.archive : data.archive(city, calHint);
      const files = domainArc ? domainArc.files : data.files(city, calHint);
      const decks = domainArc ? domainArc.decks : data.decks(city, calHint);
      const takes = domainArc ? domainArc.takes : data.takes(city, calHint);
      offices = new Set([...city.holders.curator, ...city.holders.coordinator]);
      const activeChoices = choicesOf(data.shows, offices, city);
      choices = activeChoices;
      const config = configOf(activeChoices);

      const cardNames = new Map<string, string>();
      for (const c of [...data.cards].sort((a, b) => b.at - a.at)) {
        const did = data.links.did(c.by);
        const n = c.body.name.trim();
        if (n && !cardNames.has(did)) cardNames.set(did, n);
      }

      const whoOf = (by: string): string => {
        const did = resolveCityDid(city, data.links.did(by));
        if (did === city.did) return "";
        return cardNames.get(did) || prettyHandle(data.names.get(did) ?? "");
      };

      const takeKeySet = new Set(takes.map((t) => t.key));
      const nonDupArchiveCount = archive.filter((it) => !(it.key.startsWith("tape-") && takeKeySet.has(it.key.slice(5)))).length;

      const works = domainArc?.works ?? data.works(city, calHint, files, decks);
      const deckRefSet = new Set(decks.map((d) => ref(d.by, d.key)));
      const standaloneRecaps = works.filter((w) => (w.kind === "recap" || w.kind === "article") && !deckRefSet.has(w.id));
      const publicHeldOrNear = visibleCalendar.filter((e) => isPublicEvent(e) && e.body.start <= now + 21 * 86_400_000);
      const residents = residentsOf(data.cards, data.names, data.links, city, data.indexes, data.pages);
      const residentCount = Math.max(city.residents.length, residents.length);
      const citySummary: PlazaCity = {
        id: city.did,
        name: displayCityName(data.cityName, city.label),
        count: residentCount,
        eventsTotal: publicHeldOrNear.length,
        worksTotal: nonDupArchiveCount + files.length + decks.length + takes.length + standaloneRecaps.length + residents.length,
      };

      const events = eventsOf(
        visibleCalendar,
        archive,
        files,
        activeChoices,
        config,
        now,
        decks,
        takes,
        data.names,
        cardNames,
        whoOf,
        standaloneRecaps,
        city,
      );
      return {
        loaded: true,
        ...(status.syncing ? { syncing: true } : {}),
        ...(city.seatDids ? { seatDids: city.seatDids } : {}),
        city: citySummary,
        config,
        coming: comingOf(visibleCalendar, now, activeChoices, data.names, cardNames, city),
        events,
        works: visibleWorks(works, events, config.mode === "manual").map((work) =>
          activeChoices.get(WORK_PREFIX + work.blockId)?.body.on ? { ...work, starred: true } : work,
        ),
        residents,
        mine: city.me !== undefined && offices.has(city.me),
        hidden: hiddenOf(visibleCalendar, activeChoices),
      };
    },
    kept,
  );

  async function ensureOffice(): Promise<string | undefined> {
    await readyAll();
    plaza.getSnapshot();
    const me = ctx.city.source.getSnapshot().me;
    if (me === undefined || !offices.has(me)) return undefined;
    return ctx.city.source.getSnapshot().did;
  }

  async function setVisibility(id: string, on: boolean, hideSeries: boolean): Promise<void> {
    const to = await ensureOffice();
    if (!to) return;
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
  }

  async function setPin(id: string, on: boolean): Promise<void> {
    const to = await ensureOffice();
    if (!to) return;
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
  }

  async function reorderPin(id: string, dir: -1 | 1): Promise<boolean> {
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
  }

  async function writeCover(id: string, cover: string): Promise<void> {
    const to = await ensureOffice();
    if (!to) return;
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
  }

  async function updateConfig(patch: Partial<PlazaConfig>): Promise<PlazaConfig> {
    const to = await ensureOffice();
    const current = configOf(choices);
    if (!to) return current;
    const next: PlazaConfig = { ...current, ...patch };
    await Shows.put(ctx.store, { key: CONFIG_KEY, to, body: next });
    await localReady(slice);
    return next;
  }

  const commands = plazaCommands({
    async readPlaza(): Promise<Plaza> {
      await readyAll();
      return plaza.getSnapshot();
    },
    now: () => ctx.clock.now(),
    curateCity: ensureOffice,
    isClosed: () => ctx.city.source.getSnapshot().closed !== undefined,
    canStar() {
      const city = ctx.city.source.getSnapshot();
      return city.me !== undefined && city.holders.coordinator.includes(city.me);
    },
    async setStar(blockId, on) {
      await Shows.put(ctx.store, { key: WORK_PREFIX + blockId, to: cityDid, body: { on } });
      await localReady(slice);
    },
    setVisibility,
    setPin,
    reorderPin: async (id, dir) => ({ moved: await reorderPin(id, dir) }),
    setCover: writeCover,
    updateConfig,
  });

  const previewCache = new Map<string, Promise<PlazaArticlePreview | null>>();
  const readArticlePreview = ctx.files
    ? (cid: string): Promise<PlazaArticlePreview | null> => {
        if (!cid) return Promise.resolve(null);
        const cached = previewCache.get(cid);
        if (cached) {
          previewCache.delete(cid);
          previewCache.set(cid, cached);
          return cached;
        }
        const files = ctx.files;
        if (!files) return Promise.resolve(null);
        const pending = files
          .read(cid)
          .then((bytes) => {
            if (!bytes) {
              previewCache.delete(cid);
              return null;
            }
            return parseArticlePreview(bytes);
          })
          .catch(() => {
            previewCache.delete(cid);
            return null;
          });
        previewCache.set(cid, pending);
        while (previewCache.size > MAX_PREVIEW_CACHE) {
          const oldest = previewCache.keys().next().value;
          if (oldest === undefined) break;
          previewCache.delete(oldest);
        }
        return pending;
      }
    : undefined;

  const articleCache = new Map<string, Promise<Manuscript | null>>();
  const readArticle = ctx.files
    ? (cid: string, maxPages?: number): Promise<Manuscript | null> => {
        if (!cid) return Promise.resolve(null);
        const cacheKey = `${cid}:${maxPages ?? ""}`;
        const cached = articleCache.get(cacheKey);
        if (cached) {
          articleCache.delete(cacheKey);
          articleCache.set(cacheKey, cached);
          return cached;
        }
        const files = ctx.files;
        if (!files) return Promise.resolve(null);
        const pending = files
          .read(cid)
          .then((bytes) => {
            if (!bytes) {
              articleCache.delete(cacheKey);
              return null;
            }
            const parsed = parseArticleManuscript(bytes, maxPages && maxPages > 0 ? maxPages : Number.POSITIVE_INFINITY);
            if (!parsed) articleCache.delete(cacheKey);
            return parsed;
          })
          .catch(() => {
            articleCache.delete(cacheKey);
            return null;
          });
        articleCache.set(cacheKey, pending);
        while (articleCache.size > MAX_ARTICLE_CACHE) {
          const oldest = articleCache.keys().next().value;
          if (oldest === undefined) break;
          articleCache.delete(oldest);
        }
        return pending;
      }
    : undefined;

  const readSlideBytes = ctx.files
    ? async (cid: string): Promise<Uint8Array | null> => {
        if (!cid || !ctx.files) return null;
        try {
          return (await ctx.files.read(cid)) ?? null;
        } catch {
          return null;
        }
      }
    : undefined;

  return {
    sources: { plaza },
    commands,
    ...(readArticlePreview ? { readArticlePreview } : {}),
    ...(readArticle ? { readArticle } : {}),
    ...(readSlideBytes ? { readSlideBytes } : {}),
  };
}
