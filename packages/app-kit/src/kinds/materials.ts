import { type CityView, resolveCityDid } from "@pol/contract/city";
import type { Paths } from "@pol/contract/projection";
import { compareCid, EMPTY_PATHS, entriesOf, latest, retractPath, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { type Item, record } from "../record.ts";
import { type Infer, s } from "../schema.ts";
import {
  ARCHIVE_TEXT_LIMIT,
  ArchiveCatalog,
  ArchiveChannels,
  ArchiveCredits,
  type ArchivePublication,
  type ArchiveTextKind,
  type ArticleWorkKind,
  archiveArticlesFromHeld,
  archiveCreditsOf,
  archiveCreditUpdates,
  archiveDecksFromHeld,
  archiveFilesFromHeld,
  archiveFromHeld,
  archiveItems,
  articleWorkGroupKey,
  articleWorkKind,
  blobSchema,
  CollectionChange,
  catalogCredits,
  classifyArchiveTextItem,
  type DeckArticle,
  DeckArticles,
  DeckFlips,
  type DeckMaterial,
  DeckMaterials,
  FileMaterials,
  Hidden,
  isArchiveText,
  Marks,
  Materials,
  resolveArchiveChannels,
} from "./archive.ts";
import {
  CREATOR_ROLE_LABELS,
  type Creator,
  type CreatorCredits,
  isCitySelfCredit,
  isCreatorDid,
  normalizeLegacyCompilerRole,
  sanitizeCreatorCredits,
  withoutCityCreators,
} from "./creator.ts";
import {
  calendarFromHeld,
  coordinatorAt,
  type DomainCalendarSnap,
  type Happening,
  ref,
  resolveEventPerformers,
  SourceAccounts,
  seasonRefsFromHeld,
} from "./events.ts";
import { formatLiveReportSummary, LIVE_PACK_TYPE, type LiveReport, LiveReports, liveReportArchiveKey } from "./live.ts";
import { cleanManuscript, type Manuscript } from "./manuscript.ts";
import { recapBlockId, resolveRecapCredits } from "./recap.ts";
import { SpaceItems } from "./spaces.ts";
import {
  defaultVenueReelTitle,
  fromUtf8,
  type Reel,
  type ReelState,
  Reels,
  type Take,
  Takes,
  type TranscriptFile,
  type TranscriptSeg,
  translationLang,
  turnsForDeck,
} from "./tape.ts";
import { isStandIn, linksOf, parseHeld, type V02Archive, v02FromHeld } from "./v02.ts";

/** Supported Archive material kinds exposed to studio pickers. */
export type MaterialKind = "image" | "video" | "audio" | "text" | "link" | "file";

/** Domain work classification across Replay, Recap, Article, Transcript, and base materials. */
export type MaterialWorkKind = "replay" | "recap" | "article" | "transcript" | "photo" | "video" | "audio" | "link" | "file" | "text";

/** Provenance bucket: public City Archive item or the resident's own private Archive item. */
export type MaterialSource = "archive" | "private";

/** Timestamped speaker quote extracted from a `tape/take` recording and optional transcript. */
export interface TapeQuote {
  readonly timeMs: number;
  readonly timeLabel: string;
  readonly speaker: string;
  readonly text: string;
  readonly marked: boolean;
}

/** One slide bundle or asset file referenced by an Illustrated Deck (`arc/deck`). */
export interface DeckSlideFile {
  readonly cid: string;
  readonly type: string;
  readonly size: number;
  readonly name?: string;
}

/** Timestamped slide page turn (`t` in ms, 1-based `page`). */
export interface DeckFlipPoint {
  readonly t: number;
  readonly page: number;
}

/** Language-keyed reference to a folded `arc/article` JSON file on an Illustrated Deck or standalone Article. */
export interface DeckArticleRef extends CreatorCredits {
  readonly by?: string;
  readonly key?: string;
  readonly at?: number;
  readonly publishedAt?: number;
  readonly title?: string;
  readonly about?: string;
  readonly creditsCleared?: true;
  readonly lang: string;
  readonly cid: string;
  readonly size: number;
}

/** Folded Replay (`arc/deck`) metadata attached to an `ArchiveMaterialItem` (`kind: "file"`, `workKind: "replay"`). */
export interface DeckMaterialMeta {
  readonly key: string;
  readonly pages: number;
  readonly files: readonly DeckSlideFile[];
  readonly takeRef?: string;
  readonly flips?: readonly DeckFlipPoint[];
  readonly flipEnd?: number;
  readonly articles: readonly DeckArticleRef[];
  readonly pairedRecapId?: string;
}

/** Cover image descriptor on a standalone `Recap` or `Article` material item. */
export interface ArticleMaterialCover {
  readonly cid: string;
  readonly type: string;
  readonly size: number;
  readonly w?: number;
  readonly h?: number;
  readonly name?: string;
}

/** Companion inline photo descriptor resolved from `arc/article.body.from` (`arc/file` image records). */
export interface ArticleMaterialPhoto {
  readonly key: string;
  readonly ref?: string;
  readonly cid: string;
  readonly type: string;
  readonly size: number;
  readonly name?: string;
}

/** Folded standalone `Recap` or `Article` (`arc/article` or legacy `publication`) metadata on an `ArchiveMaterialItem`. */
export interface ArticleMaterialMeta {
  readonly workKey: string;
  readonly kind: ArticleWorkKind;
  readonly hidden?: true;
  readonly articles: readonly DeckArticleRef[];
  readonly deckRef?: string;
  readonly deckKey?: string;
  readonly pages: number;
  readonly slides?: DeckSlideFile;
  readonly cover?: ArticleMaterialCover;
  readonly photos?: readonly ArticleMaterialPhoto[];
  readonly from?: readonly string[];
  readonly legacyPublication?: ArchivePublication;
}

/** Timestamped paragraph inside an Illustrated Deck's `arc/article` payload. */
export interface DeckArticlePara {
  readonly t: number;
  readonly text: string;
}

/** Slide-aligned section inside an Illustrated Deck's `arc/article` payload. */
export interface DeckArticleSection {
  readonly slide: number;
  readonly t: number;
  readonly title?: string;
  readonly paragraphs: readonly DeckArticlePara[];
}

/** Parsed `arc/article` JSON payload for an Illustrated Deck. */
export interface DeckArticleContent {
  readonly lang: string;
  readonly manuscript?: Manuscript;
  readonly title?: string;
  readonly subtitle?: string;
  readonly lead?: string;
  readonly sections: readonly DeckArticleSection[];
}

/** Structured chapter built from an Illustrated Deck's article, page flips, transcript, or slides. */
export interface DeckChapter {
  readonly index: number;
  readonly slide: number;
  readonly timeMs: number;
  readonly timeLabel: string;
  readonly heading: string;
  readonly paragraphs: readonly string[];
  readonly quote?: string;
}

/** Input payload for deterministic Illustrated Deck chapter extraction. */
export interface BuildDeckChaptersInput {
  readonly title: string;
  readonly about?: string;
  readonly pages: number;
  readonly article?: DeckArticleContent;
  readonly flips?: readonly DeckFlipPoint[];
  readonly flipEnd?: number;
  readonly take?: Take;
  readonly transcript?: TranscriptFile;
  readonly slideTexts?: ReadonlyMap<number, string>;
}

/** An Archive event or topic channel for filtering materials. */
export interface MaterialChannel extends CreatorCredits {
  readonly id: string;
  readonly kind: "event" | "topic";
  readonly public?: boolean;
  readonly title: string;
  readonly at: number;
  readonly tz?: string;
  readonly tags?: readonly string[];
}

/** Unified Archive material item folded from public or author-private `arc/*` and `tape/take` records. */
export interface ArchiveMaterialItem extends CreatorCredits {
  readonly creditsCleared?: true;
  readonly manuscriptPhotoId?: string;
  readonly origin?: { readonly by: string; readonly key: string; readonly type: string; readonly blockRef: string };
  readonly sourceEvent?: string;
  readonly from?: readonly string[];
  readonly id: string;
  readonly ref: string;
  readonly source: MaterialSource;
  readonly kind: MaterialKind;
  readonly workKind: MaterialWorkKind;
  readonly textKind?: ArchiveTextKind;
  readonly publication?: ArchivePublication;
  readonly title: string;
  readonly excerpt: string;
  readonly fullText?: string;
  readonly url?: string;
  readonly cid?: string;
  readonly mime?: string;
  readonly size?: number;
  readonly fileCid?: string;
  readonly fileMime?: string;
  readonly posterCid?: string;
  readonly posterMime?: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
  readonly authorDid?: string;
  readonly authorNameOverride?: string;
  readonly channelRef?: string;
  readonly channelTitle?: string;
  readonly eventRef?: string;
  readonly eventTitle?: string;
  readonly eventStart?: number;
  readonly eventTz?: string;
  readonly topicRefs?: readonly string[];
  readonly topicTitles?: readonly string[];
  readonly tags: readonly string[];
  readonly at: number;
  readonly tapeKey?: string;
  readonly tapeDurationMs?: number;
  readonly tapeTextCid?: string;
  readonly tapeWave?: string;
  readonly inlineQuotes?: readonly TapeQuote[];
  readonly reelState?: ReelState;
  readonly spaceRef?: string;
  readonly spaceName?: string;
  readonly deck?: DeckMaterialMeta;
  readonly article?: ArticleMaterialMeta;
}

/** Returns true when an Archive material item carries Replay deck metadata (`arc/deck`). */
export function isDeckMaterial(item: Pick<ArchiveMaterialItem, "deck">): boolean {
  return item.deck !== undefined;
}

/** Returns true when an Archive material item is a `Replay` (`arc/deck`). */
export function isReplayMaterial(item: Pick<ArchiveMaterialItem, "workKind" | "deck">): boolean {
  return item.workKind === "replay" || item.deck !== undefined;
}

/** Returns true when an Archive material item is a `Recap`. */
export function isRecapMaterial(item: Pick<ArchiveMaterialItem, "workKind">): boolean {
  return item.workKind === "recap";
}

/** Returns true when an Archive material item is an `Article`. */
export function isArticleMaterial(item: Pick<ArchiveMaterialItem, "workKind">): boolean {
  return item.workKind === "article";
}

/** Resolves the canonical `MaterialWorkKind` of an Archive material item or partial mock fixture. */
export function materialWorkKind(
  item: Pick<ArchiveMaterialItem, "kind" | "textKind" | "publication" | "eventRef" | "deck" | "article"> & {
    readonly workKind?: MaterialWorkKind;
  },
): MaterialWorkKind {
  if (item.workKind) return item.workKind;
  if (item.deck) return "replay";
  if (item.article) return item.article.kind;
  if (item.publication) return item.eventRef ? "recap" : "article";
  if (item.textKind === "transcript") return "transcript";
  if (item.kind === "image") return "photo";
  return item.kind;
}

export const ARCHIVE_EVENT_MATERIAL_ORDER = [
  "recap",
  "deck",
  "article",
  "audio",
  "video",
  "file",
  "post",
  "link",
  "transcript",
  "questions",
  "text",
  "image",
] as const;

export type ArchiveEventMaterialKind = (typeof ARCHIVE_EVENT_MATERIAL_ORDER)[number];

const ARCHIVE_EVENT_MATERIAL_RANK: Readonly<Record<ArchiveEventMaterialKind, number>> = {
  recap: 0,
  deck: 1,
  article: 2,
  audio: 3,
  video: 4,
  file: 5,
  post: 6,
  link: 7,
  transcript: 8,
  questions: 9,
  text: 10,
  image: 11,
};

export function archiveEventMaterialRank(kind: ArchiveEventMaterialKind): number {
  return ARCHIVE_EVENT_MATERIAL_RANK[kind];
}

export interface ArchiveEventSortable {
  readonly kind: ArchiveEventMaterialKind;
  readonly at: number;
  readonly addedAt?: number | undefined;
  readonly id: string;
}

export function compareArchiveEventMaterials(a: ArchiveEventSortable, b: ArchiveEventSortable): number {
  return (
    ARCHIVE_EVENT_MATERIAL_RANK[a.kind] - ARCHIVE_EVENT_MATERIAL_RANK[b.kind] ||
    (b.addedAt ?? b.at) - (a.addedAt ?? a.at) ||
    a.id.localeCompare(b.id)
  );
}

export function archiveMaterialEventKind(
  item: Pick<
    ArchiveMaterialItem,
    "kind" | "textKind" | "publication" | "eventRef" | "deck" | "article" | "reelState" | "tapeTextCid" | "origin"
  > & {
    readonly workKind?: MaterialWorkKind;
  },
): ArchiveEventMaterialKind {
  const wk = materialWorkKind(item);
  if (wk === "recap") return "recap";
  if (wk === "replay" || item.deck !== undefined || (item.kind === "audio" && !item.reelState && Boolean(item.tapeTextCid))) {
    return "deck";
  }
  if (wk === "article") return "article";
  if (wk === "audio" || item.kind === "audio") return "audio";
  if (wk === "video" || item.kind === "video") return "video";
  if (item.origin?.type === "post/note") return "post";
  if (wk === "file" || item.kind === "file") return "file";
  if (wk === "link" || item.kind === "link") return "link";
  if (wk === "transcript" || item.textKind === "transcript") return "transcript";
  if (item.textKind === "questions") return "questions";
  if (wk === "photo" || item.kind === "image") return "image";
  return "text";
}

/** City-resolved Archive material collections for a specific `CityView`. */
export interface ArchiveMaterialsResolved {
  readonly channels: readonly MaterialChannel[];
  readonly archiveMaterials: readonly ArchiveMaterialItem[];
  readonly ownPrivateMaterials: readonly ArchiveMaterialItem[];
  readonly ownHiddenMaterials: readonly ArchiveMaterialItem[];
  readonly takesByItemId: ReadonlyMap<string, Take>;
  readonly reelsByItemId: ReadonlyMap<string, Reel>;
}

/** Pure projection view returned by `archiveMaterialsUnit`. */
export interface ArchiveMaterialsFolded {
  readonly resolve: (
    city: CityView,
    sharedCalendar?: DomainCalendarSnap,
    options?: { readonly publicOnly?: boolean },
  ) => ArchiveMaterialsResolved;
}

const ArcConnectBody = s.object({
  chan: s.string(600),
  to: s.string(600),
  off: s.optional(s.boolean()),
});
export const ArcConnects = record("arc/connect", ArcConnectBody);

const ArcPicBody = s.object({
  cid: s.string(200),
  type: s.string(80),
  size: s.int(),
  w: s.int(),
  h: s.int(),
  blob: s.optional(blobSchema),
});
type ArcPicVal = Infer<typeof ArcPicBody>;
const isValidCoverPic = (pic: ArcPicVal | undefined): pic is ArcPicVal =>
  pic !== undefined && pic.cid.length > 0 && pic.type.startsWith("image/") && pic.size > 0 && pic.w > 0 && pic.h > 0;

const catalogTags = (catalog?: ArchiveCatalog) => catalog?.keywords ?? catalog?.entries.flatMap((e) => e.keywords) ?? [];
const ArcEditBody = s.object({
  catalog: s.optional(ArchiveCatalog),
  collection: s.optional(CollectionChange),
  title: s.optional(s.string(120)),
  body: s.optional(s.string(ARCHIVE_TEXT_LIMIT)),
  desc: s.optional(s.string(400)),
  site: s.optional(s.string(80)),
  pic: s.optional(ArcPicBody),
  bare: s.optional(s.boolean()),
});
type ArcEditVal = Infer<typeof ArcEditBody>;
interface ItemEdit {
  readonly catalog?: ArchiveCatalog;
  readonly title?: string;
  readonly body?: string;
  readonly desc?: string;
  readonly pic?: ArcPicVal | null;
  readonly picAt?: number;
}
const ArcEdits = record("arc/edit", ArcEditBody);

const ArcSharerBody = s.object({
  sharer: s.object({
    by: s.optional(s.string(600)),
    who: s.optional(s.string(40)),
    url: s.optional(s.string(500)),
  }),
});
const ArcSharers = record("arc/sharer", ArcSharerBody);

const visibleEvent = (ev: Happening, city: CityView): boolean =>
  ev.standing === "on" && !ev.binned && ev.body.scope !== "link" && (ev.body.scope !== "polis" || city.resident);

export function archivePublicPlacements(
  held: readonly HeldRecord[],
  city: CityView,
  happenings: readonly Happening[],
  here: (source: string) => string = (ref) => ref,
) {
  const events = new Map(happenings.filter((e) => e.standing === "on" && !e.binned).map((e) => [e.ref, e]));
  const residents = new Set(city.residents);
  const coordinators = new Set(city.holders.coordinator);
  const reviewers = new Set([...coordinators, ...city.holders.curator]);
  const v02Links = linksOf(held, city.did);
  const local = (who: string) => {
    const resolved = resolveCityDid(city, v02Links.did(who));
    return (
      who === city.did ||
      isStandIn(who) ||
      residents.has(who) ||
      coordinators.has(who) ||
      residents.has(resolved) ||
      coordinators.has(resolved)
    );
  };
  const hosts = (e: Happening, who: string) => (e.hosts ?? (e.host === city.did ? [] : [e.host])).includes(who);
  const mayPlace = (e: Happening, who: string) =>
    local(who) || hosts(e, who) || (e.approved ?? e.joined).includes(who) || e.seen.includes(who);
  type Placement = { event: Happening; by: string; off: boolean };
  const placements = new Map<string, Placement[]>();
  const order = (a: { at: number; cid: string }, b: { at: number; cid: string }) => a.at - b.at || compareCid(a.cid, b.cid);
  for (const c of parseHeld(held, ArcConnects, city.did).sort(order)) {
    const event = events.get(here(c.body.chan));
    if (!event || c.pending || (!c.body.off && !mayPlace(event, c.by))) continue;
    const target = here(c.body.to);
    const rows = placements.get(target) ?? [];
    rows.push({ event, by: c.by, off: c.body.off === true });
    placements.set(target, rows);
  }
  const marks = [
    ...parseHeld(held, Marks, city.did).map((m) => ({ ...m, to: m.body.to, hide: false })),
    ...parseHeld(held, Hidden, city.did).map((m) => ({ ...m, to: "hide" as const, hide: true })),
  ];
  const byRef = new Map<string, typeof marks>();
  for (const m of marks) {
    if (m.pending && m.to === "open") continue;
    const key = here(m.key);
    const rows = byRef.get(key) ?? [];
    rows.push(m);
    byRef.set(key, rows);
  }
  return (by: string, refs: readonly string[], event?: string, type?: string) => {
    const keys = [...new Set(refs.map(here))];
    const homes = new Map<string, { event: Happening; by: string; own: boolean }>();
    const direct = event && events.get(here(event));
    if (direct && mayPlace(direct, by)) homes.set(direct.ref, { event: direct, by, own: true });
    for (const key of keys) {
      for (const p of placements.get(key) ?? []) {
        const prior = homes.get(p.event.ref);
        if (p.off) {
          if (prior && (prior.by === p.by || p.event.host === p.by)) homes.delete(p.event.ref);
        } else if (prior) {
          if (p.by === by) prior.own = true;
        } else homes.set(p.event.ref, { event: p.event, by: p.by, own: p.by === by });
      }
    }
    const reel = type === Reels.type;
    const allowedEvents = [...homes.values()].filter((p) => p.own || local(by)).map((p) => p.event);
    const host = (who: string) => allowedEvents.some((e) => hosts(e, who));
    let approved = local(by) || host(by) || (reel && reviewers.has(by));
    let open = true;
    let personal = false;
    for (const m of keys.flatMap((key) => byRef.get(key) ?? []).sort(order)) {
      if (m.by === by && (m.to === "mine" || m.to === "open")) personal = m.to === "mine";
      if (m.to === "mine") continue;
      const review = coordinators.has(m.by) || (m.to !== "drop" && (host(m.by) || ((reel || m.hide) && reviewers.has(m.by))));
      if (m.by !== by && !review) continue;
      if (m.by !== by && review && (local(by) || type === "post/note" || allowedEvents.length)) approved = true;
      open = m.to === "open";
    }
    return open && approved && !personal ? allowedEvents : undefined;
  };
}

export function archivePublicAccess(...args: Parameters<typeof archivePublicPlacements>) {
  const placements = archivePublicPlacements(...args);
  return (...record: Parameters<typeof placements>): boolean => placements(...record) !== undefined;
}

function isRelevantType(type: string, includeEvents: boolean): boolean {
  if (
    type.startsWith("arc/") ||
    type === "tape/take" ||
    type === "tape/reel" ||
    type === "space/item" ||
    type === "live/report" ||
    type === "v02/link" ||
    type.startsWith("v02-arc/") ||
    type.startsWith("v02-tape/")
  ) {
    return true;
  }
  if (!includeEvents) return false;
  return type.startsWith("ev/") || type === "sola/auto" || type === SourceAccounts.type || type.startsWith("v02-ev/");
}

function cleanTagList(lists: readonly (readonly string[] | undefined)[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    if (!list) continue;
    for (const raw of list) {
      const clean = raw.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

/** Formats milliseconds into `MM:SS` clock text. */
export function formatMaterialClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const sRem = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(sRem).padStart(2, "0")}`;
}

/** Formats an epoch timestamp into a `YYYY-MM-DD` calendar key in `tz` (falling back to UTC). */
export function materialDayKey(ms: number, tz?: string): string {
  if (!Number.isFinite(ms)) return "";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: tz || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(ms);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(ms);
  }
}

/** Extracts speaker-attributed quotes from a `tape/take` and an optional parsed `TranscriptFile`. */
export function extractTapeQuotes(take: Take, transcript?: TranscriptFile): readonly TapeQuote[] {
  const speakerNames = new Map<string, string>();
  for (const sp of take.body.speakers ?? []) {
    if (sp.name.trim()) speakerNames.set(sp.sp, sp.name.trim());
  }
  const marks = take.body.marks ?? [];
  const quotes: TapeQuote[] = [];
  const seenKeys = new Set<string>();

  if (transcript && transcript.segs.length > 0) {
    for (const mark of marks) {
      let best = transcript.segs[0];
      let bestDist = Number.POSITIVE_INFINITY;
      for (const seg of transcript.segs) {
        const dist = Math.abs(seg.t - mark.at);
        if (dist < bestDist && seg.text.trim()) {
          best = seg;
          bestDist = dist;
        }
      }
      if (best && bestDist <= 30_000 && best.text.trim()) {
        const k = `${best.t}:${best.text.trim()}`;
        if (!seenKeys.has(k)) {
          seenKeys.add(k);
          quotes.push({
            timeMs: best.t,
            timeLabel: formatMaterialClock(best.t),
            speaker: speakerNames.get(best.sp) ?? (best.sp || "讲者"),
            text: mark.text?.trim() ? `${best.text.trim()}（${mark.text.trim()}）` : best.text.trim(),
            marked: true,
          });
        }
      } else if (mark.text?.trim()) {
        const k = `mark:${mark.at}:${mark.text.trim()}`;
        if (!seenKeys.has(k)) {
          seenKeys.add(k);
          quotes.push({
            timeMs: mark.at,
            timeLabel: formatMaterialClock(mark.at),
            speaker: "重点标记",
            text: mark.text.trim(),
            marked: true,
          });
        }
      }
    }

    for (const seg of transcript.segs) {
      if (quotes.length >= 12) break;
      const clean = seg.text.trim();
      if (clean.length < 10) continue;
      const k = `${seg.t}:${clean}`;
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      quotes.push({
        timeMs: seg.t,
        timeLabel: formatMaterialClock(seg.t),
        speaker: speakerNames.get(seg.sp) ?? (seg.sp || "讲者"),
        text: clean,
        marked: false,
      });
    }
  } else {
    for (const mark of marks) {
      if (!mark.text?.trim()) continue;
      quotes.push({
        timeMs: mark.at,
        timeLabel: formatMaterialClock(mark.at),
        speaker: "重点标记",
        text: mark.text.trim(),
        marked: true,
      });
    }
  }

  return quotes;
}

const TIGHT_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff01-\uff60]/u;

function isPlainObject(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}

function nonNegMs(x: unknown): number | undefined {
  return typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.round(x) : undefined;
}

function cleanDeckFlips(
  raw: readonly { readonly t: number; readonly page: number }[],
  pages: number,
  end: number,
): { readonly flips: readonly DeckFlipPoint[]; readonly flipEnd: number } | undefined {
  const maxPages = Math.max(0, Math.min(pages, 2000));
  const out: DeckFlipPoint[] = [];
  for (const f of raw.slice(0, 2000)) {
    if (!Number.isInteger(f.t) || f.t < 0 || !Number.isInteger(f.page) || f.page < 0 || f.page > maxPages) continue;
    const prev = out[out.length - 1];
    if (prev && (f.t <= prev.t || f.page === prev.page)) continue;
    out.push({ t: f.t, page: f.page });
  }
  const last = out[out.length - 1];
  if (!last || !Number.isInteger(end) || end <= last.t) return undefined;
  return { flips: out, flipEnd: end };
}

function joinGap(a: string, b: string): string {
  if (!a || !b) return "";
  const tail = a.slice(-1);
  const head = b[0] ?? "";
  if (TIGHT_SCRIPT.test(tail) || TIGHT_SCRIPT.test(head) || /^[.,;:!?…，。、；：！？)）\]】”’]/.test(b)) return "";
  return " ";
}

function clampDeckSlide(rawSlide: number, fallbackIdx: number, pages: number): number {
  const maxPage = Math.max(1, Math.trunc(pages) || 1);
  if (Number.isFinite(rawSlide) && Math.trunc(rawSlide) > 0) {
    return Math.min(maxPage, Math.max(1, Math.trunc(rawSlide)));
  }
  return Math.min(maxPage, Math.max(1, fallbackIdx + 1));
}

function stripHeadingPunct(raw: string): string {
  return raw.replace(/[。！？!?；;，,、：:.\s—–-]+$/u, "").trim();
}

function normalizeTranscriptProse(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .replace(/([.!?])([A-Z])/g, "$1 $2")
    .trim();
}

function truncateHeadingAtBoundary(text: string, maxLen: number): string {
  const clean = stripHeadingPunct(text);
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace >= Math.floor(maxLen * 0.5)) {
    return stripHeadingPunct(slice.slice(0, lastSpace));
  }
  return stripHeadingPunct(slice);
}

function collectRepeatedSlideHeaderLines(slideTexts: ReadonlyMap<number, string> | undefined): ReadonlySet<string> {
  if (!slideTexts || slideTexts.size < 3) return new Set();
  const counts = new Map<string, number>();
  for (const raw of slideTexts.values()) {
    const seenOnSlide = new Set<string>();
    for (const line of raw.split(/\r?\n/)) {
      const norm = stripHeadingPunct(line.replace(/\s+/g, " ").trim()).toLowerCase();
      if (!norm || seenOnSlide.has(norm)) continue;
      seenOnSlide.add(norm);
      counts.set(norm, (counts.get(norm) ?? 0) + 1);
    }
  }
  const repeated = new Set<string>();
  const threshold = Math.max(3, Math.ceil(slideTexts.size * 0.25));
  for (const [norm, count] of counts.entries()) {
    if (count >= threshold) repeated.add(norm);
  }
  return repeated;
}

const MIC_CHECK_OPENER = /^(?:yeah|yep|okay|ok|alright|testing|hello|hi|um|uh|can you hear me)\b/i;

function deriveChapterHeading(
  slide: number,
  slideTexts: ReadonlyMap<number, string> | undefined,
  firstParagraph: string | undefined,
  repeatedSlideLines?: ReadonlySet<string>,
): string {
  const repeated = repeatedSlideLines ?? collectRepeatedSlideHeaderLines(slideTexts);
  const rawSlideText = slideTexts?.get(slide);
  if (rawSlideText) {
    const meaningfulLine = rawSlideText
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .find((line) => {
        if (!line || line.length > 72) return false;
        if (/^(?:page|slide)?\s*\d+(?:\s*\/\s*\d+)?$/i.test(line)) return false;
        const cleaned = stripHeadingPunct(line);
        return cleaned.length > 1 && !repeated.has(cleaned.toLowerCase());
      });
    if (meaningfulLine) {
      const cleanedLine = stripHeadingPunct(meaningfulLine);
      if (cleanedLine.length > 0) return cleanedLine;
    }
  }
  if (firstParagraph) {
    const normalized = firstParagraph.replace(/\s+/g, " ").trim();
    if (normalized.length > 0) {
      const sentences = normalized
        .split(/[。！？!?；;\n]|[.!?](?=\s|$)/u)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      const chosenSentence = sentences.find((s) => s.length > 8 && !MIC_CHECK_OPENER.test(s)) ?? sentences[0] ?? "";
      if (chosenSentence.length > 0 && chosenSentence.length <= 56 && !MIC_CHECK_OPENER.test(chosenSentence)) {
        const cleaned = stripHeadingPunct(chosenSentence);
        if (cleaned.length > 0) return cleaned;
      }
      const firstClause = (chosenSentence || normalized).split(/[，,、：:—–]/u)[0]?.trim() ?? "";
      const candidate = truncateHeadingAtBoundary(firstClause || chosenSentence || normalized, 52);
      if (candidate.length > 2 && !MIC_CHECK_OPENER.test(candidate)) return candidate;
    }
  }
  return `Slide ${slide}`;
}

function pickChapterQuote(
  t0: number,
  t1: number,
  _paragraphs: readonly string[],
  _heading: string,
  take?: Take,
  transcript?: TranscriptFile,
): string | undefined {
  const marks = take?.body.marks ?? [];
  if (marks.length > 0) {
    const upper = Number.isFinite(t1) && t1 > t0 ? t1 : t0 + 45_000;
    const matchedMark = marks.find((m) => m.at >= t0 && m.at < upper) ?? marks.find((m) => m.at >= t0 - 5_000 && m.at <= upper + 5_000);
    if (matchedMark) {
      const cleanSegs = (transcript?.segs ?? []).filter((seg) => seg.text.trim().length > 0);
      if (cleanSegs.length > 0) {
        let best = cleanSegs[0];
        let bestDist = Number.POSITIVE_INFINITY;
        for (const seg of cleanSegs) {
          const dist = Math.abs(seg.t - matchedMark.at);
          if (dist < bestDist) {
            best = seg;
            bestDist = dist;
          }
        }
        if (best && bestDist <= 30_000) {
          const segText = normalizeTranscriptProse(best.text);
          const note = matchedMark.text?.trim();
          return note ? `${segText} (${note})` : segText;
        }
      }
      if (matchedMark.text?.trim()) return matchedMark.text.trim();
    }
  }
  return undefined;
}

function mergeSegsIntoParagraphs(segs: readonly TranscriptSeg[]): string[] {
  const out: string[] = [];
  let cur = "";
  let prevSp = "";
  let prevEnd = Number.NEGATIVE_INFINITY;

  for (const seg of segs) {
    const piece = normalizeTranscriptProse(seg.text);
    if (!piece) continue;
    if (!cur) {
      cur = piece;
      prevSp = seg.sp;
      prevEnd = seg.t + Math.max(0, seg.d);
      continue;
    }
    const gap = joinGap(cur, piece);
    const nextLen = cur.length + gap.length + piece.length;
    const endedSentence = /[。！？!?.…]["'”’）)]*$/u.test(cur);
    const speakerChanged = prevSp !== "" && seg.sp !== "" && seg.sp !== prevSp;
    const longPause = Number.isFinite(prevEnd) && seg.t - prevEnd >= 4_000;

    if (nextLen > 320 || (cur.length >= 120 && (endedSentence || speakerChanged || longPause))) {
      out.push(cur);
      cur = piece;
    } else {
      cur = `${cur}${gap}${piece}`;
      if (cur.length >= 220 && /[。！？!?.…]["'”’）)]*$/u.test(cur)) {
        out.push(cur);
        cur = "";
      }
    }
    prevSp = seg.sp;
    prevEnd = seg.t + Math.max(0, seg.d);
  }
  if (cur) out.push(cur);
  return out;
}

/** Parses a UTF-8 `arc/article` JSON file into normalized sections, returning `undefined` when malformed or empty. */
export function readDeckArticle(bytes: Uint8Array): DeckArticleContent | undefined {
  const text = fromUtf8(bytes);
  if (text === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isPlainObject(value) || typeof value.lang !== "string" || !Array.isArray(value.sections)) return undefined;
  const manuscript = cleanManuscript(value);
  const edited = manuscript?.sections.some((section) => section.title || section.paragraphs.some((p) => p.kind));
  const sections: DeckArticleSection[] = [];
  for (const sec of value.sections) {
    if (!isPlainObject(sec)) continue;
    const slide = Math.trunc(Number(sec.slide) || 0);
    const at = nonNegMs(sec.t) ?? 0;
    const secTitle = typeof sec.title === "string" ? normalizeTranscriptProse(sec.title).slice(0, 200) : "";
    const paragraphs: DeckArticlePara[] = [];
    for (const p of Array.isArray(sec.paragraphs) ? sec.paragraphs : []) {
      if (!isPlainObject(p) || typeof p.text !== "string") continue;
      if (p.kind === "figure") continue;
      const clean = normalizeTranscriptProse(p.text).slice(0, 4000);
      if (clean !== "") paragraphs.push({ t: nonNegMs(p.t) ?? at, text: clean });
    }
    if (paragraphs.length === 0) continue;
    sections.push({
      slide: Math.max(slide, 0),
      t: secTitle !== "" ? at : (paragraphs[0]?.t ?? at),
      ...(secTitle !== "" ? { title: secTitle } : {}),
      paragraphs,
    });
  }
  if (sections.length === 0 && !edited) return undefined;
  const title = typeof value.title === "string" ? normalizeTranscriptProse(value.title).slice(0, 200) : "";
  const lead = typeof value.lead === "string" ? normalizeTranscriptProse(value.lead).slice(0, 4000) : "";
  return {
    lang: value.lang,
    ...(edited && manuscript ? { manuscript } : {}),
    ...(manuscript?.subtitle ? { subtitle: manuscript.subtitle } : {}),
    ...(title !== "" ? { title } : {}),
    ...(lead !== "" ? { lead } : {}),
    sections,
  };
}

/** Converts an Illustrated Deck into ordered, non-empty post chapters across article, flip+transcript, transcript-only, and slides-only states. */
export function buildDeckChapters(input: BuildDeckChaptersInput): readonly DeckChapter[] {
  const pages = Math.max(0, Math.trunc(input.pages) || 0);
  const articleSections = (input.article?.sections ?? [])
    .map((sec) => ({
      slide: sec.slide,
      t: sec.t,
      ...(sec.title ? { title: sec.title } : {}),
      paragraphs: sec.paragraphs.map((p) => p.text.replace(/\s+/g, " ").trim()).filter((t) => t.length > 0),
    }))
    .filter((sec) => sec.paragraphs.length > 0);

  if (articleSections.length > 0) {
    return articleSections.map((sec, idx): DeckChapter => {
      const slide = clampDeckSlide(sec.slide, idx, pages);
      const timeMs = Math.max(0, Math.round(sec.t));
      const nextTimeMs =
        idx + 1 < articleSections.length
          ? Math.max(timeMs, Math.round(articleSections[idx + 1]?.t ?? timeMs))
          : (input.flipEnd ?? Number.POSITIVE_INFINITY);
      const heading = sec.title?.trim() || deriveChapterHeading(slide, input.slideTexts, sec.paragraphs[0]);
      const quote = pickChapterQuote(timeMs, nextTimeMs, sec.paragraphs, heading, input.take, input.transcript);
      return {
        index: idx,
        slide,
        timeMs,
        timeLabel: formatMaterialClock(timeMs),
        heading,
        paragraphs: sec.paragraphs,
        ...(quote ? { quote } : {}),
      };
    });
  }

  const cleanSegs = [...(input.transcript?.segs ?? [])]
    .filter((seg) => seg.text.replace(/\s+/g, " ").trim().length > 0)
    .sort((a, b) => a.t - b.t);
  const orderedFlips = [...(input.flips ?? [])].sort((a, b) => a.t - b.t);

  if (cleanSegs.length > 0 && orderedFlips.length > 0) {
    const chapters: DeckChapter[] = [];
    for (let i = 0; i < orderedFlips.length; i++) {
      const flip = orderedFlips[i];
      if (!flip) continue;
      const t0 = Math.max(0, Math.round(flip.t));
      const t1 = i + 1 < orderedFlips.length ? Math.max(t0, Math.round(orderedFlips[i + 1]?.t ?? t0)) : Number.POSITIVE_INFINITY;
      const bucket = cleanSegs.filter((seg) => seg.t >= t0 && seg.t < t1);
      const paragraphs = mergeSegsIntoParagraphs(bucket);
      if (paragraphs.length === 0) continue;
      const slide = clampDeckSlide(flip.page, chapters.length, pages);
      const heading = deriveChapterHeading(slide, input.slideTexts, paragraphs[0]);
      const quote = pickChapterQuote(t0, t1, paragraphs, heading, input.take, input.transcript);
      chapters.push({
        index: chapters.length,
        slide,
        timeMs: t0,
        timeLabel: formatMaterialClock(t0),
        heading,
        paragraphs,
        ...(quote ? { quote } : {}),
      });
    }
    if (chapters.length > 0) return chapters;
  }

  if (cleanSegs.length > 0) {
    const maxPages = Math.max(1, pages);
    const chapterCount = Math.min(maxPages, Math.max(1, Math.ceil(cleanSegs.length / 4)), 12);
    const chapters: DeckChapter[] = [];
    for (let k = 0; k < chapterCount; k++) {
      const startIdx = Math.floor((k * cleanSegs.length) / chapterCount);
      const endIdx = Math.floor(((k + 1) * cleanSegs.length) / chapterCount);
      const slice = cleanSegs.slice(startIdx, endIdx);
      const paragraphs = mergeSegsIntoParagraphs(slice);
      if (paragraphs.length === 0) continue;
      const slide = Math.min(maxPages, Math.max(1, Math.floor((k * maxPages) / chapterCount) + 1));
      const timeMs = Math.max(0, Math.round(slice[0]?.t ?? 0));
      const nextTimeMs =
        k + 1 < chapterCount
          ? Math.max(timeMs, Math.round(cleanSegs[Math.floor(((k + 1) * cleanSegs.length) / chapterCount)]?.t ?? timeMs))
          : Number.POSITIVE_INFINITY;
      const heading = deriveChapterHeading(slide, input.slideTexts, paragraphs[0]);
      const quote = pickChapterQuote(timeMs, nextTimeMs, paragraphs, heading, input.take, input.transcript);
      chapters.push({
        index: chapters.length,
        slide,
        timeMs,
        timeLabel: formatMaterialClock(timeMs),
        heading,
        paragraphs,
        ...(quote ? { quote } : {}),
      });
    }
    if (chapters.length > 0) return chapters;
  }

  if (input.take) {
    const quotes = extractTapeQuotes(input.take, input.transcript);
    if (quotes.length > 0) {
      const maxPages = Math.max(1, pages);
      const capped = quotes.slice(0, 12);
      return capped.map((q, idx): DeckChapter => {
        const slide = Math.min(maxPages, Math.max(1, Math.floor((idx * maxPages) / capped.length) + 1));
        const timeMs = Math.max(0, Math.round(q.timeMs));
        const heading = deriveChapterHeading(slide, input.slideTexts, q.text);
        return {
          index: idx,
          slide,
          timeMs,
          timeLabel: q.timeLabel || formatMaterialClock(timeMs),
          heading,
          paragraphs: [q.text],
          ...(q.marked ? { quote: q.text } : {}),
        };
      });
    }
  }

  if (input.slideTexts && input.slideTexts.size > 0) {
    const sortedSlides = [...input.slideTexts.entries()].sort((a, b) => a[0] - b[0]);
    const flipTimeByPage = new Map<number, number>();
    for (const fl of orderedFlips) {
      if (!flipTimeByPage.has(fl.page)) flipTimeByPage.set(fl.page, Math.max(0, Math.round(fl.t)));
    }
    const chapters: DeckChapter[] = [];
    for (const [rawSlide, rawText] of sortedSlides) {
      const lines = rawText
        .split(/\r?\n/)
        .map((line) => line.replace(/\s+/g, " ").trim())
        .filter((line) => line.length > 0);
      if (lines.length === 0) continue;
      const slide = clampDeckSlide(rawSlide, chapters.length, pages);
      const firstLine = lines[0] ?? "";
      const hasShortTitleLine = lines.length > 1 && firstLine.length > 0 && firstLine.length <= 64;
      const heading = hasShortTitleLine
        ? stripHeadingPunct(firstLine) || `Slide ${slide}`
        : deriveChapterHeading(slide, input.slideTexts, lines.join(" "));
      const paragraphs = hasShortTitleLine ? [lines.slice(1).join(" ")] : [lines.join(" ")];
      const timeMs = flipTimeByPage.get(slide) ?? 0;
      chapters.push({
        index: chapters.length,
        slide,
        timeMs,
        timeLabel: formatMaterialClock(timeMs),
        heading,
        paragraphs,
      });
    }
    if (chapters.length > 0) return chapters;
  }

  const cleanTitle = input.title.trim();
  const cleanAbout = (input.about ?? "").trim();
  if (pages >= 1 || cleanTitle.length > 0 || cleanAbout.length > 0) {
    const heading = cleanTitle || "Slide 1";
    return [
      {
        index: 0,
        slide: 1,
        timeMs: 0,
        timeLabel: "00:00",
        heading,
        paragraphs: [cleanAbout || cleanTitle || heading],
      },
    ];
  }

  return [];
}

interface EventMeta {
  readonly title: string;
  readonly start: number;
  readonly tz?: string;
  readonly tags: readonly string[];
}

/** Pure order-invariant fold unit over visible City Archive materials and the resident's own private Archive items. */
export interface EventConnectionCandidate {
  readonly chan: string;
  readonly by: string;
  readonly at: number;
}

function pickLatestEventConnection(list: readonly EventConnectionCandidate[]): EventConnectionCandidate | undefined {
  let best: EventConnectionCandidate | undefined;
  for (const c of list) {
    if (!best || c.at > best.at || (c.at === best.at && c.chan < best.chan)) {
      best = c;
    }
  }
  return best;
}

export function resolveEffectiveEventRef(options: {
  readonly directEventRef?: string | undefined;
  readonly itemBy: string;
  readonly validEvents: ReadonlySet<string>;
  readonly seasonRefs: ReadonlySet<string>;
  readonly coordinators: ReadonlySet<string>;
  readonly cityDid: string;
  readonly connections: readonly EventConnectionCandidate[];
}): { readonly eventRef: string | undefined; readonly missingEvent: boolean } {
  const { directEventRef, itemBy, validEvents, seasonRefs, coordinators, cityDid, connections } = options;
  if (!directEventRef) {
    const best = pickLatestEventConnection(connections.filter((c) => validEvents.has(c.chan)));
    return { eventRef: best?.chan, missingEvent: false };
  }
  if (validEvents.has(directEventRef)) {
    return { eventRef: directEventRef, missingEvent: false };
  }
  const authorized = connections.filter(
    (c) => validEvents.has(c.chan) && (seasonRefs.has(directEventRef) || c.by === itemBy || c.by === cityDid || coordinators.has(c.by)),
  );
  const best = pickLatestEventConnection(authorized);
  if (best) {
    return { eventRef: best.chan, missingEvent: false };
  }
  return { eventRef: directEventRef, missingEvent: true };
}

export function archiveMaterialsUnit(
  city: string,
  key = "archive.materials",
  includeEvents = true,
): Unit<Paths<HeldRecord>, ArchiveMaterialsFolded> {
  return {
    key,
    reads: [
      ...(includeEvents
        ? [
            { to: city, type: "ev/*" },
            { to: city, type: "sola/auto" },
            { to: city, type: SourceAccounts.type },
            { to: city, by: city, type: "ev/*" },
          ]
        : []),
      { to: city, type: "arc/*" },
      { to: city, type: "tape/take" },
      { to: city, type: "tape/reel" },
      { to: city, type: "space/item" },
      { to: city, type: "live/report" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "arc/item" },
      { to: city, by: city, type: "arc/file" },
      { to: city, by: city, type: "arc/deck" },
      { to: city, by: city, type: "arc/article" },
      { to: city, by: city, type: "tape/take" },
    ],
    settleMs: 32,
    version: 4,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || !isRelevantType(rec.header.type, includeEvents)) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state): ArchiveMaterialsFolded {
      const all = entriesOf(state)
        .slice()
        .sort((a, b) => (a.at !== b.at ? a.at - b.at : a.rawCid.compare(b.rawCid)))
        .map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      const realTakes = v02.with(Takes, parseHeld(all, Takes, city));
      const rawItems = archiveItems(v02, parseHeld(all, Materials, city), realTakes);
      const rawFiles = v02.with(FileMaterials, parseHeld(all, FileMaterials, city));
      const rawDecks = v02.with(DeckMaterials, parseHeld(all, DeckMaterials, city));
      const arcFlips = parseHeld(all, DeckFlips, city);
      const arcArticles = v02.with(DeckArticles, parseHeld(all, DeckArticles, city));
      const arcMarks = parseHeld(all, Marks, city);
      const arcHidden = parseHeld(all, Hidden, city);
      const arcEdits = parseHeld(all, ArcEdits, city);
      const arcSharers = parseHeld(all, ArcSharers, city);
      const updates = parseHeld(all, ArchiveCredits, city);
      const allUpdates = archiveCreditUpdates(updates);
      const rawChannels = parseHeld(all, ArchiveChannels, city);
      const arcConnects = parseHeld(all, ArcConnects, city);
      const realReels = parseHeld(all, Reels, city);
      const rawSpaces = parseHeld(all, SpaceItems, city);
      const rawReports = parseHeld(all, LiveReports, city);

      const byChrono = <T extends { readonly at: number; readonly cid: string }>(a: T, b: T): number =>
        a.at - b.at || compareCid(a.cid, b.cid);
      const chronoFlips = [...arcFlips].sort(byChrono);
      const chronoArticles = [...arcArticles].sort(byChrono);
      const chronoEdits = [...arcEdits].sort(byChrono);
      const chronoSharers = [...arcSharers].sort(byChrono);

      const editsByRef = new Map<string, Item<ArcEditVal>[]>();
      for (const ed of chronoEdits) {
        const target = v02.here(ed.key);
        const list = editsByRef.get(target);
        if (list) list.push(ed);
        else editsByRef.set(target, [ed]);
      }

      const sharerByRef = new Map<string, { by?: string | undefined; who?: string | undefined }>();
      for (const sh of [...arcSharers].sort((a, b) => b.at - a.at || (a.cid < b.cid ? 1 : -1))) {
        if (!sharerByRef.has(sh.key)) sharerByRef.set(sh.key, sh.body.sharer);
      }

      const connectMap = new Map<string, { chan: string; to: string; off: boolean; at: number; by: string }>();
      for (const conn of [...arcConnects].sort((a, b) => b.at - a.at || (a.cid < b.cid ? 1 : -1))) {
        const chanRef = v02.here(conn.body.chan);
        const toRef = v02.here(conn.body.to);
        const k = `${chanRef}|${toRef}`;
        if (!connectMap.has(k)) {
          connectMap.set(k, { chan: chanRef, to: toRef, off: conn.body.off === true, at: conn.at, by: conn.by });
        }
      }

      const placedChansByTo = new Map<string, string[]>();
      const activeConns = [...connectMap.values()]
        .filter((c) => !c.off)
        .sort((a, b) => b.at - a.at || (a.chan < b.chan ? -1 : a.chan > b.chan ? 1 : 0));
      for (const conn of activeConns) {
        const prev = placedChansByTo.get(conn.to) ?? [];
        if (!prev.includes(conn.chan)) placedChansByTo.set(conn.to, [...prev, conn.chan]);
      }

      return {
        resolve(cityView: CityView, sharedCalendar?: DomainCalendarSnap, { publicOnly = false } = {}): ArchiveMaterialsResolved {
          const corrections = publicOnly ? archiveCreditUpdates(updates.filter((u) => !u.pending)) : allUpdates;
          const mapEvent = sharedCalendar?.hereEvent
            ? (raw: string): string => sharedCalendar.hereEvent?.(v02.here(raw)) ?? v02.here(raw)
            : (raw: string): string => v02.here(raw);
          const mergedV02: V02Archive = sharedCalendar?.hereEvent ? { ...v02, here: mapEvent } : v02;
          const happenings = sharedCalendar ? sharedCalendar.happenings : calendarFromHeld(all, cityView, v02);
          const cal = happenings.filter((e) => (publicOnly ? visibleEvent(e, cityView) : e.standing === "on"));
          const eventByRef = new Map<string, EventMeta>();
          const channels: MaterialChannel[] = [];

          for (const ev of cal) {
            const tags = cleanTagList([ev.body.tags]);
            eventByRef.set(ev.ref, {
              title: ev.body.title,
              start: ev.body.start,
              ...(ev.body.tz ? { tz: ev.body.tz } : {}),
              tags,
            });
            channels.push({
              id: ev.ref,
              kind: "event",
              ...(ev.binned || ev.body.scope === "link" || ev.body.scope === "polis" ? { public: false } : {}),
              title: ev.body.title,
              at: ev.body.start,
              ...(ev.body.tz ? { tz: ev.body.tz } : {}),
              ...(tags.length > 0 ? { tags } : {}),
            });
          }

          const arcChannels = resolveArchiveChannels(rawChannels, arcEdits, city, (by, at) => coordinatorAt(cityView, by, at));
          const topicTitleByRef = new Map<string, string>();
          for (const ch of arcChannels) {
            const chRef = ref(ch.by, ch.key);
            topicTitleByRef.set(chRef, ch.body.title);
            channels.push({
              id: chRef,
              kind: "topic",
              ...sanitizeCreatorCredits(archiveCreditsOf(ch.body), cityView),
              title: ch.body.title,
              at: ch.at,
            });
          }
          channels.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

          const resolveAuthor = (
            byDid: string,
            itemRef: string,
            inlineSharer?: { by?: string | undefined; who?: string | undefined },
          ): { authorDid: string; authorNameOverride?: string } => {
            const over = sharerByRef.get(itemRef) ?? inlineSharer;
            const cleanWho = over?.who?.trim();
            if (cleanWho && !isCitySelfCredit({ name: cleanWho }, cityView)) return { authorDid: byDid, authorNameOverride: cleanWho };
            const cleanBy = over?.by?.trim();
            if (cleanBy) {
              const resolved = resolveCityDid(cityView, mergedV02.links.did(cleanBy));
              if (resolved !== cityView.did) return { authorDid: resolved };
            }
            return { authorDid: byDid };
          };

          const coordinators = new Set(cityView.holders.coordinator);
          const seasonRefs = sharedCalendar?.seasonRefs ?? seasonRefsFromHeld(all, cityView, mergedV02);
          const validEventRefs = new Set(eventByRef.keys());
          const eventConnsByTo = new Map<string, EventConnectionCandidate[]>();
          for (const conn of activeConns) {
            const toRef = mergedV02.here(conn.to);
            const chanRef = mergedV02.here(conn.chan);
            const cand: EventConnectionCandidate = {
              chan: chanRef,
              by: resolveCityDid(cityView, mergedV02.links.did(conn.by)),
              at: conn.at,
            };
            const list = eventConnsByTo.get(toRef);
            if (list) list.push(cand);
            else eventConnsByTo.set(toRef, [cand]);
          }

          const resolveContext = (
            itemRef: string,
            itemBy: string,
            rawEvent?: string,
            ownTags?: readonly string[],
            extraEventConnRef?: string,
          ): {
            channelRef?: string;
            channelTitle?: string;
            eventRef?: string;
            eventTitle?: string;
            eventStart?: number;
            eventTz?: string;
            topicRefs?: readonly string[];
            topicTitles?: readonly string[];
            tags: readonly string[];
          } => {
            const directEvRef = rawEvent ? mergedV02.here(rawEvent) : undefined;
            const connected = placedChansByTo.get(itemRef) ?? [];
            const connections = extraEventConnRef
              ? [...(eventConnsByTo.get(itemRef) ?? []), ...(eventConnsByTo.get(extraEventConnRef) ?? [])]
              : (eventConnsByTo.get(itemRef) ?? []);
            const resolved = resolveEffectiveEventRef({
              directEventRef: directEvRef,
              itemBy: resolveCityDid(cityView, mergedV02.links.did(itemBy)),
              validEvents: validEventRefs,
              seasonRefs,
              coordinators,
              cityDid: cityView.did,
              connections,
            });
            const primaryEvRef = resolved.eventRef;
            const primaryEv = !resolved.missingEvent && primaryEvRef ? eventByRef.get(primaryEvRef) : undefined;
            const connectedEventRefs = resolved.missingEvent ? [] : connected.filter((c) => eventByRef.has(c));
            const inheritedTagLists: (readonly string[] | undefined)[] = [
              primaryEv?.tags,
              ...connectedEventRefs.map((r) => eventByRef.get(r)?.tags),
              ownTags,
            ];
            const tags = cleanTagList(inheritedTagLists);

            const topicRefs: string[] = [];
            const topicTitles: string[] = [];
            const seenTopics = new Set<string>();
            for (const cRef of connected) {
              if (seenTopics.has(cRef)) continue;
              const tpTitle = topicTitleByRef.get(cRef);
              if (tpTitle !== undefined) {
                seenTopics.add(cRef);
                topicRefs.push(cRef);
                topicTitles.push(tpTitle);
              }
            }
            const topicFields = topicRefs.length > 0 ? { topicRefs, topicTitles } : {};

            if (primaryEvRef && primaryEv) {
              return {
                channelRef: primaryEvRef,
                channelTitle: primaryEv.title,
                eventRef: primaryEvRef,
                eventTitle: primaryEv.title,
                eventStart: primaryEv.start,
                ...(primaryEv.tz ? { eventTz: primaryEv.tz } : {}),
                ...topicFields,
                tags,
              };
            }
            const firstTopicRef = topicRefs[0];
            const firstTopicTitle = topicTitles[0];
            if (firstTopicRef !== undefined && firstTopicTitle !== undefined) {
              return {
                channelRef: firstTopicRef,
                channelTitle: firstTopicTitle,
                ...topicFields,
                tags,
              };
            }
            if (primaryEvRef && !publicOnly) return { channelRef: primaryEvRef, eventRef: primaryEvRef, ...topicFields, tags };
            return { ...topicFields, tags };
          };

          const archiveMaterials: ArchiveMaterialItem[] = [];
          const takesByItemId = new Map<string, Take>();
          const reelsByItemId = new Map<string, Reel>();
          const takesByRef = new Map<string, Take>();
          for (const t of realTakes) takesByRef.set(ref(t.by, t.key), t);
          const calByRef = new Map(cal.map((ev) => [ev.ref, ev]));
          const residents = new Set(cityView.residents);
          const inOffice = new Set([...cityView.holders.curator, ...cityView.holders.coordinator]);
          const editOf = (refs: readonly string[], owner: string | ReadonlySet<string>, allowCoordinator: boolean): ItemEdit => {
            const list =
              refs.length === 1 ? (editsByRef.get(refs[0] ?? "") ?? []) : refs.flatMap((r) => editsByRef.get(r) ?? []).sort(byChrono);
            const isOwner = (did: string): boolean => (typeof owner === "string" ? did === owner : owner.has(did));
            let title: string | undefined;
            let body: string | undefined;
            let desc: string | undefined;
            let catalog: ArchiveCatalog | undefined;
            let pic: ArcPicVal | null | undefined;
            let picAt: number | undefined;
            for (const e of list) {
              const own = isOwner(e.by);
              if (!own && (!allowCoordinator || !coordinators.has(e.by))) continue;
              if (e.body.title !== undefined && e.body.title.trim() !== "") title = e.body.title;
              if (isValidCoverPic(e.body.pic)) {
                pic = e.body.pic;
                picAt = e.at;
              } else if (own && e.body.bare === true) {
                pic = null;
                picAt = e.at;
              }
              if (!own) continue;
              if (e.body.body !== undefined) body = e.body.body;
              if (e.body.desc !== undefined) desc = e.body.desc;
              if (e.body.catalog && (!publicOnly || !e.pending)) catalog = e.body.catalog;
            }
            return {
              ...(title !== undefined ? { title } : {}),
              ...(body !== undefined ? { body } : {}),
              ...(desc !== undefined ? { desc } : {}),
              ...(catalog ? { catalog } : {}),
              ...(pic !== undefined && picAt !== undefined ? { pic, picAt } : {}),
            };
          };
          const cityChannels = new Map(
            arcChannels.filter((ch) => ch.body.owner === city || ch.body.set || residents.has(ch.by)).map((ch) => [ref(ch.by, ch.key), ch]),
          );
          const eventAllows = (event: Happening, by: string) =>
            by === cityView.did ||
            residents.has(by) ||
            coordinators.has(by) ||
            (event.hosts ?? (event.host === cityView.did ? [] : [event.host])).includes(by) ||
            (event.approved ?? event.joined).includes(by) ||
            event.seen.includes(by);
          const managed = (by: string, blockRef: string, event?: string): boolean => {
            if (by === cityView.did) return true;
            const origin = event && calByRef.get(mergedV02.here(event));
            const channels = placedChansByTo.get(blockRef) ?? [];
            if (origin && eventAllows(origin, by) && !connectMap.get(`${origin.ref}|${blockRef}`)?.off) return true;
            return channels.some((chan) => {
              const placement = connectMap.get(`${chan}|${blockRef}`);
              if (!placement || (placement.by !== by && !residents.has(by))) return false;
              const placedBy = placement.by;
              const ev = calByRef.get(chan);
              if (ev) return eventAllows(ev, placedBy);
              const topic = cityChannels.get(chan);
              if (!topic) return false;
              if (placedBy === cityView.did) return true;
              if (topic.body.set || topic.body.owner === city) {
                if (coordinatorAt(cityView, placedBy, placement.at)) return true;
                if (topic.body.set) return false;
              }
              return topic.body.owner === placedBy || (topic.body.status !== "closed" && residents.has(placedBy));
            });
          };
          const normalizeCreators = (list: readonly Creator[] | undefined): readonly Creator[] | undefined => {
            const filtered = withoutCityCreators(list, cityView);
            if (!filtered?.length) return undefined;
            return filtered.map((person) => {
              const role = normalizeLegacyCompilerRole(person.roleName);
              return role === person.roleName || role === undefined ? person : { ...person, roleName: role };
            });
          };
          const normalizeCreditObject = (credits: CreatorCredits): CreatorCredits => sanitizeCreatorCredits(credits, cityView);
          const identity = (
            item: Item<unknown>,
            type: string,
            source: MaterialSource,
            options: {
              readonly event?: string | undefined;
              readonly kind?: string | undefined;
              readonly from?: readonly string[] | undefined;
              readonly blockRef?: string;
              readonly companion?: Item<unknown> | undefined;
            },
            catalog?: ArchiveCatalog,
          ): Pick<ArchiveMaterialItem, "origin" | "sourceEvent" | "from"> & CreatorCredits => {
            const blockRef = options.blockRef ?? ref(item.by, item.key);
            const original = options.companion ?? item;
            const originalCredits = normalizeCreditObject(catalogCredits(archiveCreditsOf(original.body), catalog));
            const sourceEvent = options.event && mergedV02.here(options.event);
            const event = sourceEvent && calByRef.get(sourceEvent);
            const direct = type === FileMaterials.type || (type === Materials.type && options.kind !== "audio");
            const hosts =
              source === "archive" &&
              direct &&
              event &&
              event.standing === "on" &&
              eventAllows(event, item.by) &&
              !connectMap.get(`${event.ref}|${blockRef}`)?.off
                ? (event.hosts ?? (event.host === cityView.did ? [] : [event.host]))
                : undefined;
            const update = original.archived
              ? undefined
              : corrections(
                  blockRef,
                  (by) => by === item.by || (coordinators.has(by) && (type === Reels.type || managed(item.by, blockRef, options.event))),
                  undefined,
                  { original: originalCredits, hosts },
                );
            const credits = update ? normalizeCreditObject(update.credits) : originalCredits;
            if (source === "private") return credits;
            const from = options.from?.map(mergedV02.here);
            return {
              ...credits,
              origin: { by: item.by, key: item.key, type, blockRef },
              ...(sourceEvent && event && eventAllows(event, item.by) && visibleEvent(event, cityView) ? { sourceEvent } : {}),
              ...(from?.length ? { from } : {}),
            };
          };
          const spaceNameByRef = new Map<string, string>();
          for (const sp of rawSpaces) {
            if (sp.by !== cityView.did && !inOffice.has(sp.by)) continue;
            const nm = sp.body.name.trim();
            if (!nm) continue;
            spaceNameByRef.set(ref(sp.by, sp.key), nm);
            if (!spaceNameByRef.has(sp.key)) spaceNameByRef.set(sp.key, nm);
          }

          const hiddenRefs = new Set(arcHidden.filter((h) => inOffice.has(h.by)).map((h) => h.key));
          const itemAuthorByRef = new Map<string, string>();
          for (const take of realTakes) itemAuthorByRef.set(ref(take.by, `tape-${take.key}`), take.by);
          for (const it of rawItems) itemAuthorByRef.set(ref(it.by, it.key), it.by);
          for (const f of rawFiles) itemAuthorByRef.set(ref(f.by, f.key), f.by);
          for (const d of rawDecks) itemAuthorByRef.set(ref(d.by, d.key), d.by);
          for (const a of chronoArticles) {
            itemAuthorByRef.set(ref(a.by, a.key), a.by);
            const gk = articleWorkGroupKey(a, mergedV02.here);
            if (!itemAuthorByRef.has(gk)) itemAuthorByRef.set(gk, a.by);
          }
          for (const rep of rawReports) itemAuthorByRef.set(ref(rep.by, liveReportArchiveKey(rep.key)), rep.by);
          for (const rl of realReels) {
            itemAuthorByRef.set(ref(rl.by, rl.key), rl.by);
            itemAuthorByRef.set(ref(rl.by, `reel-${rl.key}`), rl.by);
          }
          for (const m of arcMarks) {
            if (m.body.to === "open") continue;
            const byAuthor = itemAuthorByRef.get(m.key) === m.by;
            const byCoord = coordinators.has(m.by) && m.body.to !== "mine";
            if (byAuthor || byCoord) hiddenRefs.add(m.key);
          }

          const rawDeckByRef = new Map<string, Item<DeckMaterial>>();
          for (const d of rawDecks) rawDeckByRef.set(ref(d.by, d.key), d);
          const rawFileByRef = new Map(rawFiles.map((f) => [ref(f.by, f.key), f]));
          const helperFigureRefs = new Set<string>();
          const resolveHelperFigures = (fromRefs: readonly string[]): ArchivePublication | undefined => {
            const figures: ArchivePublication["figures"][number][] = [];
            const seenSlides = new Set<number>();
            for (const rawRef of fromRefs) {
              const m = /-fig-(\d+)$/.exec(rawRef);
              if (!m) continue;
              const slide = Number(m[1]);
              if (!Number.isSafeInteger(slide) || slide < 1 || seenSlides.has(slide)) continue;
              const fileItem = rawFileByRef.get(rawRef);
              const figBlob = fileItem?.body.file.blob;
              if (!fileItem || fileItem.body.kind !== "image" || !fileItem.body.file.type.startsWith("image/") || !figBlob) continue;
              seenSlides.add(slide);
              helperFigureRefs.add(rawRef);
              figures.push({
                slide,
                cid: fileItem.body.file.cid,
                type: fileItem.body.file.type,
                size: fileItem.body.file.size,
                w: fileItem.body.w ?? 0,
                h: fileItem.body.h ?? 0,
                blob: figBlob,
              });
            }
            return figures.length > 0 ? { figures: figures.sort((a, b) => a.slide - b.slide) } : undefined;
          };
          for (const a of chronoArticles) {
            for (const rawFrom of a.body.from ?? []) {
              const mapped = mergedV02.here(rawFrom);
              if (/-(?:fig|img)-\d+$/.test(mapped)) helperFigureRefs.add(mapped);
            }
          }
          const visibleFiles = archiveFilesFromHeld(all, cityView, mergedV02);
          const visibleFileByRef = new Map(visibleFiles.map((f) => [ref(f.by, f.key), f]));
          const accepts = archivePublicAccess(all, cityView, happenings, mergedV02.here);
          const resolveCompanionPhotos = (
            fromRefs: readonly string[],
            source: MaterialSource,
          ): readonly ArticleMaterialPhoto[] | undefined => {
            if (fromRefs.length === 0) return undefined;
            const photos: ArticleMaterialPhoto[] = [];
            const seenKeys = new Set<string>();
            for (const rawRef of fromRefs) {
              const mappedRef = mergedV02.here(rawRef);
              const fileItem = source === "archive" ? visibleFileByRef.get(mappedRef) : rawFileByRef.get(mappedRef);
              if (!fileItem || fileItem.body.kind !== "image") continue;
              const { cid, type, size } = fileItem.body.file;
              if (!cid || !type.startsWith("image/") || size <= 0) continue;
              const fRef = ref(fileItem.by, fileItem.key);
              if (
                source === "archive" &&
                publicOnly &&
                (fileItem.pending || !accepts(fileItem.by, [fRef], fileItem.body.event, FileMaterials.type))
              ) {
                continue;
              }
              const key = recapBlockId(fRef);
              if (seenKeys.has(key)) continue;
              seenKeys.add(key);
              const ed = editOf([fRef], fileItem.by, source === "archive" && fileItem.archived !== true && fileItem.body.private !== true);
              const name = (ed.title ?? fileItem.body.title).trim();
              photos.push({
                key,
                ref: fRef,
                cid,
                type,
                size,
                ...(name ? { name } : {}),
              });
            }
            return photos.length > 0 ? photos : undefined;
          };
          const visibleArticles = archiveArticlesFromHeld(all, cityView, mergedV02);
          const visibleArticleRefSet = new Set(visibleArticles.map((a) => ref(a.by, a.key)));

          const eventPerformersOf = (evRef: string | undefined): readonly Creator[] | undefined => {
            const ev = evRef ? calByRef.get(evRef) : undefined;
            if (!ev?.body.agenda?.length) return undefined;
            const list = resolveEventPerformers(ev, undefined, cityView);
            return list.length > 0 ? list : undefined;
          };

          const resolveEditionCredits = (options: {
            readonly baseCredits: CreatorCredits;
            readonly cleared: boolean;
            readonly workKind: ArticleWorkKind;
            readonly source: MaterialSource;
            readonly signerBy: string;
            readonly archived?: boolean | undefined;
            readonly sharerDid?: string | undefined;
            readonly parentDeckCredits?: CreatorCredits | undefined;
            readonly eventPerformers?: readonly Creator[] | undefined;
          }): CreatorCredits => {
            const { baseCredits, cleared, workKind, source, signerBy, archived, sharerDid, parentDeckCredits, eventPerformers } = options;
            if (cleared) return {};
            const rawOwnCreators = normalizeCreators(baseCredits.creator);
            if (workKind === "recap")
              return resolveRecapCredits(normalizeCreditObject(baseCredits), parentDeckCredits, eventPerformers, cityView);
            if (rawOwnCreators?.length || baseCredits.creditText || baseCredits.contributor || baseCredits.translator || baseCredits.agent)
              return normalizeCreditObject(baseCredits);
            const candidateDid = sharerDid && isCreatorDid(sharerDid) ? sharerDid : signerBy;
            const resolvedSigner = resolveCityDid(cityView, mergedV02.links.did(signerBy));
            const resolvedCandidate = resolveCityDid(cityView, mergedV02.links.did(candidateDid));
            const humanPublisher =
              resolvedCandidate !== cityView.did &&
              (source === "private" ||
                archived === true ||
                residents.has(signerBy) ||
                coordinators.has(signerBy) ||
                residents.has(resolvedSigner) ||
                coordinators.has(resolvedSigner) ||
                residents.has(candidateDid) ||
                coordinators.has(candidateDid) ||
                residents.has(resolvedCandidate) ||
                coordinators.has(resolvedCandidate));
            const fallbackAuthorDid = isCreatorDid(candidateDid)
              ? candidateDid
              : isCreatorDid(resolvedCandidate)
                ? resolvedCandidate
                : undefined;
            if (humanPublisher && fallbackAuthorDid) {
              return { creator: [{ did: fallbackAuthorDid, roleName: CREATOR_ROLE_LABELS.author }] };
            }
            return {};
          };

          const langPriority = (lang: string): number => (lang === "" ? 0 : lang === "en" ? 1 : lang === "zh-Hans" ? 2 : 3);

          const toSlideFile = (f: {
            readonly cid: string;
            readonly type: string;
            readonly size: number;
            readonly name?: string | undefined;
          }): DeckSlideFile => ({
            cid: f.cid,
            type: f.type,
            size: f.size,
            ...(f.name !== undefined ? { name: f.name } : {}),
          });

          const foldDeckItem = (
            deck: Item<DeckMaterial>,
            source: MaterialSource,
            allowArticle?: (art: Item<DeckArticle>, workKey: string) => boolean,
          ): { readonly deckItem: ArchiveMaterialItem; readonly recapItem?: ArchiveMaterialItem } => {
            const deckRef = ref(deck.by, deck.key);
            const itemId = source === "archive" ? `arc:${deckRef}` : `priv:${deckRef}`;
            const rawTakeRef = deck.body.take ? mergedV02.here(deck.body.take) : "";
            const takeRef = rawTakeRef !== "" ? rawTakeRef : undefined;
            const matchedTake = takeRef ? takesByRef.get(takeRef) : undefined;
            if (matchedTake) takesByItemId.set(itemId, matchedTake);

            const rawDeckEvent = deck.body.event ?? matchedTake?.body.event;
            const ctxInfo = resolveContext(deckRef, deck.by, rawDeckEvent);

            let authorizedSharer: { by?: string | undefined; who?: string | undefined } | undefined = deck.body.sharer;
            for (const sh of chronoSharers) {
              if (mergedV02.here(sh.key) !== deckRef && sh.key !== deckRef) continue;
              if (deck.archived !== true && (sh.by === deck.by || coordinators.has(sh.by))) {
                authorizedSharer = sh.body.sharer;
              }
            }
            const rawSharerDid = authorizedSharer?.by?.trim();
            const candidateSharerDid = rawSharerDid?.startsWith("did:")
              ? resolveCityDid(cityView, mergedV02.links.did(rawSharerDid))
              : undefined;
            const resolvedSharerDid = candidateSharerDid && candidateSharerDid !== cityView.did ? candidateSharerDid : undefined;
            const rawSharerWho = authorizedSharer?.who?.trim();
            const resolvedSharerWho = rawSharerWho && !isCitySelfCredit({ name: rawSharerWho }, cityView) ? rawSharerWho : undefined;

            const deckEventRefs = new Set<string>();
            if (ctxInfo.eventRef) deckEventRefs.add(ctxInfo.eventRef);
            for (const cRef of placedChansByTo.get(deckRef) ?? []) {
              if (calByRef.has(cRef)) deckEventRefs.add(cRef);
            }
            const isDeckEventHost = (who: string): boolean => {
              for (const evRef of deckEventRefs) {
                const ev: Happening | undefined = calByRef.get(evRef);
                if (
                  ev &&
                  ((ev.host !== cityView.did && ev.host === who) || (ev.hosts?.some((h) => resolveCityDid(cityView, h) === who) ?? false))
                )
                  return true;
              }
              return false;
            };
            const canEditDeck = (signerDid: string): boolean => {
              if (!signerDid) return false;
              if (signerDid === deck.by) return true;
              if (!publicOnly && resolvedSharerDid !== undefined && signerDid === resolvedSharerDid) return true;
              if (matchedTake !== undefined && signerDid === matchedTake.by) return true;
              if (coordinators.has(signerDid) && (!publicOnly || managed(deck.by, deckRef, rawDeckEvent))) return true;
              return isDeckEventHost(signerDid);
            };

            const deckEdit = editOf([deckRef], deck.by, source === "archive" && deck.archived !== true && deck.body.private !== true);

            const pages = Math.min(Math.max(deck.body.pages, 0), 2000);
            const slideFiles: DeckSlideFile[] = deck.body.files.map(toSlideFile);
            const totalSize = slideFiles.reduce((sum, x) => sum + x.size, 0);

            const partsDurMs = matchedTake ? (matchedTake.body.parts ?? []).reduce((sum, p) => sum + p.dur, 0) : 0;
            const durMs = matchedTake
              ? partsDurMs > 0
                ? partsDurMs
                : Math.max(0, (matchedTake.body.end ?? matchedTake.body.start) - matchedTake.body.start)
              : 0;
            const wave = matchedTake
              ? (matchedTake.body.parts ?? [])
                  .map((p) => p.lv)
                  .join("")
                  .slice(0, 120)
              : "";
            const inlineQuotes = matchedTake ? extractTapeQuotes(matchedTake) : [];

            let flipState: { readonly flips: readonly DeckFlipPoint[]; readonly flipEnd: number } | undefined;
            const matchedTurn = turnsForDeck(matchedTake?.body.turns, slideFiles[0]?.cid, (r) => mergedV02.here(r) === deckRef);
            if (matchedTurn) {
              const fallbackEnd = matchedTurn.end ?? (durMs > 0 ? durMs : (matchedTurn.flips[matchedTurn.flips.length - 1]?.t ?? 0) + 1000);
              flipState = cleanDeckFlips(matchedTurn.flips, pages, fallbackEnd);
            }
            for (const fl of chronoFlips) {
              if (mergedV02.here(fl.key) !== deckRef) continue;
              if (deck.archived === true || !canEditDeck(fl.by)) continue;
              const cleaned = cleanDeckFlips(fl.body.flips, pages, fl.body.end);
              if (cleaned) flipState = cleaned;
            }

            const deckIdentity = identity(deck, DeckMaterials.type, source, {
              ...deck.body,
              ...(rawDeckEvent ? { event: rawDeckEvent } : {}),
            });
            const deckCredits = archiveCreditsOf(deckIdentity);
            const recapWorkKey = `deck:${deckRef}`;
            const articleByLang = new Map<string, DeckArticleRef>();
            const acceptedRecordsByLang = new Map<
              string,
              {
                readonly art: Item<DeckArticle>;
                readonly rawRef: DeckArticleRef;
                readonly baseCredits: CreatorCredits;
                readonly cleared: boolean;
                readonly updateAt?: number | undefined;
              }
            >();
            for (const art of chronoArticles) {
              const artDeck = art.body.deck?.trim();
              if (!artDeck || mergedV02.here(artDeck) !== deckRef) continue;
              if (art.body.work?.trim()) continue;
              if (deck.archived === true || (publicOnly && art.pending)) continue;
              if (allowArticle && !allowArticle(art, recapWorkKey)) continue;
              const lang = art.body.lang === "" ? "" : translationLang(art.body.lang.trim());
              const allowed = art.by === cityView.did || canEditDeck(art.by) || (!articleByLang.has(lang) && residents.has(art.by));
              if (allowed) {
                const update = corrections(
                  ref(art.by, art.key),
                  (by) => by === art.by || (coordinators.has(by) && managed(deck.by, deckRef, rawDeckEvent)),
                  art,
                );
                const rawCredits = update?.credits ?? archiveCreditsOf(art.body);
                const cleared = update !== undefined && !Object.keys(rawCredits).length;
                const credits = normalizeCreditObject(rawCredits);
                const edTitle = art.body.title?.trim();
                const edAbout = art.body.about?.trim();
                const rawRef: DeckArticleRef = {
                  by: art.by,
                  key: art.key,
                  at: art.at,
                  ...(edTitle ? { title: edTitle } : {}),
                  ...(edAbout ? { about: edAbout } : {}),
                  ...credits,
                  ...(cleared ? { creditsCleared: true as const } : {}),
                  lang,
                  cid: art.body.file,
                  size: art.body.size,
                };
                articleByLang.set(lang, rawRef);
                acceptedRecordsByLang.set(lang, { art, rawRef, baseCredits: credits, cleared, updateAt: update?.at });
              }
            }

            const resolvedTitle = deckEdit.title?.trim() ?? (deck.body.title.trim() || slideFiles[0]?.name || "Replay");
            const about = (deckEdit.body ?? deck.body.about ?? "").trim();
            const excerpt = about || inlineQuotes[0]?.text || "";
            const auth =
              source === "archive"
                ? resolvedSharerWho
                  ? { authorDid: deck.by, authorNameOverride: resolvedSharerWho }
                  : resolvedSharerDid
                    ? { authorDid: resolvedSharerDid }
                    : { authorDid: deck.by }
                : { authorDid: deck.by };
            const cover = deckEdit.pic !== undefined && (deckEdit.picAt ?? 0) >= deck.at ? (deckEdit.pic ?? undefined) : deck.body.cover;
            const firstFile = slideFiles[0];

            let recapItem: ArchiveMaterialItem | undefined;
            if (acceptedRecordsByLang.size > 0) {
              const recapId = source === "archive" ? `arc:${recapWorkKey}` : `priv:${recapWorkKey}`;
              const orderedEntries = [...acceptedRecordsByLang.values()].sort(
                (a, b) =>
                  langPriority(a.rawRef.lang) - langPriority(b.rawRef.lang) ||
                  (a.rawRef.lang < b.rawRef.lang ? -1 : a.rawRef.lang > b.rawRef.lang ? 1 : 0),
              );
              const primary = orderedEntries[0];
              if (primary) {
                const primaryArt = primary.art;
                const recapKind = articleWorkKind(primaryArt.body);
                const rawRecapEvent = primaryArt.body.event ?? rawDeckEvent;
                const recapCtx = resolveContext(recapWorkKey, primaryArt.by, rawRecapEvent, undefined, deckRef);
                const performers = eventPerformersOf((rawRecapEvent ? mergedV02.here(rawRecapEvent) : undefined) ?? recapCtx.eventRef);
                const initialEnriched = orderedEntries.map((entry) => {
                  const { art, rawRef, baseCredits, cleared, updateAt } = entry;
                  const enriched = resolveEditionCredits({
                    baseCredits,
                    cleared,
                    workKind: recapKind,
                    source,
                    signerBy: art.by,
                    sharerDid: resolvedSharerDid,
                    parentDeckCredits: deckCredits,
                    eventPerformers: performers,
                  });
                  return { rawRef, art, baseCredits, cleared, updateAt, enriched };
                });
                const siblingDidCreator = initialEnriched.find((e) => !e.cleared && e.enriched.creator?.some((c) => Boolean(c.did)))
                  ?.enriched.creator;
                const groupUpdate = primaryArt.archived
                  ? undefined
                  : corrections(
                      recapWorkKey,
                      (by) =>
                        by === primaryArt.by ||
                        by === deck.by ||
                        isDeckEventHost(by) ||
                        (coordinators.has(by) && managed(deck.by, deckRef, rawRecapEvent)),
                    );
                const normalizedGroupCredits = groupUpdate ? normalizeCreditObject(groupUpdate.credits) : undefined;
                const groupCleared = groupUpdate !== undefined && !Object.keys(normalizedGroupCredits ?? {}).length;
                const enrichedArticles: DeckArticleRef[] = initialEnriched
                  .map(({ art, rawRef, baseCredits, cleared, updateAt, enriched }): DeckArticleRef => {
                    const useGroup = groupUpdate !== undefined && (updateAt === undefined || groupUpdate.at >= updateAt);
                    const finalCredits: CreatorCredits = useGroup
                      ? groupCleared
                        ? {}
                        : (normalizedGroupCredits ?? {})
                      : !cleared && !baseCredits.creator?.length && !enriched.creator?.length && siblingDidCreator
                        ? { ...enriched, creator: siblingDidCreator }
                        : enriched;
                    const finalCleared = useGroup ? groupCleared : cleared;
                    return {
                      by: art.by,
                      key: art.key,
                      at: art.at,
                      ...(rawRef.title ? { title: rawRef.title } : {}),
                      ...(rawRef.about ? { about: rawRef.about } : {}),
                      ...finalCredits,
                      ...(finalCleared ? { creditsCleared: true as const } : {}),
                      lang: rawRef.lang,
                      cid: rawRef.cid,
                      size: rawRef.size,
                    };
                  })
                  .sort((a, b) => (a.lang < b.lang ? -1 : a.lang > b.lang ? 1 : 0));

                const primaryEnriched = enrichedArticles.find((a) => a.lang === primary.rawRef.lang) ?? enrichedArticles[0];
                const splitOwners = new Set<string>([deck.by, ...orderedEntries.map((e) => e.art.by)]);
                const recapEdit = editOf(
                  [recapWorkKey, ref(primaryArt.by, primaryArt.key)],
                  splitOwners,
                  source === "archive" && primaryArt.archived !== true && primaryArt.body.private !== true,
                );
                const titleFromArts = orderedEntries.map((e) => e.art.body.title?.trim()).find((t) => t && t !== "");
                const aboutFromArts = orderedEntries.map((e) => e.art.body.about?.trim()).find((t) => t && t !== "");
                const recapTitle = recapEdit.title?.trim() || titleFromArts || resolvedTitle;
                const recapAbout = (recapEdit.body ?? aboutFromArts ?? "").trim();
                const recapSlides = primaryArt.body.slides ? toSlideFile(primaryArt.body.slides) : firstFile;
                const recapPages = primaryArt.body.pages !== undefined ? Math.min(Math.max(primaryArt.body.pages, 0), 2000) : pages;
                const recapCover =
                  recapEdit.pic !== undefined && (recapEdit.picAt ?? 0) >= primaryArt.at
                    ? (recapEdit.pic ?? undefined)
                    : (primaryArt.body.cover ?? cover);
                const rawFrom = primaryArt.body.from?.map(mergedV02.here) ?? [];
                const recapFrom = [...new Set([deckRef, ...rawFrom])];
                const recapPhotos = resolveCompanionPhotos(recapFrom, source);
                const sourceEvRef = rawRecapEvent ? mergedV02.here(rawRecapEvent) : undefined;
                const sourceEv = sourceEvRef ? calByRef.get(sourceEvRef) : undefined;
                const validSourceEvent =
                  source === "archive" &&
                  sourceEvRef &&
                  sourceEv &&
                  (eventAllows(sourceEv, primaryArt.by) || eventAllows(sourceEv, deck.by)) &&
                  visibleEvent(sourceEv, cityView)
                    ? sourceEvRef
                    : undefined;
                const topCredits = normalizedGroupCredits ?? archiveCreditsOf(primaryEnriched);
                const latestAt = enrichedArticles.reduce((maxAt, a) => Math.max(maxAt, a.at ?? deck.at), 0) || deck.at;

                recapItem = {
                  id: recapId,
                  ref: recapWorkKey,
                  source,
                  ...topCredits,
                  ...(groupCleared ? { creditsCleared: true as const } : {}),
                  ...(source === "archive"
                    ? {
                        origin: { by: primaryArt.by, key: primaryArt.key, type: DeckArticles.type, blockRef: recapWorkKey },
                        ...(validSourceEvent ? { sourceEvent: validSourceEvent } : {}),
                        from: recapFrom,
                      }
                    : {}),
                  kind: "text",
                  workKind: recapKind,
                  title: recapTitle,
                  excerpt: recapAbout || about,
                  ...(recapCover?.cid
                    ? {
                        cid: recapCover.cid,
                        mime: recapCover.type,
                        posterCid: recapCover.cid,
                        posterMime: recapCover.type,
                        width: recapCover.w,
                        height: recapCover.h,
                      }
                    : {}),
                  size: primary.rawRef.size,
                  fileCid: primary.rawRef.cid,
                  fileMime: "application/json",
                  ...auth,
                  ...recapCtx,
                  at: latestAt,
                  article: {
                    workKey: recapWorkKey,
                    kind: recapKind,
                    articles: enrichedArticles,
                    deckRef,
                    deckKey: deck.key,
                    pages: recapPages,
                    ...(recapSlides ? { slides: recapSlides } : {}),
                    ...(recapCover?.cid
                      ? {
                          cover: {
                            cid: recapCover.cid,
                            type: recapCover.type,
                            size: recapCover.size,
                            ...(recapCover.w > 0 ? { w: recapCover.w } : {}),
                            ...(recapCover.h > 0 ? { h: recapCover.h } : {}),
                          },
                        }
                      : {}),
                    ...(recapPhotos ? { photos: recapPhotos } : {}),
                    from: recapFrom,
                  },
                };
              }
            }

            const sortedRawArticles = [...articleByLang.values()].sort((a, b) => (a.lang < b.lang ? -1 : a.lang > b.lang ? 1 : 0));
            const deckMeta: DeckMaterialMeta = {
              key: deck.key,
              pages,
              files: slideFiles,
              ...(takeRef ? { takeRef } : {}),
              ...(flipState ? { flips: flipState.flips, flipEnd: flipState.flipEnd } : {}),
              articles: sortedRawArticles,
              ...(recapItem ? { pairedRecapId: recapItem.id } : {}),
            };

            const deckItem: ArchiveMaterialItem = {
              id: itemId,
              ref: deckRef,
              source,
              ...deckIdentity,
              kind: "file",
              workKind: "replay",
              title: resolvedTitle,
              excerpt,
              ...(cover?.cid
                ? {
                    cid: cover.cid,
                    mime: cover.type,
                    posterCid: cover.cid,
                    posterMime: cover.type,
                    width: cover.w,
                    height: cover.h,
                  }
                : {}),
              size: totalSize,
              ...(firstFile?.cid ? { fileCid: firstFile.cid } : {}),
              ...(firstFile?.type ? { fileMime: firstFile.type } : {}),
              ...(durMs > 0 ? { durationMs: durMs } : {}),
              ...auth,
              ...ctxInfo,
              at: deck.at,
              ...(matchedTake
                ? {
                    tapeKey: matchedTake.key,
                    ...(durMs > 0 ? { tapeDurationMs: durMs } : {}),
                    ...(matchedTake.body.text?.file ? { tapeTextCid: matchedTake.body.text.file } : {}),
                    ...(wave ? { tapeWave: wave } : {}),
                    ...(inlineQuotes.length > 0 ? { inlineQuotes } : {}),
                  }
                : {}),
              deck: deckMeta,
            };

            return { deckItem, ...(recapItem ? { recapItem } : {}) };
          };

          const foldStandaloneArticleGroup = (
            workKey: string,
            groupRecords: readonly Item<DeckArticle>[],
            source: MaterialSource,
            hiddenOwn = false,
          ): ArchiveMaterialItem | undefined => {
            if (groupRecords.length === 0) return undefined;
            const chronoGroup = [...groupRecords].sort(byChrono);
            const first = chronoGroup[0];
            if (!first) return undefined;

            const isEventHostFor = (evRef: string | undefined, who: string): boolean => {
              const ev = evRef ? calByRef.get(mergedV02.here(evRef)) : undefined;
              return (
                !!ev &&
                ((ev.host !== cityView.did && ev.host === who) || (ev.hosts?.some((h) => resolveCityDid(cityView, h) === who) ?? false))
              );
            };

            const isResidentOrLinked = (who: string): boolean => {
              const resolved = resolveCityDid(cityView, mergedV02.links.did(who));
              return residents.has(who) || coordinators.has(who) || residents.has(resolved) || coordinators.has(resolved);
            };
            const trustedOwner =
              chronoGroup.find(
                (r) => r.by === cityView.did || r.archived === true || isResidentOrLinked(r.by) || isEventHostFor(r.body.event, r.by),
              )?.by ?? first.by;

            const ownerRecords = chronoGroup.filter((r) => r.by === trustedOwner);
            const seedRec = ownerRecords[0] ?? first;
            const rawSeedDeck = seedRec.body.deck?.trim();
            const linkedDeckRef = rawSeedDeck ? mergedV02.here(rawSeedDeck) : undefined;
            const linkedDeck = linkedDeckRef ? rawDeckByRef.get(linkedDeckRef) : undefined;
            const rawGroupEvent = chronoGroup.map((r) => r.body.event?.trim()).find((e) => e && e !== "") ?? linkedDeck?.body.event;

            let authorizedSharer: { by?: string | undefined; who?: string | undefined } | undefined = seedRec.body.sharer;
            for (const sh of chronoSharers) {
              const shTarget = mergedV02.here(sh.key);
              if (shTarget !== workKey && sh.key !== workKey && shTarget !== ref(seedRec.by, seedRec.key)) continue;
              if (seedRec.archived !== true && (sh.by === trustedOwner || coordinators.has(sh.by))) {
                authorizedSharer = sh.body.sharer;
              }
            }
            const rawSharerDid = authorizedSharer?.by?.trim();
            const candidateSharerDid = rawSharerDid?.startsWith("did:")
              ? resolveCityDid(cityView, mergedV02.links.did(rawSharerDid))
              : undefined;
            const resolvedSharerDid = candidateSharerDid && candidateSharerDid !== cityView.did ? candidateSharerDid : undefined;
            const rawSharerWho = authorizedSharer?.who?.trim();
            const resolvedSharerWho = rawSharerWho && !isCitySelfCredit({ name: rawSharerWho }, cityView) ? rawSharerWho : undefined;

            const groupEventRefs = new Set<string>();
            if (rawGroupEvent) groupEventRefs.add(mergedV02.here(rawGroupEvent));
            for (const cRef of placedChansByTo.get(workKey) ?? []) {
              if (calByRef.has(cRef)) groupEventRefs.add(cRef);
            }
            const isGroupEventHost = (who: string): boolean => {
              for (const evRef of groupEventRefs) {
                const ev = calByRef.get(evRef);
                if (
                  ev &&
                  ((ev.host !== cityView.did && ev.host === who) || (ev.hosts?.some((h) => resolveCityDid(cityView, h) === who) ?? false))
                )
                  return true;
              }
              return false;
            };
            const canEditGroup = (signerDid: string): boolean => {
              if (!signerDid) return false;
              if (signerDid === trustedOwner || signerDid === cityView.did) return true;
              if (!publicOnly && resolvedSharerDid !== undefined && signerDid === resolvedSharerDid) return true;
              if (coordinators.has(signerDid) && (!publicOnly || managed(trustedOwner, workKey, rawGroupEvent))) return true;
              return isGroupEventHost(signerDid);
            };

            const isStandaloneOriginal =
              (seedRec.body.kind ?? (linkedDeckRef || rawGroupEvent ? "recap" : "article")) === "article" &&
              !linkedDeckRef &&
              !rawGroupEvent;
            const acceptedByLang = new Map<
              string,
              {
                readonly art: Item<DeckArticle>;
                readonly lang: string;
                readonly baseCredits: CreatorCredits;
                readonly cleared: boolean;
                readonly updateAt?: number | undefined;
              }
            >();
            for (const art of chronoGroup) {
              if (publicOnly && art.pending) continue;
              const lang = art.body.lang === "" ? "" : translationLang(art.body.lang.trim());
              const allowed =
                canEditGroup(art.by) ||
                (!acceptedByLang.has(lang) && (art.archived === true || (!isStandaloneOriginal && isResidentOrLinked(art.by))));
              if (!allowed) continue;
              const update = art.archived
                ? undefined
                : corrections(
                    ref(art.by, art.key),
                    (by) => by === art.by || by === trustedOwner || (coordinators.has(by) && managed(trustedOwner, workKey, rawGroupEvent)),
                    art,
                  );
              const rawCredits = update?.credits ?? archiveCreditsOf(art.body);
              const cleared = update !== undefined && !Object.keys(rawCredits).length;
              const credits = normalizeCreditObject(rawCredits);
              acceptedByLang.set(lang, { art, lang, baseCredits: credits, cleared, updateAt: update?.at });
            }
            if (acceptedByLang.size === 0) return undefined;

            const orderedEntries = [...acceptedByLang.values()].sort(
              (a, b) => langPriority(a.lang) - langPriority(b.lang) || (a.lang < b.lang ? -1 : a.lang > b.lang ? 1 : 0),
            );
            const primary = orderedEntries[0];
            if (!primary) return undefined;
            const primaryArt = primary.art;
            const primaryRef = ref(primaryArt.by, primaryArt.key);
            const ctxInfo = resolveContext(workKey, trustedOwner, rawGroupEvent, undefined, primaryRef);
            const explicitKind = orderedEntries.map((e) => e.art.body.kind).find((k) => k !== undefined);
            const resolvedWorkKind: ArticleWorkKind =
              explicitKind ?? (linkedDeckRef || rawGroupEvent || ctxInfo.eventRef ? "recap" : "article");

            const parentDeckCredits = linkedDeck ? normalizeCreditObject(archiveCreditsOf(linkedDeck.body)) : undefined;
            const performers = eventPerformersOf((rawGroupEvent ? mergedV02.here(rawGroupEvent) : undefined) ?? ctxInfo.eventRef);
            const initialEnriched = orderedEntries.map((entry) => {
              const { art, lang, baseCredits, cleared, updateAt } = entry;
              const enriched = resolveEditionCredits({
                baseCredits,
                cleared,
                workKind: resolvedWorkKind,
                source,
                signerBy: art.by,
                archived: art.archived,
                sharerDid: resolvedSharerDid,
                parentDeckCredits,
                eventPerformers: performers,
              });
              return { art, lang, baseCredits, cleared, updateAt, enriched };
            });
            const siblingDidCreator = initialEnriched.find((e) => !e.cleared && e.enriched.creator?.some((c) => Boolean(c.did)))?.enriched
              .creator;
            const groupUpdate = primaryArt.archived
              ? undefined
              : corrections(
                  workKey,
                  (by) =>
                    by === trustedOwner ||
                    by === primaryArt.by ||
                    isGroupEventHost(by) ||
                    (coordinators.has(by) && managed(trustedOwner, workKey, rawGroupEvent)),
                );
            const normalizedGroupCredits = groupUpdate ? normalizeCreditObject(groupUpdate.credits) : undefined;
            const groupCleared = groupUpdate !== undefined && !Object.keys(normalizedGroupCredits ?? {}).length;
            const enrichedArticles: DeckArticleRef[] = initialEnriched
              .map(({ art, lang, baseCredits, cleared, updateAt, enriched }): DeckArticleRef => {
                const useGroup = groupUpdate !== undefined && (updateAt === undefined || groupUpdate.at >= updateAt);
                const finalCredits: CreatorCredits = useGroup
                  ? groupCleared
                    ? {}
                    : (normalizedGroupCredits ?? {})
                  : !cleared && !baseCredits.creator?.length && !enriched.creator?.length && siblingDidCreator
                    ? { ...enriched, creator: siblingDidCreator }
                    : enriched;
                const finalCleared = useGroup ? groupCleared : cleared;
                const edTitle = art.body.title?.trim();
                const edAbout = art.body.about?.trim();
                const edPublishedAt = art.body.publishedAt && art.body.publishedAt > 0 ? Math.min(art.at, art.body.publishedAt) : art.at;
                return {
                  by: art.by,
                  key: art.key,
                  at: art.at,
                  publishedAt: edPublishedAt,
                  ...(edTitle ? { title: edTitle } : {}),
                  ...(edAbout ? { about: edAbout } : {}),
                  ...finalCredits,
                  ...(finalCleared ? { creditsCleared: true as const } : {}),
                  lang,
                  cid: art.body.file,
                  size: art.body.size,
                };
              })
              .sort((a, b) => (a.lang < b.lang ? -1 : a.lang > b.lang ? 1 : 0));

            const primaryEnriched = enrichedArticles.find((a) => a.lang === primary.lang) ?? enrichedArticles[0];
            const groupOwners = workKey.startsWith("deck:")
              ? new Set<string>([trustedOwner, ...(linkedDeck ? [linkedDeck.by] : []), ...orderedEntries.map((e) => e.art.by)])
              : trustedOwner;
            const groupEdit = editOf(
              [workKey, primaryRef],
              groupOwners,
              source === "archive" && primaryArt.archived !== true && primaryArt.body.private !== true,
            );
            const titleFromArts = orderedEntries.map((e) => e.art.body.title?.trim()).find((t) => t && t !== "");
            const aboutFromArts = orderedEntries.map((e) => e.art.body.about?.trim()).find((t) => t && t !== "");
            const fallbackTitle =
              linkedDeck?.body.title.trim() || ctxInfo.eventTitle || (resolvedWorkKind === "recap" ? "Recap" : "Article");
            const resolvedTitle = groupEdit.title?.trim() || titleFromArts || fallbackTitle;
            const resolvedAbout = (groupEdit.body ?? aboutFromArts ?? "").trim();

            const rawSlides = orderedEntries.map((e) => e.art.body.slides).find((sl) => sl !== undefined) ?? linkedDeck?.body.files[0];
            const slides = rawSlides ? toSlideFile(rawSlides) : undefined;
            const rawPages = orderedEntries.map((e) => e.art.body.pages).find((p) => p !== undefined) ?? linkedDeck?.body.pages ?? 0;
            const pages = Math.min(Math.max(rawPages, 0), 2000);
            const rawCover = orderedEntries.map((e) => e.art.body.cover).find((c) => c !== undefined) ?? linkedDeck?.body.cover;
            const cover = groupEdit.pic !== undefined && (groupEdit.picAt ?? 0) >= primaryArt.at ? (groupEdit.pic ?? undefined) : rawCover;

            const collectedFrom: string[] = [];
            if (linkedDeckRef) collectedFrom.push(linkedDeckRef);
            for (const entry of orderedEntries) {
              for (const f of entry.art.body.from ?? []) {
                const mapped = mergedV02.here(f);
                if (!collectedFrom.includes(mapped)) collectedFrom.push(mapped);
              }
            }

            const sourceEvRef = rawGroupEvent ? mergedV02.here(rawGroupEvent) : undefined;
            const sourceEv = sourceEvRef ? calByRef.get(sourceEvRef) : undefined;
            const validSourceEvent =
              source === "archive" &&
              sourceEvRef &&
              sourceEv &&
              (eventAllows(sourceEv, trustedOwner) || eventAllows(sourceEv, primaryArt.by)) &&
              visibleEvent(sourceEv, cityView)
                ? sourceEvRef
                : undefined;

            const topCredits = normalizedGroupCredits ?? archiveCreditsOf(primaryEnriched);
            const auth =
              source === "archive"
                ? resolvedSharerWho
                  ? { authorDid: trustedOwner, authorNameOverride: resolvedSharerWho }
                  : resolvedSharerDid
                    ? { authorDid: resolvedSharerDid }
                    : { authorDid: trustedOwner }
                : { authorDid: trustedOwner };
            const latestAt = enrichedArticles.reduce((maxAt, a) => Math.max(maxAt, a.at ?? primaryArt.at), 0) || primaryArt.at;
            const itemId = source === "archive" ? `arc:${workKey}` : `priv:${workKey}`;
            const deckKey =
              linkedDeck?.key ?? (linkedDeckRef?.includes("~") ? linkedDeckRef.slice(linkedDeckRef.indexOf("~") + 1) : undefined);

            const helperPub = resolveHelperFigures(collectedFrom);
            const companionPhotos = resolveCompanionPhotos(collectedFrom, source);
            return {
              id: itemId,
              ref: workKey,
              source,
              ...topCredits,
              ...(groupCleared ? { creditsCleared: true as const } : {}),
              ...(source === "archive"
                ? {
                    origin: { by: primaryArt.by, key: primaryArt.key, type: DeckArticles.type, blockRef: workKey },
                    ...(validSourceEvent ? { sourceEvent: validSourceEvent } : {}),
                    ...(collectedFrom.length > 0 ? { from: collectedFrom } : {}),
                  }
                : {}),
              kind: "text",
              workKind: resolvedWorkKind,
              title: resolvedTitle,
              excerpt: resolvedAbout,
              ...(cover?.cid
                ? {
                    cid: cover.cid,
                    mime: cover.type,
                    posterCid: cover.cid,
                    posterMime: cover.type,
                    width: cover.w,
                    height: cover.h,
                  }
                : {}),
              size: primaryEnriched?.size ?? primaryArt.body.size,
              fileCid: primaryEnriched?.cid ?? primaryArt.body.file,
              fileMime: "application/json",
              ...auth,
              ...ctxInfo,
              at: latestAt,
              article: {
                workKey,
                kind: resolvedWorkKind,
                ...(hiddenOwn ? { hidden: true as const } : {}),
                articles: enrichedArticles,
                ...(linkedDeckRef ? { deckRef: linkedDeckRef } : {}),
                ...(deckKey ? { deckKey } : {}),
                pages,
                ...(slides ? { slides } : {}),
                ...(cover?.cid
                  ? {
                      cover: {
                        cid: cover.cid,
                        type: cover.type,
                        size: cover.size,
                        ...(cover.w > 0 ? { w: cover.w } : {}),
                        ...(cover.h > 0 ? { h: cover.h } : {}),
                      },
                    }
                  : {}),
                ...(companionPhotos ? { photos: companionPhotos } : {}),
                ...(collectedFrom.length > 0 ? { from: collectedFrom } : {}),
                ...(helperPub ? { legacyPublication: helperPub } : {}),
              },
            };
          };

          const linkPairedRecaps = (list: ArchiveMaterialItem[]): void => {
            const recaps = list.filter((m) => m.workKind === "recap" && m.article !== undefined);
            if (recaps.length === 0) return;
            for (let i = 0; i < list.length; i++) {
              const item = list[i];
              if (!item?.deck || item.deck.pairedRecapId) continue;
              const takeRef = item.deck.takeRef;
              const slideCid = item.deck.files[0]?.cid;
              const matched =
                recaps.find((r) => r.article?.deckRef === item.ref) ??
                recaps.find(
                  (r) =>
                    Boolean(item.eventRef && r.eventRef === item.eventRef) &&
                    ((takeRef !== undefined && Boolean(r.article?.from?.includes(takeRef))) ||
                      (slideCid !== undefined && r.article?.slides?.cid === slideCid) ||
                      Boolean(r.article?.from?.includes(item.ref))),
                );
              if (matched) {
                list[i] = { ...item, deck: { ...item.deck, pairedRecapId: matched.id } };
              }
            }
          };

          const visibleDeckRefs = new Set<string>();
          const visibleDecks = archiveDecksFromHeld(all, cityView, mergedV02);
          for (const d of visibleDecks) {
            visibleDeckRefs.add(ref(d.by, d.key));
            const { deckItem, recapItem } = foldDeckItem(d, "archive", (art) => visibleArticleRefSet.has(ref(art.by, art.key)));
            archiveMaterials.push(deckItem);
            if (recapItem) archiveMaterials.push(recapItem);
          }

          const standaloneGroups = new Map<string, Item<DeckArticle>[]>();
          for (const art of visibleArticles) {
            const artDeck = art.body.deck?.trim();
            if (artDeck && !art.body.work?.trim() && visibleDeckRefs.has(mergedV02.here(artDeck))) continue;
            const wk = articleWorkGroupKey(art, mergedV02.here);
            const list = standaloneGroups.get(wk);
            if (list) list.push(art);
            else standaloneGroups.set(wk, [art]);
          }
          for (const [wk, group] of standaloneGroups) {
            const folded = foldStandaloneArticleGroup(wk, group, "archive");
            if (folded) archiveMaterials.push(folded);
          }
          linkPairedRecaps(archiveMaterials);

          for (const f of visibleFiles) {
            const itemRef = ref(f.by, f.key);
            if (!f.body.event && helperFigureRefs.has(itemRef) && !placedChansByTo.get(itemRef)?.length) continue;
            const ed = editOf([itemRef], f.by, f.archived !== true && f.body.private !== true);
            const title = (ed.title ?? f.body.title).trim();
            const about = (ed.body ?? f.body.about ?? "").trim();
            const ctxInfo = resolveContext(itemRef, f.by, f.body.event, catalogTags(ed.catalog));
            const isImg = f.body.kind === "image";
            const isVid = f.body.kind === "video";
            const cover = !isImg && ed.pic !== undefined && (ed.picAt ?? 0) >= f.at ? (ed.pic ?? undefined) : f.body.cover;
            const cid = isImg || isVid ? f.body.file.cid : cover?.cid;
            const mime = isImg || isVid ? f.body.file.type : cover?.type;
            const width = f.body.w ?? (!isImg ? cover?.w : undefined);
            const height = f.body.h ?? (!isImg ? cover?.h : undefined);
            const auth = resolveAuthor(f.by, itemRef, f.body.sharer);
            const fileIdentity = identity(f, FileMaterials.type, "archive", f.body, ed.catalog);
            const approvedPhoto =
              isImg &&
              !f.archived &&
              !f.pending &&
              !f.body.private &&
              fileIdentity.sourceEvent &&
              accepts(f.by, [itemRef], fileIdentity.sourceEvent, FileMaterials.type);

            archiveMaterials.push({
              id: `arc:${itemRef}`,
              ref: itemRef,
              source: "archive",
              ...fileIdentity,
              ...(approvedPhoto ? { manuscriptPhotoId: recapBlockId(itemRef) } : {}),
              kind: isImg ? "image" : isVid ? "video" : "file",
              workKind: isImg ? "photo" : isVid ? "video" : f.body.kind === "audio" ? "audio" : "file",
              title: title || (isImg ? "活动配图" : isVid ? (f.body.file.name ?? "视频") : (f.body.file.name ?? "文档")),
              excerpt: about || title,
              ...(cid ? { cid } : {}),
              ...(mime ? { mime } : {}),
              size: f.body.file.size,
              fileCid: f.body.file.cid,
              fileMime: f.body.file.type,
              ...(isVid && cover?.cid ? { posterCid: cover.cid, posterMime: cover.type } : {}),
              ...(width !== undefined ? { width } : {}),
              ...(height !== undefined ? { height } : {}),
              ...(f.body.dur !== undefined ? { durationMs: f.body.dur } : {}),
              ...auth,
              ...ctxInfo,
              at: f.at,
            });
          }

          const companions = new Map(rawItems.map((it) => [ref(it.by, it.key), it]));
          const publicCompanions = new Set<string>();
          for (const take of realTakes) {
            if (!take.archived && take.by !== cityView.did && !residents.has(take.by)) continue;
            const companionKey = `tape-${take.key}`;
            const companionRef = ref(take.by, companionKey);
            const companionItem = companions.get(companionRef);
            if (companionItem?.body.private === true || hiddenRefs.has(companionRef)) continue;
            const takeRef = ref(take.by, take.key);
            publicCompanions.add(companionRef);
            const itemId = `arc:${takeRef}`;
            takesByItemId.set(itemId, take);

            const fallbackCtx = resolveContext(companionRef, take.by, take.body.event, companionItem?.body.tags, takeRef);
            const wave = (take.body.parts ?? [])
              .map((p) => p.lv)
              .join("")
              .slice(0, 120);
            const inlineQuotes = extractTapeQuotes(take);
            const durMs = (take.body.parts ?? []).reduce((sum, p) => sum + p.dur, 0);

            archiveMaterials.push({
              id: itemId,
              ref: takeRef,
              source: "archive",
              ...identity(take, Takes.type, "archive", {
                event: companionItem?.body.event ?? take.body.event,
                from: companionItem?.body.from,
                blockRef: companionRef,
                companion: companionItem,
              }),
              kind: "audio",
              workKind: "audio",
              title: take.body.title.trim(),
              excerpt: inlineQuotes[0]?.text ?? "",
              authorDid: take.by,
              ...fallbackCtx,
              at: take.at,
              tapeKey: take.key,
              ...(durMs > 0 ? { tapeDurationMs: durMs } : {}),
              ...(take.body.text?.file ? { tapeTextCid: take.body.text.file } : {}),
              ...(wave ? { tapeWave: wave } : {}),
              ...(inlineQuotes.length > 0 ? { inlineQuotes } : {}),
            });
          }

          for (const reel of realReels) {
            if (reel.by !== cityView.did && !inOffice.has(reel.by)) continue;
            const reelRef = ref(reel.by, reel.key);
            const synthRef = ref(reel.by, `reel-${reel.key}`);
            if (hiddenRefs.has(reelRef) || hiddenRefs.has(synthRef)) continue;
            const itemId = `arc:reel:${reelRef}`;
            reelsByItemId.set(itemId, reel);

            const spaceName = (reel.body.spaceName ?? "").trim() || spaceNameByRef.get(reel.body.space) || "";
            const defaultTitle = defaultVenueReelTitle(spaceName);
            const title = editOf([synthRef, reelRef], reel.by, true).title?.trim() ?? defaultTitle;

            const ctxInfo = resolveContext(synthRef, reel.by, undefined, ["Venue", "Recording"], reelRef);
            const orderedParts = [...reel.body.parts].sort((a, b) => a.n - b.n || a.t0 - b.t0);
            const partsDur = orderedParts.reduce((m, p) => Math.max(m, p.t0 + p.dur), 0);
            const durMs = partsDur > 0 ? partsDur : Math.max(0, reel.body.end - reel.body.start);
            const totalSize = orderedParts.reduce((sum, p) => sum + p.size, 0);
            const firstPart = orderedParts[0];
            const wave = orderedParts
              .map((p) => p.lv)
              .join("")
              .slice(0, 120);
            const excerpt =
              reel.body.state === "recording"
                ? spaceName
                  ? `${spaceName} · Recording live`
                  : "Recording live"
                : spaceName
                  ? `${spaceName} · Venue recording`
                  : "Venue recording";

            archiveMaterials.push({
              id: itemId,
              ref: reelRef,
              source: "archive",
              ...identity(reel, Reels.type, "archive", { blockRef: synthRef }),
              kind: "audio",
              workKind: "audio",
              title,
              excerpt,
              ...(firstPart?.file ? { fileCid: firstPart.file } : {}),
              fileMime: firstPart?.mime || reel.body.mime,
              ...(totalSize > 0 ? { size: totalSize } : {}),
              ...(durMs > 0 ? { durationMs: durMs, tapeDurationMs: durMs } : {}),
              authorDid: reel.by,
              ...ctxInfo,
              at: reel.at,
              tapeKey: `reel-${reel.key}`,
              ...(wave ? { tapeWave: wave } : {}),
              reelState: reel.body.state,
              spaceRef: reel.body.space,
              ...(spaceName ? { spaceName } : {}),
            });
          }

          const latestReportByEvent = new Map<string, LiveReport>();
          const sortedReports = [...rawReports].sort(
            (a, b) => b.body.archivedAt - a.body.archivedAt || b.at - a.at || compareCid(b.cid, a.cid),
          );
          for (const rep of sortedReports) {
            const evRef = mergedV02.here(rep.body.event);
            if (!evRef || latestReportByEvent.has(evRef)) continue;
            const ev = calByRef.get(evRef);
            if (!ev) continue;
            const canMod =
              (ev.hosts ?? (ev.host === cityView.did ? [] : [ev.host])).some((h) => resolveCityDid(cityView, h) === rep.by) ||
              !!ev.body.mods?.includes(rep.by) ||
              inOffice.has(rep.by);
            if (!canMod) continue;
            latestReportByEvent.set(evRef, rep);
          }

          for (const [evRef, rep] of latestReportByEvent) {
            const companionKey = liveReportArchiveKey(rep.key);
            const companionRef = ref(rep.by, companionKey);
            const companionItem = companions.get(companionRef);
            if (companionItem?.body.private === true || hiddenRefs.has(companionRef)) continue;
            publicCompanions.add(companionRef);
            const ed = editOf([companionRef], rep.by, true);
            const title = (ed.title ?? rep.body.title).trim();
            const about = ed.body ?? rep.body.about;
            const fullText = formatLiveReportSummary({ ...rep.body, ...(about !== undefined ? { about } : {}) });
            const ctxInfo = resolveContext(companionRef, rep.by, evRef, companionItem?.body.tags);
            const auth = resolveAuthor(rep.by, companionRef, companionItem?.body.sharer);

            archiveMaterials.push({
              id: `arc:${companionRef}`,
              ref: companionRef,
              source: "archive",
              ...identity(rep, LiveReports.type, "archive", {
                event: companionItem?.body.event ?? evRef,
                from: companionItem?.body.from,
                blockRef: companionRef,
                companion: companionItem,
              }),
              kind: "text",
              workKind: "text",
              title: title || "现场讨论",
              excerpt: publicOnly ? (about ?? "").slice(0, 220) : (about?.trim() || rep.body.agree?.trim() || fullText).slice(0, 220),
              ...(!publicOnly ? { fullText, fileCid: rep.body.pack.file, fileMime: LIVE_PACK_TYPE, size: rep.body.pack.size } : {}),
              ...auth,
              ...ctxInfo,
              at: rep.at,
            });
          }

          const visibleItems = archiveFromHeld(all, cityView, mergedV02);
          for (const item of visibleItems) {
            const itemRef = ref(item.by, item.key);
            if (publicCompanions.has(itemRef)) continue;
            const ed = editOf([itemRef], item.by, item.archived !== true);
            const title = (ed.title ?? item.body.title).trim();
            const ctxInfo = resolveContext(itemRef, item.by, item.body.event, [...(item.body.tags ?? []), ...catalogTags(ed.catalog)]);
            const auth = {
              ...resolveAuthor(item.by, itemRef, item.body.sharer),
              ...identity(item, Materials.type, "archive", item.body, ed.catalog),
            };

            if (item.body.kind === "link") {
              const desc = (ed.desc ?? item.body.about ?? item.body.desc ?? "").trim();
              const linkPic = ed.pic !== undefined && (ed.picAt ?? 0) >= item.at ? (ed.pic ?? undefined) : item.body.pic;
              archiveMaterials.push({
                id: `arc:${itemRef}`,
                ref: itemRef,
                source: "archive",
                kind: "link",
                workKind: "link",
                title: title || (item.body.url ?? "外部链接"),
                excerpt: desc || (item.body.url ?? ""),
                ...(item.body.url ? { url: item.body.url } : {}),
                ...(linkPic?.cid ? { cid: linkPic.cid, mime: linkPic.type, size: linkPic.size } : {}),
                ...auth,
                ...ctxInfo,
                at: item.at,
              });
            } else {
              const fullText = (ed.body ?? item.body.text ?? "").trim();
              const pub = item.body.kind === "text" ? item.body.publication : undefined;
              const pubWorkKind: ArticleWorkKind = ctxInfo.eventRef || item.body.event?.trim() ? "recap" : "article";
              const textWorkKind: MaterialWorkKind =
                item.body.kind === "audio" ? "audio" : pub ? pubWorkKind : classifyArchiveTextItem(item.body);
              const pubFrom = item.body.from?.map(mergedV02.here);
              archiveMaterials.push({
                id: `arc:${itemRef}`,
                ref: itemRef,
                source: "archive",
                kind: item.body.kind === "audio" ? "audio" : "text",
                workKind: textWorkKind,
                ...(isArchiveText(item.body.kind) ? { textKind: item.body.kind } : {}),
                ...(pub
                  ? {
                      publication: pub,
                      article: {
                        workKey: itemRef,
                        kind: pubWorkKind,
                        articles: [],
                        pages: pub.figures.reduce((max, fig) => Math.max(max, fig.slide), 0),
                        ...(pubFrom?.length ? { from: pubFrom } : {}),
                        legacyPublication: pub,
                      },
                    }
                  : {}),
                title: title || (fullText.split("\n")[0]?.slice(0, 48) ?? "文本"),
                excerpt: fullText.slice(0, 220),
                fullText,
                ...auth,
                ...ctxInfo,
                at: item.at,
              });
            }
          }

          archiveMaterials.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

          const ownPrivateMaterials: ArchiveMaterialItem[] = [];
          const ownHiddenMaterials: ArchiveMaterialItem[] = [];
          const me = publicOnly ? "" : cityView.me;
          if (me) {
            const latestOwnMark = new Map<string, string>();
            for (const m of [...arcMarks].filter((x) => x.by === me).sort((a, b) => b.at - a.at || (a.cid < b.cid ? 1 : -1))) {
              if (!latestOwnMark.has(m.key)) latestOwnMark.set(m.key, m.body.to);
            }

            const foldedPrivateDeckRefs = new Set<string>();
            for (const d of rawDecks) {
              if (d.by !== me || d.archived === true) continue;
              const itemRef = ref(d.by, d.key);
              const markState = latestOwnMark.get(itemRef);
              if (markState === "drop") continue;
              if (!((d.body.private === true && markState !== "open") || markState === "mine")) continue;
              foldedPrivateDeckRefs.add(itemRef);
              const { deckItem, recapItem } = foldDeckItem(d, "private", (art, workKey) => {
                const artMark = latestOwnMark.get(ref(art.by, art.key)) ?? latestOwnMark.get(workKey);
                if (artMark === "drop") return false;
                return (art.body.private === true && artMark !== "open") || artMark === "mine";
              });
              ownPrivateMaterials.push(deckItem);
              if (recapItem) ownPrivateMaterials.push(recapItem);
            }

            const privateArticleGroups = new Map<string, Item<DeckArticle>[]>();
            const hiddenArticleGroups = new Map<string, Item<DeckArticle>[]>();
            for (const art of chronoArticles) {
              if (art.archived === true) continue;
              const artDeck = art.body.deck?.trim();
              const resolvedDeckRef = artDeck ? mergedV02.here(artDeck) : undefined;
              const deckOwner = resolvedDeckRef ? rawDeckByRef.get(resolvedDeckRef)?.by : undefined;
              if (art.by !== me && (!resolvedDeckRef || Boolean(art.body.work?.trim()) || deckOwner !== me)) continue;
              if (resolvedDeckRef && !art.body.work?.trim() && foldedPrivateDeckRefs.has(resolvedDeckRef)) continue;
              const itemRef = ref(art.by, art.key);
              const wk = articleWorkGroupKey(art, mergedV02.here);
              const markState = latestOwnMark.get(itemRef) ?? latestOwnMark.get(wk);
              if (markState === "drop") continue;
              const isPrivateOwn = (art.body.private === true && markState !== "open" && markState !== "hide") || markState === "mine";
              const isHiddenOwn = !isPrivateOwn && art.by === me && markState === "hide" && !visibleArticleRefSet.has(itemRef);
              if (isPrivateOwn) {
                const list = privateArticleGroups.get(wk);
                if (list) list.push(art);
                else privateArticleGroups.set(wk, [art]);
              } else if (isHiddenOwn) {
                const list = hiddenArticleGroups.get(wk);
                if (list) list.push(art);
                else hiddenArticleGroups.set(wk, [art]);
              }
            }
            for (const [wk, group] of privateArticleGroups) {
              const folded = foldStandaloneArticleGroup(wk, group, "private");
              if (folded) ownPrivateMaterials.push(folded);
            }
            for (const [wk, group] of hiddenArticleGroups) {
              const folded = foldStandaloneArticleGroup(wk, group, "private", true);
              if (folded) ownHiddenMaterials.push(folded);
            }
            linkPairedRecaps(ownPrivateMaterials);

            for (const f of rawFiles) {
              if (f.by !== me) continue;
              const itemRef = ref(f.by, f.key);
              const markState = latestOwnMark.get(itemRef);
              if (markState === "drop") continue;
              if (!((f.body.private === true && markState !== "open") || markState === "mine")) continue;
              const ed = editOf([itemRef], f.by, false);
              const title = (ed.title ?? f.body.title).trim();
              const about = (ed.body ?? f.body.about ?? "").trim();
              const ctxInfo = resolveContext(itemRef, f.by, f.body.event);
              const isImg = f.body.kind === "image";
              const isVid = f.body.kind === "video";
              const cover = !isImg && ed.pic !== undefined && (ed.picAt ?? 0) >= f.at ? (ed.pic ?? undefined) : f.body.cover;
              const cid = isImg || isVid ? f.body.file.cid : cover?.cid;
              const mime = isImg || isVid ? f.body.file.type : cover?.type;
              const width = f.body.w ?? (!isImg ? cover?.w : undefined);
              const height = f.body.h ?? (!isImg ? cover?.h : undefined);
              ownPrivateMaterials.push({
                id: `priv:${itemRef}`,
                ref: itemRef,
                source: "private",
                ...identity(f, FileMaterials.type, "private", f.body),
                kind: isImg ? "image" : isVid ? "video" : "file",
                workKind: isImg ? "photo" : isVid ? "video" : f.body.kind === "audio" ? "audio" : "file",
                title:
                  title || (isImg ? "不公开图片素材" : isVid ? (f.body.file.name ?? "不公开视频") : (f.body.file.name ?? "不公开文档")),
                excerpt: about || "仅自己可见的档案素材",
                ...(cid ? { cid } : {}),
                ...(mime ? { mime } : {}),
                size: f.body.file.size,
                fileCid: f.body.file.cid,
                fileMime: f.body.file.type,
                ...(isVid && cover?.cid ? { posterCid: cover.cid, posterMime: cover.type } : {}),
                ...(width !== undefined ? { width } : {}),
                ...(height !== undefined ? { height } : {}),
                ...(f.body.dur !== undefined ? { durationMs: f.body.dur } : {}),
                authorDid: me,
                ...ctxInfo,
                at: f.at,
              });
            }

            for (const item of rawItems) {
              if (item.by !== me) continue;
              const itemRef = ref(item.by, item.key);
              const markState = latestOwnMark.get(itemRef);
              if (markState === "drop") continue;
              if (!((item.body.private === true && markState !== "open") || markState === "mine")) continue;
              const ed = editOf([itemRef], item.by, false);
              const title = (ed.title ?? item.body.title).trim();
              const fullText = (ed.body ?? item.body.text ?? item.body.about ?? "").trim();
              const ctxInfo = resolveContext(itemRef, item.by, item.body.event, item.body.tags);
              const pub = item.body.kind === "text" ? item.body.publication : undefined;
              const pubWorkKind: ArticleWorkKind = ctxInfo.eventRef || item.body.event?.trim() ? "recap" : "article";
              const textWorkKind: MaterialWorkKind =
                item.body.kind === "audio" || item.body.kind === "link"
                  ? item.body.kind
                  : pub
                    ? pubWorkKind
                    : classifyArchiveTextItem(item.body);
              ownPrivateMaterials.push({
                id: `priv:${itemRef}`,
                ref: itemRef,
                source: "private",
                ...identity(item, Materials.type, "private", item.body),
                kind: item.body.kind === "audio" || item.body.kind === "link" ? item.body.kind : "text",
                workKind: textWorkKind,
                ...(isArchiveText(item.body.kind) ? { textKind: item.body.kind } : {}),
                ...(pub
                  ? {
                      publication: pub,
                      article: {
                        workKey: itemRef,
                        kind: pubWorkKind,
                        articles: [],
                        pages: pub.figures.reduce((max, fig) => Math.max(max, fig.slide), 0),
                        legacyPublication: pub,
                      },
                    }
                  : {}),
                title: title || (item.body.kind === "link" ? (item.body.url ?? "不公开链接") : "不公开文本"),
                excerpt: fullText.slice(0, 220) || (item.body.url ?? "仅自己可见的档案素材"),
                ...(fullText ? { fullText } : {}),
                ...(item.body.url ? { url: item.body.url } : {}),
                ...(item.body.pic?.cid ? { cid: item.body.pic.cid, mime: item.body.pic.type, size: item.body.pic.size } : {}),
                authorDid: me,
                ...ctxInfo,
                at: item.at,
              });
            }
          }

          ownPrivateMaterials.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
          ownHiddenMaterials.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

          let visible = archiveMaterials;
          if (publicOnly) {
            const pending = new Set(
              [...rawItems, ...rawFiles, ...rawDecks, ...chronoArticles, ...realTakes, ...realReels, ...rawReports]
                .filter((r) => r.pending)
                .map((r) => ref(r.by, r.key)),
            );
            visible = archiveMaterials.filter((item) => {
              if (!item.origin) return false;
              const { by, key, type, blockRef } = item.origin;
              const aliases = [blockRef, item.ref, ref(by, key)];
              if (!aliases.some((r) => pending.has(r)) && accepts(by, aliases, item.sourceEvent, type)) return true;
              takesByItemId.delete(item.id);
              reelsByItemId.delete(item.id);
              return false;
            });
          }
          return {
            channels,
            archiveMaterials: visible,
            ownPrivateMaterials,
            ownHiddenMaterials,
            takesByItemId,
            reelsByItemId,
          };
        },
      };
    },
  };
}
