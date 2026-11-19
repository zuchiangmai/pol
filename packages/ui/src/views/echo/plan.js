/* 回声去哪听、每一处打几次（和 server/echo.py 的 SOURCES 一样）。统计的那张纸（view.jsx）和能力 echo.listen（index.js）都用 */
/* 去哪听：页面上的次序、每一处最多打几次（和 server/echo.py 的 SOURCES 一样：页数 × 用几个词；网页、新闻一处一次） */
/* 分三组：中文平台、国际平台、网页。国际平台里 Hacker News、Bluesky、Mastodon 用公开接口，不用钥匙、不花钱 */
export const GROUPS = [["cn", ["xhs", "weibo", "wx", "bili", "zhihu", "douyin", "toutiao", "kuaishou", "news"]],
  ["intl", ["x", "youtube", "tiktok", "instagram", "facebook", "reddit", "hn", "bsky", "masto"]], ["web", ["web", "bocha", "cfweb"]]];
export const SOURCES = GROUPS.flatMap(([, ks]) => ks);
export const CALLS = { xhs: [2, 2], weibo: [2, 3], wx: [1, 2], web: [1, 0], bocha: [1, 4], cfweb: [1, 4], bili: [1, 2], zhihu: [1, 2], douyin: [1, 2], toutiao: [1, 1], x: [1, 2], kuaishou: [1, 1], news: [1, 0],
  youtube: [1, 2], tiktok: [1, 2], instagram: [1, 2], facebook: [1, 2], reddit: [1, 2], hn: [1, 3], bsky: [1, 3], masto: [1, 2] };
export const FREE = new Set(["hn", "bsky", "masto"]);
/* 默认去哪：名字里有中文的，中文平台加上 X 和不花钱的几处；没有中文的，国际平台。网页都去 */
export const CJK = /[\u3400-\u9fff]/;
export const onFor = (e) => (CJK.test(e.title || "") ? ["xhs", "weibo", "wx", "bili", "zhihu", "douyin", "toutiao", "x", "hn", "bsky", "masto"] : GROUPS[1][1]).concat(["web", "bocha", "cfweb"]);
export const JOA = new Set(["xhs", "weibo", "wx", "bili", "zhihu", "douyin", "toutiao", "x", "kuaishou", "news", "youtube", "tiktok", "instagram", "facebook", "reddit"]);
/* 网页的博查、Cloudflare 一条检索词打一次（没有检索计划就按关键词） */
export const callsOf = (s, terms, queries = 0) => (s === "bocha" || s === "cfweb" ? Math.min(CALLS[s][1], queries || terms) : CALLS[s][1] ? CALLS[s][0] * Math.min(CALLS[s][1], terms) : 1);
export const KEY_OF = { web: "openrouter", bocha: "bocha", cfweb: "cloudflare" };

/* 一份默认的统计计划：关键词、去哪听、大约打几次、大约花多少（元）。prices 是服务器给的每一处单价，keys 是城配了哪几样密钥 */
export function defaultPlan(e, terms, { keys = {}, prices = {}, perEvent = 40 } = {}) {
  const avail = (k) => FREE.has(k) || !!keys[KEY_OF[k] || "justoneapi"];
  const sources = onFor(e).filter(avail);
  const per = (k) => callsOf(k, terms.length, 0);
  const all = sources.reduce((n, k) => n + per(k), 0), calls = Math.min(perEvent, all);
  const fee = (all ? Math.min(1, calls / all) : 0) * sources.reduce((n, k) => n + per(k) * (prices[k] ?? 0.2), 0) + (keys.deepseek ? 0.3 : 0);
  return { plan: { terms, accounts: [], links: [...new Set((e.about || "").match(/https?:\/\/[^\s<>"'，。、）)]+/g) || [])].slice(0, 6), queries: [], sources }, calls, fee };
}

/* 这一次要用城的哪几把钥匙（和 server/echo.py 的 keys_needed 一样）：DeepSeek 写检索计划、判定；社交平台用 Just One API；
   网页的三处各用 OpenRouter、博查、Cloudflare。没配的那几把由 os.city.key 的 on 说，不在这里管 */
export const keysNeeded = (sources) => ["deepseek", ...(sources.some((k) => JOA.has(k)) ? ["justoneapi"] : []),
  ...Object.entries(KEY_OF).filter(([s]) => sources.includes(s)).map(([, k]) => k)];
