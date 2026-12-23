import { resolveCityDid } from "@pol/contract/city";
import { recordCodeMap, recordSlug, resolveRecordSlug } from "@pol/contract/routes";
import { isKey } from "@pol/zu";
import { record } from "../record.ts";
import { type Infer, s } from "../schema.ts";
import { blobSchema } from "./archive.ts";
import {
  type CityCreditScope,
  CREATOR_ROLE_LABELS,
  type Creator,
  CreatorList,
  classifyCreatorRole,
  isCitySelfCredit,
  isCreatorDid,
  pruneAgentCollaborators,
} from "./creator.ts";
import type { Happening } from "./events.ts";
import { type ArchiveMaterialItem, archiveMaterialEventKind, compareArchiveEventMaterials } from "./materials.ts";
import { classifyDocumentRole, presentationLink } from "./presentation.ts";
import { resolvePublicOriginalArticle } from "./public-articles.ts";
import { normalizeArticleLang, recapBlockId } from "./recap.ts";
import type { GardenSiteRouteInfo } from "./site.ts";
import { translationLang } from "./tape.ts";

export const FEED_POST_TYPE = "feed/post";
export const FEED_TITLE_MAX = 120;
export const FEED_LEAD_MAX = 400;
export const FEED_PARAGRAPH_MAX = 1000;
export const FEED_PARAGRAPHS_MAX = 6;
export const FEED_FROM_MAX = 16;

export const FeedCoverSchema = s.object({
  cid: s.text(200),
  type: s.text(80),
  size: s.int(),
  w: s.int(),
  h: s.int(),
  blob: s.optional(blobSchema),
});

export const FeedViaSchema = s.object({
  agent: s.text(512),
  cap: s.optional(s.string(200)),
  bot: s.optional(s.string(64)),
  job: s.optional(s.string(120)),
});

export const FeedPostBodySchema = s.object({
  event: s.doc(s.text(600), "Ended public event record ref."),
  recap: s.doc(s.text(600), "Published arc/article Recap record ref."),
  from: s.doc(s.array(s.text(600), FEED_FROM_MAX), "Referenced material record refs."),
  title: s.text(FEED_TITLE_MAX),
  lead: s.text(FEED_LEAD_MAX),
  body: s.array(s.text(FEED_PARAGRAPH_MAX), FEED_PARAGRAPHS_MAX),
  cover: s.optional(FeedCoverSchema),
  lang: s.text(35),
  publishedAt: s.optional(s.int()),
  creator: s.doc(CreatorList, "Verified speakers only."),
  contributor: s.optional(CreatorList),
  via: s.optional(FeedViaSchema),
});

export type FeedCover = Infer<typeof FeedCoverSchema>;
export type FeedVia = Infer<typeof FeedViaSchema>;
export type FeedPostBody = Infer<typeof FeedPostBodySchema>;

export const FeedPosts = record(FEED_POST_TYPE, FeedPostBodySchema);

export function feedLangSuffix(lang: string | undefined): string {
  const normalized = normalizeArticleLang(lang) ?? (lang ?? "").trim();
  return normalized
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 35);
}

export function feedPostKey(eventRef: string, lang?: string): string {
  const base = recapBlockId(eventRef.trim());
  const suffix = lang ? feedLangSuffix(lang) : "";
  return suffix ? `${base}-${suffix}` : base;
}

export function isValidFeedPostKey(key: string, eventRef: string, lang?: string): boolean {
  const cleanEvent = eventRef.trim();
  if (!cleanEvent || !isKey(key)) return false;
  const base = recapBlockId(cleanEvent);
  if (key === base) return true;
  const suffix = feedLangSuffix(lang);
  return Boolean(suffix && key === `${base}-${suffix}`);
}

export function feedPostId(city: string, key: string): string {
  return `${city}~${key}`;
}

