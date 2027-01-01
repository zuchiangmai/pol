import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import { photoFileName } from "@pol/app-kit";
import {
  type ArchiveMaterialItem,
  archiveMaterialsUnit,
  archivePublicPlacements,
  archiveSlugTitleOf,
  articleWorkGroupKey,
  calendarFromHeld,
  compileManuscript,
  type DeckArticleRef,
  DeckArticles,
  defaultPublicEdition,
  detectArticleLang,
  EVENT_SPAN_MS,
  type EventInitiatorCity,
  eventInitiatorDids,
  eventSlug,
  FEED_POST_TYPE,
  type FeedPostBody,
  FeedPosts,
  fileCid,
  formatEventTime,
  GARDEN_REVOKE_TYPE,
  type GardenSiteRouteInfo,
  type GardenWorkTaxonomy,
  type Happening,
  heldInCidOrder,
  inspectGardenSiteRoutes,
  isCreatorDid,
  isPublicCalendarEvent,
  isPublicOriginalArticleCandidate,
  isValidFeedPostKey,
  type Manuscript,
  Materials,
  normalizeArticleLang,
  type PublicArticleResolveOptions,
  parseHeld,
  publicationBlocks,
  publicationBody,
  type ResolvedPublicArticle,
  ref,
  resolveEventInitiators,
  resolveEventPerformers,
  resolveEventSlug,
  resolveGardenWorkBaseSlug,
  resolvePublicOriginalArticle,
  resolvePublicOriginalArticles,
  revokedAtOf,
  SEAT_STEP_TYPES,
  SITE_NAME,
  SITE_WORK_TYPE,
  SiteWorks,
  seatDid,
  seatKey,
  seatOfDid,
  seatsOf,
  v02FromHeld,
} from "@pol/app-kit/kinds";
import type { PageAlternate, PagePreview, SitemapEntry } from "@pol/city-head/head";
import { CITY_CARD_KEY, CITY_CARD_TYPE, type CityView, cardOf, citySeatMaps, resolveCityDid } from "@pol/contract/city";
import { type IconType, pictureSize } from "@pol/contract/logo";
import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { recordCodeMap, recordSlug, resolveRecordSlug } from "@pol/contract/routes";
import type { PersonStore, Storage } from "@pol/host";
import {
  Cid,
  type CityState,
  decode,
  type Header,
  heldAt,
  INVITE_TYPE,
  type OfficeTerm,
  RAW,
  ROLE_TYPE,
  toHex,
  type ValueMap,
} from "@pol/zu";
import type { ArticleDelivery, ArticleRevision, DeliveredArticle } from "./article-delivery.ts";
import { renderReader } from "./article-reader.ts";
import { feedRoutePreview, feedSitemapEntries, type IndexedFeedPost } from "./feed-seo.ts";
import {
  BCP47_LANG,
  type BreadcrumbItem,
  buildBreadcrumbJsonLd,
  type CreditedWorkSummary,
  creditsToJsonLdActors,
  escapeHtml,
  escapeMdLabel,
  formatMarkdownTwin,
  isoDateOf,
  isoLastmodOf,
  loadCachedManuscript,
  type ManuscriptCache,
  type ReadBlobBytes,
  renderBreadcrumbsHtml,
  renderBylineHtml,
  renderBylineMarkdown,
  renderManuscriptBlocksHtml,
  resolveWorkCredits,
  type SeoCityContext,
  workCreditsPerson,
  workEditionCredits,
} from "./seo.ts";

const MAX_PICTURE_BYTES = 3_145_728;
const RESERVED_EVENT_SEGMENTS = new Set(["new", "host-apply", "peek"]);

type PictureType = IconType | "image/webp";

export interface Picture {
  readonly bytes: Uint8Array;
  readonly type: PictureType;
  readonly w: number;
  readonly h: number;
  readonly wide: boolean;
  readonly version: string;
}

export interface Preview {
  readonly page: PagePreview;
  readonly image?: Picture;
  readonly icon?: Picture;
}

