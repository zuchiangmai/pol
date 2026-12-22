import {
  type Creator,
  type CreatorCatalogue,
  type CreatorEntry,
  type CreatorReading,
  type CreatorSource,
  classifyCreatorRole,
  cleanManuscript,
  EVENT_SPAN_MS,
  fromUtf8,
  isManuscript,
  LIVE_GRACE_MS,
  type Manuscript,
  titleSlug,
} from "@pol/app-kit";
import type { Ctx } from "./site-helpers.ts";

type EventSource = Extract<CreatorSource, { kind: "event" }>;
type ArticleSource = Extract<CreatorSource, { kind: "article" }>;

type CreditRole = "author" | "speaker" | "editor" | "other";

interface ArticleCredit {
  readonly name: string;
  readonly role: CreditRole;
  readonly label?: string;
  readonly owner?: true;
}

interface ArticleAttribution {
  readonly editorial: boolean;
  readonly credits: readonly ArticleCredit[];
  readonly note?: string;
}

interface PortfolioCover {
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly w?: number;
  readonly h?: number;
}

interface PortfolioArticle {
  readonly id: string;
  readonly kind: "article";
  readonly title: string;
  readonly at: number;
  readonly lang?: string;
  readonly editorial?: true;
  readonly subtitle?: string;
  readonly lead?: string;
  readonly summary?: string;
  readonly coverCid?: string;
  readonly cover?: PortfolioCover;
  readonly articleSlug?: string;
  readonly archivePath?: string;
  readonly primaryPath?: string;
  readonly primaryHandle?: string;
}

type Article = PortfolioArticle;

interface PortfolioEvent {
  readonly id: string;
  readonly title: string;
  readonly at: number;
  readonly end: number;
  readonly zone: string;
  readonly place: string;
  readonly about: string;
  readonly allDay: boolean;
  readonly ended: boolean;
  readonly liveUntil?: number;
  readonly canAttend: boolean;
  readonly articles: PortfolioArticle[];
}

export interface Portfolio {
  readonly events: readonly PortfolioEvent[];
  readonly articles: readonly PortfolioArticle[];
}

type Content =
  | { readonly kind: "article"; readonly article: Manuscript; readonly attribution?: ArticleAttribution }
  | { readonly kind: "document"; readonly key: string; readonly mime: string; readonly read: () => Promise<Uint8Array | undefined> }
  | { readonly kind: "image"; readonly mime: string; readonly bytes: Uint8Array };

export interface PortfolioAccess {
  readonly read: (ref: string, page?: number, photo?: string) => Promise<Content | undefined>;
  readonly attend: (ref: string) => string | undefined;
  readonly resolveArticleRoute?: (ref: string, lang?: string) => string | undefined;
}
export type WatchPortfolio = (owner: string, update: (data: Portfolio, access: PortfolioAccess) => void) => () => void;

const ROLE_ORDER: Record<CreditRole, number> = { speaker: 0, author: 1, editor: 2, other: 3 };

function classifyRole(roleName: string | undefined): CreditRole {
  return classifyCreatorRole(roleName);
}

function cleanName(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed && !trimmed.startsWith("did:") ? trimmed : undefined;
}

function refOf(source: CreatorSource) {
  return source.kind === "event" ? `event/${source.code}` : `article/${source.code}?article=${encodeURIComponent(source.article.lang)}`;
}

function endOf({ body }: EventSource) {
  return body.end > body.start ? body.end : body.start + EVENT_SPAN_MS;
}

function liveUntil(source: EventSource) {
  return source.body.state === "live" ? Math.max(endOf(source), source.at) + LIVE_GRACE_MS : 0;
}

function active(source: EventSource) {
  const { state } = source.body;
  return !source.archived && state !== "ended" && state !== "cancelled" && state !== "removed";
}

function version(source: ArticleSource) {
  return JSON.stringify([
    source.article.cid,
    source.article.lang,
    source.article.size,
    source.pages,
    source.about,
    source.cover?.cid,
    source.slides?.cid,
    source.photos?.map((p) => `${p.key}:${p.cid}`),
  ]);
}

