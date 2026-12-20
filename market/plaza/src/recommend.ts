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

const HOUR_MS = 3_600_000;
const BURST_WINDOW_MS = 12 * HOUR_MS;
const STAR_WINDOW_MS = 24 * HOUR_MS;
const SAME_LAST_EVENT_PENALTY_MS = 6 * HOUR_MS;
const REPEAT_EVENT_PENALTY_MS = 4 * HOUR_MS;
const REPEAT_CREATOR_PENALTY_MS = 2 * HOUR_MS;
const REPEAT_COVER_PENALTY_MS = 12 * HOUR_MS;
const LOOKAHEAD = 64;
const MAX_STARS = 32;
const MIN_POOL_VARIETY = 12;
const MAX_BURST_SCAN = 1_024;

const isReadingKind = (kind: PlazaWork["kind"]): boolean => kind === "recap" || kind === "article";

interface Entry {
  readonly work: PlazaWork;
  readonly index: number;
  readonly creators: readonly string[];
  readonly reading: boolean;
  readonly boosted: boolean;
}

function toEntry(work: PlazaWork, index: number, boosted: boolean): Entry {
  const creators = new Set<string>();
  for (const credit of [work, ...(work.editions ?? [])]) {
    for (const person of credit.creator ?? []) if (person.did) creators.add(person.did);
  }
  return { work, index, creators: [...creators], reading: isReadingKind(work.kind), boosted };
}

function counts(items: readonly (string | undefined)[]) {
  const result = new Map<string, number>();
  for (const key of items) if (key) result.set(key, (result.get(key) ?? 0) + 1);
  return result;
}

function groupKeyOf(work: PlazaWork): string {
  if (work.eventId) return `ev:${work.eventId}`;
  const did = work.creator?.[0]?.did;
  return did ? `by:${did}` : `kind:${work.kind}`;
}

function poolVariety(pool: ReadonlySet<Entry>): number {
  const keys = new Set<string>();
  for (const { work } of pool) {
    keys.add(work.eventId ?? work.id);
    if (keys.size >= MIN_POOL_VARIETY) break;
  }
  return keys.size;
}

function choose(pool: ReadonlySet<Entry>, recent: readonly Entry[], newestAt: number): Entry | undefined {
  let frontier = -Infinity;
  for (const { work } of pool) if (work.at > frontier) frontier = work.at;
  if (!Number.isFinite(frontier)) return undefined;

  const context = recent.slice(0, 8);
  const lastEvent = context[0]?.work.eventId;
  const events = counts(context.map(({ work }) => work.eventId));
  const authors = counts(context.flatMap(({ creators }) => creators));
  const covers = new Set<string>();
  for (const { work } of recent) if (work.cover?.cid) covers.add(work.cover.cid);

  let best: Entry | undefined;
  let bestTier = -1;
  let bestScore = -Infinity;

  for (const item of pool) {
    const { work, creators, reading, boosted } = item;
    const recentStar = boosted && newestAt - work.at <= STAR_WINDOW_MS;
    const inWindow = frontier - work.at <= BURST_WINDOW_MS;
    const tier = recentStar ? 2 : inWindow ? 1 : 0;
    if (tier < bestTier) continue;

    let penaltyMs = 0;
    if (!reading) {
      if (work.cover?.cid && covers.has(work.cover.cid)) penaltyMs += REPEAT_COVER_PENALTY_MS;
      if (work.eventId) {
        const freq = events.get(work.eventId) ?? 0;
        penaltyMs += freq * REPEAT_EVENT_PENALTY_MS;
        if (work.eventId === lastEvent) penaltyMs += SAME_LAST_EVENT_PENALTY_MS;
      }
      let repeated = 0;
      for (const did of creators) repeated = Math.max(repeated, authors.get(did) ?? 0);
      penaltyMs += repeated * REPEAT_CREATOR_PENALTY_MS;
    }

    const score = work.at - penaltyMs;
    const better =
      tier > bestTier ||
      score > bestScore ||
      (score === bestScore && best !== undefined && (work.at > best.work.at || (work.at === best.work.at && item.index < best.index)));
    if (better) {
      best = item;
      bestTier = tier;
      bestScore = score;
    }
  }
  return best;
}

export function* recommend(
  works: readonly PlazaWork[],
  _events: readonly ShowcaseEvent[],
  heldStars?: ReadonlySet<string>,
): Generator<PlazaWork, void> {
  const newest = works[0];
  if (!newest) return;
  yield newest;

  const boosted = (work: PlazaWork): boolean => heldStars?.has(work.id) ?? Boolean(work.starred);
  const seen = new Set<PlazaWork>([newest]);
  const pool = new Set<Entry>();
  const add = (work: PlazaWork, index: number): void => {
    if (seen.has(work)) return;
    seen.add(work);
    pool.add(toEntry(work, index, boosted(work)));
  };

  let stars = 0;
  for (let i = 1; i < works.length && stars < MAX_STARS; i++) {
    const work = works[i];
    if (!work) continue;
    if (newest.at - work.at > STAR_WINDOW_MS) break;
    if (boosted(work)) {
      stars++;
      add(work, i);
    }
  }

  const recent: Entry[] = [toEntry(newest, 0, boosted(newest))];
  let cursor = 1;
  let scout = 1;

  while (pool.size > 0 || cursor < works.length) {
    while (cursor < works.length && pool.size < LOOKAHEAD) {
      const next = works[cursor];
      if (next) add(next, cursor);
      cursor++;
    }
    if (cursor < works.length && poolVariety(pool) < MIN_POOL_VARIETY) {
      let frontier = -Infinity;
      for (const { work } of pool) if (work.at > frontier) frontier = work.at;
      const groups = new Set<string>();
      for (const { work } of pool) groups.add(groupKeyOf(work));
      if (scout < cursor) scout = cursor;
      const limit = Math.min(works.length, cursor + MAX_BURST_SCAN);
      while (scout < limit) {
        const cand = works[scout];
        if (!cand) {
          scout++;
          continue;
        }
        if (frontier - cand.at > BURST_WINDOW_MS) break;
        if (isReadingKind(cand.kind)) {
          add(cand, scout);
        } else {
          const group = groupKeyOf(cand);
          if (!groups.has(group)) {
            groups.add(group);
            add(cand, scout);
          }
        }
        scout++;
      }
    }
    const chosen = choose(pool, recent, newest.at);
    if (!chosen) break;
    pool.delete(chosen);
    recent.unshift(chosen);
    if (recent.length > 24) recent.pop();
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
