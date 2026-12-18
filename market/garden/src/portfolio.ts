import {
  type Creator,
  type CreatorCatalogue,
  type CreatorEntry,
  type CreatorReading,
  type CreatorSource,
  cleanManuscript,
  EVENT_SPAN_MS,
  fromUtf8,
  isManuscript,
  LIVE_GRACE_MS,
  type Manuscript,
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

interface Article {
  readonly id: string;
  readonly kind: "article";
  readonly title: string;
  readonly at: number;
  readonly lang?: string;
  readonly editorial?: true;
}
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
  readonly articles: Article[];
}
export interface Portfolio {
  readonly events: readonly PortfolioEvent[];
  readonly articles: readonly Article[];
}

type Content =
  | { readonly kind: "article"; readonly article: Manuscript; readonly attribution?: ArticleAttribution }
  | { readonly kind: "document"; readonly key: string; readonly mime: string; readonly read: () => Promise<Uint8Array | undefined> };

export interface PortfolioAccess {
  readonly read: (ref: string, page?: number) => Promise<Content | undefined>;
  readonly attend: (ref: string) => string | undefined;
}
export type WatchPortfolio = (owner: string, update: (data: Portfolio, access: PortfolioAccess) => void) => () => void;

const EDITOR_ROLE =
  /(?:整理|编辑|編輯|编校|編校|笔录|筆錄|记录|記錄|校对|校對|汇编|彙編|改编|改編|摘编|统稿|editor|editing|edited\s+by|compiler|compiled|adapter|adapted|scribe|transcript|note[\s-]*taker|recap)/iu;
const SPEAKER_ROLE =
  /(?:主讲|主講|讲者|講者|演讲|演講|分享|嘉宾|嘉賓|口述|对谈|對談|speaker|presenter|lecturer|panelist|keynote|talk\s+by)/iu;
const AUTHOR_ROLE =
  /^(?:作者|撰文|撰写|撰稿|执笔|執筆|著者|原著|写作|寫作|原创|原創|文|author|authors|writer|writing|written\s+by|by|text\s+by)$/iu;
const ROLE_ORDER: Record<CreditRole, number> = { speaker: 0, author: 1, editor: 2, other: 3 };

function classifyRole(roleName: string | undefined): CreditRole {
  const raw = roleName?.trim() ?? "";
  if (!raw) return "author";
  if (EDITOR_ROLE.test(raw)) return "editor";
  if (SPEAKER_ROLE.test(raw)) return "speaker";
  if (AUTHOR_ROLE.test(raw)) return "author";
  return "other";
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
  return JSON.stringify([source.article.cid, source.article.lang, source.article.size, source.pages, source.slides?.cid]);
}

function isAuthoredBy(entry: CreatorEntry, ownerId: string, index: CreatorCatalogue): boolean {
  return (
    entry.creator?.some((c) => c.did !== undefined && index.subject(c.did) === ownerId && classifyRole(c.roleName) === "author") === true
  );
}

function isSpeakerCompilation(
  entry: CreatorEntry,
  eventReading: CreatorReading | undefined,
  deckReading: CreatorReading | undefined,
  ownerId: string,
  index: CreatorCatalogue,
): boolean {
  const performers = new Set((eventReading?.performer ?? []).flatMap((p) => (p.did ? [index.subject(p.did)] : [])));
  const articleHasOwner = entry.creator?.some((c) => c.did !== undefined && index.subject(c.did) === ownerId) === true;
  if (articleHasOwner) return true;
  const authoredByOtherPerformer =
    entry.creator?.some((c) => {
      if (!c.did) return false;
      const sub = index.subject(c.did);
      return sub !== ownerId && performers.has(sub) && classifyRole(c.roleName) === "author";
    }) === true;
  if (authoredByOtherPerformer) return false;
  const deckCreators = new Set((deckReading?.creator ?? []).flatMap((c) => (c.did ? [index.subject(c.did)] : [])));
  if (deckCreators.has(ownerId)) return true;
  const deckCreditsOtherPerformer = [...deckCreators].some((d) => d !== ownerId && performers.has(d));
  if (deckCreditsOtherPerformer) return false;
  const solePerformer = (eventReading?.performer?.length ?? 0) === 1 && performers.size === 1 && performers.has(ownerId);
  const markedEditorial = !entry.creator?.length || entry.creator.some((c) => classifyRole(c.roleName) === "editor");
  return solePerformer && markedEditorial;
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
    if (seen.has(key)) return;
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

  if (editorial) {
    let ownerSpoke = false;
    for (const c of entry.creator ?? []) {
      const sub = c.did ? index.subject(c.did) : undefined;
      if (classifyRole(c.roleName) !== "speaker") continue;
      const isOwner = sub === ownerId;
      if (isOwner) ownerSpoke = true;
      pushCredit("speaker", personName(c, sub, eventReading, deckReading, index, nameOf), sub, undefined, isOwner);
    }
    if (!ownerSpoke) {
      const ownerFromArticle = entry.creator?.find((c) => c.did !== undefined && index.subject(c.did) === ownerId);
      const ownerName = personName(ownerFromArticle ?? {}, ownerId, eventReading, deckReading, index, nameOf);
      pushCredit("speaker", ownerName, ownerId, undefined, true);
    }
    for (const c of entry.creator ?? []) {
      const sub = c.did ? index.subject(c.did) : undefined;
      const rawRole = classifyRole(c.roleName);
      if (rawRole === "speaker") continue;
      const role: CreditRole = rawRole === "other" ? "other" : "editor";
      const label = role === "other" ? cleanName(c.roleName) : undefined;
      pushCredit(role, personName(c, sub, eventReading, deckReading, index, nameOf), sub, label, sub === ownerId);
    }
  } else {
    for (const c of entry.creator ?? []) {
      const sub = c.did ? index.subject(c.did) : undefined;
      const role = classifyRole(c.roleName);
      const label = role === "other" ? cleanName(c.roleName) : undefined;
      pushCredit(role, personName(c, sub, eventReading, deckReading, index, nameOf), sub, label, sub === ownerId);
    }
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
    if (!isAuthoredBy(entry, ownerId, index)) continue;
    const source = index.source(entry.id);
    if (source?.kind !== "article") continue;
    seenArticleIds.add(entry.id);
    const parent = entry.isBasedOn?.[0];
    const deckReading = parent ? index.read(parent) : undefined;
    const parentEvent = deckReading?.event;
    const matchedEvent = parentEvent ? events.get(parentEvent) : undefined;
    articles.push({
      entry,
      source,
      eventId: matchedEvent?.id,
      editorial: false,
      attribution: buildAttribution(entry, matchedEvent?.reading, deckReading, ownerId, false, index, nameOf),
    });
  }

  for (const [eventId, ev] of events) {
    for (const entry of index.eventArticles(eventId)) {
      if (seenArticleIds.has(entry.id)) continue;
      const source = index.source(entry.id);
      if (source?.kind !== "article") continue;
      const parent = entry.isBasedOn?.[0];
      const deckReading = parent ? index.read(parent) : undefined;
      if (!isSpeakerCompilation(entry, ev.reading, deckReading, ownerId, index)) continue;
      seenArticleIds.add(entry.id);
      articles.push({
        entry,
        source,
        eventId,
        editorial: true,
        attribution: buildAttribution(entry, ev.reading, deckReading, ownerId, true, index, nameOf),
      });
    }
  }

  return { events, articles };
}