function isAuthoredBy(entry: CreatorEntry, ownerId: string, index: CreatorCatalogue): boolean {
  return (
    entry.creator?.some((c) => c.did !== undefined && index.subject(c.did) === ownerId && classifyRole(c.roleName) === "author") === true
  );
}

function personName(
  person: Pick<Creator, "name">,
  subject: string | undefined,
  eventReading: CreatorReading | undefined,
  deckReading: CreatorReading | undefined,
  index: CreatorCatalogue,
  nameOf?: (did: string) => string | undefined,
): string {
  const direct = cleanName(person.name);
  if (direct) return direct;
  if (subject) {
    const fromEvent = cleanName(eventReading?.performer?.find((p) => p.did !== undefined && index.subject(p.did) === subject)?.name);
    if (fromEvent) return fromEvent;
    const fromDeck = cleanName(deckReading?.creator?.find((c) => c.did !== undefined && index.subject(c.did) === subject)?.name);
    if (fromDeck) return fromDeck;
    const fromDirectory = cleanName(nameOf?.(subject));
    if (fromDirectory) return fromDirectory;
  }
  return "";
}

function buildAttribution(
  entry: CreatorEntry,
  eventReading: CreatorReading | undefined,
  deckReading: CreatorReading | undefined,
  ownerId: string,
  editorial: boolean,
  index: CreatorCatalogue,
  nameOf?: (did: string) => string | undefined,
): ArticleAttribution {
  const seen = new Set<string>();
  const collected: Array<{ readonly credit: ArticleCredit; readonly order: number }> = [];
  const pushCredit = (role: CreditRole, name: string, subject: string | undefined, label: string | undefined, owner: boolean) => {
    if (!name && !owner) return;
    const key = `${role}\0${label ?? ""}\0${subject ?? name}`;
    if (subject && seen.has(key)) return;
    seen.add(key);
    collected.push({
      credit: {
        name,
        role,
        ...(label ? { label } : {}),
        ...(owner ? { owner: true as const } : {}),
      },
      order: collected.length,
    });
  };

  for (const c of entry.creator ?? []) {
    const sub = c.did ? index.subject(c.did) : undefined;
    const role = classifyRole(c.roleName);
    if (editorial && classifyCreatorRole(c.roleName, "speaker") !== "speaker") continue;
    const label = role === "other" ? cleanName(c.roleName) : undefined;
    pushCredit(editorial ? "speaker" : role, personName(c, sub, eventReading, deckReading, index, nameOf), sub, label, sub === ownerId);
  }

  collected.sort((a, b) => ROLE_ORDER[a.credit.role] - ROLE_ORDER[b.credit.role] || a.order - b.order);
  const rawNote = entry.creditText?.trim();
  const note = rawNote && !/\bdid:[a-z0-9]+:/i.test(rawNote) ? rawNote : undefined;
  return {
    editorial,
    credits: collected.map((item) => item.credit),
    ...(note ? { note } : {}),
  };
}

interface CollectedEvent {
  readonly id: string;
  readonly source: EventSource;
  readonly reading: CreatorReading | undefined;
  readonly base: Omit<PortfolioEvent, "articles">;
}

interface CollectedArticle {
  readonly entry: CreatorEntry;
  readonly source: ArticleSource;
  readonly eventId: string | undefined;
  readonly editorial: boolean;
  readonly attribution: ArticleAttribution;
}

interface CollectedPortfolio {
  readonly events: ReadonlyMap<string, CollectedEvent>;
  readonly articles: readonly CollectedArticle[];
}

