import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import {
  type ArchiveMaterialItem,
  archiveMaterialsUnit,
  articleCreditsAuthorDid,
  articleWorkGroupKey,
  calendarFromHeld,
  canServeGardenArticlePath,
  compileManuscript,
  type DeckArticleRef,
  DeckArticles,
  detectArticleLang,
  EVENT_SPAN_MS,
  eventSlug,
  fileCid,
  formatEventTime,
  GARDEN_REVOKE_TYPE,
  type GardenSiteRouteInfo,
  type Happening,
  heldInCidOrder,
  inspectGardenSiteRoutes,
  isCreatorDid,
  isPublicOriginalArticleCandidate,
  type Manuscript,
  Materials,
  normalizeArticleLang,
  type PublicArticleResolveOptions,
  parseHeld,
  publicationBlocks,
  publicationBody,
  type ResolvedPublicArticle,
  ref,
  resolveCanonicalArticleDid,
  resolveEventSlug,
  resolvePublicOriginalArticle,
  resolvePublicOriginalArticleSlug,
  revokedAtOf,
  SEAT_STEP_TYPES,
  SITE_NAME,
  seatDid,
  seatKey,
  seatOfDid,
  seatsOf,
  v02FromHeld,
} from "@pol/app-kit/kinds";
import type { PageAlternate, SitemapEntry } from "@pol/city-head/head";
import { CITY_CARD_KEY, CITY_CARD_TYPE, type CityView, cardOf, citySeatMaps, resolveCityDid } from "@pol/contract/city";
import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { recordCodeMap, recordSlug, resolveRecordSlug, titleSlug } from "@pol/contract/routes";
import type { PersonStore, Storage } from "@pol/host";
import { Cid, type CityState, decode, type Header, heldAt, INVITE_TYPE, type OfficeTerm, ROLE_TYPE, toHex, type ValueMap } from "@pol/zu";
import { type Picture, type Preview, pictureOf } from "./preview.ts";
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
    type === "v02/link" ||
    type === "city/role" ||
    type === "city/invite" ||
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
  readonly eventChannels: readonly { readonly id: string; readonly ev: Happening }[];
  readonly eventChannelCodes: ReadonlyMap<string, string>;
  readonly topicChannels: readonly { readonly id: string; readonly rawId: string; readonly title: string; readonly at: number }[];
  readonly topicChannelCodes: ReadonlyMap<string, string>;
  readonly blocks: readonly BlockEntry[];
  readonly blockCodes: ReadonlyMap<string, string>;
  readonly plazaWorks: readonly { readonly id: string; readonly blockId: string; readonly item: ArchiveMaterialItem }[];
  readonly plazaWorkCodes: ReadonlyMap<string, string>;
  readonly materials: readonly ArchiveMaterialItem[];
  readonly eventByRef: ReadonlyMap<string, Happening>;
  readonly blockByItemId: ReadonlyMap<string, BlockEntry>;
  readonly blockByRef: ReadonlyMap<string, BlockEntry>;
  readonly cityScope?: { readonly did: string; readonly label: string };
  readonly resolveDid?: (did: string) => string;
  readonly resolveGardenSite?: (did: string) => GardenSiteRouteInfo | undefined;
  readonly hasBlob?: (cid: Cid) => boolean;
  readonly publicArticles?: PublicOriginalArticleCache;
  readonly workOrigins?: ReadonlyMap<
    string,
    {
      readonly initialTitle?: string;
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
): ReadonlyMap<string, GardenSiteRouteInfo> {
  const office = (did: string, at: number) => heldAt(terms, did, "coordinator", at) || did === city;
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
  const pagesByDid = new Map<string, Map<string, { readonly key: string; readonly slug?: string; readonly at: number }>>();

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
    } else if (r.header.type === "site/page") {
      if (r.header.by === city && isMap(r.body.v02)) continue;
      const rev = revoked.get(r.header.by);
      if (rev !== undefined && at <= rev) continue;
      const pMap = pagesByDid.get(r.header.by) ?? new Map();
      const prev = pMap.get(r.header.key);
      if (!prev || at > prev.at) {
        const slug = typeof r.body.slug === "string" ? r.body.slug : undefined;
        pMap.set(r.header.key, { key: r.header.key, ...(slug ? { slug } : {}), at });
        pagesByDid.set(r.header.by, pMap);
      }
    }
  }

  const out = new Map<string, GardenSiteRouteInfo>();
  for (const [did, handle] of handleByDid) {
    const seatCid = seatOfDid(did);
    let idxBody: ValueMap | undefined;
    if (seatCid !== undefined) {
      idxBody = seatIndexByCid.get(seatCid)?.body;
    } else {
      idxBody = ownIndexByDid.get(did)?.body;
      if (!idxBody) {
        for (const s of seats.list) {
          if (s.claim?.by === did) {
            const got = seatIndexByCid.get(s.cid)?.body;
            if (got) {
              idxBody = got;
              break;
            }
          }
        }
      }
      if (!idxBody) idxBody = v02IndexByDid.get(did)?.body;
    }
    const pages = pagesByDid.get(did)?.values();
    out.set(
      did,
      inspectGardenSiteRoutes({
        did,
        handle,
        index: idxBody,
        pages,
      }),
    );
  }
  return out;
}

