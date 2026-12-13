import {
  type CreatorCatalogue,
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

interface Article {
  readonly id: string;
  readonly kind: "article";
  readonly title: string;
  readonly at: number;
  readonly lang?: string;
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
  | { readonly kind: "article"; readonly article: Manuscript }
  | { readonly kind: "document"; readonly key: string; readonly mime: string; readonly read: () => Promise<Uint8Array | undefined> };

export interface PortfolioAccess {
  readonly read: (ref: string, page?: number) => Promise<Content | undefined>;
  readonly attend: (ref: string) => string | undefined;
}
export type WatchPortfolio = (owner: string, update: (data: Portfolio, access: PortfolioAccess) => void) => () => void;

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

export function portfolioOf(index: CreatorCatalogue, owner: string, editions: ReadonlyMap<string, Manuscript> = new Map()): Portfolio {
  const entries = index.profile(owner);
  const events = new Map<string, PortfolioEvent>();
  const articles: Article[] = [];
  for (const entry of entries) {
    if (entry.kind !== "event" || entry.role !== "performer") continue;
    const source = index.source(entry.id);
    if (source?.kind !== "event") continue;
    const { body } = source;
    const until = liveUntil(source);
    events.set(entry.id, {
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
      articles: [],
    });
  }
  for (const entry of entries) {
    if (entry.kind !== "article" || entry.role !== "creator") continue;
    const source = index.source(entry.id);
    if (source?.kind !== "article") continue;
    const text = editions.get(version(source));
    if (!text?.title) continue;
    const parent = entry.isBasedOn?.[0];
    const event = parent ? index.read(parent)?.event : undefined;
    const group = event ? events.get(event) : undefined;
    (group?.articles ?? articles).push({
      id: refOf(source),
      kind: "article",
      title: text.title,
      at: entry.at,
      ...(source.article.lang ? { lang: source.article.lang } : {}),
    });
  }
  return { events: [...events.values()], articles };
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

export function publicReader(ctx: Files, owner: string, update: Parameters<WatchPortfolio>[1]) {
  const editions = new Map<string, Manuscript>();
  const pending = new Map<string, Promise<Manuscript | undefined>>();
  let allowed = new Map<string, CreatorSource>();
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
      if (page === undefined) return { kind: "article", article };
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
      const wanted = new Map<string, ArticleSource>();
      for (const row of index?.profile(owner) ?? []) {
        const source = index?.source(row.id);
        if (!source || !(source.kind === "event" ? row.role === "performer" : row.role === "creator")) continue;
        allowed.set(refOf(source), source);
        if (source.kind === "article") wanted.set(version(source), source);
      }
      for (const key of editions.keys()) if (!wanted.has(key)) editions.delete(key);
      const queue = [...wanted].filter(([key]) => !editions.has(key));
      const send = () => {
        if (token !== generation) return;
        const data = index ? portfolioOf(index, owner, editions) : { events: [], articles: [] };
        const key = JSON.stringify([data, [...wanted.keys()]]);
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
      editions.clear();
      pending.clear();
    },
  };
}