function collectPortfolio(index: CreatorCatalogue, owner: string, nameOf?: (did: string) => string | undefined): CollectedPortfolio {
  const ownerId = index.subject(owner);
  const entries = index.profile(owner);
  const events = new Map<string, CollectedEvent>();
  const articles: CollectedArticle[] = [];
  const seenArticleIds = new Set<string>();

  for (const entry of entries) {
    if (entry.kind !== "event" || entry.role !== "performer") continue;
    const source = index.source(entry.id);
    if (source?.kind !== "event") continue;
    const { body } = source;
    const until = liveUntil(source);
    events.set(entry.id, {
      id: entry.id,
      source,
      reading: index.read(entry.id),
      base: {
        id: refOf(source),
        title: entry.name,
        at: entry.at,
        end: endOf(source),
        place: body.place,
        about: body.about,
        allDay: !!body.allDay,
        zone: body.tz || "UTC",
        ended: source.archived || body.state === "ended",
        canAttend: active(source),
        ...(until ? { liveUntil: until } : {}),
      },
    });
  }

  for (const entry of entries) {
    if (entry.kind !== "article" || entry.role !== "creator") continue;
    if (entry.workKind === "recap") continue;
    if (!isAuthoredBy(entry, ownerId, index)) continue;
    const source = index.source(entry.id);
    if (source?.kind !== "article" || source.workKind === "recap") continue;
    seenArticleIds.add(entry.id);
    const parent = entry.isBasedOn?.[0];
    const deckReading = parent ? index.read(parent) : undefined;
    articles.push({
      entry,
      source,
      eventId: undefined,
      editorial: false,
      attribution: buildAttribution(entry, undefined, deckReading, ownerId, false, index, nameOf),
    });
  }

  for (const [eventId, ev] of events) {
    for (const entry of index.eventArticles(eventId)) {
      if (seenArticleIds.has(entry.id)) continue;
      if (entry.workKind !== undefined && entry.workKind !== "recap") continue;
      const source = index.source(entry.id);
      if (source?.kind !== "article") continue;
      if (source.workKind !== undefined && source.workKind !== "recap") continue;
      const parent = entry.isBasedOn?.[0];
      const possibleDeck = parent ? index.read(parent) : undefined;
      const deckReading = possibleDeck?.id.includes("/arc/deck/") ? possibleDeck : undefined;
      const attribution = buildAttribution(entry, ev.reading, deckReading, ownerId, true, index, nameOf);
      if (!attribution.credits.some((credit) => credit.owner)) continue;
      seenArticleIds.add(entry.id);
      articles.push({
        entry,
        source,
        eventId,
        editorial: true,
        attribution,
      });
    }
  }

  for (const entry of entries) {
    if (seenArticleIds.has(entry.id)) continue;
    if (entry.kind !== "article" || entry.workKind !== "recap") continue;
    const source = index.source(entry.id);
    if (source?.kind !== "article" || source.workKind !== "recap") continue;
    const matchedEv = entry.event ? events.get(entry.event) : undefined;
    const evReading = matchedEv?.reading ?? (entry.event ? index.read(entry.event) : undefined);
    const parent = entry.isBasedOn?.[0];
    const possibleDeck = parent ? index.read(parent) : undefined;
    const deckReading = possibleDeck?.id.includes("/arc/deck/") ? possibleDeck : undefined;
    const attribution = buildAttribution(entry, evReading, deckReading, ownerId, true, index, nameOf);
    if (!attribution.credits.some((credit) => credit.owner)) continue;
    seenArticleIds.add(entry.id);
    articles.push({
      entry,
      source,
      eventId: matchedEv ? entry.event : undefined,
      editorial: true,
      attribution,
    });
  }

  return { events, articles };
}

const MAX_PORTFOLIO_ARTICLE_BYTES = 4 * 1024 * 1024;

function canListArticleFromRecord(item: CollectedArticle): boolean {
  return (
    (item.source.workKind === "article" || item.source.workKind === "recap") &&
    item.entry.hasRecordTitle === true &&
    item.entry.name.trim() !== "" &&
    item.source.article.cid.trim() !== "" &&
    item.source.article.size > 0 &&
    item.source.article.size <= MAX_PORTFOLIO_ARTICLE_BYTES
  );
}

