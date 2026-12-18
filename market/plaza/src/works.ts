import { type ArchiveMaterialItem, archiveCreditsOf, type CreatorCredits, recapBlockId, translationLang } from "@pol/app-kit";
import type { PlazaEdition, PlazaWork, ShowcaseEvent } from "./model.ts";

type WorkKind = PlazaWork["kind"];

interface WorkFilter {
  readonly kind?: WorkKind | undefined;
  readonly eventId?: string | undefined;
  readonly q?: string | undefined;
  readonly oldest?: boolean | undefined;
}

export function editionOf(work: PlazaWork, language: string): PlazaEdition | undefined {
  const list = work.editions;
  if (!list?.length) return;
  const preferred = translationLang(language);
  const lang = typeof preferred === "string" ? preferred : language;
  const family = lang.startsWith("zh") ? ["zh-Hant", "zh-Hans"] : [lang.split("-")[0]];
  for (const code of [lang, ...family, "en", "zh-Hans"]) {
    const match = code && list.find((item) => item.lang === code);
    if (match) return match;
  }
  return list.find((item) => item.lang) ?? list[0];
}

function byline({ creator, creditText }: CreatorCredits): string {
  return [creditText, ...(creator?.map((c) => [c.name, c.did, c.roleName].join(" ")) ?? [])].join(" ");
}

export function filterWorks(
  works: readonly PlazaWork[],
  events: readonly ShowcaseEvent[],
  { kind, eventId, q, oldest }: WorkFilter,
): readonly PlazaWork[] {
  const words = q?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  if (!words.length && !kind && !eventId && !oldest) return works;
  const titles = words.length ? new Map(events.map((e) => [e.id, e.title])) : undefined;
  const hits = works.filter((w) => {
    if (kind && w.kind !== kind) return false;
    if (eventId && w.eventId !== eventId) return false;
    if (!titles) return true;
    const editions = w.editions?.flatMap((e) => [e.title, byline(e)]) ?? [];
    const text = [w.title, titles.get(w.eventId ?? ""), byline(w), ...editions].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return oldest ? hits.reverse() : hits;
}

export function visibleWorks(works: readonly PlazaWork[], events: readonly ShowcaseEvent[], manual: boolean): readonly PlazaWork[] {
  const allowed = new Set(
    events.filter((e) => e.explicit !== "hidden" && e.explicit !== "series-hidden" && (!manual || e.shown)).map((e) => e.id),
  );
  return works
    .filter((w) => (w.eventId ? allowed.has(w.eventId) : !manual))
    .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export interface WorkArticle extends CreatorCredits {
  readonly creditsCleared?: boolean;
  readonly lang: string;
  readonly language?: string;
  readonly legacyPending?: boolean;
  readonly pending?: boolean;
  readonly at?: number;
  readonly title?: string;
  readonly cid?: string;
}

interface WorkItem extends CreatorCredits {
  readonly ref: string;
  readonly title: string;
  readonly at: number;
  readonly eventRef?: string;
  readonly kind: string;
  readonly cid?: string;
  readonly mime?: string;
  readonly posterCid?: string;
  readonly posterMime?: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
  readonly size?: number;
}

export function asWork(item: WorkItem, articles: readonly WorkArticle[] = [], blockId = recapBlockId(item.ref)): PlazaWork | undefined {
  const image = item.kind === "image";
  const cid = image ? item.cid : item.posterCid;
  const mime = image ? item.mime : item.posterMime;
  const cover = cid && mime?.startsWith("image/") ? { cid, mime, w: item.width ?? 0, h: item.height ?? 0 } : undefined;
  const common = {
    id: item.ref,
    blockId,
    title: item.title,
    at: item.at,
    ...(item.eventRef ? { eventId: item.eventRef } : {}),
    ...(cover ? { cover } : {}),
  };
  if (image && cover) return { ...common, kind: "photo", ...archiveCreditsOf(item) };
  if (item.kind === "video" && item.cid && item.mime?.startsWith("video/")) {
    return {
      ...common,
      kind: "video",
      video: {
        cid: item.cid,
        mime: item.mime,
        durationMs: item.durationMs ?? 0,
        ...(item.size !== undefined && item.size > 0 ? { size: item.size } : {}),
      },
      ...archiveCreditsOf(item),
    };
  }
  if (!articles.length) return;
  const deckCredits = archiveCreditsOf(item);
  const editions = articles
    .map((a) => ({
      key: a.lang,
      lang: a.language ?? (a.legacyPending ? "en" : a.lang),
      title: a.title?.trim() || item.title,
      ...(a.cid ? { cid: a.cid } : {}),
      ...(a.creator || a.creditText || a.creditsCleared ? archiveCreditsOf(a) : deckCredits),
    }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const at = articles.reduce((time, a) => Math.min(time, a.at ?? item.at), Infinity);
  return { ...common, kind: "article", at, editions };
}

export function materialWorks(items: readonly ArchiveMaterialItem[], bound: ReadonlyMap<string, string>, city: string): PlazaWork[] {
  const works: PlazaWork[] = [];
  for (const item of items) {
    if (item.source !== "archive" || (item.kind !== "image" && item.kind !== "video" && !item.deck?.articles.length)) continue;
    const eventRef = item.eventRef ?? bound.get(item.ref);
    const blockId = recapBlockId(item.ref);
    const prefix = blockId.slice(0, 32);
    const articles = item.deck?.articles;
    const pair =
      articles &&
      !articles.some((a) => a.lang === "en") &&
      articles.some((a) => a.by === city && a.lang === "zh-Hans" && a.key === `${prefix}-zh-Hans`);
    const editions = pair
      ? articles.map((a) => (a.by === city && !a.lang && a.key === `${prefix}-orig` ? { ...a, legacyPending: true } : a))
      : articles;
    const work = asWork(eventRef ? { ...item, eventRef } : item, editions, blockId);
    if (work) works.push(work);
  }
  return works;
}