function webpSize(bytes: Uint8Array): { readonly w: number; readonly h: number } | undefined {
  if (bytes.length < 30) return undefined;
  const tag = (i: number) => String.fromCharCode(bytes[i] ?? 0, bytes[i + 1] ?? 0, bytes[i + 2] ?? 0, bytes[i + 3] ?? 0);
  if (tag(0) !== "RIFF" || tag(8) !== "WEBP") return undefined;
  const u16 = (i: number) => (bytes[i] ?? 0) | ((bytes[i + 1] ?? 0) << 8);
  const u24 = (i: number) => u16(i) | ((bytes[i + 2] ?? 0) << 16);
  const chunk = tag(12);
  if (chunk === "VP8X") return { w: u24(24) + 1, h: u24(27) + 1 };
  if (chunk === "VP8L" && bytes[20] === 0x2f) {
    const bits = (u16(21) | (u16(23) << 16)) >>> 0;
    return { w: (bits & 0x3fff) + 1, h: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8 " && ((bytes[20] ?? 1) & 1) === 0 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return { w: u16(26) & 0x3fff, h: u16(28) & 0x3fff };
  }
  return undefined;
}

function pictureOf(bytes: Uint8Array | undefined): Picture | undefined {
  if (!bytes || bytes.length > MAX_PICTURE_BYTES) return undefined;
  for (const type of ["image/jpeg", "image/png", "image/webp"] as const) {
    const size = type === "image/webp" ? webpSize(bytes) : pictureSize(type, bytes);
    if (!size || size.w <= 0 || size.h <= 0 || size.w > 8192 || size.h > 8192) continue;
    return {
      bytes,
      type,
      w: size.w,
      h: size.h,
      wide: size.w / size.h >= 1.5,
      version: createHash("sha256").update(bytes).digest("hex").slice(0, 16),
    };
  }
  return undefined;
}

const isMap = (value: unknown): value is ValueMap => value !== null && typeof value === "object" && !Array.isArray(value);
const cleanText = (value: string | undefined, limit: number): string => (value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
const sha256Hex = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

function bodyOf(store: PersonStore, header: Header): ValueMap | undefined {
  if (header.body === null) return undefined;
  const bytes = store.getBody(header.body);
  if (!bytes) return undefined;
  const value = decode(bytes);
  return isMap(value) ? value : undefined;
}

export function isPublicPreviewRecordType(type: string): boolean {
  return (
    type.startsWith("ev/") ||
    type.startsWith("arc/") ||
    type.startsWith("site/") ||
    type.startsWith("garden/") ||
    type === "tape/take" ||
    type === "tape/reel" ||
    type === "space/item" ||
    type === "live/report" ||
    type === "sola/auto" ||
    type === "sola/account" ||
    type === "v02/link" ||
    type === "city/role" ||
    type === "city/invite" ||
    type === FEED_POST_TYPE ||
    type === CITY_CARD_TYPE ||
    type.startsWith("seat/")
  );
}

export interface BlockEntry {
  readonly id: string;
  readonly item: ArchiveMaterialItem;
}

export interface ResolvedPublicArticleEntry {
  readonly block: BlockEntry;
  readonly item: ArchiveMaterialItem;
  readonly article: ResolvedPublicArticle;
  readonly meta: ResolvedWorkMeta;
}

export interface PublicOriginalArticleCache {
  readonly blocks: readonly BlockEntry[];
  readonly siteOfDid: ((did: string) => GardenSiteRouteInfo | undefined) | undefined;
  readonly cityDid: string;
  readonly cityLabel: string;
  readonly byBlockId: ReadonlyMap<string, ResolvedPublicArticleEntry>;
  readonly byWorkRef: ReadonlyMap<string, ResolvedPublicArticleEntry>;
  readonly byPrimaryHandle: ReadonlyMap<string, readonly ResolvedPublicArticleEntry[]>;
  readonly byPrimarySlug: ReadonlyMap<string, ResolvedPublicArticleEntry>;
  readonly byAuthorDid: ReadonlyMap<string, readonly ResolvedPublicArticleEntry[]>;
  readonly all: readonly ResolvedPublicArticleEntry[];
  readonly pendingBlobCids: readonly Cid[];
}

export interface PublicIndex {
  readonly visibleEvents: readonly Happening[];
  readonly eventCodes: ReadonlyMap<string, string>;
  readonly eventChannels: readonly { readonly id: string; readonly ev: Happening; readonly blocks: readonly BlockEntry[] }[];
  readonly eventChannelCodes: ReadonlyMap<string, string>;
  readonly topicChannels: readonly { readonly id: string; readonly rawId: string; readonly title: string; readonly at: number }[];
  readonly topicChannelCodes: ReadonlyMap<string, string>;
  readonly blocks: readonly BlockEntry[];
  readonly blockCodes: ReadonlyMap<string, string>;
  readonly plazaWorks: readonly { readonly id: string; readonly blockId: string; readonly item: ArchiveMaterialItem }[];
  readonly plazaWorkCodes: ReadonlyMap<string, string>;
  readonly feedPosts?: readonly IndexedFeedPost[];
  readonly materials: readonly ArchiveMaterialItem[];
  readonly eventByRef: ReadonlyMap<string, Happening>;
  readonly blockByItemId: ReadonlyMap<string, BlockEntry>;
  readonly blockByRef: ReadonlyMap<string, BlockEntry>;
  readonly cityScope?: { readonly did: string; readonly label: string };
  readonly seatDids?: Readonly<Record<string, string>>;
  readonly resolveDid?: (did: string) => string;
  readonly resolveGardenSite?: (did: string) => GardenSiteRouteInfo | undefined;
  readonly hasBlob?: (cid: Cid) => boolean;
  readonly publicArticles?: PublicOriginalArticleCache;
  readonly articleHistory?: ReadonlyMap<string, readonly ArticleRevision[]>;
  readonly workOrigins?: ReadonlyMap<
    string,
    {
      readonly initialTitle?: string;
      readonly initialGardenSlug?: string;
      readonly initialFileCid?: string;
      readonly initialPages?: number;
      readonly initialAt?: number;
      readonly revisionCount: number;
    }
  >;
}

const SITE_RESERVED_HANDLES: ReadonlySet<string> = new Set(["admin", "city", "pol", "polis", "root", "www", "zu"]);
const SITE_SEAT_STEP_SET: ReadonlySet<string> = new Set(SEAT_STEP_TYPES);

function isSiteRoutingRecordType(type: string): boolean {
  return (
    type.startsWith("site/") ||
    type === "garden/name" ||
    type === GARDEN_REVOKE_TYPE ||
    type === "v02/link" ||
    type === INVITE_TYPE ||
    type === ROLE_TYPE ||
    SITE_SEAT_STEP_SET.has(type)
  );
}

function buildStorageGardenSites(
  siteHeld: readonly HeldRecord[],
  city: string,
  cityState: CityState,
  terms: readonly OfficeTerm[],
  view: CityView,
  v02: ReturnType<typeof v02FromHeld>,
  now: number,
  contentDids?: ReadonlySet<string>,
): ReadonlyMap<string, GardenSiteRouteInfo> {
  const office = (did: string, at: number) => heldAt(terms, did, "coordinator", at) || (city !== "" && did === city);
  const seats = seatsOf(siteHeld, city, office);
  const revoked = revokedAtOf(siteHeld, city, office);
  const leftBefore = (did: string, at: number): boolean => {
    const left = cityState.left.get(did)?.at;
    return left !== undefined && at <= left;
  };
  const canonicalOf = (did: string): string => resolveCityDid(view, seats.did(v02.links.did(did)));

  const latestNameByDid = new Map<string, { readonly name: string; readonly at: number }>();
  const v02NameByHandle = new Map<string, { readonly did: string; readonly at: number }>();
  for (const r of siteHeld) {
    if (r.header.to !== city || r.header.type !== "garden/name" || r.header.body === null) continue;
    const at = Number(r.header.at);
    if (r.header.by === city && isMap(r.body) && isMap(r.body.v02)) {
      const oldBy = typeof r.body.v02.by === "string" ? r.body.v02.by : "";
      const oldKey = typeof r.body.v02.key === "string" ? r.body.v02.key.toLowerCase() : "";
      const oldAt = typeof r.body.v02.at === "number" ? r.body.v02.at : 0;
      if (!/^[0-9a-f]{64}$/.test(oldBy) || !SITE_NAME.test(oldKey) || SITE_RESERVED_HANDLES.has(oldKey)) continue;
      const standInDid = `did:v02:${oldBy}`;
      if ((revoked.get(standInDid) ?? -1) >= 0) continue;
      const mappedDid = canonicalOf(standInDid);
      if (cityState.left.has(mappedDid)) continue;
      v02NameByHandle.set(oldKey, { did: mappedDid, at: oldAt });
      continue;
    }
    const key = r.header.key.toLowerCase();
    if (!SITE_NAME.test(key) || SITE_RESERVED_HANDLES.has(key)) continue;
    const signer = r.header.by;
    const rev = Math.max(revoked.get(signer) ?? -1, revoked.get(canonicalOf(signer)) ?? -1);
    if (leftBefore(signer, at) || (rev >= 0 && at <= rev)) continue;
    const canonical = canonicalOf(signer);
    const prev = latestNameByDid.get(canonical);
    if (!prev || at > prev.at) latestNameByDid.set(canonical, { name: key, at });
  }

  const handleHolder = new Map<string, { readonly did: string; readonly at: number }>();
  for (const [did, entry] of latestNameByDid) {
    const prev = handleHolder.get(entry.name);
    if (!prev || entry.at >= prev.at) handleHolder.set(entry.name, { did, at: entry.at });
  }
  const handleByDid = new Map<string, string>();
  for (const [name, { did }] of handleHolder) handleByDid.set(did, name);
  for (const [name, { did }] of v02NameByHandle) {
    if (!handleHolder.has(name) && !handleByDid.has(did)) {
      handleHolder.set(name, { did, at: 0 });
      handleByDid.set(did, name);
    }
  }
  for (const s of seats.list) {
    const n = s.name.toLowerCase();
    if (!SITE_NAME.test(n) || SITE_RESERVED_HANDLES.has(n) || handleHolder.has(n)) continue;
    if (s.claim && leftBefore(s.claim.by, s.claim.at)) continue;
    const targetDid =
      s.claim?.assigned !== undefined
        ? s.released
          ? undefined
          : s.claim.by
        : s.claim
          ? handleByDid.has(s.claim.by)
            ? undefined
            : s.claim.by
          : now <= s.until
            ? seatDid(s.cid)
            : undefined;
    if (targetDid && !handleByDid.has(targetDid)) {
      handleHolder.set(n, { did: targetDid, at: 0 });
      handleByDid.set(targetDid, n);
    }
  }

  const ownIndexByDid = new Map<string, { readonly body: ValueMap; readonly at: number }>();
  const seatIndexByCid = new Map<string, { readonly body: ValueMap; readonly at: number }>();
  const v02IndexByDid = new Map<string, { readonly body: ValueMap; readonly at: number }>();
  const ownCardByDid = new Set<string>();
  const seatCardByCid = new Set<string>();
  const v02CardByDid = new Set<string>();
  const pagesByDid = new Map<
    string,
    Map<string, { readonly key: string; readonly slug?: string; readonly title?: string; readonly at: number }>
  >();
  const curationsByDid = new Map<
    string,
    Map<string, { readonly key: string; readonly title?: string; readonly slug?: string; readonly enabled?: boolean; readonly at: number }>
  >();
  const worksByDid = new Map<string, Map<string, { readonly taxonomy: GardenWorkTaxonomy; readonly at: number }>>();

  for (const r of siteHeld) {
    if (r.header.to !== city || r.header.body === null || !isMap(r.body)) continue;
    const at = Number(r.header.at);
    if (r.header.type === "site/index") {
      if (r.header.by === city && isMap(r.body.v02)) {
        const oldBy = typeof r.body.v02.by === "string" ? r.body.v02.by : "";
        const oldKey = typeof r.body.v02.key === "string" ? r.body.v02.key : "";
        const oldAt = typeof r.body.v02.at === "number" ? r.body.v02.at : 0;
        if (!/^[0-9a-f]{64}$/.test(oldBy) || oldKey !== "site") continue;
        const standInDid = `did:v02:${oldBy}`;
        if ((revoked.get(standInDid) ?? -1) >= 0) continue;
        const mapped = canonicalOf(standInDid);
        const prev = v02IndexByDid.get(mapped);
        if (!prev || oldAt > prev.at) v02IndexByDid.set(mapped, { body: r.body, at: oldAt });
        continue;
      }
      if (r.header.key === "site") {
        const rev = revoked.get(r.header.by);
        if (rev !== undefined && at <= rev) continue;
        const prev = ownIndexByDid.get(r.header.by);
        if (!prev || at > prev.at) ownIndexByDid.set(r.header.by, { body: r.body, at });
        continue;
      }
      for (const s of seats.list) {
        if (r.header.key !== seatKey(s.cid, "site")) continue;
        if ((r.header.by !== s.by && !office(r.header.by, at)) || (s.claim && at > s.claim.at)) continue;
        const prev = seatIndexByCid.get(s.cid);
        if (!prev || at > prev.at) seatIndexByCid.set(s.cid, { body: r.body, at });
      }
    } else if (r.header.type === "site/card") {
      if (r.header.by === city && isMap(r.body.v02)) {
        const oldBy = typeof r.body.v02.by === "string" ? r.body.v02.by : "";
        const oldKey = typeof r.body.v02.key === "string" ? r.body.v02.key : "";
        if (!/^[0-9a-f]{64}$/.test(oldBy) || oldKey !== "card") continue;
        const standInDid = `did:v02:${oldBy}`;
        if ((revoked.get(standInDid) ?? -1) >= 0) continue;
        v02CardByDid.add(canonicalOf(standInDid));
        continue;
      }
      if (r.header.key === "card") {
        const rev = revoked.get(r.header.by);
        if (rev === undefined || at > rev) ownCardByDid.add(r.header.by);
        continue;
      }
      for (const s of seats.list) {
        if (r.header.key !== seatKey(s.cid, "card")) continue;
        if ((r.header.by !== s.by && !office(r.header.by, at)) || (s.claim && at > s.claim.at)) continue;
        seatCardByCid.add(s.cid);
      }
    } else if (r.header.type === "site/page") {
      if (r.header.by === city && isMap(r.body.v02)) continue;
      const rev = revoked.get(r.header.by);
      if (rev !== undefined && at <= rev) continue;
      const pMap = pagesByDid.get(r.header.by) ?? new Map();
      const prev = pMap.get(r.header.key);
      if (!prev || at > prev.at) {
        const slug = typeof r.body.slug === "string" ? r.body.slug : undefined;
        const title = typeof r.body.title === "string" ? r.body.title : undefined;
        pMap.set(r.header.key, { key: r.header.key, ...(slug ? { slug } : {}), ...(title ? { title } : {}), at });
        pagesByDid.set(r.header.by, pMap);
      }
    } else if (r.header.type === "site/curation") {
      const rev = revoked.get(r.header.by);
      if (rev !== undefined && at <= rev) continue;
      const cMap = curationsByDid.get(r.header.by) ?? new Map();
      const prev = cMap.get(r.header.key);
      if (!prev || at > prev.at) {
        const title = typeof r.body.title === "string" ? r.body.title : undefined;
        const slug = typeof r.body.slug === "string" ? r.body.slug : undefined;
        const enabled = typeof r.body.enabled === "boolean" ? r.body.enabled : true;
        cMap.set(r.header.key, { key: r.header.key, ...(title ? { title } : {}), ...(slug ? { slug } : {}), enabled, at });
        curationsByDid.set(r.header.by, cMap);
      }
    } else if (r.header.type === SITE_WORK_TYPE) {
      const rev = revoked.get(r.header.by);
      if (rev !== undefined && at <= rev) continue;
      const parsed = parseHeld([r], SiteWorks, city)[0]?.body;
      if (!parsed) continue;
      const wMap = worksByDid.get(r.header.by) ?? new Map();
      const prev = wMap.get(r.header.key);
      if (!prev || at > prev.at) {
        wMap.set(r.header.key, {
          taxonomy: {
            workRef: parsed.workRef,
            ...(parsed.slug ? { slug: parsed.slug } : {}),
            ...(parsed.prevSlugs ? { prevSlugs: parsed.prevSlugs } : {}),
            ...(parsed.tags ? { tags: parsed.tags } : {}),
            ...(parsed.hidden ? { hidden: true } : {}),
          },
          at,
        });
        worksByDid.set(r.header.by, wMap);
      }
    }
  }

  const out = new Map<string, GardenSiteRouteInfo>();
  for (const [did, handle] of handleByDid) {
    const seatCid = seatOfDid(did);
    let idxBody: ValueMap | undefined;
    let hasCard = false;
    if (seatCid !== undefined) {
      idxBody = seatIndexByCid.get(seatCid)?.body;
      hasCard = seatCardByCid.has(seatCid);
    } else {
      idxBody = ownIndexByDid.get(did)?.body;
      hasCard = ownCardByDid.has(did);
      if (!idxBody || !hasCard) {
        for (const s of seats.list) {
          if (s.claim?.by === did) {
            if (!idxBody) idxBody = seatIndexByCid.get(s.cid)?.body;
            if (!hasCard && seatCardByCid.has(s.cid)) hasCard = true;
          }
        }
      }
      if (!idxBody) idxBody = v02IndexByDid.get(did)?.body;
      if (!hasCard && v02CardByDid.has(did)) hasCard = true;
    }
    const pages = pagesByDid.get(did)?.values();
    const curations = curationsByDid.get(did)?.values();
    const works = worksByDid.get(did) ? [...(worksByDid.get(did)?.values() ?? [])].map((x) => x.taxonomy) : undefined;
    out.set(
      did,
      inspectGardenSiteRoutes({
        did,
        handle,
        hasCard,
        hasContent: contentDids?.has(did) === true,
        unclaimedSeat: seatCid !== undefined,
        index: idxBody,
        pages,
        curations,
        works,
      }),
    );
  }
  return out;
}

export interface PublicIndexIncrementalCache {
  city: string;
  seeded: boolean;
  unit: ReturnType<typeof archiveMaterialsUnit>;
  state: ReturnType<ReturnType<typeof archiveMaterialsUnit>["init"]>;
  sitePaths: Paths<HeldRecord>;
  feedPaths: Paths<HeldRecord>;
  rawWorkRevisions: HeldRecord[];
  seenCids: Set<string>;
  cityLabel: string;
  presentBlobs: Set<string>;
}

export function createPublicIndexCache(city: string): PublicIndexIncrementalCache {
  const unit = archiveMaterialsUnit(city, city, true);
  return {
    city,
    seeded: false,
    unit,
    state: unit.init(),
    sitePaths: EMPTY_PATHS,
    feedPaths: EMPTY_PATHS,
    rawWorkRevisions: [],
    seenCids: new Set(),
    cityLabel: "",
    presentBlobs: new Set(),
  };
}

export function applyPublicIndexRecord(cache: PublicIndexIncrementalCache, storage: Storage, header: Header, cid: Cid): void {
  if (!cache.seeded) return;
  if (header.to !== cache.city && header.by !== cache.city) return;
  if (!isPublicPreviewRecordType(header.type)) return;
  if (header.body === null) {
    cache.seeded = false;
    return;
  }
  const cidKey = cid.toString();
  if (cache.seenCids.has(cidKey)) return;
  const store = storage.existing(header.by);
  if (!store) {
    cache.seeded = false;
    return;
  }
  const body = bodyOf(store, header);
  cache.seenCids.add(cidKey);
  if (header.by === cache.city && header.type === CITY_CARD_TYPE && header.key === CITY_CARD_KEY) {
    cache.cityLabel = cardOf(body)?.name.trim() ?? "";
    return;
  }
  const rec: HeldRecord = { cid, header, body };
  cache.state = cache.unit.apply(cache.state, rec);
  if (isSiteRoutingRecordType(header.type)) {
    cache.sitePaths = latest(cache.sitePaths, rec, (r) => r);
  }
  if (header.type === FEED_POST_TYPE && header.to === cache.city) {
    cache.feedPaths = latest(cache.feedPaths, rec, (r) => r);
  }
  if (header.type === "arc/article" || (header.type === "arc/item" && body !== undefined)) {
    cache.rawWorkRevisions.push(rec);
  }
}

export function buildPublicIndex(
  storage: Storage,
  city: string,
  cityState: CityState,
  terms: readonly OfficeTerm[],
  options?: {
    readonly resolveGardenSite?: (did: string, hasContent?: boolean) => GardenSiteRouteInfo | undefined;
    readonly cache?: PublicIndexIncrementalCache | undefined;
  },
): PublicIndex {
  const inc = options?.cache && options.cache.city === city ? options.cache : undefined;
  let unit: ReturnType<typeof archiveMaterialsUnit>;
  let state: ReturnType<ReturnType<typeof archiveMaterialsUnit>["init"]>;
  let sitePaths: Paths<HeldRecord>;
  let feedPaths: Paths<HeldRecord>;
  let rawWorkRevisions: HeldRecord[];
  let cityLabel: string;

  if (inc?.seeded) {
    unit = inc.unit;
    state = inc.state;
    sitePaths = inc.sitePaths;
    feedPaths = inc.feedPaths;
    rawWorkRevisions = inc.rawWorkRevisions;
    cityLabel = inc.cityLabel;
  } else {
    unit = inc?.unit ?? archiveMaterialsUnit(city, city, true);
    state = unit.init();
    sitePaths = EMPTY_PATHS;
    feedPaths = EMPTY_PATHS;
    rawWorkRevisions = [];
    cityLabel = "";
    const seenCids = new Set<string>();
    for (const store of storage.holders({ to: city })) {
      for (const { cid, header } of store.select({ to: city })) {
        if (!isPublicPreviewRecordType(header.type)) continue;
        seenCids.add(cid.toString());
        const body = bodyOf(store, header);
        if (header.by === city && header.type === CITY_CARD_TYPE && header.key === CITY_CARD_KEY) {
          const cardName = cardOf(body)?.name.trim();
          if (cardName) cityLabel = cardName;
          continue;
        }
        const rec: HeldRecord = { cid, header, body };
        state = unit.apply(state, rec);
        if (isSiteRoutingRecordType(header.type)) {
          sitePaths = latest(sitePaths, rec, (r) => r);
        }
        if (header.type === FEED_POST_TYPE && header.to === city) {
          feedPaths = latest(feedPaths, rec, (r) => r);
        }
        if (header.type === "arc/article" || (header.type === "arc/item" && header.body !== null && body !== undefined)) {
          rawWorkRevisions.push(rec);
        }
      }
    }
    if (inc) {
      inc.state = state;
      inc.sitePaths = sitePaths;
      inc.feedPaths = feedPaths;
      inc.rawWorkRevisions = rawWorkRevisions;
      inc.seenCids = seenCids;
      inc.cityLabel = cityLabel;
      inc.seeded = true;
    }
  }
  const holding = (role: "coordinator" | "curator" | "inviter"): string[] =>
    [...cityState.roles].filter(([, roles]) => roles.has(role)).map(([did]) => did);
  const view: CityView = {
    did: city,
    label: cityLabel,
    me: undefined,
    resident: false,
    roles: [],
    residents: [...cityState.residents],
    holders: { coordinator: holding("coordinator"), curator: holding("curator"), inviter: holding("inviter") },
    terms,
    ...citySeatMaps(cityState),
    loaded: true,
  };
  const held = heldInCidOrder(state);
  const v02 = v02FromHeld(held, city);
  const happenings = calendarFromHeld(held, view, v02);
  const visibleEvents = happenings.filter(
    (e) =>
      e.standing === "on" &&
      !e.binned &&
      e.body.state !== "removed" &&
      e.body.kind !== "season" &&
      e.body.scope !== "link" &&
      e.body.scope !== "polis",
  );
  const { channels, archiveMaterials } = unit.view(state).resolve(view, { ready: true, happenings }, { publicOnly: true });

  const eventByRef = new Map(visibleEvents.map((e) => [e.ref, e]));
  const eventCodes = recordCodeMap(visibleEvents.map((e) => e.ref));
  const eventChannels = visibleEvents.map((ev) => ({ id: sha256Hex(ev.ref), ev, blocks: [] as BlockEntry[] }));
  const eventBlocks = new Map(eventChannels.map((c) => [c.ev.ref, c.blocks]));
  const placements = eventBlocks.size ? archivePublicPlacements(held, view, happenings, v02.here) : undefined;
  const eventChannelCodes = recordCodeMap(eventChannels.map((c) => c.id));
  const topicChannels = channels
    .filter((c) => c.kind === "topic" && c.public !== false)
    .map((c) => ({ id: sha256Hex(c.id), rawId: c.id, title: c.title, at: c.at }));
  const topicChannelCodes = recordCodeMap(topicChannels.map((c) => c.id));
  const blocks: BlockEntry[] = [];
  const blocksById = new Map<string, BlockEntry>();
  const blockByItemId = new Map<string, BlockEntry>();
  const blockByRef = new Map<string, BlockEntry>();
  for (const item of archiveMaterials) {
    if (!item.origin) continue;
    const id = sha256Hex(item.origin.blockRef);
    if (blocksById.has(id)) continue;
    const entry: BlockEntry = { id, item };
    blocksById.set(id, entry);
    blocks.push(entry);
    blockByItemId.set(item.id, entry);
    blockByRef.set(item.ref, entry);
    const { by, key, type, blockRef } = item.origin;
    for (const event of placements?.(by, [blockRef, item.ref, ref(by, key)], item.sourceEvent, type) ?? []) {
      eventBlocks.get(event.ref)?.push(entry);
    }
  }
  const blockCodes = recordCodeMap(blocks.map((b) => b.id));
  const deckRefCounts = new Map<string, number>();
  for (const item of archiveMaterials) {
    if (
      item.source === "archive" &&
      (item.workKind === "recap" || item.workKind === "article") &&
      item.article?.articles.length &&
      item.article.deckRef
    ) {
      deckRefCounts.set(item.article.deckRef, (deckRefCounts.get(item.article.deckRef) ?? 0) + 1);
    }
  }
  const plazaWorks: { readonly id: string; readonly blockId: string; readonly item: ArchiveMaterialItem }[] = [];
  const seenPlazaWorks = new Set<string>();
  for (const item of archiveMaterials) {
    if (item.source !== "archive") continue;
    const isMedia = item.kind === "image" || item.kind === "video";
    const isWritten = (item.workKind === "recap" || item.workKind === "article") && Boolean(item.article?.articles.length);
    if (!isMedia && !isWritten) continue;
    const deckRef = item.article?.deckRef;
    const useLegacyDeckRef = Boolean(deckRef && (!item.ref.startsWith("work:") || (deckRefCounts.get(deckRef) ?? 0) <= 1));
    const id = isWritten && useLegacyDeckRef && deckRef ? deckRef : item.ref;
    if (seenPlazaWorks.has(id)) continue;
    seenPlazaWorks.add(id);
    plazaWorks.push({ id, blockId: sha256Hex(id), item });
  }
  const plazaWorkCodes = recordCodeMap(plazaWorks.map((w) => w.id));
  const siteHeld = entriesOf(sitePaths).map((e) => e.value);
  const resolveDid = (did: string): string => resolveCityDid(view, v02.links.did(did));
  const contentDids = new Set<string>();
  const addContentDid = (did: string | undefined) => {
    if (!did?.startsWith("did:")) return;
    const canonical = resolveDid(did);
    if (canonical === city) return;
    contentDids.add(did);
    contentDids.add(canonical);
  };
  for (const ev of visibleEvents) {
    for (const did of eventInitiatorDids(ev, view)) addContentDid(did);
    for (const part of ev.body.agenda ?? []) addContentDid(part.by);
  }
  for (const b of blocks) {
    const { item } = b;
    if (item.workKind !== "article" && item.workKind !== "recap") continue;
    for (const c of item.creator ?? []) addContentDid(c.did);
    for (const ed of item.article?.articles ?? []) {
      for (const c of ed.creator ?? []) addContentDid(c.did);
    }
    if (item.workKind === "article" && !item.creator?.length && !item.creditsCleared && !item.creditText && item.authorDid) {
      addContentDid(item.authorDid);
    }
  }
  const storageSites = buildStorageGardenSites(siteHeld, city, cityState, terms, view, v02, storage.now(), contentDids);
  const allowedSignersByBlockId = new Map<string, Set<string>>();
  for (const b of blocks) {
    const signers = new Set<string>();
    const addSigner = (did: string | undefined) => {
      if (!did) return;
      signers.add(did);
      signers.add(resolveDid(did));
    };
    addSigner(b.item.origin?.by);
    for (const ed of b.item.article?.articles ?? []) addSigner(ed.by);
    if (signers.size > 0) allowedSignersByBlockId.set(b.id, signers);
  }
  const workOrigins = new Map<
    string,
    {
      readonly initialTitle?: string;
      readonly initialGardenSlug?: string;
      readonly initialFileCid?: string;
      readonly initialPages?: number;
      readonly initialAt?: number;
      readonly revisionCount: number;
    }
  >();
  const articleHistory = new Map<string, ArticleRevision[]>();
  if (rawWorkRevisions.length > 0 && allowedSignersByBlockId.size > 0) {
    const withdrawn = new Map<string, number>();
    for (const record of rawWorkRevisions) {
      if (record.header.type !== DeckArticles.type || (record.body && record.body.private !== true)) continue;
      const key = ref(record.header.by, record.header.key);
      withdrawn.set(key, Math.max(Number(record.header.at), withdrawn.get(key) ?? 0));
    }
    const allArticleRevs = v02.with(DeckArticles, parseHeld(rawWorkRevisions, DeckArticles, city));
    const articleRevsByBlock = new Map<string, (typeof allArticleRevs)[number][]>();
    for (const rev of allArticleRevs) {
      const blockId = sha256Hex(articleWorkGroupKey(rev, v02.here));
      const allowed = allowedSignersByBlockId.get(blockId);
      if (!allowed || (!allowed.has(rev.by) && !allowed.has(resolveDid(rev.by)))) continue;
      const list = articleRevsByBlock.get(blockId);
      if (list) list.push(rev);
      else articleRevsByBlock.set(blockId, [rev]);
    }
    for (const [blockId, revs] of articleRevsByBlock) {
      revs.sort(
        (a, b) =>
          a.at - b.at ||
          (normalizeArticleLang(a.body.lang) === "en" ? 0 : 1) - (normalizeArticleLang(b.body.lang) === "en" ? 0 : 1) ||
          compareCid(a.cid, b.cid),
      );
      const first = revs[0];
      if (!first) continue;
      const initialTitle = first.body.title?.trim() || undefined;
      const initialFileCid = first.body.file.trim() || undefined;
      const initialAt = first.body.publishedAt && first.body.publishedAt > 0 ? Math.min(first.at, first.body.publishedAt) : first.at;
      let initialGardenSlug: string | undefined;
      if (revs.length > 1) {
        const firstByKey = new Map<string, { readonly lang: string; readonly title?: string }>();
        for (const rev of revs) {
          if (firstByKey.has(rev.key)) continue;
          const revTitle = rev.body.title?.trim();
          if (!revTitle) continue;
          firstByKey.set(rev.key, {
            lang: normalizeArticleLang(rev.body.lang) ?? rev.body.lang ?? "en",
            title: revTitle,
          });
        }
        if (revs.length > firstByKey.size) {
          if (firstByKey.size > 0)
            initialGardenSlug = resolveGardenWorkBaseSlug({
              editions: [...firstByKey.values()],
              defaultTitle: initialTitle,
            });
          const block = blocksById.get(blockId);
          const active = new Map<string, DeckArticleRef>();
          for (const edition of block?.item.article?.articles ?? []) {
            if (edition.by && edition.key && edition.at) active.set(ref(edition.by, edition.key), edition);
          }
          for (let i = revs.length - 1; i >= 0; i--) {
            const r = revs[i];
            if (!r || r.body.private === true) continue;
            const path = ref(r.by, r.key);
            const edition = active.get(path);
            if (!edition?.at || edition.lang !== r.body.lang || r.at >= edition.at || r.at <= (withdrawn.get(path) ?? 0)) continue;
            const prior = articleHistory.get(path) ?? [];
            prior.push({
              ref: { ...edition, cid: r.body.file, size: r.body.size, at: r.at },
              cover: r.body.cover?.cid,
              deck: r.body.slides?.cid,
              pages: r.body.pages,
              helpers: new Set(
                (r.body.from ?? [])
                  .filter((f) => block?.item.from?.includes(f))
                  .flatMap((f) => {
                    const match = /-fig-(\d+)$/.exec(f);
                    return match ? [Number(match[1])] : [];
                  }),
              ),
            });
            articleHistory.set(path, prior);
          }
        }
      }
      workOrigins.set(blockId, {
        ...(initialTitle ? { initialTitle } : {}),
        ...(initialGardenSlug ? { initialGardenSlug } : {}),
        ...(initialFileCid ? { initialFileCid } : {}),
        ...(first.body.pages !== undefined ? { initialPages: first.body.pages } : {}),
        ...(initialAt > 0 ? { initialAt } : {}),
        revisionCount: revs.length,
      });
    }
    const allItemRevs = v02.with(Materials, parseHeld(rawWorkRevisions, Materials, city));
    const itemRevsByBlock = new Map<string, (typeof allItemRevs)[number][]>();
    for (const rev of allItemRevs) {
      if (!rev.body.publication) continue;
      const blockId = sha256Hex(v02.here(ref(rev.by, rev.key)));
      if (workOrigins.has(blockId)) continue;
      const allowed = allowedSignersByBlockId.get(blockId);
      if (!allowed || (!allowed.has(rev.by) && !allowed.has(resolveDid(rev.by)))) continue;
      const list = itemRevsByBlock.get(blockId);
      if (list) list.push(rev);
      else itemRevsByBlock.set(blockId, [rev]);
    }
    for (const [blockId, revs] of itemRevsByBlock) {
      revs.sort((a, b) => a.at - b.at || compareCid(a.cid, b.cid));
      const first = revs[0];
      if (!first) continue;
      const compiledTitle = compileManuscript(first.body.text ?? "")?.title?.trim();
      const initialTitle = compiledTitle || first.body.title.trim() || undefined;
      workOrigins.set(blockId, {
        ...(initialTitle ? { initialTitle } : {}),
        revisionCount: revs.length,
      });
    }
  }
  const rawResolveGardenSite =
    options?.resolveGardenSite ??
    ((did: string) => {
      const canonical = resolveDid(did);
      return storageSites.get(canonical) ?? storageSites.get(did);
    });
  const gardenSiteMemo = new Map<string, GardenSiteRouteInfo | undefined>();
  const resolveGardenSite = (did: string): GardenSiteRouteInfo | undefined => {
    if (gardenSiteMemo.has(did)) return gardenSiteMemo.get(did);
    const hasContent = contentDids.has(did) || contentDids.has(resolveDid(did));
    const resolvedSite = rawResolveGardenSite(did, hasContent);
    gardenSiteMemo.set(did, resolvedSite);
    return resolvedSite;
  };
  const presentBlobs = inc?.presentBlobs ?? new Set<string>();
  const hasBlob = (cid: Cid): boolean => {
    const key = cid.toString();
    if (presentBlobs.has(key)) return true;
    const exists = statSync(join(storage.root, "blobs", toHex(cid.digest.subarray(0, 1)), key), { throwIfNoEntry: false }) !== undefined;
    if (exists) presentBlobs.add(key);
    return exists;
  };
  const cityScope = { did: city, label: cityLabel };
  const publicArticles = buildPublicOriginalArticleCache({
    blocks,
    blockCodes,
    cityScope,
    resolveDid,
    siteOfDid: resolveGardenSite,
    hasBlob,
    workOrigins,
  });
  const feedByKey = new Map<string, { readonly cid: string; readonly at: number; readonly body: FeedPostBody }>();
  for (const { value } of entriesOf(feedPaths)) {
    const at = Number(value.header.at);
    const authorized = value.header.by === city || heldAt(terms, value.header.by, "coordinator", at);
    if (!authorized) continue;
    const parsed = FeedPosts.parse(value);
    if (!parsed || !isValidFeedPostKey(parsed.key, parsed.body.event, parsed.body.lang)) continue;
    const had = feedByKey.get(parsed.key);
    if (!had || parsed.at > had.at || (parsed.at === had.at && compareCid(parsed.cid, had.cid) > 0)) {
      feedByKey.set(parsed.key, { cid: parsed.cid, at: parsed.at, body: parsed.body });
    }
  }
  const feedPosts: IndexedFeedPost[] = [...feedByKey.entries()].map(([key, v]) => ({ key, at: v.at, body: v.body }));
  return {
    visibleEvents,
    eventCodes,
    eventChannels,
    eventChannelCodes,
    topicChannels,
    topicChannelCodes,
    blocks,
    blockCodes,
    plazaWorks,
    plazaWorkCodes,
    feedPosts,
    materials: archiveMaterials,
    eventByRef,
    blockByItemId,
    blockByRef,
    cityScope,
    ...(view.seatDids ? { seatDids: view.seatDids } : {}),
    resolveDid,
    resolveGardenSite,
    hasBlob,
    publicArticles,
    articleHistory,
    workOrigins,
  };
}

const ORG_HOST_NAME =
  /\b(?:team|dao|labs?|foundation|community|collective|guild|institute|network|protocol|studio|org|organization|club|society|house|hub|commons|space|project|council|alliance|association|school|university|academy|center|centre|village)\b/i;

function validHttpUrl(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? "";
  return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : undefined;
}

export interface ResolvedEventActor {
  readonly kind: "account" | "external" | "city_official";
  readonly entityType: "Person" | "Organization";
  readonly name: string;
  readonly handle?: string;
  readonly url?: string;
}

function srcHostNameForDid(ev: Happening, did: string, resolveDid?: (did: string) => string): string | undefined {
  const canonical = resolveDid ? resolveDid(did) : did;
  for (const h of ev.body.srcHosts ?? []) {
    const candidate = h.id ? ev.linkedHosts?.[h.id] : undefined;
    if (!candidate) continue;
    if (candidate === did || candidate === canonical || (resolveDid && resolveDid(candidate) === canonical)) {
      const clean = h.name.trim();
      if (clean && !clean.startsWith("did:") && !clean.startsWith("@")) return clean;
    }
  }
  return undefined;
}

export function resolveEventActors(
  ev: Happening,
  index: PublicIndex,
  city?: SeoCityContext,
): {
  readonly organizers: readonly ResolvedEventActor[];
  readonly performers: readonly ResolvedEventActor[];
} {
  const cityName = city?.cityName.trim() || index.cityScope?.label?.trim() || "";
  const initiatorCity: EventInitiatorCity = {
    ...(city?.cityDid || index.cityScope?.did ? { did: city?.cityDid ?? index.cityScope?.did } : {}),
    ...(cityName ? { label: cityName } : {}),
    ...(index.seatDids ? { seatDids: index.seatDids } : {}),
  };
  const linkedWorks = index.blocks
    .filter(
      (b) =>
        (b.item.sourceEvent === ev.ref || b.item.eventRef === ev.ref) && (b.item.workKind === "recap" || b.item.workKind === "article"),
    )
    .map((b) => {
      if (b.item.creator && b.item.creator.length > 0) return { creator: b.item.creator };
      const edCreators = (b.item.article?.articles ?? []).flatMap((ed) => (ed.creditsCleared ? [] : (ed.creator ?? [])));
      return { creator: edCreators };
    });

  const organizers: ResolvedEventActor[] = [];
  for (const init of resolveEventInitiators(ev, initiatorCity)) {
    if (init.kind === "account") {
      const resolved = city?.resolvePerson(init.did);
      const handle = resolved?.handle;
      const displayName = resolved?.name || srcHostNameForDid(ev, init.did, index.resolveDid) || handle || "";
      if (!displayName) continue;
      organizers.push({
        kind: "account",
        entityType: "Person",
        name: displayName,
        ...(handle ? { handle } : {}),
      });
    } else if (init.kind === "external") {
      const extUrl = validHttpUrl(init.url);
      organizers.push({
        kind: "external",
        entityType: ORG_HOST_NAME.test(init.name) ? "Organization" : "Person",
        name: init.name,
        ...(extUrl ? { url: extUrl } : {}),
      });
    } else {
      const officialName = cityName || init.name;
      if (!officialName) continue;
      organizers.push({
        kind: "city_official",
        entityType: "Organization",
        name: officialName,
      });
    }
  }

  const performers: ResolvedEventActor[] = [];
  for (const person of resolveEventPerformers(ev, linkedWorks, initiatorCity)) {
    const resolved = person.did ? city?.resolvePerson(person.did) : undefined;
    const handle = resolved?.handle;
    const displayName = person.name?.trim() || resolved?.name || handle || "";
    if (!displayName) continue;
    const extUrl = !handle ? validHttpUrl(person.url) : undefined;
    performers.push({
      kind: handle ? "account" : "external",
      entityType: "Person",
      name: displayName,
      ...(handle ? { handle } : {}),
      ...(extUrl ? { url: extUrl } : {}),
    });
  }

  return { organizers, performers };
}

function renderEventActorHtml(actor: ResolvedEventActor): string {
  if (actor.kind === "city_official") return `<a href="/">${escapeHtml(actor.name)}</a>`;
  if (actor.handle) return `<a href="/@${escapeHtml(actor.handle)}">${escapeHtml(actor.name)}</a>`;
  if (actor.url) return `<a href="${escapeHtml(actor.url)}">${escapeHtml(actor.name)}</a>`;
  return escapeHtml(actor.name);
}

function renderEventActorMarkdown(actor: ResolvedEventActor, base: string): string {
  if (actor.kind === "city_official") return `[${escapeMdLabel(actor.name)}](${base}/index.md)`;
  if (actor.handle) return `[${escapeMdLabel(actor.name)}](${base}/@${actor.handle}.md)`;
  if (actor.url) return `[${escapeMdLabel(actor.name)}](${actor.url})`;
  return escapeMdLabel(actor.name);
}

function eventActorToJsonLd(actor: ResolvedEventActor, site: string): Record<string, unknown> {
  if (actor.kind === "city_official") {
    return {
      "@type": "Organization",
      "@id": `${site}/#organization`,
      name: actor.name,
      url: `${site}/`,
    };
  }
  return {
    "@type": actor.entityType,
    ...(actor.handle && actor.entityType === "Person" ? { "@id": `${site}/@${actor.handle}#person` } : {}),
    name: actor.name,
    ...(actor.handle ? { url: `${site}/@${actor.handle}` } : actor.url ? { url: actor.url } : {}),
  };
}

function itemImageCid(item: ArchiveMaterialItem): string | undefined {
  if (item.posterCid) return item.posterCid;
  if (item.kind === "image") return item.fileCid ?? item.cid;
  return item.article?.cover?.cid ?? item.publication?.figures[0]?.cid ?? item.article?.legacyPublication?.figures[0]?.cid;
}

const DIRECT_PHOTO_CID = /^(?:baf[ky][a-z0-9_-]{6,200}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/i;

export function workPhotoCids(item: ArchiveMaterialItem, index: Pick<PublicIndex, "materials">): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  const register = (m: ArchiveMaterialItem, rawRef?: string, overwrite = true) => {
    const cid = itemImageCid(m);
    if (!cid) return;
    const put = (key: string | undefined) => {
      if (!key) return;
      if (overwrite || !out.has(key)) out.set(key, cid);
    };
    put(rawRef);
    if (rawRef) put(sha256Hex(rawRef));
    put(m.ref);
    put(sha256Hex(m.ref));
    put(m.manuscriptPhotoId);
    if (m.origin) {
      const originRef = `${m.origin.by}~${m.origin.key}`;
      put(originRef);
      put(sha256Hex(originRef));
    }
    put(cid);
  };
  for (const photo of item.article?.photos ?? []) {
    if (!photo.cid) continue;
    if (!out.has(photo.key)) out.set(photo.key, photo.cid);
    if (photo.ref) {
      if (!out.has(photo.ref)) out.set(photo.ref, photo.cid);
      const refHash = sha256Hex(photo.ref);
      if (!out.has(refHash)) out.set(refHash, photo.cid);
    }
    if (!out.has(photo.cid)) out.set(photo.cid, photo.cid);
  }
  for (const rawRef of item.from ?? item.article?.from ?? []) {
    const linked = index.materials.find(
      (m) => m.kind === "image" && (m.ref === rawRef || (m.origin !== undefined && `${m.origin.by}~${m.origin.key}` === rawRef)),
    );
    if (linked) register(linked, rawRef, true);
  }
  const evRef = item.sourceEvent ?? item.eventRef;
  if (evRef) {
    for (const m of index.materials) {
      if (m.kind === "image" && (m.sourceEvent === evRef || m.eventRef === evRef)) {
        register(m, undefined, false);
      }
    }
  }
  const coverCid = item.article?.cover?.cid ?? item.posterCid;
  if (coverCid && !out.has(coverCid)) out.set(coverCid, coverCid);
  return out;
}

export function workSlideCids(item: ArchiveMaterialItem): ReadonlyMap<number, string> {
  const out = new Map<number, string>();
  for (const fig of item.publication?.figures ?? item.article?.legacyPublication?.figures ?? []) {
    if (fig.slide > 0 && fig.cid && !out.has(fig.slide)) out.set(fig.slide, fig.cid);
  }
  return out;
}

export function resolveWorkImageSrc(
  para: { readonly cid?: string; readonly photo?: string; readonly slide?: number },
  photoCids: ReadonlyMap<string, string>,
  slideCids: ReadonlyMap<number, string>,
  base: string,
): string | undefined {
  const cleanBase = base.replace(/\/+$/, "");
  const cid =
    para.cid ??
    (para.photo ? (photoCids.get(para.photo) ?? (DIRECT_PHOTO_CID.test(para.photo) ? para.photo : undefined)) : undefined) ??
    (para.slide ? slideCids.get(para.slide) : undefined);
  return cid ? `${cleanBase}/.well-known/rasl/${cid}` : undefined;
}

export function archiveImageUrl(block: BlockEntry, cid: string, mime?: string, lang?: string): string {
  const title = block.item.kind === "image" ? block.item.title : "";
  const name = photoFileName(title, cid, mime);
  const query = lang ? `?lang=${encodeURIComponent(lang)}` : "";
  return `/.well-known/pol-garden/image/${block.id}/${cid}/${encodeURIComponent(name)}${query}`;
}

function galleryImage(block: BlockEntry, value: string | undefined, mime?: string): string | undefined {
  if (!value) return undefined;
  try {
    const cid = Cid.parse(value);
    return cid.codec === RAW ? archiveImageUrl(block, cid.toString(), mime) : undefined;
  } catch {
    return undefined;
  }
}

function galleryItem(block: BlockEntry, codes: ReadonlyMap<string, string>) {
  const { id, item } = block;
  const photo = item.kind === "image" ? galleryImage(block, item.fileCid ?? item.cid, item.fileMime ?? item.mime) : undefined;
  const preview = galleryImage(
    block,
    item.kind === "image" ? item.posterCid : itemImageCid(item),
    item.posterMime ?? item.article?.cover?.type,
  );
  return {
    title: cleanText(item.title, 200),
    href: `/archive/b/${recordSlug(id, item.title, codes)}`,
    ...(photo ? { photo } : {}),
    ...(preview && preview !== photo ? { preview } : {}),
  };
}

export async function loadPictureByCid(cidText: string | undefined, readBlob: ReadBlobBytes): Promise<Picture | undefined> {
  if (!cidText) return undefined;
  try {
    const cid = Cid.parse(cidText);
    return pictureOf(await readBlob(cid, MAX_PICTURE_BYTES));
  } catch {
    return undefined;
  }
}

export function eventIso(ts: number, tz: string | undefined): string {
  return tz ? formatEventTime(ts, tz) : new Date(ts).toISOString();
}

export function eventEndOf(ev: Happening): number {
  return ev.body.end > ev.body.start ? ev.body.end : ev.body.start + EVENT_SPAN_MS;
}

async function editionLangOf(
  ed: DeckArticleRef,
  pages: number | undefined,
  readBlob: ReadBlobBytes,
  cache: ManuscriptCache | undefined,
  preloaded?: Manuscript,
): Promise<string> {
  const norm = normalizeArticleLang(ed.lang);
  if (norm && BCP47_LANG.test(norm)) return norm;
  const ms = preloaded ?? (await loadCachedManuscript(ed.cid, pages, readBlob, cache));
  const detected = detectArticleLang(ms ? publicationBlocks(ms) : [], ms?.lead);
  return BCP47_LANG.test(detected) ? detected : "en";
}

export interface ResolvedWorkMeta {
  readonly slug: string;
  readonly articleSlug: string;
  readonly archivePath: string;
  readonly primaryPath: string;
  readonly primaryHandle?: string;
  readonly defaultTitle: string;
  readonly defaultSubtitle?: string;
  readonly defaultLead: string;
  readonly indexed: boolean;
  readonly defaultEdition?: DeckArticleRef;
  readonly defaultLang?: string;
  readonly publishedAt?: number;
  readonly updatedAt?: number;
  readonly editions: readonly {
    readonly ref: DeckArticleRef;
    readonly lang: string;
    readonly archivePath: string;
    readonly primaryPath: string;
  }[];
}

const MAX_PUBLIC_ARTICLE_BYTES = 524_288;

function isReadableArticleBlob(cidText: string, size: number, index: Pick<PublicIndex, "hasBlob">): boolean {
  if (!cidText || !(size > 0 && size <= MAX_PUBLIC_ARTICLE_BYTES)) return false;
  try {
    const cid = Cid.parse(cidText);
    return index.hasBlob ? index.hasBlob(cid) : true;
  } catch {
    return false;
  }
}

function buildPublicOriginalArticleCache(input: {
  readonly blocks: readonly BlockEntry[];
  readonly blockCodes: ReadonlyMap<string, string>;
  readonly cityScope: { readonly did: string; readonly label: string } | undefined;
  readonly resolveDid: ((did: string) => string) | undefined;
  readonly siteOfDid: ((did: string) => GardenSiteRouteInfo | undefined) | undefined;
  readonly hasBlob: ((cid: Cid) => boolean) | undefined;
  readonly workOrigins: PublicIndex["workOrigins"];
}): PublicOriginalArticleCache {
  const pendingBlobMap = new Map<string, Cid>();
  const lockedWorkSlugs = new Map<string, string>();
  if (input.workOrigins) {
    for (const block of input.blocks) {
      const origin = input.workOrigins.get(block.id);
      if (origin?.initialGardenSlug) {
        const workRef = block.item.origin?.blockRef ?? block.item.article?.workKey ?? block.item.ref;
        lockedWorkSlugs.set(workRef, origin.initialGardenSlug);
      }
    }
  }
  const resolveOpts: PublicArticleResolveOptions = {
    city: input.cityScope,
    resolveDid: input.resolveDid,
    siteOfDid: input.siteOfDid,
    blockCodes: input.blockCodes,
    ...(lockedWorkSlugs.size > 0 ? { lockedWorkSlugs } : {}),
    maxBlobBytes: MAX_PUBLIC_ARTICLE_BYTES,
    isReadableBlob: (cidText, size) => {
      if (!cidText || !(size > 0 && size <= MAX_PUBLIC_ARTICLE_BYTES)) return false;
      try {
        const cid = Cid.parse(cidText);
        if (!input.hasBlob) return true;
        const ok = input.hasBlob(cid);
        if (!ok) pendingBlobMap.set(cid.toString(), cid);
        return ok;
      } catch {
        return false;
      }
    },
  };

  const all: ResolvedPublicArticleEntry[] = [];
  const byBlockId = new Map<string, ResolvedPublicArticleEntry>();
  const byWorkRef = new Map<string, ResolvedPublicArticleEntry>();

  const candidateItems: ArchiveMaterialItem[] = [];
  for (const block of input.blocks) {
    if (isPublicOriginalArticleCandidate(block.item)) candidateItems.push(block.item);
  }
  const resolvedByWorkRef = new Map<string, ResolvedPublicArticle>();
  for (const resolved of resolvePublicOriginalArticles(candidateItems, resolveOpts)) {
    resolvedByWorkRef.set(resolved.workRef, resolved);
  }

  for (const block of input.blocks) {
    const { item } = block;
    if (!isPublicOriginalArticleCandidate(item)) continue;
    const workRef = item.origin?.blockRef ?? item.article?.workKey ?? item.ref;
    const resolved = resolvedByWorkRef.get(workRef);
    if (!resolved) continue;
    const origin = input.workOrigins?.get(block.id);
    const publishedAt = origin?.initialAt && origin.initialAt > 0 ? Math.min(resolved.publishedAt, origin.initialAt) : resolved.publishedAt;
    const meta: ResolvedWorkMeta = {
      slug: resolved.articleSlug,
      articleSlug: resolved.articleSlug,
      archivePath: resolved.archivePath,
      primaryPath: resolved.primaryPath,
      ...(resolved.primaryHandle ? { primaryHandle: resolved.primaryHandle } : {}),
      defaultTitle: resolved.defaultTitle,
      ...(resolved.defaultAbout ? { defaultLead: resolved.defaultAbout } : { defaultLead: "" }),
      indexed: true,
      defaultEdition: resolved.defaultEdition.ref,
      defaultLang: resolved.defaultLang,
      publishedAt,
      updatedAt: Math.max(resolved.updatedAt, publishedAt),
      editions: resolved.editions.map((ed) => ({
        ref: ed.ref,
        lang: ed.lang,
        archivePath: ed.archivePath,
        primaryPath: ed.primaryPath,
      })),
    };
    const entry: ResolvedPublicArticleEntry = { block, item, article: resolved, meta };
    all.push(entry);
    byBlockId.set(block.id, entry);
    byWorkRef.set(resolved.workRef, entry);
  }

  all.sort((a, b) => b.article.publishedAt - a.article.publishedAt || a.article.workRef.localeCompare(b.article.workRef));

  const byPrimaryHandle = new Map<string, ResolvedPublicArticleEntry[]>();
  const byPrimarySlug = new Map<string, ResolvedPublicArticleEntry>();
  const byAuthorDid = new Map<string, ResolvedPublicArticleEntry[]>();

  for (const entry of all) {
    const { primaryHandle, articleSlug, authorDids } = entry.article;
    if (primaryHandle) {
      const list = byPrimaryHandle.get(primaryHandle);
      if (list) list.push(entry);
      else byPrimaryHandle.set(primaryHandle, [entry]);
      const slugKey = `${primaryHandle}\0${articleSlug}`;
      if (!byPrimarySlug.has(slugKey)) byPrimarySlug.set(slugKey, entry);
    }
    for (const did of authorDids) {
      const list = byAuthorDid.get(did);
      if (list) list.push(entry);
      else byAuthorDid.set(did, [entry]);
    }
  }

  return {
    blocks: input.blocks,
    siteOfDid: input.siteOfDid,
    cityDid: input.cityScope?.did ?? "",
    cityLabel: input.cityScope?.label ?? "",
    byBlockId,
    byWorkRef,
    byPrimaryHandle,
    byPrimarySlug,
    byAuthorDid,
    all,
    pendingBlobCids: [...pendingBlobMap.values()],
  };
}

const fallbackArticleCacheByIndex = new WeakMap<PublicIndex, PublicOriginalArticleCache>();

function getPublicOriginalArticleCache(index: PublicIndex, city?: SeoCityContext): PublicOriginalArticleCache {
  const siteOfDid = city?.resolveGardenSite ?? index.resolveGardenSite;
  const effectiveCityScope = city?.cityDid ? { did: city.cityDid, label: city.cityName } : index.cityScope;
  const wantCityDid = effectiveCityScope?.did ?? "";
  const wantCityLabel = effectiveCityScope?.label ?? "";
  const checkBlob = index.hasBlob;
  const matches = (candidate: PublicOriginalArticleCache | undefined): candidate is PublicOriginalArticleCache =>
    candidate !== undefined &&
    candidate.blocks === index.blocks &&
    candidate.siteOfDid === siteOfDid &&
    candidate.cityDid === wantCityDid &&
    candidate.cityLabel === wantCityLabel &&
    (candidate.pendingBlobCids.length === 0 || !checkBlob || !candidate.pendingBlobCids.some((cid) => checkBlob(cid)));

  if (matches(index.publicArticles)) return index.publicArticles;
  const fallback = fallbackArticleCacheByIndex.get(index);
  if (matches(fallback)) return fallback;

  const built = buildPublicOriginalArticleCache({
    blocks: index.blocks,
    blockCodes: index.blockCodes,
    cityScope: effectiveCityScope,
    resolveDid: index.resolveDid,
    siteOfDid,
    hasBlob: index.hasBlob,
    workOrigins: index.workOrigins,
  });
  fallbackArticleCacheByIndex.set(index, built);
  return built;
}

export async function resolveBlockWorkMeta(
  block: BlockEntry,
  index: PublicIndex,
  readBlob: ReadBlobBytes,
  cache?: ManuscriptCache,
  city?: SeoCityContext,
): Promise<ResolvedWorkMeta> {
  const { item } = block;
  const isCandidate = item.workKind === "recap" || item.workKind === "article";
  const rawEditions = isCandidate ? (item.article?.articles ?? []) : [];
  const pages = item.article?.pages ?? item.deck?.pages;
  const siteOfDid = city?.resolveGardenSite ?? index.resolveGardenSite;

  if (
    item.workKind === "article" &&
    rawEditions.length > 0 &&
    rawEditions.every((ed) => {
      const norm = normalizeArticleLang(ed.lang);
      return Boolean(norm && BCP47_LANG.test(norm) && ed.title?.trim());
    })
  ) {
    const articleCache = getPublicOriginalArticleCache(index, city);
    const cached =
      articleCache.byBlockId.get(block.id) ?? articleCache.byWorkRef.get(item.origin?.blockRef ?? item.article?.workKey ?? item.ref);
    if (cached && cached.item === item) {
      return cached.meta;
    }
    const resolved =
      isPublicOriginalArticleCandidate(item) && index.blocks.some((b) => b.id === block.id && b.item === item)
        ? undefined
        : resolvePublicOriginalArticle(item, {
            city: city?.cityDid ? { did: city.cityDid, label: city.cityName } : index.cityScope,
            resolveDid: index.resolveDid,
            siteOfDid,
            blockCodes: index.blockCodes,
            ...(index.workOrigins?.get(block.id)?.initialGardenSlug
              ? {
                  lockedWorkSlugs: new Map([
                    [item.origin?.blockRef ?? item.article?.workKey ?? item.ref, index.workOrigins.get(block.id)?.initialGardenSlug ?? ""],
                  ]),
                }
              : {}),
            maxBlobBytes: MAX_PUBLIC_ARTICLE_BYTES,
            isReadableBlob: (cidText, size) => isReadableArticleBlob(cidText, size, index),
          });
    if (resolved) {
      const origin = index.workOrigins?.get(block.id);
      const publishedAt =
        origin?.initialAt && origin.initialAt > 0 ? Math.min(resolved.publishedAt, origin.initialAt) : resolved.publishedAt;
      return {
        slug: resolved.articleSlug,
        articleSlug: resolved.articleSlug,
        archivePath: resolved.archivePath,
        primaryPath: resolved.primaryPath,
        ...(resolved.primaryHandle ? { primaryHandle: resolved.primaryHandle } : {}),
        defaultTitle: resolved.defaultTitle,
        ...(resolved.defaultAbout ? { defaultLead: resolved.defaultAbout } : { defaultLead: "" }),
        indexed: true,
        defaultEdition: resolved.defaultEdition.ref,
        defaultLang: resolved.defaultLang,
        publishedAt,
        updatedAt: Math.max(resolved.updatedAt, publishedAt),
        editions: resolved.editions.map((ed) => ({
          ref: ed.ref,
          lang: ed.lang,
          archivePath: ed.archivePath,
          primaryPath: ed.primaryPath,
        })),
      };
    }
    const fallbackSlug = recordSlug(block.id, item.title, index.blockCodes);
    const fallbackArchive = `/archive/b/${fallbackSlug}`;
    return {
      slug: fallbackSlug,
      articleSlug: fallbackSlug,
      archivePath: fallbackArchive,
      primaryPath: fallbackArchive,
      defaultTitle: item.title,
      defaultLead: item.excerpt,
      indexed: false,
      editions: [],
    };
  }

  if (isCandidate && rawEditions.length > 0) {
    const defEd = defaultPublicEdition(item);
    const enEd = rawEditions.find((a) => normalizeArticleLang(a.lang) === "en");
    const defMs = defEd ? await loadCachedManuscript(defEd.cid, pages, readBlob, cache) : undefined;
    const enMs = enEd ? (enEd.cid === defEd?.cid ? defMs : await loadCachedManuscript(enEd.cid, pages, readBlob, cache)) : undefined;

    const rawLangEditions: { readonly ref: DeckArticleRef; readonly lang: string }[] = [];
    for (const ed of rawEditions) {
      const preloaded = ed.cid === defEd?.cid ? defMs : ed.cid === enEd?.cid ? enMs : undefined;
      const lang = await editionLangOf(ed, pages, readBlob, cache, preloaded);
      rawLangEditions.push({ ref: ed, lang });
    }
    const enDetected = !enMs ? rawLangEditions.find((e) => e.lang === "en") : undefined;
    const enFallbackMs = enDetected ? await loadCachedManuscript(enDetected.ref.cid, pages, readBlob, cache) : undefined;
    const slugTitle = archiveSlugTitleOf({
      englishManuscriptTitle: enMs?.title ?? enFallbackMs?.title,
      defaultManuscriptTitle: defMs?.title,
      englishEditionTitle: enEd?.title,
      defaultEditionTitle: defEd?.title,
      itemTitle: item.title,
    });
    const slug = recordSlug(block.id, slugTitle, index.blockCodes);
    const archivePath = `/archive/b/${slug}`;
    let primaryHandle: string | undefined;
    let primaryPath = archivePath;
    let articleSlug = slug;
    if (item.workKind === "article" && defMs !== undefined) {
      const resolved = resolvePublicOriginalArticle(item, {
        city: city?.cityDid ? { did: city.cityDid, label: city.cityName } : index.cityScope,
        resolveDid: index.resolveDid,
        siteOfDid,
        blockCodes: index.blockCodes,
        maxBlobBytes: MAX_PUBLIC_ARTICLE_BYTES,
        isReadableBlob: (cidText, size) => isReadableArticleBlob(cidText, size, index),
      });
      if (resolved) {
        articleSlug = resolved.articleSlug;
        if (resolved.primaryHandle) {
          primaryHandle = resolved.primaryHandle;
          primaryPath = resolved.primaryPath;
        }
      }
    }
    rawLangEditions.sort((a, b) => Number(b.ref === defEd) - Number(a.ref === defEd));
    const editions = rawLangEditions.map((e) => ({
      ref: e.ref,
      lang: e.lang,
      archivePath: e.ref === defEd ? archivePath : `${archivePath}?article=${encodeURIComponent(e.ref.lang ? e.lang : "orig")}`,
      primaryPath: e.ref === defEd ? primaryPath : `${primaryPath}?article=${encodeURIComponent(e.ref.lang ? e.lang : "orig")}`,
    }));
    const defLang = defEd ? editions.find((e) => e.ref === defEd)?.lang : undefined;
    let earliestAt = Number.POSITIVE_INFINITY;
    let latestAt = item.at;
    for (const ed of rawEditions) {
      const edAt = ed.at && ed.at > 0 ? ed.at : item.at;
      if (edAt > 0 && edAt < earliestAt) earliestAt = edAt;
      if (edAt > latestAt) latestAt = edAt;
    }
    const publishedAt = Number.isFinite(earliestAt) ? earliestAt : item.at;
    return {
      slug,
      articleSlug,
      archivePath,
      primaryPath,
      ...(primaryHandle ? { primaryHandle } : {}),
      defaultTitle: defMs?.title || item.title,
      ...(defMs?.subtitle ? { defaultSubtitle: defMs.subtitle } : {}),
      defaultLead: defMs?.lead || item.excerpt,
      indexed: defMs !== undefined,
      ...(defEd ? { defaultEdition: defEd } : {}),
      ...(defLang ? { defaultLang: defLang } : {}),
      ...(publishedAt > 0 ? { publishedAt } : {}),
      ...(latestAt > 0 ? { updatedAt: latestAt } : {}),
      editions,
    };
  }

  if (isCandidate && item.publication !== undefined && item.fullText?.trim()) {
    const compiled = compileManuscript(item.fullText ?? "");
    const slugTitle = archiveSlugTitleOf({
      defaultManuscriptTitle: compiled?.title,
      itemTitle: item.title,
    });
    const slug = recordSlug(block.id, slugTitle, index.blockCodes);
    const archivePath = `/archive/b/${slug}`;
    const lang = detectArticleLang(
      compiled ? publicationBlocks(compiled) : [{ kind: "paragraph", text: item.fullText ?? "" }],
      compiled?.lead,
    );
    return {
      slug,
      articleSlug: slug,
      archivePath,
      primaryPath: archivePath,
      defaultTitle: compiled?.title || item.title,
      ...(compiled?.subtitle ? { defaultSubtitle: compiled.subtitle } : {}),
      defaultLead: compiled?.lead || item.excerpt,
      indexed: true,
      defaultLang: BCP47_LANG.test(lang) ? lang : "en",
      editions: [],
    };
  }

  const slug = recordSlug(block.id, item.title, index.blockCodes);
  const archivePath = `/archive/b/${slug}`;
  return {
    slug,
    articleSlug: slug,
    archivePath,
    primaryPath: archivePath,
    defaultTitle: item.title,
    defaultLead: item.excerpt,
    indexed: false,
    editions: [],
  };
}

export async function creditedWorksForDids(
  index: PublicIndex,
  dids: ReadonlySet<string>,
  readBlob: ReadBlobBytes,
  cache?: ManuscriptCache,
  city?: SeoCityContext,
): Promise<readonly CreditedWorkSummary[]> {
  if (dids.size === 0) return [];
  const out: CreditedWorkSummary[] = [];
  for (const block of index.blocks) {
    const { item } = block;
    if (item.workKind !== "recap" && item.workKind !== "article") continue;
    if (!workCreditsPerson(item, dids, index.resolveDid ? { resolveDid: index.resolveDid } : undefined)) continue;
    const meta = await resolveBlockWorkMeta(block, index, readBlob, cache, city);
    if (!meta.indexed) continue;
    const publishedAt = meta.defaultEdition?.at ?? item.at;
    out.push({
      slug: meta.slug,
      articleSlug: meta.articleSlug,
      archivePath: meta.archivePath,
      primaryPath: meta.primaryPath,
      ...(meta.primaryHandle ? { primaryHandle: meta.primaryHandle } : {}),
      title: meta.defaultTitle,
      workKind: item.workKind,
      ...(meta.defaultSubtitle ? { subtitle: meta.defaultSubtitle } : {}),
      ...(meta.defaultLead ? { lead: meta.defaultLead } : {}),
      ...(publishedAt > 0 ? { publishedAt } : {}),
    });
  }
  return out;
}

export interface PublicSitemapParts {
  readonly pages: readonly SitemapEntry[];
  readonly events: readonly SitemapEntry[];
  readonly archive: readonly SitemapEntry[];
}

export async function buildPublicSitemapParts(
  index: PublicIndex,
  city: SeoCityContext,
  readBlob: ReadBlobBytes,
  cache?: ManuscriptCache,
): Promise<PublicSitemapParts> {
  const pages: SitemapEntry[] = [];
  const events: SitemapEntry[] = [];
  const archive: SitemapEntry[] = [];
  const now = city.now;
  let latestCityAt = 0;

  let latestEventAt = 0;
  for (const ev of index.visibleEvents) {
    if (ev.at > latestEventAt) latestEventAt = ev.at;
  }
  if (latestEventAt > latestCityAt) latestCityAt = latestEventAt;

  const articleCache = getPublicOriginalArticleCache(index, city);

  const workEntries: SitemapEntry[] = [];
  let latestArchiveAt = 0;
  for (const block of index.blocks) {
    if (block.item.workKind !== "recap" && block.item.workKind !== "article") continue;
    const cachedArticle = block.item.workKind === "article" ? articleCache.byBlockId.get(block.id) : undefined;
    const meta = cachedArticle?.meta ?? (await resolveBlockWorkMeta(block, index, readBlob, cache, city));
    if (!meta.indexed) continue;
    const workModAt = meta.updatedAt ?? block.item.at;
    if (workModAt > latestArchiveAt) latestArchiveAt = workModAt;
    if (meta.primaryHandle) continue;
    const lastmod = isoLastmodOf(workModAt, now);
    workEntries.push({ path: meta.primaryPath, ...(lastmod ? { lastmod } : {}) });
    const seenLangs = new Set<string>(meta.defaultLang ? [meta.defaultLang.toLowerCase()] : []);
    for (const ed of meta.editions) {
      if (ed.ref === meta.defaultEdition) continue;
      const key = ed.lang.toLowerCase();
      if (seenLangs.has(key)) continue;
      seenLangs.add(key);
      const edMod = isoLastmodOf(ed.ref.at ?? workModAt, now);
      workEntries.push({
        path: ed.primaryPath,
        ...(edMod ? { lastmod: edMod } : {}),
      });
    }
  }
  if (latestArchiveAt > latestCityAt) latestCityAt = latestArchiveAt;

  const homeMod = isoLastmodOf(latestCityAt, now);
  const eventsMod = isoLastmodOf(latestEventAt, now);
  const archiveMod = isoLastmodOf(latestArchiveAt, now);
  const gardenMod = isoLastmodOf(Math.max(0, ...(city.activeGardens() ?? []).map((g) => (g.lastmod ? Date.parse(g.lastmod) : 0))), now);

  pages.push({ path: "/", ...(homeMod ? { lastmod: homeMod } : {}) });
  pages.push({ path: "/events", ...(eventsMod ? { lastmod: eventsMod } : {}) });
  pages.push({ path: "/archive", ...(archiveMod ? { lastmod: archiveMod } : {}) });
  pages.push({ path: "/garden", ...(gardenMod ? { lastmod: gardenMod } : homeMod ? { lastmod: homeMod } : {}) });

  for (const ev of index.visibleEvents) {
    const slug = eventSlug(ev, index.eventCodes);
    const lastmod = isoLastmodOf(ev.at, now);
    events.push({ path: `/events/${slug}`, ...(lastmod ? { lastmod } : {}) });
  }

  for (const topic of index.topicChannels) {
    const mats = index.materials.filter((m) => m.channelRef === topic.rawId || m.topicRefs?.includes(topic.rawId));
    if (mats.length === 0) continue;
    const slug = recordSlug(topic.id, topic.title, index.topicChannelCodes);
    const maxAt = mats.reduce((m, x) => Math.max(m, x.at), topic.at);
    const lastmod = isoLastmodOf(maxAt, now);
    archive.push({ path: `/archive/c/${slug}`, ...(lastmod ? { lastmod } : {}) });
  }

  for (const ec of index.eventChannels) {
    if (ec.blocks.length === 0) continue;
    const slug = recordSlug(ec.id, ec.ev.body.title, index.eventChannelCodes);
    const maxAt = ec.blocks.reduce((m, x) => Math.max(m, x.item.at), ec.ev.at);
    const lastmod = isoLastmodOf(maxAt, now);
    archive.push({ path: `/archive/e/${slug}`, ...(lastmod ? { lastmod } : {}) });
  }

  archive.push(...workEntries);
  pages.push(...feedSitemapEntries(index, city));

  return { pages, events, archive };
}

export async function buildPublicSitemapEntries(
  index: PublicIndex,
  city: SeoCityContext,
  readBlob: ReadBlobBytes,
  cache?: ManuscriptCache,
): Promise<readonly SitemapEntry[]> {
  const parts = await buildPublicSitemapParts(index, city, readBlob, cache);
  return [...parts.pages, ...parts.events, ...parts.archive];
}

function decodeSegment(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

export function encodePreviewPath(path: string, version: string): string {
  const encoded = path
    .slice(1)
    .split("/")
    .map((part) => encodeURIComponent(decodeSegment(part) ?? part))
    .join("/");
  return `/.well-known/pol-garden/public-preview/${encoded}?v=${version}`;
}

export function orderEventsForDirectory(events: readonly Happening[], now: number): readonly Happening[] {
  const upcoming: Happening[] = [];
  const past: Happening[] = [];
  for (const ev of events) {
    if (ev.body.cancelled === true || ev.body.state === "cancelled") continue;
    if (eventEndOf(ev) >= now) upcoming.push(ev);
    else past.push(ev);
  }
  upcoming.sort((a, b) => a.body.start - b.body.start || a.ref.localeCompare(b.ref));
  past.sort((a, b) => b.body.start - a.body.start || a.ref.localeCompare(b.ref));
  return [...upcoming, ...past];
}

function renderAboutParagraphs(about: string): string {
  const blocks = about
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return blocks.map((p) => `<p>${escapeHtml(p)}</p>`).join("");
}

type RecapIndex = Pick<PublicIndex, "blocks" | "materials" | "articleHistory">;

const editionImages = new WeakMap<RecapIndex, Map<DeckArticleRef, DeliveredArticle["images"]>>();

async function verifiedEdition(index: RecapIndex, delivery: ArticleDelivery, item: ArchiveMaterialItem, current: DeckArticleRef) {
  const release = await delivery.resolve({
    current,
    prior: current.by && current.key ? index.articleHistory?.get(ref(current.by, current.key)) : undefined,
    pages: item.article?.pages,
    deck: item.article?.slides?.cid,
    cover: item.article?.cover?.cid,
    photos: workPhotoCids(item, index),
    slides: workSlideCids(item),
  });
  if (release) {
    const editions = editionImages.get(index) ?? new Map<DeckArticleRef, DeliveredArticle["images"]>();
    editions.set(current, release.images);
    editionImages.set(index, editions);
  }
  return release;
}

export async function publicImageBlock(index: PublicIndex, delivery: ArticleDelivery, id: string, cid: string, lang: string | null) {
  const block = index.blocks.find((b) => b.id === id);
  if (!block) return;
  const { item } = block;
  if (itemImageCid(item) === cid || (item.kind === "image" && (item.fileCid ?? item.cid) === cid)) return block;
  const edition = lang ? item.article?.articles.find((a) => a.lang === lang) : defaultPublicEdition(item);
  if (!edition) return;
  const images = editionImages.get(index)?.get(edition) ?? (await verifiedEdition(index, delivery, item, edition))?.images;
  if (images?.has(cid)) return block;
}

export async function warmPublicRecaps(index: RecapIndex, delivery: ArticleDelivery, active: () => boolean) {
  const recent = index.blocks.filter(({ item }) => item.workKind === "recap").sort((a, b) => b.item.at - a.item.at);
  for (const { item } of recent) {
    if (!active()) return;
    const edition = defaultPublicEdition(item);
    if (edition) await verifiedEdition(index, delivery, item, edition);
  }
}

export async function publicRoutePreview(
  path: string,
  index: PublicIndex,
  readBlob: ReadBlobBytes,
  options?: {
    readonly lang?: string;
    readonly city?: SeoCityContext;
    readonly cache?: ManuscriptCache;
    readonly delivery?: ArticleDelivery;
  },
): Promise<Preview | undefined> {
  if (path.length > 2048 || /%(?:2e|2f|5c)|\\|\/\.\.?(?:\/|$)/i.test(path)) return undefined;
  const rawParts = path.slice(1).split("/").filter(Boolean);
  const parts = rawParts.map(decodeSegment);
  if (parts.some((p) => p === undefined)) return undefined;
  const segments = parts as string[];
  const city = options?.city;
  const delivery = options?.delivery;
  const site = city?.site;
  const base = site ?? "";
  const cityName = city?.cityName ?? "";
  const homeCrumbName = cityName || "Home";
  const cache = options?.cache;

  if (segments[0] === "feed") {
    return feedRoutePreview(path, index, readBlob, city, options?.lang);
  }

  if (segments[0] === "garden" && segments.length === 1) {
    const gardens = city?.activeGardens() ?? [];
    const description = cityName ? `Public Garden sites in ${cityName}.` : "Public Garden sites.";
    const items = gardens.map((g) => `<li><a href="/@${escapeHtml(g.handle)}">${escapeHtml(g.name || `@${g.handle}`)}</a></li>`).join("");
    const listHtml = items ? `<ul>${items}</ul>` : "<p>No public Garden sites yet.</p>";
    const bodyHtml = `<h1>Garden</h1><p>${escapeHtml(description)}</p>${listHtml}`;
    const markdown = formatMarkdownTwin({
      title: "Garden",
      url: `${base}/garden`,
      language: "en",
      bodySections: [description, "", ...gardens.map((g) => `- [${escapeMdLabel(g.name || `@${g.handle}`)}](${base}/@${g.handle})`)],
    });
    return {
      page: {
        personal: false,
        canonicalPath: "/garden",
        title: "Garden",
        description,
        article: false,
        bodyHtml,
        noscript: true,
        markdown,
        markdownPath: "/garden.md",
      },
    };
  }

  if (segments.length === 0) {
    const orderedEvents = orderEventsForDirectory(index.visibleEvents, city?.now ?? 0).slice(0, 10);
    const writtenWorks: { readonly primaryPath: string; readonly title: string }[] = [];
    for (const b of index.blocks) {
      if (writtenWorks.length >= 10) break;
      if (b.item.workKind !== "recap" && b.item.workKind !== "article") continue;
      const meta = await resolveBlockWorkMeta(b, index, readBlob, cache, city);
      if (meta.indexed) writtenWorks.push({ primaryPath: meta.primaryPath, title: meta.defaultTitle });
    }
    const gardens = (city?.activeGardens() ?? []).slice(0, 20);

    const htmlParts: string[] = [];
    const mdSections: string[] = [];
    if (cityName) htmlParts.push(`<h1>${escapeHtml(cityName)}</h1>`);
    if (city?.cityTagline) {
      htmlParts.push(`<p>${escapeHtml(city.cityTagline)}</p>`);
      mdSections.push(`> ${city.cityTagline.replace(/\s+/g, " ").trim()}`);
    }
    if (city?.cityAbout) {
      htmlParts.push(`<p>${escapeHtml(city.cityAbout)}</p>`);
      mdSections.push(city.cityAbout.trim());
    }
    htmlParts.push(
      '<nav aria-label="City sections"><ul><li><a href="/events">Events</a></li><li><a href="/archive">Archive</a></li></ul></nav>',
    );
    mdSections.push(["## Sections", "", `- [Events](${base}/events.md)`, `- [Archive](${base}/archive.md)`].join("\n"));
    if (orderedEvents.length > 0) {
      const items = orderedEvents
        .map((ev) => {
          const slug = eventSlug(ev, index.eventCodes);
          const startIso = eventIso(ev.body.start, ev.body.tz);
          const place = ev.body.place ? ` · ${escapeHtml(ev.body.place)}` : "";
          return `<li><a href="/events/${escapeHtml(slug)}">${escapeHtml(ev.body.title)}</a> (<time datetime="${escapeHtml(startIso)}">${escapeHtml(startIso)}</time>${place})</li>`;
        })
        .join("");
      htmlParts.push(`<section><h2>Events</h2><ul>${items}</ul></section>`);
      mdSections.push(
        [
          "## Events",
          "",
          ...orderedEvents.map((ev) => {
            const slug = eventSlug(ev, index.eventCodes);
            const startIso = eventIso(ev.body.start, ev.body.tz);
            const place = ev.body.place ? ` · ${ev.body.place.replace(/\s+/g, " ").trim()}` : "";
            return `- [${escapeMdLabel(ev.body.title)}](${base}/events/${slug}.md) (${startIso}${place})`;
          }),
        ].join("\n"),
      );
    }
    if (writtenWorks.length > 0) {
      const items = writtenWorks.map((w) => `<li><a href="${escapeHtml(w.primaryPath)}">${escapeHtml(w.title)}</a></li>`).join("");
      htmlParts.push(`<section><h2>Archive</h2><ul>${items}</ul></section>`);
      mdSections.push(
        ["## Archive", "", ...writtenWorks.map((w) => `- [${escapeMdLabel(w.title)}](${base}${w.primaryPath}.md)`)].join("\n"),
      );
    }
    if (gardens.length > 0) {
      const items = gardens.map((g) => `<li><a href="/@${escapeHtml(g.handle)}">${escapeHtml(g.name || `@${g.handle}`)}</a></li>`).join("");
      htmlParts.push(`<section><h2>Residents</h2><ul>${items}</ul></section>`);
      mdSections.push(
        ["## Residents", "", ...gardens.map((g) => `- [${escapeMdLabel(g.name || `@${g.handle}`)}](${base}/@${g.handle}.md)`)].join("\n"),
      );
    }

    const jsonLd: Record<string, unknown>[] = [];
    if (site && cityName !== "") {
      jsonLd.push(
        {
          "@type": "Organization",
          "@id": `${site}/#organization`,
          name: cityName,
          url: `${site}/`,
          ...(city?.cityAbout ? { description: city.cityAbout } : {}),
          ...(city?.logoPath ? { logo: `${site}${city.logoPath}` } : {}),
        },
        {
          "@type": "WebSite",
          name: cityName,
          url: `${site}/`,
          "@id": `${site}/#website`,
          ...(city?.cityAbout ? { description: city.cityAbout } : {}),
          publisher: { "@id": `${site}/#organization` },
        },
      );
    }

    const homeTitleText = cityName || "Polis";
    const markdown = formatMarkdownTwin({
      title: homeTitleText,
      url: `${base}/`,
      language: "en",
      bodySections: mdSections,
    });

    return {
      page: {
        personal: false,
        keepHomeTitle: true,
        canonicalPath: "/",
        title: homeTitleText,
        description: city?.cityAbout ?? "",
        article: false,
        bodyHtml: htmlParts.join(""),
        markdown,
        markdownPath: "/index.md",
        feedPath: "/feed.xml",
        ...(jsonLd.length > 0 ? { jsonLd } : {}),
      },
    };
  }

  if (segments[0] === "events" && segments.length === 1) {
    const description = cityName ? `Public events and gatherings in ${cityName}.` : "Public events and gatherings.";
    const breadcrumbs: readonly BreadcrumbItem[] = [
      { name: homeCrumbName, path: "/" },
      { name: "Events", path: "/events" },
    ];
    const ordered = orderEventsForDirectory(index.visibleEvents, city?.now ?? 0).slice(0, 50);
    const listHtml = ordered.length
      ? `<ul>${ordered
          .map((ev) => {
            const slug = eventSlug(ev, index.eventCodes);
            const startIso = eventIso(ev.body.start, ev.body.tz);
            const place = ev.body.place ? ` · ${escapeHtml(ev.body.place)}` : "";
            return `<li><a href="/events/${escapeHtml(slug)}">${escapeHtml(ev.body.title)}</a> (<time datetime="${escapeHtml(startIso)}">${escapeHtml(startIso)}</time>${place})</li>`;
          })
          .join("")}</ul>`
      : "";
    const bodyHtml = `${renderBreadcrumbsHtml(breadcrumbs)}<h1>Events</h1><p>${escapeHtml(description)}</p>${listHtml}`;
    const mdSections = [
      description,
      ordered.length > 0
        ? ordered
            .map((ev) => {
              const slug = eventSlug(ev, index.eventCodes);
              const startIso = eventIso(ev.body.start, ev.body.tz);
              const place = ev.body.place ? ` · ${ev.body.place.replace(/\s+/g, " ").trim()}` : "";
              return `- [${escapeMdLabel(ev.body.title)}](${base}/events/${slug}.md) (${startIso}${place})`;
            })
            .join("\n")
        : "",
    ];
    const markdown = formatMarkdownTwin({
      title: "Events",
      url: `${base}/events`,
      language: "en",
      bodySections: mdSections,
    });
    const jsonLd = site
      ? [
          {
            "@type": "CollectionPage",
            "@id": `${site}/events#collection`,
            name: "Events",
            description,
            url: `${site}/events`,
            isPartOf: { "@id": `${site}/#website` },
          },
          buildBreadcrumbJsonLd(site, breadcrumbs),
        ]
      : [];
    return {
      page: {
        personal: false,
        canonicalPath: "/events",
        title: "Events",
        description,
        article: false,
        bodyHtml,
        markdown,
        markdownPath: "/events.md",
        feedPath: "/feed.xml",
        ...(jsonLd.length > 0 ? { jsonLd } : {}),
      },
    };
  }

  if (segments[0] === "archive" && segments.length === 1) {
    const description = cityName
      ? `Published recaps, articles, and event archives from ${cityName}.`
      : "Published recaps, articles, and event archives.";
    const breadcrumbs: readonly BreadcrumbItem[] = [
      { name: homeCrumbName, path: "/" },
      { name: "Archive", path: "/archive" },
    ];
    const nonEmptyTopics = index.topicChannels.filter((t) =>
      index.materials.some((m) => m.channelRef === t.rawId || m.topicRefs?.includes(t.rawId)),
    );
    const works: { readonly primaryPath: string; readonly title: string }[] = [];
    for (const b of index.blocks) {
      if (works.length >= 50) break;
      if (b.item.workKind !== "recap" && b.item.workKind !== "article") continue;
      const meta = await resolveBlockWorkMeta(b, index, readBlob, cache, city);
      if (meta.indexed) works.push({ primaryPath: meta.primaryPath, title: meta.defaultTitle });
    }
    const eventCollections = index.eventChannels.filter((ec) => ec.blocks.length > 0).slice(0, 30);

    const htmlParts = [renderBreadcrumbsHtml(breadcrumbs), `<h1>Archive</h1>`, `<p>${escapeHtml(description)}</p>`];
    const mdSections: string[] = [description];
    if (nonEmptyTopics.length > 0) {
      const items = nonEmptyTopics
        .map((t) => {
          const slug = recordSlug(t.id, t.title, index.topicChannelCodes);
          return `<li><a href="/archive/c/${escapeHtml(slug)}">${escapeHtml(t.title)}</a></li>`;
        })
        .join("");
      htmlParts.push(`<section><h2>Topics</h2><ul>${items}</ul></section>`);
      mdSections.push(
        [
          "## Topics",
          "",
          ...nonEmptyTopics.map((t) => {
            const slug = recordSlug(t.id, t.title, index.topicChannelCodes);
            return `- [${escapeMdLabel(t.title)}](${base}/archive/c/${slug}.md)`;
          }),
        ].join("\n"),
      );
    }
    if (works.length > 0) {
      const items = works.map((w) => `<li><a href="${escapeHtml(w.primaryPath)}">${escapeHtml(w.title)}</a></li>`).join("");
      htmlParts.push(`<section><h2>Published Works</h2><ul>${items}</ul></section>`);
      mdSections.push(
        ["## Published Works", "", ...works.map((w) => `- [${escapeMdLabel(w.title)}](${base}${w.primaryPath}.md)`)].join("\n"),
      );
    }
    if (eventCollections.length > 0) {
      const items = eventCollections
        .map((ec) => {
          const slug = recordSlug(ec.id, ec.ev.body.title, index.eventChannelCodes);
          return `<li><a href="/archive/e/${escapeHtml(slug)}">${escapeHtml(ec.ev.body.title)}</a></li>`;
        })
        .join("");
      htmlParts.push(`<section><h2>Event Archives</h2><ul>${items}</ul></section>`);
      mdSections.push(
        [
          "## Event Archives",
          "",
          ...eventCollections.map((ec) => {
            const slug = recordSlug(ec.id, ec.ev.body.title, index.eventChannelCodes);
            return `- [${escapeMdLabel(ec.ev.body.title)}](${base}/archive/e/${slug}.md)`;
          }),
        ].join("\n"),
      );
    }
    const markdown = formatMarkdownTwin({
      title: "Archive",
      url: `${base}/archive`,
      language: "en",
      bodySections: mdSections,
    });
    const jsonLd = site
      ? [
          {
            "@type": "CollectionPage",
            "@id": `${site}/archive#collection`,
            name: "Archive",
            description,
            url: `${site}/archive`,
            isPartOf: { "@id": `${site}/#website` },
          },
          buildBreadcrumbJsonLd(site, breadcrumbs),
        ]
      : [];
    return {
      page: {
        personal: false,
        canonicalPath: "/archive",
        title: "Archive",
        description,
        article: false,
        bodyHtml: htmlParts.join(""),
        markdown,
        markdownPath: "/archive.md",
        feedPath: "/feed.xml",
        ...(jsonLd.length > 0 ? { jsonLd } : {}),
      },
    };
  }

  const renderEventDetail = async (
    ev: Happening,
    blocks: readonly BlockEntry[],
    canonicalPath: string,
    sectionParent: BreadcrumbItem,
    cids: readonly (string | undefined)[],
    overrideDesc?: string,
    noindex?: boolean,
  ): Promise<Preview | undefined> => {
    const cleanTitle = cleanText(ev.body.title, 200);
    if (!cleanTitle) return undefined;
    let image: Picture | undefined;
    for (const cid of cids) {
      image = await loadPictureByCid(cid, readBlob);
      if (image) break;
    }
    const imagePath = image ? encodePreviewPath(canonicalPath, image.version) : undefined;
    const evCanonicalSlug = eventSlug(ev, index.eventCodes);
    const startIso = eventIso(ev.body.start, ev.body.tz);
    const endIso = eventIso(eventEndOf(ev), ev.body.tz);
    const breadcrumbs: readonly BreadcrumbItem[] = [
      { name: homeCrumbName, path: "/" },
      sectionParent,
      { name: cleanTitle, path: canonicalPath },
    ];

    const linkedWorks: { readonly primaryPath: string; readonly title: string }[] = [];
    for (const b of blocks) {
      if (b.item.workKind !== "recap" && b.item.workKind !== "article") continue;
      const meta = await resolveBlockWorkMeta(b, index, readBlob, cache, city);
      if (meta.indexed) linkedWorks.push({ primaryPath: meta.primaryPath, title: meta.defaultTitle });
    }

    const { organizers, performers } = resolveEventActors(ev, index, city);
    const htmlParts = [
      renderBreadcrumbsHtml(breadcrumbs),
      `<h1>${escapeHtml(cleanTitle)}</h1>`,
      `<p><time datetime="${escapeHtml(startIso)}">${escapeHtml(startIso)}</time> – <time datetime="${escapeHtml(endIso)}">${escapeHtml(endIso)}</time></p>`,
    ];
    const metaLines = [`- **When**: ${startIso} – ${endIso}`];
    if (ev.body.place) {
      htmlParts.push(`<p>${escapeHtml(ev.body.place)}</p>`);
      metaLines.push(`- **Where**: ${ev.body.place.replace(/\s+/g, " ").trim()}`);
    }
    if (organizers.length > 0) {
      htmlParts.push(`<p>Hosted by ${organizers.map(renderEventActorHtml).join(", ")}</p>`);
      metaLines.push(`- **Hosted by**: ${organizers.map((a) => renderEventActorMarkdown(a, base)).join(", ")}`);
    }
    if (performers.length > 0) {
      htmlParts.push(`<p>Speakers: ${performers.map(renderEventActorHtml).join(", ")}</p>`);
      metaLines.push(`- **Speakers**: ${performers.map((a) => renderEventActorMarkdown(a, base)).join(", ")}`);
    }
    const mdSections: string[] = [metaLines.join("\n")];
    if (ev.body.about) {
      htmlParts.push(renderAboutParagraphs(ev.body.about));
      const aboutParas = ev.body.about
        .split(/\r?\n\s*\r?\n/)
        .map((p) => p.replace(/\s+/g, " ").trim())
        .filter(Boolean);
      if (aboutParas.length > 0) mdSections.push(aboutParas.join("\n\n"));
    }
    if (ev.body.agenda?.length) {
      const sortedAgenda = [...ev.body.agenda].sort((a, b) => a.at - b.at);
      const agendaItems = sortedAgenda
        .map((part) => {
          const resolved = part.by && isCreatorDid(part.by) ? city?.resolvePerson(part.by) : undefined;
          const whoText = part.who.trim() || resolved?.name || (resolved?.handle ? `@${resolved.handle}` : "");
          const whoHtml =
            whoText && resolved?.handle ? `<a href="/@${escapeHtml(resolved.handle)}">${escapeHtml(whoText)}</a>` : escapeHtml(whoText);
          return `<li>${escapeHtml(part.title)}${whoHtml ? ` — ${whoHtml}` : ""}</li>`;
        })
        .join("");
      htmlParts.push(`<section><h2>Agenda</h2><ul>${agendaItems}</ul></section>`);
      mdSections.push(
        [
          "## Agenda",
          "",
          ...sortedAgenda.map((part) => {
            const resolved = part.by && isCreatorDid(part.by) ? city?.resolvePerson(part.by) : undefined;
            const whoText = part.who.trim() || resolved?.name || (resolved?.handle ? `@${resolved.handle}` : "");
            const whoMd =
              whoText && resolved?.handle ? `[${escapeMdLabel(whoText)}](${base}/@${resolved.handle}.md)` : escapeMdLabel(whoText);
            return `- ${escapeMdLabel(part.title)}${whoMd ? ` — ${whoMd}` : ""}`;
          }),
        ].join("\n"),
      );
    }
    if (canonicalPath.startsWith("/archive/e/")) {
      htmlParts.push(`<p>Event: <a href="/events/${escapeHtml(evCanonicalSlug)}">${escapeHtml(cleanTitle)}</a></p>`);
      mdSections.push(`Event: [${escapeMdLabel(cleanTitle)}](${base}/events/${evCanonicalSlug}.md)`);
    }
    if (linkedWorks.length > 0) {
      const items = linkedWorks.map((w) => `<li><a href="${escapeHtml(w.primaryPath)}">${escapeHtml(w.title)}</a></li>`).join("");
      htmlParts.push(`<section><h2>Published Works</h2><ul>${items}</ul></section>`);
      mdSections.push(
        ["## Published Works", "", ...linkedWorks.map((w) => `- [${escapeMdLabel(w.title)}](${base}${w.primaryPath}.md)`)].join("\n"),
      );
    }

    const description = cleanText(overrideDesc || ev.body.about || ev.body.place, 400);
    const markdown = noindex
      ? undefined
      : formatMarkdownTwin({
          title: cleanTitle,
          url: `${base}${canonicalPath}`,
          language: "en",
          ...(performers.length > 0 ? { speakers: performers.map((p) => p.name) } : {}),
          bodySections: mdSections,
        });
    const jsonLd: Record<string, unknown>[] = [];
    if (site && !noindex) {
      const trimmedLink = ev.body.link?.trim() ?? "";
      const onlineUrl = /^https?:\/\/\S+$/i.test(trimmedLink) ? trimmedLink : undefined;
      const placeName = ev.body.place.trim();
      const eventAttendanceMode =
        placeName && onlineUrl
          ? "https://schema.org/MixedEventAttendanceMode"
          : placeName
            ? "https://schema.org/OfflineEventAttendanceMode"
            : "https://schema.org/OnlineEventAttendanceMode";
      const location =
        placeName && onlineUrl
          ? [
              { "@type": "Place", name: placeName, address: placeName },
              { "@type": "VirtualLocation", url: onlineUrl },
            ]
          : placeName
            ? { "@type": "Place", name: placeName, address: placeName }
            : { "@type": "VirtualLocation", url: onlineUrl ?? `${site}/events/${evCanonicalSlug}` };
      const trimmedExtImage = ev.body.image?.trim() ?? "";
      const extImageUrl = /^https?:\/\/\S+$/i.test(trimmedExtImage) ? trimmedExtImage : undefined;
      const eventImage = imagePath
        ? `${site}${imagePath}`
        : (extImageUrl ?? (city?.ogImagePath ? `${site}${city.ogImagePath}` : city?.logoPath ? `${site}${city.logoPath}` : undefined));
      const organizerNodes = organizers.map((a) => eventActorToJsonLd(a, site));
      const performerNodes = performers.map((a) => eventActorToJsonLd(a, site));
      jsonLd.push(
        {
          "@type": "Event",
          "@id": `${site}/events/${evCanonicalSlug}#event`,
          name: cleanTitle,
          startDate: startIso,
          endDate: endIso,
          eventAttendanceMode,
          eventStatus:
            ev.standing === "cancelled" || ev.body.state === "cancelled" || ev.body.cancelled
              ? "https://schema.org/EventCancelled"
              : "https://schema.org/EventScheduled",
          location,
          isPartOf: { "@id": `${site}/#website` },
          ...(ev.body.about ? { description: ev.body.about } : description ? { description } : {}),
          url: `${site}${canonicalPath}`,
          ...(eventImage ? { image: eventImage } : {}),
          ...(organizerNodes.length === 1
            ? { organizer: organizerNodes[0] }
            : organizerNodes.length > 1
              ? { organizer: organizerNodes }
              : {}),
          ...(performerNodes.length > 0 ? { performer: performerNodes } : {}),
        },
        buildBreadcrumbJsonLd(site, breadcrumbs),
      );
    }

    return {
      page: {
        personal: false,
        canonicalPath,
        title: cleanTitle,
        description,
        article: false,
        ...(noindex ? { noindex: true } : {}),
        bodyHtml: htmlParts.join(""),
        ...(markdown ? { markdown, markdownPath: `${canonicalPath}.md`, feedPath: "/feed.xml" } : {}),
        ...(jsonLd.length > 0 ? { jsonLd } : {}),
        ...(image && imagePath ? { image: { path: imagePath, wide: image.wide } } : {}),
      },
      ...(image ? { image } : {}),
    };
  };

  if (segments[0] === "events" && segments.length === 2) {
    const slug = segments[1] ?? "";
    if (!slug || RESERVED_EVENT_SEGMENTS.has(slug)) return undefined;
    const ev = resolveEventSlug(slug, index.visibleEvents, index.eventCodes);
    if (!ev) return undefined;
    const blocks = index.eventChannels.find((c) => c.ev.ref === ev.ref)?.blocks ?? [];
    const cids = [ev.body.coverFile ? fileCid(ev.body.coverFile) : undefined, ...blocks.map((b) => itemImageCid(b.item))];
    const canonicalPath = `/events/${eventSlug(ev, index.eventCodes)}`;
    return renderEventDetail(ev, blocks, canonicalPath, { name: "Events", path: "/events" }, cids);
  }

  if (segments[0] === "archive" && segments[1] === "e" && segments.length === 3) {
    const slug = segments[2] ?? "";
    const match = resolveRecordSlug(
      slug,
      index.eventChannels,
      (c) => c.id,
      (c) => c.ev.body.title,
      index.eventChannelCodes,
    );
    if (!match) return undefined;
    const ev = match.ev;
    const available: BlockEntry[] = [];
    for (const block of match.blocks) {
      const item = block.item;
      const edition = defaultPublicEdition(item);
      if (!delivery || !edition || (item.workKind !== "article" && item.workKind !== "recap")) {
        available.push(block);
        continue;
      }
      const ready = await verifiedEdition(index, delivery, item, edition);
      if (!ready) continue;
      available.push({
        ...block,
        item: {
          ...item,
          title: ready.manuscript.title || item.title,
          excerpt: ready.manuscript.lead ?? "",
          ...(item.article ? { article: { ...item.article, articles: [ready.ref] } } : {}),
          ...(ready.cover ? { posterCid: ready.cover, posterMime: ready.images.get(ready.cover)?.type ?? item.posterMime ?? "" } : {}),
        },
      });
    }
    const mats = available.map((b) => b.item);
    let lead: string | undefined;
    for (const m of mats) {
      const firstEd = defaultPublicEdition(m) ?? m.deck?.articles[0];
      if (firstEd) {
        const ms = await loadCachedManuscript(firstEd.cid, m.article?.pages ?? m.deck?.pages, readBlob, cache);
        if (ms?.lead) {
          lead = ms.lead;
          break;
        }
      }
    }
    const desc = lead || mats.find((m) => m.excerpt)?.excerpt || ev.body.about || ev.body.place;
    const cids = [...mats.map(itemImageCid), ev.body.coverFile ? fileCid(ev.body.coverFile) : undefined];
    const canonicalPath = `/archive/e/${recordSlug(match.id, ev.body.title, index.eventChannelCodes)}`;
    const result = await renderEventDetail(
      ev,
      available,
      canonicalPath,
      { name: "Archive", path: "/archive" },
      cids,
      desc,
      mats.length === 0,
    );
    if (!result || ev.archived || ev.standing !== "on" || !isPublicCalendarEvent(ev)) return result;
    const gallery = {
      event: ev.ref,
      uploadHref: `/events/${eventSlug(ev, index.eventCodes)}/upload`,
      title: result.page.title,
      items: available.map((b) => galleryItem(b, index.blockCodes)),
    };
    return { ...result, page: { ...result.page, gallery } };
  }

  if (segments[0] === "archive" && segments[1] === "c" && segments.length === 3) {
    const slug = segments[2] ?? "";
    const topic = resolveRecordSlug(
      slug,
      index.topicChannels,
      (c) => c.id,
      (c) => c.title,
      index.topicChannelCodes,
    );
    if (!topic) return undefined;
    const cleanTitle = cleanText(topic.title, 200);
    if (!cleanTitle) return undefined;
    const canonicalPath = `/archive/c/${recordSlug(topic.id, topic.title, index.topicChannelCodes)}`;
    const mats = index.materials.filter((m) => m.channelRef === topic.rawId || m.topicRefs?.includes(topic.rawId));
    const topicBlocks = index.blocks.filter((b) => b.item.channelRef === topic.rawId || b.item.topicRefs?.includes(topic.rawId));
    const noindex = mats.length === 0 && topicBlocks.length === 0;

    let image: Picture | undefined;
    for (const cid of mats.map(itemImageCid)) {
      image = await loadPictureByCid(cid, readBlob);
      if (image) break;
    }
    const imagePath = image ? encodePreviewPath(canonicalPath, image.version) : undefined;
    const description = cleanText(mats.find((m) => m.excerpt)?.excerpt ?? "", 400);

    const breadcrumbs: readonly BreadcrumbItem[] = [
      { name: homeCrumbName, path: "/" },
      { name: "Archive", path: "/archive" },
      { name: cleanTitle, path: canonicalPath },
    ];
    const workLinks: { readonly primaryPath: string; readonly title: string; readonly indexed: boolean }[] = [];
    for (const b of topicBlocks.slice(0, 100)) {
      const meta = await resolveBlockWorkMeta(b, index, readBlob, cache, city);
      workLinks.push({ primaryPath: meta.primaryPath, title: meta.defaultTitle, indexed: meta.indexed });
    }
    const listHtml = workLinks.length
      ? `<ul>${workLinks.map((w) => `<li><a href="${escapeHtml(w.primaryPath)}">${escapeHtml(w.title)}</a></li>`).join("")}</ul>`
      : "";
    const bodyHtml = `${renderBreadcrumbsHtml(breadcrumbs)}<h1>${escapeHtml(cleanTitle)}</h1>${description ? `<p>${escapeHtml(description)}</p>` : ""}${listHtml}`;
    const indexedTopicWorks = workLinks.filter((w) => w.indexed);
    const topicMarkdown = noindex
      ? undefined
      : formatMarkdownTwin({
          title: cleanTitle,
          url: `${base}${canonicalPath}`,
          language: "en",
          bodySections: [
            description,
            indexedTopicWorks.length > 0
              ? indexedTopicWorks.map((w) => `- [${escapeMdLabel(w.title)}](${base}${w.primaryPath}.md)`).join("\n")
              : "",
          ],
        });

    const jsonLd =
      site && !noindex
        ? [
            {
              "@type": "CollectionPage",
              "@id": `${site}${canonicalPath}#collection`,
              name: cleanTitle,
              ...(description ? { description } : {}),
              url: `${site}${canonicalPath}`,
              isPartOf: { "@id": `${site}/#website` },
            },
            buildBreadcrumbJsonLd(site, breadcrumbs),
          ]
        : [];

    return {
      page: {
        personal: false,
        canonicalPath,
        title: cleanTitle,
        description,
        article: false,
        ...(noindex ? { noindex: true } : {}),
        bodyHtml,
        ...(topicMarkdown ? { markdown: topicMarkdown, markdownPath: `${canonicalPath}.md`, feedPath: "/feed.xml" } : {}),
        ...(jsonLd.length > 0 ? { jsonLd } : {}),
        ...(image && imagePath ? { image: { path: imagePath, wide: image.wide } } : {}),
      },
      ...(image ? { image } : {}),
    };
  }

  const blockSlug =
    segments[0] === "archive" && segments[1] === "b" && segments.length === 3
      ? segments[2]
      : segments[0] === "archive" && segments[1] === "c" && segments[3] === "b" && segments.length === 5
        ? segments[4]
        : undefined;

  let resolvedBlock: BlockEntry | undefined;
  let resolvedItem: ArchiveMaterialItem | undefined;

  if (blockSlug) {
    resolvedBlock =
      resolveRecordSlug(
        blockSlug,
        index.blocks,
        (b) => b.id,
        (b) => b.item.title,
        index.blockCodes,
      ) ?? index.blocks.find((b) => b.item.origin?.blockRef === blockSlug || b.item.ref === blockSlug);
    resolvedItem = resolvedBlock?.item;
  } else if (segments[0] === "plaza" && segments[1] === "work" && segments.length === 3) {
    const workSlug = segments[2] ?? "";
    if (!workSlug) return undefined;
    const workMatch =
      resolveRecordSlug(
        workSlug,
        index.plazaWorks,
        (w) => w.id,
        (w) => w.item.title,
        index.plazaWorkCodes,
      ) ?? index.plazaWorks.find((w) => w.blockId === workSlug || w.item.ref === workSlug);
    const blockMatch = workMatch
      ? undefined
      : resolveRecordSlug(
          workSlug,
          index.blocks,
          (b) => b.id,
          (b) => b.item.title,
          index.blockCodes,
        );
    resolvedItem =
      workMatch?.item ??
      blockMatch?.item ??
      resolveRecordSlug(
        workSlug,
        index.materials,
        (m) => m.ref,
        (m) => m.title,
      );
    if (resolvedItem) {
      resolvedBlock = blockMatch ?? index.blockByItemId.get(resolvedItem.id) ?? index.blockByRef.get(resolvedItem.ref);
    }
  }

  if (resolvedItem) {
    const item = resolvedItem;
    const syntheticBlock: BlockEntry = resolvedBlock ?? { id: sha256Hex(item.origin?.blockRef ?? item.ref), item };
    const meta = await resolveBlockWorkMeta(syntheticBlock, index, readBlob, cache, city);
    const baseCanonicalPath = meta.primaryPath;

    const pages = item.article?.pages ?? item.deck?.pages;
    let selectedEdition = meta.defaultEdition;
    let selectedLang = meta.defaultLang;
    let isAlternateEdition = false;

    if (options?.lang && meta.editions.length > 0) {
      const wantNorm = (normalizeArticleLang(options.lang) ?? options.lang).toLowerCase();
      const key = wantNorm === "orig" ? "" : wantNorm;
      const hit =
        meta.editions.find((e) => (normalizeArticleLang(e.ref.lang) ?? e.ref.lang).toLowerCase() === key) ??
        meta.editions.find((e) => e.lang.toLowerCase() === wantNorm);
      if (hit) {
        selectedEdition = hit.ref;
        selectedLang = hit.lang;
        isAlternateEdition = hit.ref !== meta.defaultEdition;
      }
    }

    let release: DeliveredArticle | undefined;
    let manuscript: Manuscript | undefined;
    if (
      delivery &&
      selectedEdition &&
      segments[0] === "archive" &&
      (item.workKind === "recap" || (item.workKind === "article" && meta.indexed))
    ) {
      release = await verifiedEdition(index, delivery, item, selectedEdition);
      if (!release) return { page: { title: "Archive", description: "", article: false, noindex: true, articlePending: true } };
      selectedEdition = release.ref;
      manuscript = release.manuscript;
    } else if (selectedEdition) {
      manuscript = await loadCachedManuscript(selectedEdition.cid, pages, readBlob, cache);
    } else if (meta.indexed && item.publication && item.fullText?.trim()) {
      manuscript = compileManuscript(item.fullText);
    } else if (item.deck?.articles[0]) {
      manuscript = await loadCachedManuscript(item.deck.articles[0].cid, pages, readBlob, cache);
    }

    const isWrittenIndexed = (item.workKind === "recap" || item.workKind === "article") && (meta.indexed || release !== undefined);
    const noindex = !isWrittenIndexed;
    const selector = selectedEdition?.lang === "" ? "orig" : selectedLang;
    const canonicalPath =
      isAlternateEdition && selector ? `${baseCanonicalPath}?article=${encodeURIComponent(selector)}` : baseCanonicalPath;

    const alternates: PageAlternate[] = [];
    if (isWrittenIndexed && meta.editions.length > 0) {
      const seenHreflang = new Set<string>();
      for (const ed of meta.editions) {
        const key = ed.lang.toLowerCase();
        if (seenHreflang.has(key)) continue;
        seenHreflang.add(key);
        const edPath = ed.primaryPath;
        alternates.push({ hreflang: ed.lang, path: edPath });
      }
      alternates.push({ hreflang: "x-default", path: baseCanonicalPath });
    }

    const displayTitle = cleanText(manuscript?.title || item.title, 200);
    if (!displayTitle) return undefined;
    const evRef = item.sourceEvent ?? item.eventRef;
    const parentEvent = evRef ? index.eventByRef.get(evRef) : undefined;
    const parentEventSlug = parentEvent ? eventSlug(parentEvent, index.eventCodes) : undefined;
    const topics = index.topicChannels.filter((t) => item.channelRef === t.rawId || item.topicRefs?.includes(t.rawId));

    const fromImageCids = (item.from ?? item.article?.from ?? []).map((rawRef) => {
      const linked = index.materials.find((m) => m.ref === rawRef && m.kind === "image");
      return linked ? itemImageCid(linked) : undefined;
    });
    const cids = [
      release?.cover ?? itemImageCid(item),
      ...fromImageCids,
      parentEvent?.body.coverFile ? fileCid(parentEvent.body.coverFile) : undefined,
    ];
    let image: Picture | undefined;
    for (const cid of cids) {
      image = await loadPictureByCid(cid, readBlob);
      if (image) break;
    }
    const imagePath = image ? encodePreviewPath(meta.archivePath, image.version) : undefined;
    const description = cleanText(
      manuscript?.lead || item.excerpt || (segments[0] === "plaza" ? (parentEvent?.body.title ?? "") : ""),
      400,
    );

    const breadcrumbs: BreadcrumbItem[] = [
      { name: homeCrumbName, path: "/" },
      { name: "Archive", path: "/archive" },
    ];
    if (parentEvent && parentEventSlug) {
      breadcrumbs.push({ name: parentEvent.body.title, path: `/events/${parentEventSlug}` });
    } else if (topics[0]) {
      const tp = topics[0];
      breadcrumbs.push({ name: tp.title, path: `/archive/c/${recordSlug(tp.id, tp.title, index.topicChannelCodes)}` });
    }
    breadcrumbs.push({ name: displayTitle, path: canonicalPath });

    const active = workEditionCredits(item, selectedEdition);
    const resolvedCredits = resolveWorkCredits({ ...active, ...(city ? { city } : {}) });

    const htmlParts: string[] = [renderBreadcrumbsHtml(breadcrumbs), `<h1>${escapeHtml(displayTitle)}</h1>`];
    const leadText = (manuscript?.lead || (release ? "" : item.excerpt) || "").trim();
    if (leadText && leadText !== displayTitle) htmlParts.push(`<p>${escapeHtml(leadText)}</p>`);
    const bylineHtml = renderBylineHtml(resolvedCredits, active.creditText);
    if (bylineHtml) htmlParts.push(bylineHtml);
    if (parentEvent && parentEventSlug) {
      htmlParts.push(`<p>Event: <a href="/events/${escapeHtml(parentEventSlug)}">${escapeHtml(parentEvent.body.title)}</a></p>`);
    }
    const topicLinks = topics.map((tp) => {
      const tpSlug = recordSlug(tp.id, tp.title, index.topicChannelCodes);
      return `<p>Topic: <a href="/archive/c/${escapeHtml(tpSlug)}">${escapeHtml(tp.title)}</a></p>`;
    });
    htmlParts.push(...topicLinks);

    if (noindex) {
      const pairedId = item.deck?.pairedRecapId;
      const pairedBlock =
        (pairedId ? (index.blockByItemId.get(pairedId) ?? index.blockByRef.get(pairedId)) : undefined) ??
        index.blocks.find(
          (b) => b.item.workKind === "recap" && (b.item.from?.includes(item.ref) || b.item.article?.from?.includes(item.ref)),
        );
      if (pairedBlock) {
        const pairedMeta = await resolveBlockWorkMeta(pairedBlock, index, readBlob, cache, city);
        if (pairedMeta.indexed) {
          htmlParts.push(`<p>Recap: <a href="${escapeHtml(pairedMeta.primaryPath)}">${escapeHtml(pairedMeta.defaultTitle)}</a></p>`);
        }
      }
    }

    const workPhotos = release?.photos ?? workPhotoCids(item, index);
    const workSlides = release?.slides ?? workSlideCids(item);
    const coverSize = release?.cover ? release.images.get(release.cover) : undefined;
    const imageUrl = (cid: string) => archiveImageUrl(syntheticBlock, cid, release?.images.get(cid)?.type, release?.ref.lang);
    if (release?.cover && coverSize)
      htmlParts.push(
        `<figure><img src="${escapeHtml(imageUrl(release.cover))}" width="${coverSize.w}" height="${coverSize.h}" alt="${escapeHtml(displayTitle)}"></figure>`,
      );
    if (manuscript && isWrittenIndexed) {
      htmlParts.push(
        renderManuscriptBlocksHtml(manuscript, { photoCids: workPhotos, slideCids: workSlides, ...(release ? { imageUrl } : {}) }),
      );
    } else if (isWrittenIndexed && item.fullText?.trim()) {
      htmlParts.push(renderAboutParagraphs(item.fullText));
    }

    const publishedIso = isoDateOf(
      item.workKind === "article" ? (meta.publishedAt ?? selectedEdition?.at ?? item.at) : (selectedEdition?.at ?? item.at),
    );
    const modifiedIso = isoDateOf(Math.max(meta.updatedAt ?? item.at, selectedEdition?.at ?? 0));
    const jsonLd: Record<string, unknown>[] = [];
    if (site && isWrittenIndexed) {
      const actors = creditsToJsonLdActors(site, resolvedCredits);
      const primaryGardenName = meta.primaryHandle
        ? city?.activeGardens().find((g) => g.handle === meta.primaryHandle)?.name ||
          resolvedCredits.find((c) => c.handle === meta.primaryHandle)?.displayName ||
          `@${meta.primaryHandle}`
        : undefined;
      jsonLd.push(
        {
          "@type": "Article",
          "@id": `${site}${canonicalPath}#article`,
          headline: displayTitle,
          ...(description ? { description } : {}),
          url: `${site}${canonicalPath}`,
          ...(selectedLang ? { inLanguage: selectedLang } : {}),
          ...(publishedIso ? { datePublished: publishedIso } : {}),
          ...(modifiedIso ? { dateModified: modifiedIso } : {}),
          ...(imagePath ? { image: `${site}${imagePath}` } : {}),
          ...actors,
          ...(meta.primaryHandle ? {} : { publisher: { "@id": `${site}/#organization` } }),
          isPartOf:
            parentEvent && parentEventSlug
              ? {
                  "@type": "Event",
                  "@id": `${site}/events/${parentEventSlug}#event`,
                  name: parentEvent.body.title,
                  url: `${site}/events/${parentEventSlug}`,
                }
              : meta.primaryHandle && primaryGardenName
                ? {
                    "@type": "WebSite",
                    "@id": `${site}/@${meta.primaryHandle}#website`,
                    name: primaryGardenName,
                    url: `${site}/@${meta.primaryHandle}`,
                  }
                : { "@id": `${site}/#website` },
        },
        buildBreadcrumbJsonLd(site, breadcrumbs),
      );
    }

    let workMarkdown: string | undefined;
    let workMarkdownPath: string | undefined;
    if (isWrittenIndexed) {
      workMarkdownPath =
        isAlternateEdition && selector ? `${baseCanonicalPath}.md?article=${encodeURIComponent(selector)}` : `${baseCanonicalPath}.md`;
      const speakerNames = item.workKind === "recap" ? resolvedCredits.map((c) => c.displayName) : [];
      const authorNames =
        item.workKind === "article" ? resolvedCredits.filter((c) => c.roleKind !== "editor").map((c) => c.displayName) : [];
      const bylineMd = renderBylineMarkdown(resolvedCredits, base, active.creditText);
      const contextLines: string[] = [];
      if (bylineMd) contextLines.push(bylineMd);
      if (parentEvent && parentEventSlug) {
        contextLines.push(`Event: [${escapeMdLabel(parentEvent.body.title)}](${base}/events/${parentEventSlug}.md)`);
      }
      for (const tp of topics) {
        const tpSlug = recordSlug(tp.id, tp.title, index.topicChannelCodes);
        contextLines.push(`Topic: [${escapeMdLabel(tp.title)}](${base}/archive/c/${tpSlug}.md)`);
      }
      const articleBodyMd = manuscript
        ? publicationBody(manuscript, {
            baseUrl: base,
            resolveImageSrc: (p) => resolveWorkImageSrc(p, workPhotos, workSlides, base),
          })
        : (item.fullText ?? "").trim();
      workMarkdown = formatMarkdownTwin({
        title: displayTitle,
        url: `${base}${canonicalPath}`,
        language: selectedLang ?? "en",
        ...(release?.cover && coverSize ? { cover: { url: `${base}/.well-known/rasl/${release.cover}`, ...coverSize } } : {}),
        ...(authorNames.length > 0 ? { author: authorNames.join(", ") } : {}),
        ...(speakerNames.length > 0 ? { speakers: speakerNames } : {}),
        ...(publishedIso ? { published: publishedIso } : {}),
        bodySections: [leadText && leadText !== displayTitle ? leadText : "", contextLines.join("\n"), articleBodyMd],
      });
    }

    const isArticleOg = item.article !== undefined || item.deck !== undefined || item.kind === "text";

    return {
      page: {
        personal: false,
        canonicalPath,
        title: displayTitle,
        description,
        article: isArticleOg,
        ...(release && !meta.primaryHandle
          ? {
              readerHtml: renderReader({
                imageUrl,
                release,
                title: displayTitle,
                byline: bylineHtml,
                related: renderBreadcrumbsHtml(breadcrumbs) + topicLinks.slice(parentEventSlug ? 0 : 1).join(""),
                lang: selectedLang ?? "en",
                path: canonicalPath,
                event:
                  parentEvent && parentEventSlug
                    ? {
                        title: parentEvent.body.title,
                        path: `/archive/e/${recordSlug(sha256Hex(parentEvent.ref), parentEvent.body.title, index.eventChannelCodes)}`,
                      }
                    : undefined,
                languages: meta.editions.map((e) => ({ lang: e.lang, path: e.archivePath })),
                photos: workPhotos,
                slides: workSlides,
              }),
            }
          : {}),
        ...(isWrittenIndexed && publishedIso ? { publishedTime: publishedIso } : {}),
        ...(isWrittenIndexed && modifiedIso ? { modifiedTime: modifiedIso } : {}),
        ...(selectedLang ? { lang: selectedLang } : {}),
        ...(alternates.length > 0 ? { alternates } : {}),
        ...(noindex ? { noindex: true } : {}),
        bodyHtml: htmlParts.join(""),
        ...(workMarkdown && workMarkdownPath ? { markdown: workMarkdown, markdownPath: workMarkdownPath, feedPath: "/feed.xml" } : {}),
        ...(jsonLd.length > 0 ? { jsonLd } : {}),
        ...(image && imagePath ? { image: { path: imagePath, wide: image.wide } } : {}),
      },
      ...(image ? { image } : {}),
    };
  }

  return undefined;
}