export function buildPublicIndex(
  storage: Storage,
  city: string,
  cityState: CityState,
  terms: readonly OfficeTerm[],
  options?: { readonly resolveGardenSite?: (did: string) => GardenSiteRouteInfo | undefined },
): PublicIndex {
  const unit = archiveMaterialsUnit(city, city, true);
  let state = unit.init();
  let sitePaths: Paths<HeldRecord> = EMPTY_PATHS;
  const rawWorkRevisions: HeldRecord[] = [];
  let cityLabel = "";
  for (const store of storage.holders({ to: city })) {
    for (const { cid, header } of store.select({ to: city })) {
      if (!isPublicPreviewRecordType(header.type)) continue;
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
      if ((header.type === "arc/article" || header.type === "arc/item") && header.body !== null && body !== undefined) {
        rawWorkRevisions.push(rec);
      }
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
  const eventChannels = visibleEvents.map((ev) => ({ id: sha256Hex(ev.ref), ev }));
  const eventChannelCodes = recordCodeMap(eventChannels.map((c) => c.id));
  const topicChannels = channels
    .filter((c) => c.kind === "topic" && c.public !== false)
    .map((c) => ({ id: sha256Hex(c.id), rawId: c.id, title: c.title, at: c.at }));
  const topicChannelCodes = recordCodeMap(topicChannels.map((c) => c.id));
  const blocks: BlockEntry[] = [];
  const seenBlocks = new Set<string>();
  const blockByItemId = new Map<string, BlockEntry>();
  const blockByRef = new Map<string, BlockEntry>();
  for (const item of archiveMaterials) {
    if (!item.origin) continue;
    const id = sha256Hex(item.origin.blockRef);
    if (seenBlocks.has(id)) continue;
    seenBlocks.add(id);
    const entry: BlockEntry = { id, item };
    blocks.push(entry);
    blockByItemId.set(item.id, entry);
    blockByRef.set(item.ref, entry);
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
  const storageSites = buildStorageGardenSites(siteHeld, city, cityState, terms, view, v02, storage.now());
  const resolveDid = (did: string): string => resolveCityDid(view, v02.links.did(did));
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
      readonly initialFileCid?: string;
      readonly initialPages?: number;
      readonly initialAt?: number;
      readonly revisionCount: number;
    }
  >();
  if (rawWorkRevisions.length > 0 && allowedSignersByBlockId.size > 0) {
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
      workOrigins.set(blockId, {
        ...(initialTitle ? { initialTitle } : {}),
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
    const resolvedSite = rawResolveGardenSite(did);
    gardenSiteMemo.set(did, resolvedSite);
    return resolvedSite;
  };
  const presentBlobs = new Set<string>();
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
    materials: archiveMaterials,
    eventByRef,
    blockByItemId,
    blockByRef,
    cityScope,
    resolveDid,
    resolveGardenSite,
    hasBlob,
    publicArticles,
    workOrigins,
  };
}

function itemImageCid(item: ArchiveMaterialItem): string | undefined {
  if (item.posterCid) return item.posterCid;
  if (item.kind === "image") return item.fileCid ?? item.cid;
  return item.article?.cover?.cid ?? item.publication?.figures[0]?.cid ?? item.article?.legacyPublication?.figures[0]?.cid;
}

const DIRECT_PHOTO_CID = /^(?:baf[ky][a-z0-9_-]{6,200}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/i;

export function workPhotoCids(item: ArchiveMaterialItem, index: PublicIndex): ReadonlyMap<string, string> {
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

function firstEventMaterial(index: PublicIndex, eventRef: string): readonly ArchiveMaterialItem[] {
  return index.materials.filter((m) => m.sourceEvent === eventRef || m.eventRef === eventRef);
}

async function loadPictureByCid(cidText: string | undefined, readBlob: ReadBlobBytes): Promise<Picture | undefined> {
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

function defaultEditionOf(item: ArchiveMaterialItem): DeckArticleRef | undefined {
  const editions = item.article?.articles ?? [];
  if (editions.length === 0) return undefined;
  return editions.find((a) => a.cid === item.fileCid) ?? editions.find((a) => normalizeArticleLang(a.lang) === "en") ?? editions[0];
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
  const resolveOpts: PublicArticleResolveOptions = {
    city: input.cityScope,
    resolveDid: input.resolveDid,
    siteOfDid: input.siteOfDid,
    blockCodes: input.blockCodes,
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

  for (const block of input.blocks) {
    const { item } = block;
    if (!isPublicOriginalArticleCandidate(item)) continue;
    const resolved = resolvePublicOriginalArticle(item, resolveOpts);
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
    const defEd = defaultEditionOf(item);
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
    const englishTitle = enMs?.title ?? enFallbackMs?.title;
    const slugTitle =
      englishTitle && titleSlug(englishTitle) !== ""
        ? englishTitle
        : defMs?.title && titleSlug(defMs.title) !== ""
          ? defMs.title
          : item.title;
    const slug = recordSlug(block.id, slugTitle, index.blockCodes);
    const archivePath = `/archive/b/${slug}`;
    let primaryHandle: string | undefined;
    if (item.workKind === "article" && defMs !== undefined) {
      const resolved = resolvePublicOriginalArticle(item, {
        city: city?.cityDid ? { did: city.cityDid, label: city.cityName } : index.cityScope,
        resolveDid: index.resolveDid,
        siteOfDid,
        blockCodes: index.blockCodes,
        maxBlobBytes: MAX_PUBLIC_ARTICLE_BYTES,
        isReadableBlob: (cidText, size) => isReadableArticleBlob(cidText, size, index),
      });
      if (resolved?.soleAuthorDid && resolved.selfPublished) {
        const site = siteOfDid?.(resolved.soleAuthorDid);
        if (canServeGardenArticlePath(site, slug)) primaryHandle = site.handle;
      }
    }
    const primaryPath = primaryHandle ? `/@${primaryHandle}/articles/${slug}` : archivePath;
    const editions = rawLangEditions.map((e) => ({
      ref: e.ref,
      lang: e.lang,
      archivePath: e.ref === defEd ? archivePath : `${archivePath}?article=${encodeURIComponent(e.lang)}`,
      primaryPath: e.ref === defEd ? primaryPath : `${primaryPath}?article=${encodeURIComponent(e.lang)}`,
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
      articleSlug: slug,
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
    const slugTitle = compiled?.title && titleSlug(compiled.title) !== "" ? compiled.title : item.title;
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

export async function buildPublicSitemapEntries(
  index: PublicIndex,
  city: SeoCityContext,
  readBlob: ReadBlobBytes,
  cache?: ManuscriptCache,
): Promise<readonly SitemapEntry[]> {
  const entries: SitemapEntry[] = [];
  let latestCityAt = 0;

  let latestEventAt = 0;
  for (const ev of index.visibleEvents) {
    if (ev.at > latestEventAt) latestEventAt = ev.at;
  }
  if (latestEventAt > latestCityAt) latestCityAt = latestEventAt;

  const gardens = city.activeGardens();
  const cityCreditScope = city.cityDid ? { did: city.cityDid, label: city.cityName } : index.cityScope;
  const articleCache = getPublicOriginalArticleCache(index, city);
  const gardenHandlesByAuthorDid = new Map<string, string[]>();
  const addGardenAuthorHandle = (did: string, handle: string) => {
    const list = gardenHandlesByAuthorDid.get(did);
    if (list) {
      if (!list.includes(handle)) list.push(handle);
    } else {
      gardenHandlesByAuthorDid.set(did, [handle]);
    }
  };
  for (const g of gardens) {
    addGardenAuthorHandle(g.did, g.handle);
    addGardenAuthorHandle(resolveCanonicalArticleDid(g.did, { city: cityCreditScope, resolveDid: index.resolveDid }), g.handle);
  }
  const gardenLatestArticleAt = new Map<string, number>();
  const noteGardenArticle = (handle: string, atMs: number) => {
    const prev = gardenLatestArticleAt.get(handle) ?? 0;
    if (atMs > prev) gardenLatestArticleAt.set(handle, atMs);
  };

  const workEntries: SitemapEntry[] = [];
  let latestArchiveAt = 0;
  for (const block of index.blocks) {
    if (block.item.workKind !== "recap" && block.item.workKind !== "article") continue;
    const cachedArticle = block.item.workKind === "article" ? articleCache.byBlockId.get(block.id) : undefined;
    const meta = cachedArticle?.meta ?? (await resolveBlockWorkMeta(block, index, readBlob, cache, city));
    if (!meta.indexed) continue;
    const workModAt = meta.updatedAt ?? block.item.at;
    if (workModAt > latestArchiveAt) latestArchiveAt = workModAt;
    if (block.item.workKind === "article") {
      if (meta.primaryHandle) noteGardenArticle(meta.primaryHandle, workModAt);
      if (cachedArticle) {
        for (const authorDid of cachedArticle.article.authorDids) {
          for (const h of gardenHandlesByAuthorDid.get(authorDid) ?? []) {
            noteGardenArticle(h, workModAt);
          }
        }
      } else {
        for (const g of gardens) {
          if (
            g.handle !== meta.primaryHandle &&
            articleCreditsAuthorDid(block.item, g.did, { city: cityCreditScope, resolveDid: index.resolveDid })
          ) {
            noteGardenArticle(g.handle, workModAt);
          }
        }
      }
    }
    const lastmod = isoDateOf(workModAt);
    workEntries.push({ path: meta.primaryPath, ...(lastmod ? { lastmod } : {}) });
    const seenLangs = new Set<string>(meta.defaultLang ? [meta.defaultLang.toLowerCase()] : []);
    for (const ed of meta.editions) {
      if (ed.ref === meta.defaultEdition) continue;
      const key = ed.lang.toLowerCase();
      if (seenLangs.has(key)) continue;
      seenLangs.add(key);
      const edMod = isoDateOf(ed.ref.at ?? workModAt);
      workEntries.push({
        path: ed.primaryPath,
        ...(edMod ? { lastmod: edMod } : {}),
      });
    }
  }
  if (latestArchiveAt > latestCityAt) latestCityAt = latestArchiveAt;

  const homeMod = isoDateOf(latestCityAt);
  const eventsMod = isoDateOf(latestEventAt);
  const archiveMod = isoDateOf(latestArchiveAt);

  entries.push({ path: "/", ...(homeMod ? { lastmod: homeMod } : {}) });
  entries.push({ path: "/events", ...(eventsMod ? { lastmod: eventsMod } : {}) });
  entries.push({ path: "/archive", ...(archiveMod ? { lastmod: archiveMod } : {}) });

  for (const ev of index.visibleEvents) {
    const slug = eventSlug(ev, index.eventCodes);
    const lastmod = isoDateOf(ev.at);
    entries.push({ path: `/events/${slug}`, ...(lastmod ? { lastmod } : {}) });
  }

  for (const topic of index.topicChannels) {
    const mats = index.materials.filter((m) => m.channelRef === topic.rawId || m.topicRefs?.includes(topic.rawId));
    if (mats.length === 0) continue;
    const slug = recordSlug(topic.id, topic.title, index.topicChannelCodes);
    const maxAt = mats.reduce((m, x) => Math.max(m, x.at), topic.at);
    const lastmod = isoDateOf(maxAt);
    entries.push({ path: `/archive/c/${slug}`, ...(lastmod ? { lastmod } : {}) });
  }

  for (const ec of index.eventChannels) {
    const mats = firstEventMaterial(index, ec.ev.ref);
    if (mats.length === 0) continue;
    const slug = recordSlug(ec.id, ec.ev.body.title, index.eventChannelCodes);
    const maxAt = mats.reduce((m, x) => Math.max(m, x.at), ec.ev.at);
    const lastmod = isoDateOf(maxAt);
    entries.push({ path: `/archive/e/${slug}`, ...(lastmod ? { lastmod } : {}) });
  }

  entries.push(...workEntries);

  const siteOfDid = city.resolveGardenSite ?? index.resolveGardenSite;
  for (const g of gardens) {
    entries.push({ path: `/@${g.handle}`, ...(g.lastmod ? { lastmod: g.lastmod } : {}) });
    for (const sub of g.subpaths) {
      entries.push({ path: `/@${g.handle}${sub}`, ...(g.lastmod ? { lastmod: g.lastmod } : {}) });
    }
    const latestArtAt = gardenLatestArticleAt.get(g.handle);
    if (latestArtAt !== undefined && !g.subpaths.includes("/articles")) {
      const canServeDir = siteOfDid
        ? canServeGardenArticlePath(siteOfDid(g.did))
        : !g.subpaths.some((s) => s === "/articles" || s.startsWith("/articles/"));
      if (canServeDir) {
        const artMod = isoDateOf(latestArtAt) ?? g.lastmod;
        entries.push({ path: `/@${g.handle}/articles`, ...(artMod ? { lastmod: artMod } : {}) });
      }
    }
  }

  return entries;
}

function decodeSegment(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

function encodePreviewPath(path: string, version: string): string {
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

export async function publicRoutePreview(
  path: string,
  index: PublicIndex,
  readBlob: ReadBlobBytes,
  options?: {
    readonly lang?: string;
    readonly city?: SeoCityContext;
    readonly cache?: ManuscriptCache;
  },
): Promise<Preview | undefined> {
  if (path.length > 2048 || /%(?:2e|2f|5c)|\\|\/\.\.?(?:\/|$)/i.test(path)) return undefined;
  const rawParts = path.slice(1).split("/").filter(Boolean);
  const parts = rawParts.map(decodeSegment);
  if (parts.some((p) => p === undefined)) return undefined;
  const segments = parts as string[];
  const city = options?.city;
  const site = city?.site;
  const base = site ?? "";
  const cityName = city?.cityName ?? "";
  const homeCrumbName = cityName || "Home";
  const cache = options?.cache;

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
    const eventCollections = index.eventChannels.filter((ec) => firstEventMaterial(index, ec.ev.ref).length > 0).slice(0, 30);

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
    for (const b of index.blocks) {
      if (b.item.sourceEvent !== ev.ref && b.item.eventRef !== ev.ref) continue;
      if (b.item.workKind !== "recap" && b.item.workKind !== "article") continue;
      const meta = await resolveBlockWorkMeta(b, index, readBlob, cache, city);
      if (meta.indexed) linkedWorks.push({ primaryPath: meta.primaryPath, title: meta.defaultTitle });
    }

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
          ...(ev.body.about ? { description: ev.body.about } : description ? { description } : {}),
          url: `${site}${canonicalPath}`,
          ...(eventImage ? { image: eventImage } : {}),
          organizer: {
            "@type": "Organization",
            "@id": `${site}/#organization`,
            ...(cityName ? { name: cityName } : {}),
            url: `${site}/`,
          },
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
    const mats = firstEventMaterial(index, ev.ref);
    const cids = [ev.body.coverFile ? fileCid(ev.body.coverFile) : undefined, ...mats.map(itemImageCid)];
    const canonicalPath = `/events/${eventSlug(ev, index.eventCodes)}`;
    return renderEventDetail(ev, canonicalPath, { name: "Events", path: "/events" }, cids);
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
    const mats = firstEventMaterial(index, ev.ref);
    let lead: string | undefined;
    for (const m of mats) {
      const firstEd = defaultEditionOf(m) ?? m.deck?.articles[0];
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
    return renderEventDetail(ev, canonicalPath, { name: "Archive", path: "/archive" }, cids, desc, mats.length === 0);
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
      const hit = meta.editions.find(
        (e) => e.lang.toLowerCase() === wantNorm || (normalizeArticleLang(e.ref.lang) ?? e.ref.lang).toLowerCase() === wantNorm,
      );
      if (hit) {
        selectedEdition = hit.ref;
        selectedLang = hit.lang;
        isAlternateEdition = hit.ref !== meta.defaultEdition;
      }
    }

    let manuscript: Manuscript | undefined;
    if (selectedEdition) {
      manuscript = await loadCachedManuscript(selectedEdition.cid, pages, readBlob, cache);
    } else if (meta.indexed && item.publication && item.fullText?.trim()) {
      manuscript = compileManuscript(item.fullText);
    } else if (item.deck?.articles[0]) {
      manuscript = await loadCachedManuscript(item.deck.articles[0].cid, pages, readBlob, cache);
    }

    const isWrittenIndexed = (item.workKind === "recap" || item.workKind === "article") && meta.indexed;
    const noindex = !isWrittenIndexed;
    const canonicalPath =
      isAlternateEdition && selectedLang ? `${baseCanonicalPath}?article=${encodeURIComponent(selectedLang)}` : baseCanonicalPath;

    const alternates: PageAlternate[] = [];
    if (isWrittenIndexed && meta.editions.length > 0) {
      const seenHreflang = new Set<string>();
      for (const ed of meta.editions) {
        const key = ed.lang.toLowerCase();
        if (seenHreflang.has(key)) continue;
        seenHreflang.add(key);
        const edPath = ed.ref === meta.defaultEdition ? baseCanonicalPath : `${baseCanonicalPath}?article=${encodeURIComponent(ed.lang)}`;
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
    const cids = [itemImageCid(item), ...fromImageCids, parentEvent?.body.coverFile ? fileCid(parentEvent.body.coverFile) : undefined];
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
    const leadText = (manuscript?.lead || item.excerpt || "").trim();
    if (leadText && leadText !== displayTitle) htmlParts.push(`<p>${escapeHtml(leadText)}</p>`);
    const bylineHtml = renderBylineHtml(resolvedCredits, active.creditText);
    if (bylineHtml) htmlParts.push(bylineHtml);
    if (parentEvent && parentEventSlug) {
      htmlParts.push(`<p>Event: <a href="/events/${escapeHtml(parentEventSlug)}">${escapeHtml(parentEvent.body.title)}</a></p>`);
    }
    for (const tp of topics) {
      const tpSlug = recordSlug(tp.id, tp.title, index.topicChannelCodes);
      htmlParts.push(`<p>Topic: <a href="/archive/c/${escapeHtml(tpSlug)}">${escapeHtml(tp.title)}</a></p>`);
    }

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

    const workPhotos = workPhotoCids(item, index);
    const workSlides = workSlideCids(item);
    if (manuscript && isWrittenIndexed) {
      htmlParts.push(renderManuscriptBlocksHtml(manuscript, { photoCids: workPhotos, slideCids: workSlides }));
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
        isAlternateEdition && selectedLang
          ? `${baseCanonicalPath}.md?article=${encodeURIComponent(selectedLang)}`
          : `${baseCanonicalPath}.md`;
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

export interface GardenPublicationPreviewOptions {
  readonly handle: string;
  readonly ownerDids: ReadonlySet<string>;
  readonly authorName: string;
  readonly siteDescription?: string;
  readonly siteImage?: Picture;
  readonly siteIcon?: Picture;
  readonly slug?: string;
  readonly lang?: string;
  readonly city?: SeoCityContext;
  readonly cache?: ManuscriptCache;
}

function isoDayLabel(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export async function gardenPublicationRoutePreview(
  index: PublicIndex,
  readBlob: ReadBlobBytes,
  options: GardenPublicationPreviewOptions,
): Promise<Preview | undefined> {
  const handle = options.handle.trim().toLowerCase();
  const city = options.city;
  const site = city?.site;
  const base = site ?? "";
  const authorName = options.authorName.trim() || `@${handle}`;
  const siteDescription = (options.siteDescription ?? "").trim();

  const cityScope = city?.cityDid ? { did: city.cityDid, label: city.cityName } : index.cityScope;
  const articleCache = getPublicOriginalArticleCache(index, city);
  const canonicalOwnerDids = new Set<string>();
  for (const d of options.ownerDids) {
    const clean = d.trim();
    if (clean) {
      canonicalOwnerDids.add(resolveCanonicalArticleDid(clean, { city: cityScope, resolveDid: index.resolveDid }));
    }
  }

  const feedPath = `/@${handle}/feed.xml?scope=articles`;
  const iconMeta = options.siteIcon
    ? {
        href: `/.well-known/pol-garden/icon/${handle}${options.slug ? `/articles/${encodeURIComponent(options.slug)}` : "/articles"}?v=${options.siteIcon.version}`,
        type: options.siteIcon.type as Exclude<Picture["type"], "image/webp">,
      }
    : undefined;

  if (options.slug === undefined) {
    let entries: readonly ResolvedPublicArticleEntry[];
    if (canonicalOwnerDids.size === 0) {
      entries = [];
    } else if (canonicalOwnerDids.size === 1) {
      const [onlyDid] = canonicalOwnerDids;
      entries = (onlyDid ? articleCache.byAuthorDid.get(onlyDid) : undefined) ?? [];
    } else {
      const seen = new Set<string>();
      const merged: ResolvedPublicArticleEntry[] = [];
      for (const did of canonicalOwnerDids) {
        for (const entry of articleCache.byAuthorDid.get(did) ?? []) {
          if (seen.has(entry.block.id)) continue;
          seen.add(entry.block.id);
          merged.push(entry);
        }
      }
      merged.sort((a, b) => b.article.publishedAt - a.article.publishedAt || a.article.workRef.localeCompare(b.article.workRef));
      entries = merged;
    }
    const canonicalPath = `/@${handle}/articles`;
    const markdownPath = `/@${handle}/articles.md`;
    const title = `Articles · ${authorName}`;
    const description = siteDescription || `Original articles by ${authorName}.`;
    const breadcrumbs: readonly BreadcrumbItem[] = [
      { name: authorName, path: `/@${handle}` },
      { name: "Articles", path: canonicalPath },
    ];

    const byYear = new Map<number, Array<{ readonly item: ArchiveMaterialItem; readonly article: ResolvedPublicArticle }>>();
    for (const entry of entries) {
      const year = new Date(entry.article.publishedAt).getUTCFullYear();
      const bucket = byYear.get(year);
      if (bucket) bucket.push(entry);
      else byYear.set(year, [entry]);
    }

    const htmlParts: string[] = [
      renderBreadcrumbsHtml(breadcrumbs),
      `<header><p><a href="/@${escapeHtml(handle)}">${escapeHtml(authorName)}</a></p><h1>Articles</h1>${siteDescription ? `<p>${escapeHtml(siteDescription)}</p>` : ""}<p><a href="${escapeHtml(feedPath)}">Subscribe</a></p></header>`,
    ];
    const mdSections: string[] = [description];

    if (entries.length === 0) {
      htmlParts.push("<p>No articles published yet.</p>");
    } else {
      for (const [year, group] of byYear) {
        const itemsHtml = group
          .map(({ article }) => {
            const pubIso = isoDateOf(article.publishedAt) ?? new Date(article.publishedAt).toISOString();
            const day = isoDayLabel(article.publishedAt);
            const about = article.defaultAbout?.trim();
            return `<li><time datetime="${escapeHtml(pubIso)}">${escapeHtml(day)}</time> <a href="${escapeHtml(article.primaryPath)}">${escapeHtml(article.defaultTitle)}</a>${about ? `<p>${escapeHtml(about)}</p>` : ""}</li>`;
          })
          .join("");
        htmlParts.push(`<section><h2>${year}</h2><ul>${itemsHtml}</ul></section>`);
        mdSections.push(
          [
            `## ${year}`,
            "",
            ...group.map(({ article }) => {
              const day = isoDayLabel(article.publishedAt);
              const mdTarget = `${base}${article.primaryPath}.md`;
              const about = article.defaultAbout?.trim();
              return `- ${day} · [${escapeMdLabel(article.defaultTitle)}](${mdTarget})${about ? ` — ${about.replace(/\s+/g, " ")}` : ""}`;
            }),
          ].join("\n"),
        );
      }
    }

    const image = options.siteImage;
    const imagePath = image ? `/.well-known/pol-garden/preview/${handle}/articles?v=${image.version}` : undefined;
    const jsonLd = site
      ? [
          {
            "@type": "CollectionPage",
            "@id": `${site}${canonicalPath}#collection`,
            name: title,
            description,
            url: `${site}${canonicalPath}`,
            isPartOf: {
              "@type": "WebSite",
              "@id": `${site}/@${handle}#website`,
              name: authorName,
              url: `${site}/@${handle}`,
            },
          },
          buildBreadcrumbJsonLd(site, breadcrumbs),
        ]
      : [];

    const markdown = formatMarkdownTwin({
      title,
      url: `${base}${canonicalPath}`,
      language: "en",
      author: authorName,
      bodySections: mdSections,
    });

    return {
      page: {
        author: authorName,
        canonicalPath,
        markdownPath,
        feedPath,
        title,
        description,
        article: false,
        noscript: true,
        bodyHtml: htmlParts.join(""),
        markdown,
        ...(jsonLd.length > 0 ? { jsonLd } : {}),
        ...(image && imagePath ? { image: { path: imagePath, wide: image.wide } } : {}),
        ...(iconMeta ? { icon: iconMeta } : {}),
      },
      ...(image ? { image } : {}),
      ...(options.siteIcon ? { icon: options.siteIcon } : {}),
    };
  }

  if (canonicalOwnerDids.size === 0) return undefined;
  const fastHit = articleCache.byPrimarySlug.get(`${handle}\0${options.slug}`);
  let target: ResolvedPublicArticleEntry | undefined = fastHit?.article.authorDids.some((d) => canonicalOwnerDids.has(d))
    ? fastHit
    : undefined;
  if (!target) {
    const ownHosted = (articleCache.byPrimaryHandle.get(handle) ?? []).filter((e) =>
      e.article.authorDids.some((d) => canonicalOwnerDids.has(d)),
    );
    const resolvedSlugMatch = resolvePublicOriginalArticleSlug(
      options.slug,
      ownHosted.map((e) => e.article),
      index.blockCodes,
    );
    target = resolvedSlugMatch ? ownHosted.find((e) => e.article === resolvedSlugMatch) : undefined;
  }
  if (!target) return undefined;

  const { item, article } = target;
  let selectedEd = article.defaultEdition;
  if (options.lang) {
    const wantNorm = (normalizeArticleLang(options.lang) ?? options.lang).toLowerCase();
    const hit = article.editions.find(
      (e) => e.lang.toLowerCase() === wantNorm || (normalizeArticleLang(e.ref.lang) ?? e.ref.lang).toLowerCase() === wantNorm,
    );
    if (hit) selectedEd = hit;
  }

  const pages = item.article?.pages ?? item.deck?.pages;
  const manuscript = await loadCachedManuscript(selectedEd.ref.cid, pages, readBlob, options.cache);
  if (!manuscript) return undefined;

  const baseArticlePath = `/@${handle}/articles/${article.articleSlug}`;
  const canonicalPath = selectedEd.isDefault ? baseArticlePath : `${baseArticlePath}?article=${encodeURIComponent(selectedEd.lang)}`;
  const markdownPath = selectedEd.isDefault
    ? `${baseArticlePath}.md`
    : `${baseArticlePath}.md?article=${encodeURIComponent(selectedEd.lang)}`;

  const alternates: PageAlternate[] = [];
  const seenHreflang = new Set<string>();
  for (const ed of article.editions) {
    const key = ed.lang.toLowerCase();
    if (seenHreflang.has(key)) continue;
    seenHreflang.add(key);
    alternates.push({
      hreflang: ed.lang,
      path: ed.isDefault ? baseArticlePath : `${baseArticlePath}?article=${encodeURIComponent(ed.lang)}`,
    });
  }
  alternates.push({ hreflang: "x-default", path: baseArticlePath });

  const displayTitle = cleanText(manuscript.title || selectedEd.title || article.defaultTitle, 200);
  if (!displayTitle) return undefined;
  const leadText = (manuscript.lead || selectedEd.about || article.defaultAbout || "").trim();
  const description = cleanText(leadText || siteDescription, 400);

  const fromImageCids = (item.from ?? item.article?.from ?? []).map((rawRef) => {
    const linked = index.materials.find(
      (m) => m.kind === "image" && (m.ref === rawRef || (m.origin !== undefined && `${m.origin.by}~${m.origin.key}` === rawRef)),
    );
    return linked ? itemImageCid(linked) : undefined;
  });
  let image: Picture | undefined;
  for (const cid of [itemImageCid(item), ...fromImageCids]) {
    image = await loadPictureByCid(cid, readBlob);
    if (image) break;
  }
  if (!image) image = options.siteImage;
  const imagePath = image
    ? `/.well-known/pol-garden/preview/${handle}/articles/${encodeURIComponent(article.articleSlug)}?v=${image.version}`
    : undefined;

  const breadcrumbs: readonly BreadcrumbItem[] = [
    { name: authorName, path: `/@${handle}` },
    { name: "Articles", path: `/@${handle}/articles` },
    { name: displayTitle, path: canonicalPath },
  ];

  const activeCredits = workEditionCredits(item, selectedEd.ref);
  const resolvedCredits = resolveWorkCredits({ ...activeCredits, ...(city ? { city } : {}) });
  const publishedIso = isoDateOf(article.publishedAt);
  const modifiedIso = isoDateOf(Math.max(article.updatedAt, selectedEd.publishedAt));
  const publishedDay = isoDayLabel(article.publishedAt);

  const workPhotos = workPhotoCids(item, index);
  const workSlides = workSlideCids(item);

  const htmlParts: string[] = [renderBreadcrumbsHtml(breadcrumbs), `<h1>${escapeHtml(displayTitle)}</h1>`];
  if (manuscript.subtitle && manuscript.subtitle !== displayTitle) {
    htmlParts.push(`<p>${escapeHtml(manuscript.subtitle)}</p>`);
  }
  if (leadText && leadText !== displayTitle && leadText !== manuscript.subtitle) {
    htmlParts.push(`<p>${escapeHtml(leadText)}</p>`);
  }
  const bylineHtml = renderBylineHtml(resolvedCredits, activeCredits.creditText);
  if (bylineHtml) htmlParts.push(bylineHtml);
  if (publishedIso) {
    htmlParts.push(`<p><time datetime="${escapeHtml(publishedIso)}">${escapeHtml(publishedDay)}</time></p>`);
  }
  htmlParts.push(renderManuscriptBlocksHtml(manuscript, { photoCids: workPhotos, slideCids: workSlides }));
  htmlParts.push(
    `<footer><nav aria-label="Publication"><a href="/@${escapeHtml(handle)}/articles">All articles</a> · <a href="${escapeHtml(feedPath)}">Subscribe</a> · <a href="/@${escapeHtml(handle)}">${escapeHtml(authorName)}</a></nav></footer>`,
  );

  const jsonLd: Record<string, unknown>[] = [];
  if (site) {
    const actors = creditsToJsonLdActors(site, resolvedCredits);
    jsonLd.push(
      {
        "@type": "Article",
        "@id": `${site}${canonicalPath}#article`,
        headline: displayTitle,
        ...(description ? { description } : {}),
        url: `${site}${canonicalPath}`,
        inLanguage: selectedEd.lang,
        ...(publishedIso ? { datePublished: publishedIso } : {}),
        ...(modifiedIso ? { dateModified: modifiedIso } : {}),
        ...(imagePath ? { image: `${site}${imagePath}` } : {}),
        ...actors,
        isPartOf: {
          "@type": "WebSite",
          "@id": `${site}/@${handle}#website`,
          name: authorName,
          url: `${site}/@${handle}`,
        },
      },
      buildBreadcrumbJsonLd(site, breadcrumbs),
    );
  }

  const authorNames = resolvedCredits.filter((c) => c.roleKind !== "editor").map((c) => c.displayName);
  const bylineMd = renderBylineMarkdown(resolvedCredits, base, activeCredits.creditText);
  const articleBodyMd = publicationBody(manuscript, {
    baseUrl: base,
    resolveImageSrc: (p) => resolveWorkImageSrc(p, workPhotos, workSlides, base),
  });
  const markdown = formatMarkdownTwin({
    title: displayTitle,
    url: `${base}${canonicalPath}`,
    language: selectedEd.lang,
    author: authorNames.length > 0 ? authorNames.join(", ") : authorName,
    ...(publishedIso ? { published: publishedIso } : {}),
    bodySections: [leadText && leadText !== displayTitle ? leadText : "", bylineMd, articleBodyMd],
  });

  return {
    page: {
      author: authorName,
      canonicalPath,
      markdownPath,
      feedPath,
      lang: selectedEd.lang,
      alternates,
      title: displayTitle,
      description,
      article: true,
      ...(publishedIso ? { publishedTime: publishedIso } : {}),
      ...(modifiedIso ? { modifiedTime: modifiedIso } : {}),
      noscript: true,
      bodyHtml: htmlParts.join(""),
      markdown,
      ...(jsonLd.length > 0 ? { jsonLd } : {}),
      ...(image && imagePath ? { image: { path: imagePath, wide: image.wide } } : {}),
      ...(iconMeta ? { icon: iconMeta } : {}),
    },
    ...(image ? { image } : {}),
    ...(options.siteIcon ? { icon: options.siteIcon } : {}),
  };
}
