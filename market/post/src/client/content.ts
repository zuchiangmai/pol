import type { DeckArticleContent } from "@pol/app-kit";
import { isRecapDraft } from "../bridge-pairs.ts";
import { draftLanguage } from "../edition-lock.ts";
import {
  editionCredits,
  isImportableArticleMaterial,
  type MaterialItem,
  materialEvent,
  type PostDraft,
  type PublishedNote,
  resolvedMaterialWorkKind,
} from "../model.ts";

export type ArticlePreviews = ReadonlyMap<string, Pick<DeckArticleContent, "lang" | "title" | "lead">>;

export type ContentKind = "recap" | "short" | "video" | "article" | "podcast";
export interface ContentEntry {
  id: string;
  kind: ContentKind;
  at: number;
  title: string;
  subtitle: string;
  excerpt: string;
  lang: string;
  cover?: { cid: string; type: string } | undefined;
  duration?: number | undefined;
  draft?: PostDraft | undefined;
  source?: MaterialItem | undefined;
}

function image(item?: MaterialItem) {
  if (item?.article?.cover) return item.article.cover;
  if (item?.posterCid) return { cid: item.posterCid, type: item.posterMime ?? "image/jpeg" };
  if (item?.cid && item.mime?.startsWith("image/")) return { cid: item.cid, type: item.mime };
  return;
}

function mediaKind(type?: string) {
  return type?.startsWith("video/") ? "video" : type?.startsWith("audio/") ? "podcast" : "short";
}

function editionId(source: MaterialItem, lang: string) {
  return JSON.stringify([source.ref, materialEvent(source), lang]);
}

export function shelfEntries(drafts: readonly PostDraft[], materials: readonly MaterialItem[], previews?: ArticlePreviews): ContentEntry[] {
  const rows: ContentEntry[] = [];
  const used = new Set<string>();
  const byRef = new Map(materials.map((item) => [item.ref, item]));
  for (const draft of drafts) {
    if (draft.withdrawn || (draft.submitted && !draft.scheduledAt)) continue;
    if (
      draft.format !== "article" &&
      !draft.scheduledAt &&
      !draft.pinned &&
      !draft.title &&
      !draft.tag &&
      !draft.caption &&
      !draft.event &&
      !draft.from?.length &&
      !draft.blocks?.length &&
      !draft.segments.some((s) => s.text.trim() || s.media.length)
    )
      continue;
    const lang = draftLanguage(draft);
    const recap = isRecapDraft(draft, materials);
    const linkedRecaps =
      recap && draft.event && !draft.editionSource
        ? draft.from?.filter((ref) => {
            const candidate = byRef.get(ref);
            return (
              candidate &&
              materialEvent(candidate) === draft.event &&
              resolvedMaterialWorkKind(candidate) === "recap" &&
              (candidate.article?.articles ?? candidate.deck?.articles)?.some((a) => a.lang === lang)
            );
          })
        : undefined;
    const ref = draft.editionSource ?? (linkedRecaps?.length === 1 ? linkedRecaps[0] : undefined) ?? draft.segments[0]?.media[0]?.fromRef;
    const source = ref && draft.from?.includes(ref) ? byRef.get(ref) : undefined;
    const linked = source && materialEvent(source) === draft.event ? source : undefined;
    const lead = draft.segments[0];
    const figure = draft.blocks?.find((b) => b.cover && b.media)?.media ?? draft.blocks?.find((b) => b.media)?.media ?? lead?.media[0];
    const kind = recap ? "recap" : draft.format === "article" ? "article" : mediaKind(figure?.mime);
    if (linked && draft.format === "article") used.add(editionId(linked, lang));
    if (linked && (kind === "video" || kind === "podcast")) used.add(editionId(linked, "und"));
    const title = draft.title?.trim() || lead?.text.trim() || draft.caption || figure?.alt || "";
    rows.push({
      id: "draft:" + draft.id,
      kind,
      draft,
      source: linked,
      title,
      lang,
      at: linked?.eventStart ?? draft.updatedAt,
      excerpt: draft.lead || draft.blocks?.find((b) => b.text)?.text || lead?.text || "",
      subtitle: [
        draft.creator
          ?.map((c) => c.name)
          .filter(Boolean)
          .join(", "),
        linked?.eventTitle || draft.tag,
      ]
        .filter(Boolean)
        .join(" · "),
      duration: figure?.durationMs,
      cover: figure?.posterCid
        ? { cid: figure.posterCid, type: figure.posterMime ?? "image/jpeg" }
        : figure?.mime.startsWith("image/")
          ? { cid: figure.cid, type: figure.mime }
          : image(linked),
    });
  }
  rows.sort((a, b) => (b.draft?.updatedAt ?? 0) - (a.draft?.updatedAt ?? 0));
  for (const item of materials) {
    const work = resolvedMaterialWorkKind(item);
    const kind = work === "video" ? "video" : work === "audio" ? "podcast" : work;
    if (kind !== "video" && kind !== "podcast" && kind !== "article" && kind !== "recap") continue;
    if ((kind === "article" || kind === "recap") && !isImportableArticleMaterial(item)) continue;
    const editions = item.article?.articles ?? item.deck?.articles ?? [];
    const languages = editions.length ? editions.map((a) => a.lang || "und") : ["und"];
    for (const lang of languages) {
      const id = editionId(item, lang);
      if (used.has(id)) continue;
      used.add(id);
      const credit = editions.find((e) => e.lang === lang);
      const candidate = credit && previews?.get(credit.cid);
      const preview = candidate?.lang === lang ? candidate : undefined;
      const speakers = (credit ? editionCredits(credit, item).creator : item.creator)
        ?.map((p) => p.name)
        .filter(Boolean)
        .join(", ");
      rows.push({
        id: "source:" + id,
        kind,
        lang,
        source: item,
        at: item.eventStart ?? item.at,
        title: preview?.title?.trim() || item.title,
        subtitle: [speakers, item.eventTitle].filter(Boolean).join(" · "),
        excerpt: preview ? preview.lead || "" : item.excerpt,
        cover: image(item),
        duration: item.durationMs,
      });
    }
  }
  return rows;
}

export function dayKey(ms: number, offset: number) {
  return new Date(ms + offset * 60000).toISOString().slice(0, 10);
}
export function monthCells(month: string) {
  const date = new Date(month + "-01T00:00:00Z");
  const shift = (date.getUTCDay() + 6) % 7;
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  return Array.from({ length: Math.ceil((last + shift) / 7) * 7 }, (_, i) => dayKey(date.getTime() + (i - shift) * 86400000, 0));
}
export function moveMonth(month: string, amount: number) {
  const anchor = new Date(month + "-01T00:00:00Z");
  anchor.setUTCMonth(anchor.getUTCMonth() + amount);
  return anchor.toISOString().slice(0, 7);
}
interface AgendaItem {
  label: string;
  kind: "event" | "plan" | "sent";
  row?: ContentEntry;
  note?: PublishedNote;
}
export function contentAgenda(rows: readonly ContentEntry[], notes: readonly PublishedNote[], offset: number) {
  const map = new Map<string, AgendaItem[]>();
  const add = (time: number, item: AgendaItem) => {
    const key = dayKey(time, offset);
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  };
  for (const row of rows) {
    if (row.source?.eventStart || row.kind === "recap") add(row.at, { row, label: row.source?.eventTitle || row.title, kind: "event" });
    if (row.draft?.scheduledAt) add(row.draft.scheduledAt, { row, label: row.title, kind: "plan" });
  }
  for (const note of notes) add(note.at, { note, label: note.text || note.segments[0] || "", kind: "sent" });
  return map;
}
