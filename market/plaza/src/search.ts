import type { Material as ArchiveItem, FileMaterial, Happening, Item, Take } from "@pol/app-kit";
import type { PlazaWork, ShowcaseEvent, ShowcasePhoto } from "./model.ts";
import type { DeckMaterial } from "./units.ts";

const LINE_MAX = 140;
const CORPUS_MAX = 1600;
const RAW_CAMERA_NAME = /^(?:img[_-]?|dsc[_-]?|pxl[_-]?|photo[_-]?|wechatimg|hw[0-9a-z]{6,}|screen\s*shot)/i;

interface MaterialPhotoHit {
  readonly event: ShowcaseEvent;
  readonly photo: ShowcasePhoto;
  readonly reason: string;
  readonly direct: boolean;
}

interface LibrarySearchResult {
  readonly matchedIds: ReadonlySet<string>;
  readonly hitReasons: ReadonlyMap<string, string>;
  readonly matchedPhotos: readonly MaterialPhotoHit[];
}

function cleanLine(raw: string | undefined): string {
  if (!raw) return "";
  const single = raw.replace(/\s+/g, " ").trim();
  if (!single) return "";
  const chars = [...single];
  return chars.length > LINE_MAX ? `${chars.slice(0, LINE_MAX).join("")}…` : single;
}

const cleanTakeNote = (raw: string): string =>
  raw
    .trim()
    .replace(/^(?:recording|录音)\s*[·•:-]\s*/i, "")
    .trim();

export function buildEventSearchText(
  event: Happening,
  items: readonly Item<ArchiveItem>[],
  files: readonly Item<FileMaterial>[],
  decks: readonly Item<DeckMaterial>[],
  takes: readonly Take[],
  recaps: readonly PlazaWork[] = [],
): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  let totalLen = 0;

  const push = (raw: string | undefined): void => {
    const line = cleanLine(raw);
    if (!line) return;
    const key = line.toLowerCase();
    if (seen.has(key)) return;
    if (totalLen + line.length > CORPUS_MAX) return;
    seen.add(key);
    lines.push(line);
    totalLen += line.length + 1;
  };

  const evRef = event.ref;

  for (const it of items) {
    if (it.body.event !== evRef || !it.key.startsWith("tape-")) continue;
    push(cleanTakeNote(it.body.title));
  }

  for (const t of takes) {
    if (t.body.event !== evRef) continue;
    for (const sp of t.body.speakers ?? []) push(sp.name);
    if (t.body.title.trim() !== event.body.title.trim()) push(t.body.title);
    for (const mk of t.body.marks ?? []) push(mk.text);
  }

  for (const d of decks) {
    if (d.body.event !== evRef) continue;
    push(d.body.title);
  }

  for (const r of recaps) {
    if (r.eventId !== evRef) continue;
    push(r.title);
    for (const ed of r.editions ?? []) push(ed.title);
  }

  for (const f of files) {
    if (f.body.event !== evRef) continue;
    const title = f.body.title.trim();
    if (title && !RAW_CAMERA_NAME.test(title)) push(title);
    push(f.body.about);
  }

  for (const it of items) {
    if (it.body.event !== evRef || it.key.startsWith("tape-")) continue;
    push(it.body.title);
    const firstParagraph = (it.body.text ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l !== "");
    push(firstParagraph);
    push(it.body.about);
    push(it.body.desc);
    push(it.body.site);
  }

  push(event.body.about);

  return lines.join("\n");
}

export function inMaterialLibrary(e: ShowcaseEvent): boolean {
  return (
    (e.realPhotos ?? 0) > 0 ||
    e.count > 0 ||
    (e.materials?.length ?? 0) > 0 ||
    e.photos.some((p) => p.real !== false && p.cid !== "" && !p.id.endsWith("#cover"))
  );
}

export function isRulePresentable(e: ShowcaseEvent, includePosters: boolean): boolean {
  const rich = e.photos.length > 0 || (e.materials ?? []).some((m) => m.kind === "audio" || m.kind === "deck");
  return rich && (includePosters || inMaterialLibrary(e));
}

function isArchiveScenePhoto(p: ShowcasePhoto): boolean {
  if (p.real === false) return false;
  if (p.real === true) return p.cid !== "";
  return p.cid !== "" && !p.id.endsWith("#cover");
}

export function scenePhotosOf(e: ShowcaseEvent): ShowcasePhoto[] {
  return e.photos.filter(isArchiveScenePhoto);
}

export function searchPlazaLibrary(events: readonly ShowcaseEvent[], rawQuery: string, photoLimit = 12): LibrarySearchResult {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((tk) => tk !== "");

  if (tokens.length === 0) {
    return {
      matchedIds: new Set(events.map((e) => e.id)),
      hitReasons: new Map(),
      matchedPhotos: [],
    };
  }

  const matchedIds = new Set<string>();
  const hitReasons = new Map<string, string>();
  const rawPhotoHits: (MaterialPhotoHit & { readonly rank: number })[] = [];
  const seenPhotoKey = new Set<string>();

  for (let idx = 0; idx < events.length; idx++) {
    const e = events[idx];
    if (!e) continue;
    const matLines = (e.materials ?? []).map((m) => m.title).filter((s) => s !== "");
    const photoLines = e.photos.map((p) => p.title ?? "").filter((s) => s !== "");
    const corpusLines = (e.searchText ?? "").split("\n").filter((s) => s !== "");
    const metaLines = [e.title, e.organizer ?? "", e.group ?? "", e.place, ...(e.tags ?? [])].filter((s) => s !== "");

    const hay = [...metaLines, ...matLines, ...photoLines, ...corpusLines].join("\n").toLowerCase();
    if (!tokens.every((tk) => hay.includes(tk))) continue;

    matchedIds.add(e.id);
    const titleLower = e.title.toLowerCase();
    const nonTitleTokens = tokens.filter((tk) => !titleLower.includes(tk));
    const probeTokens = nonTitleTokens.length > 0 ? nonTitleTokens : tokens;

    const evidencePool = [...matLines, ...corpusLines, ...photoLines, e.organizer ?? "", e.group ?? "", ...(e.tags ?? [])].filter(
      (s) => s !== "" && s.toLowerCase() !== titleLower,
    );
    const matchedLine = evidencePool.find((line) => {
      const low = line.toLowerCase();
      return probeTokens.some((tk) => low.includes(tk));
    });
    if (matchedLine && (nonTitleTokens.length > 0 || !tokens.every((tk) => titleLower.includes(tk)))) {
      hitReasons.set(e.id, matchedLine);
    } else if (matchedLine && matLines.includes(matchedLine)) {
      hitReasons.set(e.id, matchedLine);
    }

    const reason = hitReasons.get(e.id) ?? "";
    for (const photo of e.photos) {
      if (!isArchiveScenePhoto(photo)) continue;
      const dedup = `${e.id}:${photo.cid}`;
      if (seenPhotoKey.has(dedup)) continue;
      seenPhotoKey.add(dedup);
      const pTitle = (photo.title ?? "").toLowerCase();
      const direct = pTitle !== "" && tokens.some((tk) => pTitle.includes(tk));
      rawPhotoHits.push({ event: e, photo, reason: direct ? (photo.title ?? reason) : reason, direct, rank: idx });
    }
  }

  rawPhotoHits.sort((a, b) => {
    if (a.direct !== b.direct) return a.direct ? -1 : 1;
    return a.rank - b.rank;
  });

  const matchedPhotos = rawPhotoHits.slice(0, photoLimit).map(({ rank: _, ...item }) => item);
  return { matchedIds, hitReasons, matchedPhotos };
}
