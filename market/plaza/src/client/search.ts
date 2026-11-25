// Client-side joint Material ⇄ Event search and Material Library helpers for `/plaza/pick`.

import type { ShowcaseEvent, ShowcasePhoto } from "../model.ts";

export interface MaterialPhotoHit {
  readonly event: ShowcaseEvent;
  readonly photo: ShowcasePhoto;
  readonly reason: string;
  readonly direct: boolean;
}

export interface LibrarySearchResult {
  readonly matchedIds: ReadonlySet<string>;
  readonly hitReasons: ReadonlyMap<string, string>;
  readonly matchedPhotos: readonly MaterialPhotoHit[];
}

/** True when an event has genuine Archive records (photos, slide decks, recordings, documents, notes, or links). */
export function inClientMaterialLibrary(e: ShowcaseEvent): boolean {
  return (
    (e.realPhotos ?? 0) > 0 ||
    e.count > 0 ||
    (e.materials?.length ?? 0) > 0 ||
    e.photos.some((p) => p.cid !== "" && !p.id.endsWith("#cover"))
  );
}

/** True when a visual frame is an Archive scene photo (`arc/file` `image`) rather than an event flyer or deck cover. */
export function isArchiveScenePhoto(p: ShowcasePhoto): boolean {
  if (p.real === true) return p.cid !== "";
  if (p.real === false) return false;
  return p.cid !== "" && !p.id.endsWith("#cover");
}

/** Collects Archive scene photos across events for visual cover browsing in `/plaza/pick`. */
export function collectArchivePhotos(events: readonly ShowcaseEvent[], limit = 24): MaterialPhotoHit[] {
  const out: MaterialPhotoHit[] = [];
  const seenCids = new Set<string>();
  for (const event of events) {
    for (const photo of event.photos) {
      if (!isArchiveScenePhoto(photo) || seenCids.has(photo.cid)) continue;
      seenCids.add(photo.cid);
      out.push({ event, photo, reason: photo.title ?? "", direct: false });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/**
 * Searches across events and their Archive materials (recordings, speakers, slide decks,
 * notes, and scene photos). Co-occurring Archive photos of matched events are surfaced
 * so operators can find and set a speaker/scene photo (e.g. "Vitalik") even when the
 * camera JPEG itself has an untitled filename.
 */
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