function portfolioFromCollected(
  collected: CollectedPortfolio,
  editions: ReadonlyMap<string, Manuscript>,
  unavailable?: ReadonlySet<string>,
): Portfolio {
  const eventMap = new Map<string, PortfolioEvent>();
  for (const [id, ev] of collected.events) {
    eventMap.set(id, { ...ev.base, articles: [] });
  }
  const standalone: Article[] = [];
  for (const item of collected.articles) {
    const key = version(item.source);
    if (unavailable?.has(key)) continue;
    const text = editions.get(key);
    const fromRecord = canListArticleFromRecord(item);
    if (!text?.title && !fromRecord) continue;
    const title = text?.title || item.entry.name.trim();
    const lead = text?.lead?.trim() || item.source.about?.trim() || item.entry.about?.trim();
    const rawCover = item.source.cover ?? item.entry.cover;
    const recapTitlePart = item.editorial ? titleSlug(title) : "";
    const recapArchivePath =
      item.editorial && item.source.code
        ? `/archive/b/${recapTitlePart ? `${recapTitlePart}-${item.source.code}` : item.source.code}`
        : undefined;
    const summary: Article = {
      id: refOf(item.source),
      kind: "article",
      title,
      at: item.entry.at,
      ...(item.source.article.lang ? { lang: item.source.article.lang } : {}),
      ...(item.editorial ? { editorial: true as const } : {}),
      ...(text?.subtitle ? { subtitle: text.subtitle } : {}),
      ...(lead ? { lead, summary: lead } : {}),
      ...(rawCover
        ? {
            coverCid: rawCover.cid,
            cover: {
              cid: rawCover.cid,
              mime: rawCover.type,
              size: rawCover.size,
              ...(rawCover.w ? { w: rawCover.w } : {}),
              ...(rawCover.h ? { h: rawCover.h } : {}),
            },
          }
        : {}),
      ...(recapArchivePath ? { archivePath: recapArchivePath } : {}),
      ...(!item.editorial && item.entry.articleSlug ? { articleSlug: item.entry.articleSlug } : {}),
      ...(!item.editorial && item.entry.archivePath ? { archivePath: item.entry.archivePath } : {}),
      ...(!item.editorial && item.entry.primaryPath ? { primaryPath: item.entry.primaryPath } : {}),
      ...(!item.editorial && item.entry.primaryHandle ? { primaryHandle: item.entry.primaryHandle } : {}),
    };
    const group = item.eventId ? eventMap.get(item.eventId) : undefined;
    if (group) group.articles.push(summary);
    else standalone.push(summary);
  }
  return { events: [...eventMap.values()], articles: standalone };
}

export function portfolioOf(index: CreatorCatalogue, owner: string, editions: ReadonlyMap<string, Manuscript> = new Map()): Portfolio {
  return portfolioFromCollected(collectPortfolio(index, owner), editions);
}

type Files = Pick<Ctx, "files" | "clock">;

async function readFile(ctx: Files, cid: string, size: number, max: number) {
  if (!(size > 0 && size <= max)) return;
  const state = await ctx.files.state(cid);
  if (state === "pending" || state === "refused") return;
  const bytes = await ctx.files.read(cid);
  return bytes?.length === size ? bytes : undefined;
}

const EMPTY_CAPTION_SENTINEL = "\u2063__pol_garden_empty_caption__\u2063";

function isRecord(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}

export function cleanPortfolioManuscript(raw: unknown, maxPages: number): Manuscript | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.sections)) return cleanManuscript(raw, maxPages);
  let aliasSeq = 0;
  const photoAliases = new Map<string, string>();
  const sections = raw.sections.map((sec) => {
    if (!isRecord(sec) || !Array.isArray(sec.paragraphs)) return sec;
    const paragraphs = sec.paragraphs.map((p) => {
      if (!isRecord(p) || p.kind !== "figure") return p;
      const text = typeof p.text === "string" ? p.text.trim() : "";
      const rawPhoto = typeof p.photo === "string" ? p.photo.trim() : "";
      let nextPhoto = p.photo;
      if (rawPhoto !== "" && rawPhoto.length <= 200 && !/^[a-f0-9]{64}$/.test(rawPhoto)) {
        aliasSeq += 1;
        const alias = `f00000000000000000000000000000000000000000000000${String(aliasSeq).padStart(16, "0")}`;
        photoAliases.set(alias, rawPhoto);
        nextPhoto = alias;
      }
      if (text === "" || nextPhoto !== p.photo) {
        return {
          ...p,
          ...(text === "" ? { text: EMPTY_CAPTION_SENTINEL } : {}),
          ...(nextPhoto !== p.photo ? { photo: nextPhoto } : {}),
        };
      }
      return p;
    });
    return { ...sec, paragraphs };
  });
  const cleaned = cleanManuscript({ ...raw, sections }, maxPages);
  if (!cleaned) return undefined;
  return {
    ...cleaned,
    sections: cleaned.sections.map((sec) => ({
      ...sec,
      paragraphs: sec.paragraphs.map((p) => {
        if (p.kind !== "figure") return p;
        const restoredText = p.text === EMPTY_CAPTION_SENTINEL ? "" : p.text;
        const restoredPhoto = p.photo ? (photoAliases.get(p.photo) ?? p.photo) : undefined;
        if (restoredText === p.text && restoredPhoto === p.photo) return p;
        const { marks: _marks, ...rest } = p;
        return {
          ...rest,
          text: restoredText,
          ...(restoredPhoto ? { photo: restoredPhoto } : {}),
        };
      }),
    })),
  };
}

