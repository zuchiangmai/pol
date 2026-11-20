// Where 回声 listens and how many calls each place takes (V0.2's
// server/echo.py SOURCES), for the sheet that starts a count: the order on the
// page, each place's calls (pages × terms used; the web and news one each),
// and which key each needs. In three groups: Chinese platforms, international
// ones, the web. Hacker News, Bluesky and Mastodon have public interfaces:
// no key, no fee.

import type { EchoEvent } from "../../model.ts";

export const GROUPS: readonly (readonly ["cn" | "intl" | "web", readonly string[]])[] = [
  ["cn", ["xhs", "weibo", "wx", "bili", "zhihu", "douyin", "toutiao", "kuaishou", "news"]],
  ["intl", ["x", "youtube", "tiktok", "instagram", "facebook", "reddit", "hn", "bsky", "masto"]],
  ["web", ["web", "bocha", "cfweb"]],
];
export const SOURCES: readonly string[] = GROUPS.flatMap(([, ks]) => ks);
const CALLS: Readonly<Record<string, readonly [number, number]>> = {
  xhs: [2, 2],
  weibo: [2, 3],
  wx: [1, 2],
  web: [1, 0],
  bocha: [1, 4],
  cfweb: [1, 4],
  bili: [1, 2],
  zhihu: [1, 2],
  douyin: [1, 2],
  toutiao: [1, 1],
  x: [1, 2],
  kuaishou: [1, 1],
  news: [1, 0],
  youtube: [1, 2],
  tiktok: [1, 2],
  instagram: [1, 2],
  facebook: [1, 2],
  reddit: [1, 2],
  hn: [1, 3],
  bsky: [1, 3],
  masto: [1, 2],
};
export const FREE: ReadonlySet<string> = new Set(["hn", "bsky", "masto"]);
const CJK = /[\u3400-\u9fff]/;
/** Where by default: an event with Chinese in its name, the Chinese platforms with X and the free three; otherwise the international ones. The web always. */
export const onFor = (e: EchoEvent): string[] =>
  [
    ...(CJK.test(e.title || "")
      ? ["xhs", "weibo", "wx", "bili", "zhihu", "douyin", "toutiao", "x", "hn", "bsky", "masto"]
      : (GROUPS[1]?.[1] ?? [])),
  ].concat(["web", "bocha", "cfweb"]);
/** The platforms reached through Just One API. */
export const JOA: ReadonlySet<string> = new Set([
  "xhs",
  "weibo",
  "wx",
  "bili",
  "zhihu",
  "douyin",
  "toutiao",
  "x",
  "kuaishou",
  "news",
  "youtube",
  "tiktok",
  "instagram",
  "facebook",
  "reddit",
]);
/** How many calls a place takes for `terms` terms; 博查 and Cloudflare one for each web query (the terms when there are none). */
export const callsOf = (s: string, terms: number, queries = 0): number => {
  const [pages, used] = CALLS[s] ?? [1, 0];
  return s === "bocha" || s === "cfweb" ? Math.min(used, queries || terms) : used ? pages * Math.min(used, terms) : 1;
};
/** The key each web place needs; every other platform needs Just One API's. */
export const KEY_OF: Readonly<Record<string, string>> = { web: "openrouter", bocha: "bocha", cfweb: "cloudflare" };
