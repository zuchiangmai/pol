import type { EchoContentItem } from "../../model.ts";
import type { EchoMetricTab, EchoRangeKey } from "../store.ts";

type Entry = { readonly post: EchoContentItem; readonly value: number };

export interface DayTotal {
  readonly at: number;
  readonly total: number | undefined;
  readonly parts: ReadonlyMap<string, number>;
  readonly partial: boolean;
  readonly entries: readonly Entry[];
}

const DAY = 86_400_000;
const midnight = (at: number) => Math.floor(at / DAY) * DAY;
const valid = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n) && n >= 0;

function publishedValue(post: EchoContentItem, metric: EchoMetricTab) {
  switch (metric) {
    case "views":
      return post.views;
    case "saves":
      return post.saves;
    case "feedback":
      return post.lowSample ? undefined : post.sentiment.total;
    case "posts":
      return 1;
  }
}

function closingViews(post: EchoContentItem, from: number, now: number) {
  const closing = new Map<number, { at: number; views: number }>();
  for (const snap of post.snaps) {
    if (snap.viewAt === null || !valid(snap.views)) continue;
    const at = snap.viewAt ?? snap.at;
    if (!valid(at) || at > now || at < from - DAY) continue;
    const day = midnight(at);
    if (at >= (closing.get(day)?.at ?? 0)) closing.set(day, { at, views: snap.views });
  }
  return closing;
}

export function dailySeries(
  posts: readonly EchoContentItem[],
  range: EchoRangeKey,
  metric: EchoMetricTab,
  increments: boolean,
  now: number,
): readonly DayTotal[] {
  const growth = increments && metric === "views";
  const end = midnight(now);
  let from = end - (range === "7d" ? 6 : range === "30d" ? 29 : 0) * DAY;
  if (range === "all") {
    for (const post of posts) {
      if (valid(post.at)) from = Math.min(from, midnight(post.at));
      else if (growth) {
        for (const at of closingViews(post, 0, now).keys()) from = Math.min(from, at);
      }
    }
  }

  const days = Array.from({ length: (end - from) / DAY + 1 }, (_, index) => ({
    at: from + index * DAY,
    expected: 0,
    sum: 0,
    parts: new Map<string, number>(),
    entries: [] as Entry[],
  }));
  const row = (at: number) => days[(at - from) / DAY];
  const add = (at: number, post: EchoContentItem, value: number | undefined) => {
    const day = row(at);
    if (!day || !valid(value)) return;
    day.sum += value;
    day.parts.set(post.pf, (day.parts.get(post.pf) ?? 0) + value);
    day.entries.push({ post, value });
  };

  for (const post of posts) {
    if (post.at !== undefined && (!valid(post.at) || post.at > now)) continue;
    const published = post.at === undefined ? undefined : midnight(post.at);
    if (!growth) {
      if (published === undefined || published < from) continue;
      const day = row(published);
      if (day) day.expected++;
      add(published, post, publishedValue(post, metric));
      continue;
    }
    const closing = closingViews(post, from, now);
    let earliest = Infinity;
    for (const [at, { views }] of closing) {
      earliest = Math.min(earliest, at);
      if (at < from || (published !== undefined && at < published)) continue;
      const before = at === published && !post.inferredAt ? 0 : closing.get(at - DAY)?.views;
      if (before !== undefined) add(at, post, views - before);
    }
    const first = row(Math.max(from, published ?? earliest));
    if (first) first.expected++;
  }

  const measured = metric === "posts" || days.some((day) => day.entries.length > 0);
  let expected = 0;
  return days.map((day) => {
    expected = growth ? expected + day.expected : day.expected;
    const empty = !growth && expected === 0 && measured;
    return {
      at: day.at,
      total: day.entries.length || empty ? day.sum : undefined,
      parts: day.parts,
      partial: day.entries.length < expected,
      entries: day.entries.sort((a, b) => b.value - a.value),
    };
  });
}