async function readEdition(ctx: Files, { article, pages }: ArticleSource) {
  const bytes = await readFile(ctx, article.cid, article.size, 4 * 1024 * 1024);
  const raw = bytes && fromUtf8(bytes);
  if (!raw) return;
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || !("lang" in value) || value.lang !== article.lang) return;
  const text = cleanPortfolioManuscript(value, pages);
  return text && isManuscript(text) ? text : undefined;
}

export function publicReader(
  ctx: Files,
  owner: string,
  update: Parameters<WatchPortfolio>[1],
  options?: { readonly nameOf?: (did: string) => string | undefined },
) {
  const editions = new Map<string, Manuscript>();
  const pending = new Map<string, Promise<Manuscript | undefined>>();
  let allowed = new Map<string, CreatorSource>();
  let attributions = new Map<string, ArticleAttribution>();
  let articleRoutes = new Map<string, { readonly code: string; readonly lang: string; readonly route: string }>();
  let generation = 0;
  let last: string | undefined;
  const ensureEdition = async (source: ArticleSource): Promise<Manuscript | undefined> => {
    const key = version(source);
    const cached = editions.get(key);
    if (cached) return cached;
    const loading =
      pending.get(key) ??
      readEdition(ctx, source)
        .catch(() => undefined)
        .finally(() => {
          if (pending.get(key) === loading) pending.delete(key);
        });
    pending.set(key, loading);
    const text = await loading;
    if (text) editions.set(key, text);
    return text;
  };
  const access: PortfolioAccess = {
    resolveArticleRoute(ref, requestedLang) {
      const hit = articleRoutes.get(ref);
      if (!hit) return undefined;
      const want = requestedLang?.trim();
      if (want && want !== hit.lang) {
        const prefix = want.split("-")[0]?.toLowerCase() ?? "";
        for (const candidate of articleRoutes.values()) {
          if (candidate.code !== hit.code) continue;
          if (candidate.lang === want) return candidate.route;
        }
        if (prefix) {
          for (const candidate of articleRoutes.values()) {
            if (candidate.code !== hit.code) continue;
            if (candidate.lang.split("-")[0]?.toLowerCase() === prefix) return candidate.route;
          }
        }
      }
      return hit.route;
    },
    attend(ref) {
      const source = allowed.get(ref);
      if (source?.kind !== "event" || !active(source)) return;
      const now = ctx.clock.now();
      if (liveUntil(source) ? now <= liveUntil(source) : now < endOf(source)) return source.ref;
    },
    async read(ref, page, photo) {
      const source = allowed.get(ref);
      if (source?.kind !== "article") return;
      const current = () => {
        const now = allowed.get(ref);
        return now?.kind === "article" && version(now) === version(source);
      };
      const article = await ensureEdition(source);
      if (!article || !current()) return;
      if (page === undefined && photo === undefined) {
        const attribution = attributions.get(ref);
        return { kind: "article", article, ...(attribution ? { attribution } : {}) };
      }
      if (photo !== undefined) {
        if (page !== undefined || !photo) return;
        if (source.cover && (photo === "cover" || photo === source.cover.cid)) {
          const bytes = await readFile(ctx, source.cover.cid, source.cover.size, 32 * 1024 * 1024);
          if (!bytes || !current()) return;
          return { kind: "image", mime: source.cover.type, bytes };
        }
        if (!article.sections.some((s) => s.paragraphs.some((p) => p.kind === "figure" && (p.photo === photo || p.cid === photo)))) return;
        const entry = source.photos?.find((item) => item.key === photo || item.cid === photo);
        if (!entry) return;
        const bytes = await readFile(ctx, entry.cid, entry.size, 32 * 1024 * 1024);
        if (!bytes || !current()) return;
        return { kind: "image", mime: entry.type, bytes };
      }
      const file = source.slides;
      if (
        !file ||
        page === undefined ||
        !Number.isSafeInteger(page) ||
        page < 1 ||
        !article.sections.some((s) => s.paragraphs.some((p) => p.kind === "figure" && p.slide === page))
      )
        return;
      return {
        kind: "document",
        key: file.cid,
        mime: file.type,
        read: async () => {
          if (!current()) return;
          const bytes = await readFile(ctx, file.cid, file.size, 128 * 1024 * 1024);
          if (current()) return bytes;
        },
      };
    },
  };
  return {
    fileArrived(cid: string) {
      for (const source of allowed.values()) {
        if (source.kind !== "article" || source.article.cid !== cid) continue;
        const key = version(source);
        if (editions.has(key)) continue;
        pending.delete(key);
        return true;
      }
      return false;
    },
    async refresh(index: CreatorCatalogue | undefined) {
      const token = ++generation;
      allowed = new Map();
      attributions = new Map();
      articleRoutes = new Map();
      const wanted = new Map<string, ArticleSource>();
      const eagerWanted = new Map<string, ArticleSource>();
      const recordListed: { readonly key: string; readonly cid: string }[] = [];
      const rawRouteCandidates: Array<{
        readonly ref: string;
        readonly key: string;
        readonly code: string;
        readonly lang: string;
        readonly route: string;
      }> = [];
      const collected = index ? collectPortfolio(index, owner, options?.nameOf) : undefined;
      if (collected) {
        for (const ev of collected.events.values()) {
          allowed.set(refOf(ev.source), ev.source);
        }
        for (const item of collected.articles) {
          const ref = refOf(item.source);
          const key = version(item.source);
          allowed.set(ref, item.source);
          attributions.set(ref, item.attribution);
          wanted.set(key, item.source);
          if (!item.editorial) {
            const route = item.entry.primaryPath ?? item.entry.archivePath;
            if (route) {
              rawRouteCandidates.push({
                ref,
                key,
                code: item.source.code,
                lang: item.source.article.lang,
                route,
              });
            }
          }
          if (canListArticleFromRecord(item)) {
            recordListed.push({ key, cid: item.source.article.cid });
          } else {
            eagerWanted.set(key, item.source);
          }
        }
      }
      for (const key of editions.keys()) if (!wanted.has(key)) editions.delete(key);
      const unavailable = new Set<string>();
      if (recordListed.length > 0) {
        const states = await Promise.all(recordListed.map(async ({ key, cid }) => [key, await ctx.files.state(cid)] as const));
        if (token !== generation) return;
        for (const [key, state] of states) {
          if (state === "pending" || state === "refused") unavailable.add(key);
        }
      }
      const nextRoutes = new Map<string, { readonly code: string; readonly lang: string; readonly route: string }>();
      for (const cand of rawRouteCandidates) {
        if (!unavailable.has(cand.key)) {
          nextRoutes.set(cand.ref, { code: cand.code, lang: cand.lang, route: cand.route });
        }
      }
      articleRoutes = nextRoutes;
      const queue = [...eagerWanted].filter(([key]) => !editions.has(key));
      const send = () => {
        if (token !== generation) return;
        const data = collected ? portfolioFromCollected(collected, editions, unavailable) : { events: [], articles: [] };
        const key = JSON.stringify([data, [...wanted.keys()], [...unavailable], [...attributions.entries()]]);
        if (last === key) return;
        last = key;
        update(data, access);
      };
      if (last !== undefined) send();
      const load = async () => {
        while (token === generation) {
          const pair = queue.shift();
          if (!pair) return;
          const [key, source] = pair;
          const text = await ensureEdition(source);
          if (text && token === generation) editions.set(key, text);
        }
      };
      if (queue.length) await Promise.all([load(), load(), load()]);
      send();
    },
    close() {
      generation++;
      allowed.clear();
      attributions.clear();
      articleRoutes.clear();
      editions.clear();
      pending.clear();
    },
  };
}