function portfolioFromCollected(collected: CollectedPortfolio, editions: ReadonlyMap<string, Manuscript>): Portfolio {
  const eventMap = new Map<string, PortfolioEvent>();
  for (const [id, ev] of collected.events) {
    eventMap.set(id, { ...ev.base, articles: [] });
  }
  const standalone: Article[] = [];
  for (const item of collected.articles) {
    const text = editions.get(version(item.source));
    if (!text?.title) continue;
    const summary: Article = {
      id: refOf(item.source),
      kind: "article",
      title: text.title,
      at: item.entry.at,
      ...(item.source.article.lang ? { lang: item.source.article.lang } : {}),
      ...(item.editorial ? { editorial: true as const } : {}),
    };
    const group = item.eventId ? eventMap.get(item.eventId) : undefined;
    if (group) group.articles.push(summary);
    else if (!item.editorial) standalone.push(summary);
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

async function readEdition(ctx: Files, { article, pages }: ArticleSource) {
  const bytes = await readFile(ctx, article.cid, article.size, 4 * 1024 * 1024);
  const raw = bytes && fromUtf8(bytes);
  if (!raw) return;
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || !("lang" in value) || value.lang !== article.lang) return;
  const text = cleanManuscript(value, pages);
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
  let generation = 0;
  let last: string | undefined;
  const access: PortfolioAccess = {
    attend(ref) {
      const source = allowed.get(ref);
      if (source?.kind !== "event" || !active(source)) return;
      const now = ctx.clock.now();
      if (liveUntil(source) ? now <= liveUntil(source) : now < endOf(source)) return source.ref;
    },
    async read(ref, page) {
      const source = allowed.get(ref);
      if (source?.kind !== "article") return;
      const article = editions.get(version(source));
      if (!article) return;
      if (page === undefined) {
        const attribution = attributions.get(ref);
        return { kind: "article", article, ...(attribution ? { attribution } : {}) };
      }
      const file = source.slides;
      if (
        !file ||
        !Number.isSafeInteger(page) ||
        page < 1 ||
        !article.sections.some((s) => s.paragraphs.some((p) => p.kind === "figure" && p.slide === page))
      )
        return;
      const current = () => {
        const now = allowed.get(ref);
        return now?.kind === "article" && version(now) === version(source);
      };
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
      const wanted = new Map<string, ArticleSource>();
      const collected = index ? collectPortfolio(index, owner, options?.nameOf) : undefined;
      if (collected) {
        for (const ev of collected.events.values()) {
          allowed.set(refOf(ev.source), ev.source);
        }
        for (const item of collected.articles) {
          const ref = refOf(item.source);
          allowed.set(ref, item.source);
          attributions.set(ref, item.attribution);
          wanted.set(version(item.source), item.source);
        }
      }
      for (const key of editions.keys()) if (!wanted.has(key)) editions.delete(key);
      const queue = [...wanted].filter(([key]) => !editions.has(key));
      const send = () => {
        if (token !== generation) return;
        const data = collected ? portfolioFromCollected(collected, editions) : { events: [], articles: [] };
        const key = JSON.stringify([data, [...wanted.keys()], [...attributions.entries()]]);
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
          const loading =
            pending.get(key) ??
            readEdition(ctx, source)
              .catch(() => undefined)
              .finally(() => {
                if (pending.get(key) === loading) pending.delete(key);
              });
          pending.set(key, loading);
          const text = await loading;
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
      editions.clear();
      pending.clear();
    },
  };
}
