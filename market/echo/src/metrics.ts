// 回声's numbers, with V0.2's definitions (sibian-os src/lib/echo.js and the
// tally of src/lib/ev.js), on pol's records. Pure: the same records give the
// same numbers. Days are calendar days in a zone `zone` minutes ahead of UTC
// (the viewer's: the compartment has no time zone database; the page counts
// days in the event's own zone, V0.2's lib/echo.js dayOf).

import type { EchoEvent, EchoHeard, EchoPoint, EchoSeats, EchoSummary, EchoWho } from "@pol/app-kit/views/echo";

const DAY = 86_400_000;

/** The wedges, left to right (V0.2 WEDGES). */
export const WEDGES = ["city", "posts", "notes", "video", "talk", "web"] as const;

const WEDGE_OF: Readonly<Record<string, string>> = {
  city: "city",
  weibo: "posts",
  x: "posts",
  bsky: "posts",
  masto: "posts",
  facebook: "posts",
  xhs: "notes",
  instagram: "notes",
  douyin: "video",
  tiktok: "video",
  bili: "video",
  youtube: "video",
  kuaishou: "video",
  wx: "talk",
  zhihu: "talk",
  toutiao: "talk",
  reddit: "talk",
  hn: "talk",
  news: "web",
  web: "web",
};

/** Platform to wedge; an unknown platform is a short post. */
export const wedgeOf = (pf: string): string => WEDGE_OF[pf] ?? "posts";

/** Ring: before, the day, days 1-3, days 4-7, after; a day not known goes outermost. */
export const rowOf = (day: number | null): number => (day === null ? 4 : day < 0 ? 0 : day === 0 ? 1 : day <= 3 ? 2 : day <= 7 ? 3 : 4);

/** Dot size by engagement: under a hundred, hundreds, thousands. */
export const sizeOf = (eng: number): "s" | "m" | "l" => (eng >= 1000 ? "l" : eng >= 100 ? "m" : "s");

/** Which day `at` is, the event's start day being day 0. */
export function dayOf(at: number, start: number, zone: number): number {
  const shift = zone * 60_000;
  return Math.floor((at + shift) / DAY) - Math.floor((start + shift) / DAY);
}

/** Who an echo counts as: the coordinator's verdict over the model's; "" when judged not about this event. */
export function whoOf(it: {
  readonly ai?: string | undefined;
  readonly human?: string | undefined;
  readonly own?: boolean | undefined;
  readonly org?: boolean | undefined;
}): EchoWho | "" {
  const v = it.human || it.ai;
  if (v === "n") return "";
  if (v !== "y") return "unsure";
  return it.own ? "own" : it.org ? "org" : "person";
}

/** An echo before it is placed: what the city's records or the echo service say of it. */
export type Heard = EchoHeard;

/** Every dot: each echo placed in its wedge, day, who and size; those judged not about the event left out. */
export function points(e: Pick<EchoEvent, "start">, city: readonly Heard[], heard: readonly Heard[], zone: number): EchoPoint[] {
  const out: EchoPoint[] = [];
  for (const it of [...city, ...heard]) {
    const who = it.city ? "city" : whoOf(it);
    if (who === "") continue;
    out.push({
      ...it,
      w: wedgeOf(it.city ? "city" : it.pf),
      day: it.at ? dayOf(it.at, e.start, zone) : null,
      who,
      size: sizeOf(it.eng ?? 0),
    });
  }
  return out;
}

/**
 * Who signed up and who came, each person once. V0.2's definitions on pol's
 * records: a sign-up counts when it was made before the start (sign-ups close
 * at the start); a check-in is one a host signed (pol's ev/seen, as the events
 * kind's checkedIn reads them), by scanning the person's code or by hand. The
 * rate's denominator is those signed up at the start; a walk-in is someone
 * checked in who had not signed up by then.
 */
export function seatsOf(
  start: number,
  joins: readonly { readonly by: string; readonly at: number }[],
  seen: readonly { readonly who: string; readonly how?: "scan" | "manual" | undefined }[],
  max = 60,
): EchoSeats {
  const registered = new Set(joins.filter((j) => j.at < start).map((j) => j.by));
  const came = new Set(seen.map((x) => x.who));
  const scan = new Set(seen.filter((x) => x.how === "scan").map((x) => x.who)).size;
  const people = new Set([...registered, ...came]);
  const walk = [...came].filter((who) => !registered.has(who)).length;
  const all = people.size;
  const base = {
    all,
    came: came.size,
    walk,
    scan,
    manual: came.size - scan,
    registered: registered.size,
    rate: registered.size > 0 ? (came.size - walk) / registered.size : null,
    absent: all - came.size,
  };
  if (all <= max) return { n: all, fill: came.size, ...base };
  return { n: max, fill: Math.round((came.size / all) * max), ...base };
}

/** The numbers, all counted, none estimated (V0.2 summary). */
export function summary(pts: readonly EchoPoint[]): EchoSummary {
  const out = pts.filter((p) => p.who === "person" || p.who === "org");
  const authors = new Set(out.map((p) => `${p.pf}:${p.author || p.id}`));
  const eng = out.reduce((n, p) => n + (p.eng ?? 0), 0);
  const seen = out.filter((p) => (p.views ?? 0) > 0);
  const views = seen.reduce((n, p) => n + (p.views ?? 0), 0);
  const orgs = [...new Set(out.filter((p) => p.who === "org").map((p) => p.author || p.pf))];
  const loudest = out.slice().sort((a, b) => (b.eng ?? 0) - (a.eng ?? 0))[0] ?? null;
  const byDay = new Map<number | null, number>();
  const byWedge = new Map<string, number>();
  for (const p of out) {
    byDay.set(p.day, (byDay.get(p.day) ?? 0) + 1);
    byWedge.set(p.w, (byWedge.get(p.w) ?? 0) + 1);
  }
  const peak = [...byDay].filter((x): x is [number, number] => x[0] !== null && x[0] >= 0).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  const top = [...byWedge].sort((a, b) => b[1] - a[1])[0];
  const city = pts.filter((p) => p.who === "city");
  const kind = (k: string): number => city.filter((p) => p.kind === k).length;
  return {
    authors: authors.size,
    items: out.length,
    eng,
    views,
    viewsN: seen.length,
    orgs,
    platforms: new Set(out.map((p) => p.pf)).size,
    week: out.length > 0 ? out.filter((p) => p.day !== null && p.day <= 7).length / out.length : 0,
    own: pts.filter((p) => p.who === "own").length,
    city: city.length,
    connects: kind("connect"),
    comments: kind("comment"),
    sets: kind("set"),
    unsure: pts.filter((p) => p.who === "unsure").length,
    share: eng > 0 && loudest ? (loudest.eng ?? 0) / eng : 0,
    loudest,
    peakDay: peak ? peak[0] : null,
    topWedge: top ? top[0] : null,
    upTo: Math.max(0, ...pts.map((p) => p.day ?? 0)),
  };
}

/** The numbers as of day 7: only what came by then (earlier included), so when it was heard does not matter. */
export const by7 = (pts: readonly EchoPoint[]): EchoSummary => summary(pts.filter((p) => p.day !== null && p.day <= 7));
