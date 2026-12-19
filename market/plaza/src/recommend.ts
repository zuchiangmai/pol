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
const FEATURE_MS = 30 * 24 * HOUR_MS;
const EVENT_MS = 14 * 24 * HOUR_MS;
const LOOKAHEAD = 64;
const OPENING = 40;
const BONUS = { recap: 16, article: 16, video: 8, photo: 0 };

const isReadingKind = (kind: PlazaWork["kind"] | undefined): boolean => kind === "recap" || kind === "article";

function opening(works: readonly PlazaWork[], newest: number, boosted: (work: PlazaWork) => boolean) {
  const first = new Set(works.slice(0, LOOKAHEAD));
  const events = new Set<string>();
  const formats = { recap: 32, article: 32, video: 32, photo: 1 };
  let stars = 0;
  for (const work of works) {
    const age = newest - work.at;
    if (age <= EVENT_MS && work.eventId && events.size < LOOKAHEAD && !events.has(work.eventId)) {
      events.add(work.eventId);
      first.add(work);
    }
    if (age <= FEATURE_MS && formats[work.kind] > 0) {
      formats[work.kind]--;
      first.add(work);
    }
    if (stars < 32 && boosted(work)) {
      stars++;
      first.add(work);
    }
    if (age > FEATURE_MS && stars === 32) break;
  }
  return first;
}

function entry(work: PlazaWork, newest: number, events: ReadonlyMap<string, ShowcaseEvent>, boosted: boolean) {
  const creators = new Set<string>();
  for (const credit of [work, ...(work.editions ?? [])]) {
    for (const person of credit.creator ?? []) if (person.did) creators.add(person.did);
  }
  const event = work.eventId ? events.get(work.eventId) : undefined;
  const age = newest - work.at;
  const base = 40 * 2 ** (-age / (72 * HOUR_MS)) + BONUS[work.kind] + (boosted ? 16 : 0);
  return { work, creators: [...creators], event, base, age };
}

type Entry = ReturnType<typeof entry>;

function counts(items: readonly (string | undefined)[]) {
  const result = new Map<string, number>();
  for (const key of items) if (key) result.set(key, (result.get(key) ?? 0) + 1);
  return result;
}

function eventPriority(context: readonly Entry[]) {
  const last = context[0]?.work.eventId;
  const events = counts(context.map(({ work }) => work.eventId));
  const tags = counts(context.flatMap(({ event }) => event?.tags ?? []));
  const scores = new Map<string, number>();
  return ({ work, event }: Entry) => {
    const id = work.eventId;
    if (!id) return 16;
    const known = scores.get(id);
    if (known !== undefined) return known;
    const frequency = events.get(id) ?? 0;
    const topics = event?.tags;
    const novelty = topics?.length ? topics.reduce((n, t) => n + 2 ** -(tags.get(t) ?? 0), 0) / topics.length : 0.5;
    let score = 24 * 2 ** -frequency + 8 * novelty;
    if (event?.pinned && !frequency) score += 4;
    if (id === last) score -= 20;
    scores.set(id, score);
    return score;
  };
}

function choose(pool: ReadonlySet<Entry>, recent: readonly Entry[], placed: number) {
  const last = recent[0]?.work;
  const context = recent.slice(0, 10);
  const eventScore = eventPriority(context);
  const authors = counts(context.flatMap(({ creators }) => creators));
  const covers = new Set(recent.map(({ work }) => work.cover?.cid));
  const kinds = counts(recent.slice(0, 6).map(({ work }) => work.kind));
  const pause = isReadingKind(last?.kind) || recent.slice(0, 4).filter(({ work }) => isReadingKind(work.kind)).length >= 2;
  const hasReading = kinds.has("recap") || kinds.has("article");
  const target = placed === 2 && !hasReading ? "reading" : placed === 4 && !kinds.has("video") ? "video" : undefined;
  let best: Entry | undefined;
  let high = -Infinity;
  let tier = -1;
  for (const item of pool) {
    const { work, creators } = item;
    const repeat = work.cover && covers.has(work.cover.cid);
    const targetMatch = (target === "reading" ? isReadingKind(work.kind) : target === work.kind) && item.age <= FEATURE_MS;
    const priority = repeat ? 0 : targetMatch ? 3 : pause && isReadingKind(work.kind) ? 1 : 2;
    if (priority < tier) continue;
    let repeated = 0;
    for (const did of creators) repeated = Math.max(repeated, authors.get(did) ?? 0);
    const score = item.base + eventScore(item) - 3 * (kinds.get(work.kind) ?? 0) - 6 * repeated;
    if (priority > tier || score > high || (score === high && best && work.at > best.work.at)) {
      best = item;
      tier = priority;
      high = score;
    }
  }
  return best;
}

export function* recommend(
  works: readonly PlazaWork[],
  events: readonly ShowcaseEvent[],
  heldStars?: ReadonlySet<string>,
): Generator<PlazaWork, void> {
  const newest = works[0];
  if (!newest) return;
  yield newest;
  const byId = new Map(events.map((event) => [event.id, event]));
  const boosted = (work: PlazaWork) => heldStars?.has(work.id) ?? Boolean(work.starred);
  const first = opening(works, newest.at, boosted);
  const candidate = (work: PlazaWork) => entry(work, newest.at, byId, boosted(work));
  const pool = new Set<Entry>();
  for (const work of first) if (work !== newest) pool.add(candidate(work));
  const recent = [candidate(newest)];
  let cursor = LOOKAHEAD;
  let placed = 1;
  while (pool.size || cursor < works.length) {
    if (placed >= OPENING || pool.size === 0) {
      while (cursor < works.length && pool.size < LOOKAHEAD) {
        const next = works[cursor++];
        if (next && !first.has(next)) pool.add(candidate(next));
      }
    }
    const chosen = choose(pool, recent, placed);
    if (!chosen) break;
    pool.delete(chosen);
    recent.unshift(chosen);
    if (recent.length > 24) recent.pop();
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