export function feedSpeakers(creator: readonly Creator[] | undefined, cityScope?: CityCreditScope): readonly Creator[] {
  const scope: CityCreditScope = cityScope ?? {};
  const pruned = pruneAgentCollaborators({ ...(creator?.length ? { creator } : {}) }, undefined, scope.seatDids).creator ?? [];
  const out: Creator[] = [];
  const seen = new Set<string>();
  for (const person of pruned) {
    if (person.type === "Organization") continue;
    if (classifyCreatorRole(person.roleName, "speaker") !== "speaker") continue;
    const rawDid = person.did?.trim();
    const did = rawDid && isCreatorDid(rawDid) ? resolveCityDid(scope, rawDid) : undefined;
    const name = person.name?.trim().replace(/\s+/gu, " ") || undefined;
    if (!did && !name) continue;
    const candidate: Creator = {
      ...(did ? { did } : {}),
      ...(name ? { name } : {}),
      ...(person.url ? { url: person.url } : {}),
      roleName: CREATOR_ROLE_LABELS.speaker,
    };
    if (isCitySelfCredit(candidate, scope)) continue;
    const dedupeKey = did ? `did:${did}` : `name:${(name ?? "").toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push(candidate);
  }
  return out;
}

export function isDirectoryEvent(e: Happening): boolean {
  return (
    e.standing === "on" &&
    !e.binned &&
    e.body.state !== "removed" &&
    e.body.kind !== "season" &&
    e.body.scope !== "link" &&
    e.body.scope !== "polis"
  );
}

export interface ArchiveBlockEntry {
  readonly id: string;
  readonly item: ArchiveMaterialItem;
}

export function archiveBlockEntries(materials: readonly ArchiveMaterialItem[]): readonly ArchiveBlockEntry[] {
  const out: ArchiveBlockEntry[] = [];
  const seen = new Set<string>();
  for (const item of materials) {
    if (!item.origin) continue;
    const id = recapBlockId(item.origin.blockRef);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, item });
  }
  return out;
}

export interface PlazaWorkEntry {
  readonly id: string;
  readonly blockId: string;
  readonly item: ArchiveMaterialItem;
}

const isWrittenWork = (item: ArchiveMaterialItem): boolean =>
  (item.workKind === "recap" || item.workKind === "article") && Boolean(item.article?.articles.length);

export function plazaWorkEntries(materials: readonly ArchiveMaterialItem[]): readonly PlazaWorkEntry[] {
  const deckRefCounts = new Map<string, number>();
  for (const item of materials) {
    const deckRef = item.article?.deckRef;
    if (item.source === "archive" && isWrittenWork(item) && deckRef) {
      deckRefCounts.set(deckRef, (deckRefCounts.get(deckRef) ?? 0) + 1);
    }
  }
  const out: PlazaWorkEntry[] = [];
  const seen = new Set<string>();
  for (const item of materials) {
    if (item.source !== "archive") continue;
    const written = isWrittenWork(item);
    if (item.kind !== "image" && item.kind !== "video" && !written) continue;
    const deckRef = item.article?.deckRef;
    const legacy = Boolean(deckRef && (!item.ref.startsWith("work:") || (deckRefCounts.get(deckRef) ?? 0) <= 1));
    const id = written && legacy && deckRef ? deckRef : item.ref;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, blockId: recapBlockId(id), item });
  }
  return out;
}

const refOf = (by: string | undefined, key: string | undefined): string | undefined => (by && key ? `${by}~${key}` : undefined);

export function materialRefs(item: ArchiveMaterialItem): readonly string[] {
  const refs = new Set<string>([item.ref]);
  const origin = refOf(item.origin?.by, item.origin?.key);
  if (origin) refs.add(origin);
  if (item.article?.deckRef) refs.add(item.article.deckRef);
  if (item.deck?.takeRef) refs.add(item.deck.takeRef);
  for (const edition of [...(item.article?.articles ?? []), ...(item.deck?.articles ?? [])]) {
    const ref = refOf(edition.by, edition.key);
    if (ref) refs.add(ref);
  }
  return [...refs];
}

export const FEED_MATERIAL_KINDS = [
  "recap",
  "replay",
  "article",
  "audio",
  "video",
  "slides",
  "file",
  "post",
  "link",
  "transcript",
  "questions",
  "text",
  "photo",
] as const;

export type FeedMaterialKind = (typeof FEED_MATERIAL_KINDS)[number];

export function feedMaterialKind(item: ArchiveMaterialItem): FeedMaterialKind {
  const eventKind = archiveMaterialEventKind(item);
  if (eventKind === "recap") return "recap";
  if (eventKind === "deck") {
    const dur = item.durationMs ?? item.tapeDurationMs ?? 0;
    if (item.deck && dur <= 0 && !item.deck.takeRef && !item.tapeTextCid) return "slides";
    return "replay";
  }
  if (eventKind === "article") return "article";
  if (eventKind === "audio") return "audio";
  if (eventKind === "video") return "video";
  if (eventKind === "file") {
    const mime = item.fileMime ?? item.mime ?? "";
    const role = classifyDocumentRole({
      title: item.title,
      mime,
      pages: mime === "application/pdf" ? 2 : undefined,
      width: item.width,
      height: item.height,
    });
    return role === "slides" ? "slides" : "file";
  }
  if (eventKind === "post") return "post";
  if (eventKind === "link") {
    return item.url && presentationLink(item.url) ? "slides" : "link";
  }
  if (eventKind === "transcript") return "transcript";
  if (eventKind === "questions") return "questions";
  if (eventKind === "image") return "photo";
  return "text";
}

export function collectSlideAndDeckCids(materials: readonly ArchiveMaterialItem[]): ReadonlySet<string> {
  const out = new Set<string>();
  for (const item of materials) {
    if (item.deck !== undefined) {
      if (item.posterCid) out.add(item.posterCid);
      if (item.fileCid) out.add(item.fileCid);
      if (item.cid) out.add(item.cid);
      for (const f of item.deck.files) out.add(f.cid);
    }
    if (item.article?.slides?.cid) out.add(item.article.slides.cid);
  }
  return out;
}

export function selectFeedPostCover(
  explicit: Pick<FeedCover, "cid" | "type" | "w" | "h"> | undefined,
  recapItem: ArchiveMaterialItem | undefined,
  eventMaterials: readonly ArchiveMaterialItem[],
  slideCids?: ReadonlySet<string>,
): { readonly cid: string; readonly type: string; readonly w: number; readonly h: number } | undefined {
  const blocked = slideCids ?? collectSlideAndDeckCids(eventMaterials);
  if (explicit && explicit.type.startsWith("image/") && !blocked.has(explicit.cid)) {
    return { cid: explicit.cid, type: explicit.type, w: explicit.w, h: explicit.h };
  }
  const articleCover = recapItem?.article?.cover;
  if (articleCover && articleCover.type.startsWith("image/") && !blocked.has(articleCover.cid)) {
    return {
      cid: articleCover.cid,
      type: articleCover.type,
      w: articleCover.w ?? 0,
      h: articleCover.h ?? 0,
    };
  }
  for (const photo of recapItem?.article?.photos ?? []) {
    if (photo.type.startsWith("image/") && !blocked.has(photo.cid)) {
      return { cid: photo.cid, type: photo.type, w: 0, h: 0 };
    }
  }
  for (const item of eventMaterials) {
    if (item.source !== "archive" || item.deck !== undefined) continue;
    if (item.workKind !== "photo" && item.kind !== "image") continue;
    const cid = item.fileCid ?? item.cid;
    const mime = item.fileMime ?? item.mime;
    if (cid && mime?.startsWith("image/") && !blocked.has(cid)) {
      return { cid, type: mime, w: item.width ?? 0, h: item.height ?? 0 };
    }
  }
  return undefined;
}

export interface FeedLinkOptions {
  readonly cityScope?: CityCreditScope | undefined;
  readonly resolveDid?: ((did: string) => string) | undefined;
  readonly siteOfDid?: ((did: string) => GardenSiteRouteInfo | undefined) | undefined;
}

export interface FeedLinks {
  readonly material: (item: ArchiveMaterialItem) => string | undefined;
  readonly eventArchive: (eventRef: string) => string | undefined;
}

export function feedLinks(materials: readonly ArchiveMaterialItem[], events: readonly Happening[], options?: FeedLinkOptions): FeedLinks {
  const works = plazaWorkEntries(materials);
  const workCodes = recordCodeMap(works.map((w) => w.id));
  const workByRef = new Map<string, PlazaWorkEntry>();
  for (const w of works) {
    for (const ref of [w.id, ...materialRefs(w.item)]) {
      if (!workByRef.has(ref)) workByRef.set(ref, w);
    }
  }
  const blocks = archiveBlockEntries(materials);
  const blockCodes = recordCodeMap(blocks.map((b) => b.id));
  const blockByRef = new Map<string, ArchiveBlockEntry>();
  for (const b of blocks) {
    for (const ref of materialRefs(b.item)) {
      if (!blockByRef.has(ref)) blockByRef.set(ref, b);
    }
  }
  const visible = events.filter(isDirectoryEvent);
  const channelCodes = recordCodeMap(visible.map((e) => recapBlockId(e.ref)));
  const eventByRef = new Map(visible.map((e) => [e.ref, e]));
  return {
    material(item) {
      const kind = feedMaterialKind(item);
      if (kind === "recap" || kind === "article") {
        if (item.workKind === "article" && options?.siteOfDid) {
          const original = resolvePublicOriginalArticle(item, {
            city: options.cityScope,
            resolveDid: options.resolveDid,
            siteOfDid: options.siteOfDid,
            blockCodes,
          });
          if (original) return original.primaryPath;
        }
        const work =
          workByRef.get(item.ref) ??
          materialRefs(item)
            .map((r) => workByRef.get(r))
            .find(Boolean);
        if (work) return `/plaza/work/${recordSlug(work.id, work.item.title, workCodes)}`;
      }
      const block =
        blockByRef.get(item.ref) ??
        materialRefs(item)
          .map((r) => blockByRef.get(r))
          .find(Boolean);
      return block ? `/archive/b/${recordSlug(block.id, block.item.title, blockCodes)}` : undefined;
    },
    eventArchive(eventRef) {
      const ev = eventByRef.get(eventRef);
      return ev ? `/archive/e/${recordSlug(recapBlockId(ev.ref), ev.body.title, channelCodes)}` : undefined;
    },
  };
}

export function findMaterialByRef(materials: readonly ArchiveMaterialItem[], ref: string): ArchiveMaterialItem | undefined {
  return materials.find((m) => materialRefs(m).includes(ref));
}

export interface FeedSpeaker {
  readonly name: string;
  readonly did?: string;
  readonly handle?: string;
  readonly garden: boolean;
  readonly bio: string;
}

export interface FeedMaterial {
  readonly ref: string;
  readonly kind: FeedMaterialKind;
  readonly title: string;
  readonly excerpt?: string;
  readonly cover?: { readonly cid: string; readonly mime: string };
  readonly durationMs?: number;
  readonly creator?: string;
  readonly href?: string;
}

export interface FeedEvent {
  readonly ref: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly tz?: string;
  readonly place: string;
  readonly archiveHref?: string;
}

export interface FeedEditionLink {
  readonly lang: string;
  readonly slug: string;
}

export interface FeedRow {
  readonly id: string;
  readonly key: string;
  readonly slug: string;
  readonly at: number;
  readonly when: number;
  readonly tz?: string;
  readonly title: string;
  readonly lead: string;
  readonly body: readonly string[];
  readonly lang: string;
  readonly cover?: { readonly cid: string; readonly type: string; readonly w: number; readonly h: number };
  readonly event?: FeedEvent;
  readonly speakers: readonly FeedSpeaker[];
  readonly materials: readonly FeedMaterial[];
  readonly editions: readonly FeedEditionLink[];
}

export interface FeedPerson {
  readonly name?: string;
  readonly handle?: string;
  readonly garden?: boolean;
  readonly bio?: string;
}

export interface FeedRowsInput {
  readonly city: string;
  readonly cityScope?: CityCreditScope | undefined;
  readonly posts: readonly { readonly key: string; readonly at: number; readonly body: FeedPostBody }[];
  readonly materials: readonly ArchiveMaterialItem[];
  readonly events: readonly Happening[];
  readonly person: (did: string) => FeedPerson | undefined;
  readonly resolveDid?: ((did: string) => string) | undefined;
  readonly siteOfDid?: ((did: string) => GardenSiteRouteInfo | undefined) | undefined;
}

const firstSpeakerCreatorName = (
  item: ArchiveMaterialItem,
  cityScope: CityCreditScope | undefined,
  person: (did: string) => FeedPerson | undefined,
): string | undefined => {
  const candidates = [...(item.creator ?? []), ...(item.article?.articles.flatMap((a) => a.creator ?? []) ?? [])];
  const speakers = feedSpeakers(candidates, cityScope);
  for (const c of speakers) {
    if (c.name?.trim()) return c.name.trim();
    if (c.did) {
      const found = person(c.did);
      if (found?.name?.trim()) return found.name.trim();
      if (found?.handle?.trim()) return `@${found.handle.trim()}`;
    }
  }
  return undefined;
};

function materialCardOf(
  item: ArchiveMaterialItem,
  ref: string,
  links: FeedLinks,
  fallbackCreator: string | undefined,
  cityScope: CityCreditScope | undefined,
  person: (did: string) => FeedPerson | undefined,
): FeedMaterial {
  const kind = feedMaterialKind(item);
  const cover =
    kind === "recap" || kind === "article"
      ? undefined
      : item.posterCid && item.posterMime?.startsWith("image/")
        ? { cid: item.posterCid, mime: item.posterMime }
        : item.cid && item.mime?.startsWith("image/")
          ? { cid: item.cid, mime: item.mime }
          : item.fileCid && item.fileMime?.startsWith("image/")
            ? { cid: item.fileCid, mime: item.fileMime }
            : undefined;
  const title = item.article?.articles.find((a) => a.title?.trim())?.title?.trim() || item.title;
  const rawExcerpt = (item.excerpt || item.article?.articles.find((a) => a.about?.trim())?.about || "").trim();
  const excerpt = rawExcerpt && rawExcerpt !== title ? rawExcerpt : "";
  const durationMs = item.durationMs ?? item.tapeDurationMs;
  const hasDuration = kind === "replay" || kind === "audio" || kind === "video";
  const href = links.material(item);
  const creator = firstSpeakerCreatorName(item, cityScope, person) ?? fallbackCreator;
  return {
    ref,
    kind,
    title,
    ...(excerpt ? { excerpt } : {}),
    ...(cover ? { cover } : {}),
    ...(hasDuration && durationMs && durationMs > 0 ? { durationMs } : {}),
    ...(creator ? { creator } : {}),
    ...(href ? { href } : {}),
  };
}

export function feedRows({ city, cityScope, posts, materials, events, person, resolveDid, siteOfDid }: FeedRowsInput): readonly FeedRow[] {
  const scope: CityCreditScope = cityScope ?? (city ? { did: city } : {});
  const links = feedLinks(materials, events, { cityScope: scope, resolveDid, siteOfDid });
  const visibleEvents = events.filter(isDirectoryEvent);
  const eventByRef = new Map(visibleEvents.map((e) => [e.ref, e]));
  const slideCids = collectSlideAndDeckCids(materials);
  const valid = posts.filter((p) => isValidFeedPostKey(p.key, p.body.event, p.body.lang) && eventByRef.has(p.body.event));
  const ids = valid.map((p) => feedPostId(city, p.key));
  const titles = new Map(valid.map((p) => [feedPostId(city, p.key), p.body.title]));
  const codes = recordCodeMap(ids);
  const slugs = new Map(ids.map((id) => [id, recordSlug(id, titles.get(id) ?? "", codes)]));

  const editionsByEvent = new Map<string, FeedEditionLink[]>();
  for (const p of valid) {
    const id = feedPostId(city, p.key);
    const slug = slugs.get(id) ?? id;
    const lang = normalizeArticleLang(p.body.lang) ?? p.body.lang;
    const list = editionsByEvent.get(p.body.event) ?? [];
    if (!list.some((e) => e.lang === lang)) {
      list.push({ lang, slug });
      editionsByEvent.set(p.body.event, list);
    }
  }

  const rows = valid.map((p): FeedRow => {
    const id = feedPostId(city, p.key);
    const ev = eventByRef.get(p.body.event);
    const archiveHref = ev ? links.eventArchive(ev.ref) : undefined;
    const event: FeedEvent | undefined = ev
      ? {
          ref: ev.ref,
          title: ev.body.title,
          start: ev.body.start,
          end: ev.body.end > ev.body.start ? ev.body.end : ev.body.start,
          ...(ev.body.tz ? { tz: ev.body.tz } : {}),
          place: ev.body.place,
          ...(archiveHref ? { archiveHref } : {}),
        }
      : undefined;
    const speakers = feedSpeakers(p.body.creator, scope)
      .map((c): FeedSpeaker => {
        const canonical = c.did ? (resolveDid ? resolveDid(c.did) : resolveCityDid(scope, c.did)) : undefined;
        const found = canonical ? (person(canonical) ?? (c.did ? person(c.did) : undefined)) : undefined;
        const handle = found?.handle?.trim();
        return {
          name: c.name?.trim() || found?.name?.trim() || (handle ? `@${handle}` : ""),
          ...(canonical ? { did: canonical } : {}),
          ...(handle ? { handle } : {}),
          garden: Boolean(handle && found?.garden),
          bio: found?.bio?.trim() ?? "",
        };
      })
      .filter((s) => s.name !== "");

    const primarySpeaker = speakers[0]?.name;
    const seenMaterials = new Set<string>();
    const rawCandidates: { readonly item: ArchiveMaterialItem; readonly ref: string }[] = [];
    const recapItem = findMaterialByRef(materials, p.body.recap);
    for (const ref of [p.body.recap, ...p.body.from]) {
      const item = findMaterialByRef(materials, ref);
      if (!item || item.source === "private" || seenMaterials.has(item.id)) continue;
      seenMaterials.add(item.id);
      rawCandidates.push({ item, ref });
    }
    const eventMaterials = materials.filter(
      (m) => m.source !== "private" && (m.eventRef === p.body.event || m.sourceEvent === p.body.event),
    );
    for (const item of eventMaterials) {
      if (seenMaterials.has(item.id)) continue;
      seenMaterials.add(item.id);
      rawCandidates.push({ item, ref: item.ref });
    }
    const pairedTakeRefs = new Set<string>();
    for (const { item } of rawCandidates) {
      if (item.deck?.takeRef) pairedTakeRefs.add(item.deck.takeRef);
    }
    const mats = rawCandidates
      .filter(({ item }) => !(!item.deck && !item.reelState && item.kind === "audio" && pairedTakeRefs.has(item.ref)))
      .sort((a, b) =>
        compareArchiveEventMaterials(
          { kind: archiveMaterialEventKind(a.item), at: a.item.at, id: a.item.id },
          { kind: archiveMaterialEventKind(b.item), at: b.item.at, id: b.item.id },
        ),
      )
      .map(({ item, ref }) => materialCardOf(item, ref, links, primarySpeaker, scope, person));
    const cover = selectFeedPostCover(p.body.cover, recapItem, eventMaterials, slideCids);
    const publishedAt = p.body.publishedAt && p.body.publishedAt > 0 ? p.body.publishedAt : p.at;
    return {
      id,
      key: p.key,
      slug: slugs.get(id) ?? id,
      at: publishedAt,
      when: event?.start ?? publishedAt,
      ...(event?.tz ? { tz: event.tz } : {}),
      title: p.body.title,
      lead: p.body.lead,
      body: p.body.body,
      lang: normalizeArticleLang(p.body.lang) ?? p.body.lang,
      ...(cover ? { cover } : {}),
      ...(event ? { event } : {}),
      speakers,
      materials: mats,
      editions: editionsByEvent.get(p.body.event) ?? [],
    };
  });
  return rows.sort((a, b) => b.when - a.when || b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function chooseFeedEdition(editions: readonly FeedRow[], preferredLang?: string): FeedRow | undefined {
  if (editions.length <= 1) return editions[0];
  const raw = preferredLang?.trim() || "en";
  const mapped = translationLang(raw);
  const want = typeof mapped === "string" ? mapped : raw;
  const family = want.toLowerCase().startsWith("zh") ? ["zh-Hans", "zh-Hant", "zh"] : [want.split("-")[0] ?? want];
  for (const candidate of [want, ...family, "en", "zh-Hans"]) {
    if (!candidate) continue;
    const hit = editions.find((e) => e.lang.toLowerCase() === candidate.toLowerCase());
    if (hit) return hit;
  }
  return editions[0];
}

export function feedTimelineRows(rows: readonly FeedRow[], preferredLang?: string): readonly FeedRow[] {
  const byEvent = new Map<string, FeedRow[]>();
  const order: string[] = [];
  for (const row of rows) {
    const groupKey = row.event?.ref ?? row.key;
    const list = byEvent.get(groupKey);
    if (list) list.push(row);
    else {
      byEvent.set(groupKey, [row]);
      order.push(groupKey);
    }
  }
  const out: FeedRow[] = [];
  for (const groupKey of order) {
    const chosen = chooseFeedEdition(byEvent.get(groupKey) ?? [], preferredLang);
    if (chosen) out.push(chosen);
  }
  return out.sort((a, b) => b.when - a.when || b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const RESERVED_FEED_SEGMENTS = /^(?:rss\.xml|feed\.(?:xml|json)|llms(?:-full)?\.txt)$/i;

export function findFeedPost(rows: readonly FeedRow[], target: string): FeedRow | undefined {
  const t = target.trim();
  if (!t || RESERVED_FEED_SEGMENTS.test(t) || /\.(?:xml|json|txt|md)$/i.test(t)) return undefined;
  return (
    rows.find((r) => r.slug === t || r.id === t || r.key === t || r.event?.ref === t) ??
    resolveRecordSlug(
      t,
      rows,
      (r) => r.id,
      (r) => r.title,
    )
  );
}
