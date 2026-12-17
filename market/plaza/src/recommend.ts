import type { PlazaWork, ShowcaseEvent } from "./model.ts";

export interface Album {
  readonly event: ShowcaseEvent;
  readonly count: number;
  readonly cover: PlazaWork["cover"];
}

export function recommendAlbums(works: readonly PlazaWork[], events: readonly ShowcaseEvent[], opening: readonly PlazaWork[]): Album[] {
  const eligible = new Map(events.map((event) => [event.id, event]));
  const occupied = new Set(opening.map((w) => w.cover?.cid));
  const rows = new Map<string, { event: ShowcaseEvent; count: number; cover: PlazaWork["cover"]; score: number }>();
  for (const work of works) {
    if (!work.eventId) continue;
    const event = eligible.get(work.eventId);
    if (!event) continue;
    let row = rows.get(event.id);
    if (!row) {
      row = { event, count: 0, cover: undefined, score: -1 };
      rows.set(event.id, row);
    }
    row.count++;
    const cover = work.cover;
    if (!cover) continue;
    const score = (work.kind === "photo" ? 4 : 0) + (occupied.has(cover.cid) ? 0 : 2) + (cover.w >= cover.h ? 1 : 0);
    if (score > row.score) {
      row.cover = cover;
      row.score = score;
    }
  }
  return [...rows.values()]
    .sort((a, b) => Number(b.event.pinned) - Number(a.event.pinned) || (a.event.pinned ? a.event.pinOrder - b.event.pinOrder : 0))
    .slice(0, 12);
}

const HOUR = 3_600_000;
const LOOKAHEAD = 64;
const RECENT = 10;
const HORIZON = 4 * 24 * HOUR;
const FEATURE_WINDOW = 14 * 24 * HOUR;

type Kind = PlazaWork["kind"];

function entry(work: PlazaWork) {
  const creators = new Set<string>();
  for (const credit of [work, ...(work.editions ?? [])]) {
    for (const person of credit.creator ?? []) if (person.did) creators.add(person.did);
  }
  return { work, creators: [...creators] };
}

function counts(items: readonly (string | undefined)[]) {
  const result = new Map<string, number>();
  for (const key of items) if (key) result.set(key, (result.get(key) ?? 0) + 1);
  return result;
}

function priority(recent: ReturnType<typeof entry>[], pinned: Set<string>) {
  const events = counts(recent.map(({ work }) => work.eventId));
  const covers = counts(recent.map(({ work }) => work.cover?.cid));
  const kinds = counts(recent.map(({ work }) => work.kind));
  const authors = counts(recent.flatMap((item) => item.creators));
  const last = recent[0]?.work.eventId;
  return ({ work, creators }: ReturnType<typeof entry>) => {
    let score = work.at / HOUR - 3 * (kinds.get(work.kind) ?? 0);
    if (work.eventId) {
      const frequency = events.get(work.eventId) ?? 0;
      score -= 12 * frequency;
      if (last === work.eventId) score -= 24;
      if (!frequency && pinned.has(work.eventId)) score += 6;
    }
    if (work.cover) score -= 30 * (covers.get(work.cover.cid) ?? 0);
    let repeated = 0;
    for (const did of creators) repeated = Math.max(repeated, authors.get(did) ?? 0);
    return score - 6 * repeated;
  };
}

function opening(works: readonly PlazaWork[], newest: number) {
  const seen = new Set<string>();
  const extras = new Set<PlazaWork>();
  const formats = new Set<Kind>();
  for (const work of works) {
    const age = newest - work.at;
    if (age > FEATURE_WINDOW) break;
    if (!formats.has(work.kind) && (age <= HORIZON || work.kind !== "photo")) {
      extras.add(work);
      formats.add(work.kind);
    }
    if (age <= HORIZON && work.eventId && seen.size < LOOKAHEAD && !seen.has(work.eventId)) {
      extras.add(work);
      seen.add(work.eventId);
    }
  }
  return extras;
}

export function* recommend(works: readonly PlazaWork[], events: readonly ShowcaseEvent[]): Generator<PlazaWork, void> {
  const newest = works[0];
  if (!newest) return;
  const pinned = new Set(events.filter((e) => e.pinned).map((e) => e.id));
  const extras = opening(works, newest.at);
  const pool = [...extras].map(entry);
  const recent: ReturnType<typeof entry>[] = [];
  let placed = 0;
  let cursor = 0;
  while (pool.length || cursor < works.length) {
    while (cursor < works.length && pool.length < LOOKAHEAD + extras.size) {
      const next = works[cursor++];
      if (next && !extras.has(next)) pool.push(entry(next));
    }
    if (!pool.length) break;
    const score = priority(recent, pinned);
    const nextFormat = placed === 2 && recent.some(({ work }) => work.kind === "article") ? "video" : "article";
    const target = placed === 1 ? "photo" : placed === 2 ? nextFormat : placed === 4 ? "video" : undefined;
    const missing = target && !recent.some(({ work }) => work.kind === target);
    let best = 0;
    let high = -Infinity;
    let featured = false;
    let latest = -Infinity;
    for (const { work } of pool) latest = Math.max(latest, work.at);
    for (const [i, candidate] of pool.entries()) {
      const { work } = candidate;
      if (!placed) break;
      const feature = !!missing && work.kind === target && newest.at - work.at <= FEATURE_WINDOW;
      if (!feature && (featured || latest - work.at > HORIZON)) continue;
      const value = score(candidate);
      if ((feature && !featured) || value > high) {
        featured = feature;
        high = value;
        best = i;
      }
    }
    const chosen = pool.splice(best, 1)[0];
    if (!chosen) break;
    recent.unshift(chosen);
    if (recent.length > RECENT) recent.pop();
    placed++;
    yield chosen.work;
  }
}

export function prefix(order: Iterator<PlazaWork>) {
  const ranked: PlazaWork[] = [];
  return (limit: number): readonly PlazaWork[] => {
    while (ranked.length < limit) {
      const next = order.next();
      if (next.done) break;
      ranked.push(next.value);
    }
    return ranked.slice(0, limit);
  };
}
