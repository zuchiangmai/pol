import type { DeckArticleContent } from "@pol/app-kit";
import { isRecapDraft, recapEdition } from "../bridge-pairs.ts";
import { draftLanguage } from "../edition-lock.ts";
import {
  editionCredits,
  hasSlidePages,
  isImportableArticleMaterial,
  type MaterialItem,
  type MediaAttachment,
  materialEvent,
  type PlatformStatus,
  type PostDraft,
  type PublishedNote,
  resolvedMaterialWorkKind,
} from "../model.ts";
import type { ZuPostExtensionLiveState, ZuPostExtensionRunSummary } from "./zupost-bridge.ts";

export type ArticlePreviews = ReadonlyMap<string, Pick<DeckArticleContent, "lang" | "title" | "lead">>;

export type ContentKind = "recap" | "short" | "video" | "article";
interface ContentEdition {
  readonly lang: string;
  readonly draft?: PostDraft | undefined;
  readonly source?: MaterialItem | undefined;
}
export interface ContentEntry {
  id: string;
  kind: ContentKind;
  at: number;
  title: string;
  subtitle: string;
  excerpt: string;
  lang: string;
  languages?: readonly string[] | undefined;
  editions?: readonly ContentEdition[] | undefined;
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

function mediaKind(type?: string): "video" | "short" {
  return type?.startsWith("video/") ? "video" : "short";
}

function dedupeSubtitle(title: string, subtitle: string): string {
  const cleanTitle = title.trim();
  const cleanSubtitle = subtitle.trim();
  if (!cleanSubtitle || cleanSubtitle === cleanTitle) return "";
  return cleanSubtitle;
}

function editionId(source: MaterialItem, lang: string) {
  return JSON.stringify([source.ref, materialEvent(source), lang]);
}

function workGroupKey(row: ContentEntry, byRef: ReadonlyMap<string, MaterialItem>): string {
  if (row.source && (row.kind === "article" || row.kind === "recap")) {
    return JSON.stringify(["src", row.source.ref, materialEvent(row.source) ?? row.draft?.event ?? ""]);
  }
  if (row.draft) {
    const editionInfo = recapEdition(row.draft);
    if (!editionInfo.edition) {
      if (row.draft.editionSource) return JSON.stringify(["ed", row.draft.editionSource, row.draft.event ?? ""]);
      if (row.draft.format === "article") {
        if (row.draft.from?.length) {
          const matchedSources = row.draft.from
            .map((r) => byRef.get(r))
            .filter(
              (m): m is MaterialItem =>
                m !== undefined &&
                materialEvent(m) === row.draft?.event &&
                (resolvedMaterialWorkKind(m) === "recap" || resolvedMaterialWorkKind(m) === "article"),
            );
          if (matchedSources.length === 1) {
            return JSON.stringify(["src", matchedSources[0]!.ref, materialEvent(matchedSources[0]) ?? row.draft.event ?? ""]);
          }
        }
        const prefix = /^(recap-[0-9a-fA-F]+)-[A-Za-z][A-Za-z0-9-]*$/.exec(row.draft.id)?.[1];
        if (prefix && row.draft.event && row.draft.from?.[0]) return JSON.stringify(["recap", prefix, row.draft.event, row.draft.from[0]]);
      }
    }
  }
  return row.id;
}

export function shelfEntries(
  drafts: readonly PostDraft[],
  materials: readonly MaterialItem[],
  previews?: ArticlePreviews,
  preferredLang?: string,
): ContentEntry[] {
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
    if (linked && kind === "video") used.add(editionId(linked, "und"));
    const title = draft.title?.trim() || lead?.text.trim() || draft.caption || figure?.alt || "";
    const rawSubtitle = [
      draft.creator
        ?.map((c) => c.name)
        .filter(Boolean)
        .join(", "),
      linked?.eventTitle || draft.tag,
    ]
      .filter(Boolean)
      .join(" · ");
    rows.push({
      id: "draft:" + draft.id,
      kind,
      draft,
      source: linked,
      title,
      lang,
      at: linked?.eventStart ?? draft.updatedAt,
      excerpt: draft.lead || draft.blocks?.find((b) => b.text)?.text || lead?.text || "",
      subtitle: dedupeSubtitle(title, rawSubtitle),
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
    const kind = work === "video" ? "video" : work;
    if (kind !== "video" && kind !== "article" && kind !== "recap") continue;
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
      const title = preview?.title?.trim() || item.title;
      const rawSubtitle = [speakers, item.eventTitle].filter(Boolean).join(" · ");
      rows.push({
        id: "source:" + id,
        kind,
        lang,
        source: item,
        at: item.eventStart ?? item.at,
        title,
        subtitle: dedupeSubtitle(title, rawSubtitle),
        excerpt: preview ? preview.lead || "" : item.excerpt,
        cover: image(item),
        duration: item.durationMs,
      });
    }
  }
  const grouped = new Map<string, ContentEntry[]>();
  for (const row of rows) {
    const key = workGroupKey(row, byRef);
    const list = grouped.get(key);
    if (list) list.push(row);
    else grouped.set(key, [row]);
  }
  const pref = preferredLang?.trim() ?? "";
  const prefBase = pref.split("-")[0];
  const pickPrimary = (group: readonly ContentEntry[]): ContentEntry => {
    if (group.length === 1) return group[0]!;
    const nonEmpty = group.filter((r) => Boolean(r.title.trim() || r.excerpt.trim()));
    const pool = nonEmpty.length > 0 ? nonEmpty : group;
    if (pref) {
      const exact = pool.find((r) => r.lang === pref);
      if (exact) return exact;
      const base = pool.find((r) => r.lang.split("-")[0] === prefBase);
      if (base) return base;
    }
    const drafted = pool.find((r) => r.draft);
    if (drafted) return drafted;
    const english = pool.find((r) => r.lang === "en");
    return english ?? pool[0]!;
  };
  const out: ContentEntry[] = [];
  for (const group of grouped.values()) {
    const primary = pickPrimary(group);
    const languages = [...new Set(group.map((r) => r.lang).filter((l) => l !== "und"))];
    const editions: ContentEdition[] = group.map((r) => ({
      lang: r.lang,
      ...(r.draft ? { draft: r.draft } : {}),
      ...(r.source ? { source: r.source } : {}),
    }));
    const cover = primary.cover ?? group.find((r) => r.cover)?.cover;
    out.push({
      ...primary,
      ...(cover ? { cover } : {}),
      ...(languages.length > 0 ? { languages } : {}),
      ...(editions.length > 0 ? { editions } : {}),
    });
  }
  return out;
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
export function weekCells(day: string): readonly string[] {
  const date = new Date(`${day}T00:00:00Z`);
  const shift = (date.getUTCDay() + 6) % 7;
  const monday = date.getTime() - shift * 86_400_000;
  return Array.from({ length: 7 }, (_, i) => dayKey(monday + i * 86_400_000, 0));
}
export function moveDay(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  return dayKey(date.getTime() + days * 86_400_000, 0);
}
export type PublishTaskStatus = "scheduled" | "running" | "published" | "failed" | "cancelled" | "unverified";
export interface CalendarTask {
  readonly id: string;
  readonly status: PublishTaskStatus;
  readonly at: number;
  readonly label: string;
  readonly platforms: readonly string[];
  readonly row?: ContentEntry;
  readonly note?: PublishedNote;
  readonly run?: ZuPostExtensionRunSummary;
}
function classifyRunTaskStatus(run: ZuPostExtensionRunSummary): PublishTaskStatus {
  if (run.targets.length === 0) return "running";
  const states = run.targets.map((tg) => tg.state.trim().toLowerCase());
  if (run.targets.some((tg, i) => Boolean(tg.error) || states[i] === "error" || states[i] === "failed")) return "failed";
  if (states.some((s) => s === "queued" || s === "filling" || s === "active" || s === "running" || s === "sending" || s === "in-progress"))
    return "running";
  if (states.every((s) => s === "skipped" || s === "cancelled" || s === "canceled")) return "cancelled";
  if (states.some((s) => s === "draft-ready" || s === "ready")) return "unverified";
  if (
    run.targets.every(
      (tg, i) =>
        Boolean(tg.publishedUrl) || states[i] === "published" || states[i] === "sent" || states[i] === "done" || states[i] === "succeeded",
    )
  )
    return "published";
  return "unverified";
}
function classifyDraftTaskStatus(draft: PostDraft): PublishTaskStatus | undefined {
  if (draft.withdrawn && (draft.scheduledAt !== undefined || (draft.outcomes?.length ?? 0) > 0)) return "cancelled";
  if (draft.outcomes?.some((o) => o.state === "failed" || o.state === "partial" || Boolean(o.error))) return "failed";
  if (draft.outcomes?.some((o) => o.state === "undelivered" || o.state === "missed")) return "unverified";
  if (draft.scheduledAt !== undefined && !draft.withdrawn && !draft.submitted) return "scheduled";
  return undefined;
}
export function contentAgenda(
  rows: readonly ContentEntry[],
  notes: readonly PublishedNote[],
  offset: number,
  extensionState?: ZuPostExtensionLiveState,
  now?: number,
  extraDrafts?: readonly PostDraft[],
): Map<string, CalendarTask[]> {
  const map = new Map<string, CalendarTask[]>();
  const add = (item: CalendarTask) => {
    const key = dayKey(item.at, offset);
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  };
  const draftRowMap = new Map<string, ContentEntry>();
  const seenDraftIds = new Set<string>();
  const runsByDraft = new Map<string, ZuPostExtensionRunSummary>();
  const runsByNote = new Map<string, ZuPostExtensionRunSummary>();
  const unmatchedRuns: ZuPostExtensionRunSummary[] = [];
  const noteKeys = new Set(notes.map((n) => n.key));

  for (const row of rows) {
    if (row.draft) draftRowMap.set(row.draft.id, row);
  }
  for (const run of extensionState?.runs ?? []) {
    if (run.draftId && (draftRowMap.has(run.draftId) || extraDrafts?.some((d) => d.id === run.draftId))) {
      runsByDraft.set(run.draftId, run);
    } else if (run.noteKey && noteKeys.has(run.noteKey)) {
      runsByNote.set(run.noteKey, run);
    } else {
      unmatchedRuns.push(run);
    }
  }

  const pushDraft = (draft: PostDraft, row?: ContentEntry) => {
    if (seenDraftIds.has(draft.id)) return;
    seenDraftIds.add(draft.id);
    const matchedRun = runsByDraft.get(draft.id);
    const draftStatus = classifyDraftTaskStatus(draft);
    const status = matchedRun ? classifyRunTaskStatus(matchedRun) : draftStatus;
    if (!status) return;
    const at = matchedRun?.at ?? draft.scheduledAt ?? draft.updatedAt;
    const platforms = [
      ...new Set([
        ...draft.targets.map((tg) => normalizeTriageChannel(tg.platform)),
        ...(matchedRun?.targets.map((tg) => normalizeTriageChannel(tg.channel)) ?? []),
      ]),
    ];
    add({
      id: matchedRun ? `run:${matchedRun.runId}` : `draft:${draft.id}`,
      status,
      at,
      label: matchedRun?.title || row?.title || draft.title?.trim() || draft.segments[0]?.text.trim() || "",
      platforms,
      ...(row ? { row } : {}),
      ...(matchedRun ? { run: matchedRun } : {}),
    });
  };

  for (const row of rows) {
    if (row.draft) pushDraft(row.draft, row);
  }
  for (const draft of extraDrafts ?? []) {
    pushDraft(draft, draftRowMap.get(draft.id));
  }
  for (const note of notes) {
    const matchedRun = runsByNote.get(note.key);
    const status: PublishTaskStatus = matchedRun ? classifyRunTaskStatus(matchedRun) : note.pending ? "unverified" : "published";
    const platforms = [
      ...new Set([
        ...note.receipts.map((r) => normalizeTriageChannel(r.platform)),
        ...(matchedRun?.targets.map((tg) => normalizeTriageChannel(tg.channel)) ?? []),
      ]),
    ];
    add({
      id: matchedRun ? `run:${matchedRun.runId}` : `note:${note.by}:${note.key}`,
      status,
      at: matchedRun?.at ?? note.at,
      label: note.text || note.segments[0] || matchedRun?.title || "",
      platforms,
      note,
      ...(matchedRun ? { run: matchedRun } : {}),
    });
  }
  for (const run of unmatchedRuns) {
    const at = run.at ?? now;
    if (at === undefined) continue;
    add({
      id: `run:${run.runId}`,
      status: classifyRunTaskStatus(run),
      at,
      label: run.title,
      platforms: [...new Set(run.targets.map((tg) => normalizeTriageChannel(tg.channel)))],
      run,
    });
  }
  return map;
}

const LONG_FORM_CHANNELS = new Set(["x-article", "substack", "medium", "linkedin-article"]);

const CHANNEL_LABELS: Readonly<Record<string, string>> = {
  "x-article": "X Article",
  x: "X",
  substack: "Substack",
  medium: "Medium",
  "linkedin-article": "LinkedIn Article",
  linkedin: "LinkedIn",
  bsky: "Bluesky",
  instagram: "Instagram",
  threads: "Threads",
  farcaster: "Farcaster",
  fb: "Facebook",
};

const DEFAULT_TRIAGE_CHANNELS = ["x-article", "x", "substack", "linkedin", "bsky"] as const;

interface TriageChannel {
  readonly key: string;
  readonly channel: string;
  readonly label: string;
  readonly handle?: string;
  readonly source: "pol" | "browser" | "default";
}

type ChannelPillState = "sent" | "queued" | "ready" | "pending" | "unsupported";

interface EntryChannelPill {
  readonly channel: string;
  readonly label: string;
  readonly handle?: string;
  readonly state: ChannelPillState;
  readonly url?: string;
  readonly error?: string;
}

interface EntryEventGroup {
  readonly eventId: string;
  readonly title: string;
  readonly at: number;
  readonly entries: readonly ContentEntry[];
}

interface MediaEventGroup {
  readonly eventId: string;
  readonly title: string;
  readonly at: number;
  readonly items: readonly MaterialItem[];
}

function normalizeTriageChannel(raw: string): string {
  const key = raw.trim().toLowerCase();
  if (key === "ins") return "instagram";
  return key;
}

function triageChannelLabel(channel: string, custom?: string): string {
  if (custom?.trim()) return custom.trim();
  const key = normalizeTriageChannel(channel);
  return CHANNEL_LABELS[key] ?? channel;
}

export function mergeTriageChannels(
  platforms: readonly PlatformStatus[] = [],
  extensionState?: ZuPostExtensionLiveState,
): readonly TriageChannel[] {
  const byKey = new Map<string, TriageChannel>();
  const upsert = (channel: string, handle: string | undefined, label: string | undefined, source: TriageChannel["source"]) => {
    const key = normalizeTriageChannel(channel);
    if (!key) return;
    const existing = byKey.get(key);
    const cleanHandle = handle?.replace(/^@/, "").trim();
    if (!existing) {
      byKey.set(key, {
        key,
        channel: key,
        label: triageChannelLabel(key, label),
        ...(cleanHandle ? { handle: cleanHandle } : {}),
        source,
      });
      return;
    }
    if (!existing.handle && cleanHandle) {
      byKey.set(key, { ...existing, handle: cleanHandle });
    }
  };
  for (const status of platforms) {
    const active = status.accounts.find((a) => !a.broken);
    if (!active) continue;
    const norm = normalizeTriageChannel(status.platform);
    if (norm === "x") upsert("x-article", active.handle, undefined, "pol");
    upsert(norm, active.handle, undefined, "pol");
  }
  for (const ch of extensionState?.channels ?? []) {
    upsert(ch.channel, ch.handle, ch.label, ch.source === "city" ? "pol" : "browser");
  }
  if (byKey.size === 0) {
    return DEFAULT_TRIAGE_CHANNELS.map((key) => ({
      key,
      channel: key,
      label: triageChannelLabel(key),
      source: "default",
    }));
  }
  const order = (k: string): number => {
    const idx = DEFAULT_TRIAGE_CHANNELS.indexOf(k as (typeof DEFAULT_TRIAGE_CHANNELS)[number]);
    return idx >= 0 ? idx : DEFAULT_TRIAGE_CHANNELS.length;
  };
  return [...byKey.values()].sort((a, b) => order(a.key) - order(b.key) || a.label.localeCompare(b.label));
}

export function channelSupportsEntry(entry: ContentEntry, channel: string): boolean {
  const key = normalizeTriageChannel(channel);
  if (entry.kind === "recap") return LONG_FORM_CHANNELS.has(key);
  return true;
}

function normMatchText(value: string | undefined): string {
  return (value ?? "").trim().toLocaleLowerCase().replace(/\s+/g, " ");
}

function entryEventId(entry: ContentEntry): string | undefined {
  return entry.draft?.event || materialEvent(entry.source) || undefined;
}

function entryRefs(entry: ContentEntry): Set<string> {
  const refs = new Set<string>(entry.draft?.from ?? []);
  if (entry.source?.ref) refs.add(entry.source.ref);
  return refs;
}

function noteMatchesEntry(entry: ContentEntry, note: PublishedNote): boolean {
  const refs = entryRefs(entry);
  if (note.from?.some((r) => refs.has(r))) return true;
  const title = normMatchText(entry.title);
  if (!title) return false;
  const noteTitle = normMatchText(note.text || note.segments[0]);
  if (!noteTitle) return false;
  const ev = entryEventId(entry);
  if (ev && note.event) return ev === note.event && noteTitle === title;
  return Boolean(entry.draft) && !note.from?.length && noteTitle === title;
}

function classifyRunState(rawState: string, publishedUrl?: string): "sent" | "queued" | "ready" {
  const s = rawState.trim().toLowerCase();
  if (publishedUrl || s === "published" || s === "sent" || s === "done" || s === "succeeded") return "sent";
  if (s === "queued" || s === "running" || s === "active" || s === "pending" || s === "sending" || s === "in-progress") {
    return "queued";
  }
  return "ready";
}

export function entryChannelStates(
  entry: ContentEntry,
  channels: readonly TriageChannel[],
  notes: readonly PublishedNote[],
  extensionState?: ZuPostExtensionLiveState,
): readonly EntryChannelPill[] {
  const matchedNotes = notes.filter((n) => noteMatchesEntry(entry, n));
  const noteKeys = new Set(matchedNotes.map((n) => n.key));
  const sentByChannel = new Map<string, { url?: string }>();
  for (const n of matchedNotes) {
    for (const r of n.receipts) {
      const ch = normalizeTriageChannel(r.platform);
      if (!sentByChannel.has(ch)) sentByChannel.set(ch, { ...(r.url ? { url: r.url } : {}) });
    }
  }
  const refs = entryRefs(entry);
  const title = normMatchText(entry.title);
  const runByChannel = new Map<string, { state: "sent" | "queued" | "ready"; url?: string; error?: string }>();
  for (const run of extensionState?.runs ?? []) {
    const matched =
      (entry.draft?.id && run.draftId === entry.draft.id) ||
      (run.draftId && (run.draftId === entry.id || refs.has(run.draftId))) ||
      (run.noteKey && noteKeys.has(run.noteKey)) ||
      (!run.draftId && title !== "" && normMatchText(run.title) === title);
    if (!matched) continue;
    for (const target of run.targets) {
      const ch = normalizeTriageChannel(target.channel);
      const state = classifyRunState(target.state, target.publishedUrl);
      const prev = runByChannel.get(ch);
      const rank = (st: "sent" | "queued" | "ready"): number => (st === "sent" ? 3 : st === "queued" ? 2 : 1);
      if (prev && rank(prev.state) > rank(state)) continue;
      const url = target.publishedUrl ?? target.draftUrl;
      runByChannel.set(ch, {
        state,
        ...(url ? { url } : {}),
        ...(target.error ? { error: target.error } : {}),
      });
    }
  }
  return channels.map((ch): EntryChannelPill => {
    const base = {
      channel: ch.channel,
      label: ch.label,
      ...(ch.handle ? { handle: ch.handle } : {}),
    };
    const sent = sentByChannel.get(ch.key);
    if (sent) return { ...base, state: "sent", ...(sent.url ? { url: sent.url } : {}) };
    const run = runByChannel.get(ch.key);
    if (run) {
      return {
        ...base,
        state: run.state,
        ...(run.url ? { url: run.url } : {}),
        ...(run.error ? { error: run.error } : {}),
      };
    }
    if (!channelSupportsEntry(entry, ch.channel)) return { ...base, state: "unsupported" };
    return { ...base, state: "pending" };
  });
}

export function groupEntriesByEvent(entries: readonly ContentEntry[]): readonly EntryEventGroup[] {
  const groups = new Map<string, { title: string; at: number; entries: ContentEntry[] }>();
  for (const entry of entries) {
    const eventId = entryEventId(entry) ?? "__other__";
    const existing = groups.get(eventId);
    const title = entry.source?.eventTitle?.trim() || "";
    if (!existing) {
      groups.set(eventId, { title, at: entry.at, entries: [entry] });
      continue;
    }
    if (!existing.title && title) existing.title = title;
    if (entry.at > existing.at) existing.at = entry.at;
    existing.entries.push(entry);
  }
  return [...groups.entries()]
    .map(([eventId, g]) => ({ eventId, title: g.title, at: g.at, entries: g.entries }))
    .sort((a, b) => {
      if (a.eventId === "__other__") return 1;
      if (b.eventId === "__other__") return -1;
      return b.at - a.at;
    });
}

function isVisualMediaMaterial(item: MaterialItem): boolean {
  if (item.cid && item.mime?.startsWith("image/")) return true;
  if (item.posterCid) return true;
  return hasSlidePages(item);
}

export function mediaContactGroups(items: readonly MaterialItem[]): readonly MediaEventGroup[] {
  const groups = new Map<string, { title: string; at: number; items: MaterialItem[] }>();
  for (const item of items) {
    if (!isVisualMediaMaterial(item)) continue;
    const eventId = materialEvent(item) ?? "__other__";
    const title = item.eventTitle?.trim() || "";
    const at = item.eventStart ?? item.at;
    const existing = groups.get(eventId);
    if (!existing) {
      groups.set(eventId, { title, at, items: [item] });
      continue;
    }
    if (!existing.title && title) existing.title = title;
    if (at > existing.at) existing.at = at;
    existing.items.push(item);
  }
  return [...groups.entries()]
    .map(([eventId, g]) => ({ eventId, title: g.title, at: g.at, items: g.items }))
    .sort((a, b) => {
      if (a.eventId === "__other__") return 1;
      if (b.eventId === "__other__") return -1;
      return b.at - a.at;
    });
}

export function resolveMediaTileAttachment(item: MaterialItem): MediaAttachment | undefined {
  const origin = item.source === "private" ? "pod" : "archive";
  if (item.cid && item.mime?.startsWith("image/")) {
    return {
      cid: item.cid,
      mime: item.mime,
      alt: item.title,
      origin,
      fromRef: item.ref,
      ...(item.width !== undefined ? { width: item.width } : {}),
      ...(item.height !== undefined ? { height: item.height } : {}),
      ...(item.size !== undefined ? { size: item.size } : {}),
    };
  }
  if (item.posterCid) {
    return {
      cid: item.posterCid,
      mime: item.posterMime ?? "image/jpeg",
      alt: item.title,
      origin,
      fromRef: item.ref,
    };
  }
  const slide = item.deck?.files.find((f) => f.type?.startsWith("image/")) ?? item.deck?.files[0];
  if (slide?.cid) {
    return {
      cid: slide.cid,
      mime: slide.type || "image/png",
      alt: item.title,
      origin,
      fromRef: item.ref,
    };
  }
  return undefined;
}
