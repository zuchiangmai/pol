// @ts-check
/* 睡眠：从样本算出每一夜，从每一夜算出指数；分享出去的那一条长什么样、城里的分享和评论怎么归拢。
   不碰 DOM、不碰存储，导入的 worker、应用、测试用的都是这一份。

   样本 { s, e, k, src, off }：开始、结束（毫秒），k 是哪一种（bed 在床上、awake 醒着、asleep 睡着了但没分阶段、
   light 浅睡（苹果叫核心）、deep 深睡、rem 快速眼动、out 下了床），src 是哪个来源（苹果健康的 sourceName、Health Connect 的应用），
   off 是记录时的时区（分钟）。

   一夜 { day, s, e, off, src, asleep, awake, light, deep, rem, eff, mid, segs }：day 是醒来那天的本地日期，
   分钟数都是整数，eff 是睡着的时间占在床上的多少（算不出来是 null），mid 是睡着那一段的正中间离醒来那天 0 点多少分钟（前一天夜里是负的），
   segs 是 [离入睡多少分钟, 多长, 0 醒 1 浅 2 深 3 快速眼动]，画一夜的阶段用。

   指数的规则公开、在本机算：时长占一半、规律（和前几夜的正中间差多少）占三成、连续（醒着的时间少不少）占两成；
   算不出来的那一项不算，按剩下的折算。深睡、快速眼动各家手表量法不一样，不进指数，只在本机画出来看。 */

const MIN = 60000, DAY = 86400000;
const SLEEPING = new Set(["asleep", "light", "deep", "rem"]);
const CODE = { awake: 0, asleep: 1, light: 1, deep: 2, rem: 3 };
/* 两个样本之间空了这么久，就算两段睡眠 */
const GAP = 90 * MIN;

/** @typedef {{ s: number, e: number, k: string, src: string, off: number }} Sample */
/** @typedef {{ day: string, s: number, e: number, off: number, src: string, asleep: number, awake: number, light: number, deep: number, rem: number, eff: number | null, mid: number, segs: number[][] }} Night */

/** 本地日期：YYYY-MM-DD @param {number} t @param {number} off */
export const dayOf = (t, off) => new Date(t + off * MIN).toISOString().slice(0, 10);
/** 日期往前后挪几天 @param {string} day @param {number} n */
export const shift = (day, n) => new Date(Date.parse(day + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);

/** 几段时间合在一起有多长（重叠的只算一次），毫秒 @param {number[][]} spans */
function union(spans) {
  const xs = spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0, a = -Infinity, b = -Infinity;
  for (const [s, e] of xs) {
    if (s > b) { if (b > a) total += b - a; a = s; b = e; } else if (e > b) b = e;
  }
  if (b > a) total += b - a;
  return total;
}

/** 样本按来源分开，每个来源里按空档切成一段一段 @param {Sample[]} samples */
function sessions(samples) {
  /** @type {Map<string, Sample[]>} */
  const bySrc = new Map();
  for (const x of samples) {
    if (!(x.e > x.s) || x.k === "out") continue;
    const list = bySrc.get(x.src) || [];
    list.push(x);
    bySrc.set(x.src, list);
  }
  /** @type {{ src: string, xs: Sample[] }[]} */
  const out = [];
  for (const [src, list] of bySrc) {
    list.sort((a, b) => a.s - b.s || a.e - b.e);
    /** @type {Sample[]} */
    let cur = [];
    let end = -Infinity;
    for (const x of list) {
      if (cur.length && x.s > end + GAP) { out.push({ src, xs: cur }); cur = []; }
      cur.push(x);
      end = cur.length === 1 ? x.e : Math.max(end, x.e);
    }
    if (cur.length) out.push({ src, xs: cur });
  }
  return out;
}

/** 一段睡眠算成一夜；睡着的不到一小时（打个盹）不算 @param {string} src @param {Sample[]} xs @returns {Night | null} */
function nightOf(src, xs) {
  const sleep = xs.filter((x) => SLEEPING.has(x.k));
  if (!sleep.length) return null;
  const asleepMs = union(sleep.map((x) => [x.s, x.e]));
  if (asleepMs < 60 * MIN) return null;
  const first = Math.min(...sleep.map((x) => x.s)), last = Math.max(...sleep.map((x) => x.e));
  const lastX = sleep.reduce((a, b) => (b.e > a.e ? b : a));
  const off = lastX.off;
  const day = dayOf(last, off);
  const minutes = (/** @type {string} */ k) => Math.round(union(xs.filter((x) => x.k === k).map((x) => [x.s, x.e])) / MIN);
  const staged = sleep.some((x) => x.k !== "asleep");
  const awakeMs = union(xs.filter((x) => x.k === "awake" && x.e > first && x.s < last).map((x) => [Math.max(x.s, first), Math.min(x.e, last)]));
  const bedMs = union(xs.filter((x) => x.k === "bed").map((x) => [x.s, x.e]));
  const asleep = Math.round(asleepMs / MIN), awake = Math.round(awakeMs / MIN);
  /* 连续：有醒着的记录（或者分了阶段，没有醒着就是一直睡着）就用它；只有在床上的时间就拿睡着的比在床上的 */
  const eff = awakeMs > 0 || staged ? asleepMs / (asleepMs + awakeMs) : bedMs > 0 ? Math.min(1, asleepMs / Math.max(bedMs, asleepMs)) : null;
  const midnight = Date.parse(day + "T00:00:00Z");
  const mid = Math.round(((first + last) / 2 + off * MIN - midnight) / MIN);
  /* 阶段：按时间排好，同一种连着的合成一段，只留睡着和醒着 */
  /** @type {number[][]} */
  const segs = [];
  for (const x of xs.filter((y) => y.k in CODE && y.e > first && y.s < last).sort((a, b) => a.s - b.s)) {
    const code = CODE[/** @type {keyof typeof CODE} */ (x.k)];
    const at = Math.max(0, Math.round((x.s - first) / MIN)), len = Math.round((Math.min(x.e, last) - Math.max(x.s, first)) / MIN);
    if (len <= 0) continue;
    const prev = segs[segs.length - 1];
    if (prev && prev[2] === code && at <= prev[0] + prev[1] + 1) prev[1] = Math.max(prev[1], at + len - prev[0]);
    else if (prev && at < prev[0] + prev[1]) { if (code !== 1) segs.push([at, len, code]); }
    else segs.push([at, len, code]);
  }
  return {
    day, s: first, e: last, off, src,
    asleep, awake, light: minutes("light"), deep: minutes("deep"), rem: minutes("rem"),
    eff: eff === null ? null : Math.round(eff * 1000) / 1000, mid, segs,
  };
}

/** 全部样本 → 每天一夜。同一天有几段、几个来源的，挑睡得最长的那一段；分了阶段的来源优先 @param {Sample[]} samples @returns {Map<string, Night>} */
export function nightsOf(samples) {
  /** @type {Map<string, Night>} */
  const best = new Map();
  const rank = (/** @type {Night} */ n) => (n.deep + n.rem > 0 ? 1e6 : 0) + n.asleep;
  for (const { src, xs } of sessions(samples)) {
    const n = nightOf(src, xs);
    if (!n) continue;
    const had = best.get(n.day);
    if (!had || rank(n) > rank(had)) best.set(n.day, n);
  }
  return best;
}

/* ---------- 指数 ---------- */

/** 时长：7 到 9 小时满分，少了往 4 小时降到 0，多了每小时扣 25 @param {number} minutes */
export function durationScore(minutes) {
  const h = minutes / 60;
  if (h >= 7 && h <= 9) return 100;
  return h < 7 ? Math.max(0, ((h - 4) / 3) * 100) : Math.max(0, 100 - (h - 9) * 25);
}
/** 规律：睡眠的正中间和前几夜的（中位数）差半小时以内满分，差两个半小时是 0 @param {number} diff 分钟 */
export const regularScore = (diff) => (diff <= 30 ? 100 : Math.max(0, 100 - (diff - 30) / 1.2));
/** 连续：睡着的占 90% 以上满分，70% 是 0 @param {number | null} eff */
export const continuityScore = (eff) => (eff === null ? null : eff >= 0.9 ? 100 : Math.max(0, ((eff - 0.7) / 0.2) * 100));
export const WEIGHTS = { duration: 0.5, regular: 0.3, continuity: 0.2 };

const median = (/** @type {number[]} */ xs) => { const a = xs.slice().sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };

/** 一夜的指数：和它前面十天里的几夜比规律（不到三夜不算规律） @param {Night} n @param {Map<string, Night>} all */
export function scoreOf(n, all) {
  const before = [];
  for (let i = 1; i <= 10 && before.length < 7; i++) { const p = all.get(shift(n.day, -i)); if (p) before.push(p.mid); }
  const parts = {
    duration: durationScore(n.asleep),
    regular: before.length >= 3 ? regularScore(Math.abs(n.mid - median(before))) : null,
    continuity: continuityScore(n.eff),
  };
  let sum = 0, w = 0;
  for (const [k, v] of Object.entries(parts)) if (v !== null) { sum += v * WEIGHTS[/** @type {keyof typeof WEIGHTS} */ (k)]; w += WEIGHTS[/** @type {keyof typeof WEIGHTS} */ (k)]; }
  const round = (/** @type {number | null} */ v) => (v === null ? null : Math.round(v));
  return { score: Math.round(sum / w), duration: Math.round(parts.duration), regular: round(parts.regular), continuity: round(parts.continuity) };
}

/** 到 end 为止的七天：有三夜以上才算 @param {Map<string, Night>} all @param {string} end */
export function weekOf(all, end) {
  const ns = [];
  for (let i = 0; i < 7; i++) { const n = all.get(shift(end, -i)); if (n) ns.push(n); }
  if (ns.length < 3) return null;
  const scores = ns.map((n) => scoreOf(n, all));
  const regs = scores.map((s) => s.regular).filter((v) => v !== null);
  return {
    end, nights: ns.length,
    score: Math.round(scores.reduce((a, s) => a + s.score, 0) / ns.length),
    hours: Math.round(ns.reduce((a, n) => a + n.asleep, 0) / ns.length / 6) / 10,
    /* pol: the same mean in whole minutes, written as a night's length is */
    asleep: Math.round(ns.reduce((a, n) => a + n.asleep, 0) / ns.length),
    regular: regs.length ? Math.round(regs.reduce((a, v) => a + /** @type {number} */ (v), 0) / regs.length) : null,
  };
}

/* ---------- 分享出去的那一条：只有这几样，服务器（server/city.py 的 sleep_ok）按同一份白名单收 ---------- */

export const SHARE_KEYS = ["span", "day", "score", "hours", "regular", "nights"];
export const SAY_MAX = 280;

/** 一夜或一周 → 分享的内容；时长取到半小时 @param {"night" | "week"} span @param {Map<string, Night>} all @param {string} day */
export function shareBody(span, all, day) {
  const half = (/** @type {number} */ h) => Math.round(h * 2) / 2;
  if (span === "night") {
    const n = all.get(day);
    if (!n) return null;
    const s = scoreOf(n, all);
    return { span, day, score: s.score, hours: half(n.asleep / 60), ...(s.regular !== null ? { regular: s.regular } : {}) };
  }
  const w = weekOf(all, day);
  if (!w) return null;
  return { span, day, score: w.score, hours: half(w.hours), nights: w.nights, ...(w.regular !== null ? { regular: w.regular } : {}) };
}

/** 收到的分享合不合规矩（和服务器一样的白名单） @param {any} b */
export function shareOk(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return false;
  if (Object.keys(b).some((k) => !SHARE_KEYS.includes(k))) return false;
  const int = (/** @type {any} */ v, /** @type {number} */ lo, /** @type {number} */ hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (b.span !== "night" && b.span !== "week") return false;
  if (typeof b.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(b.day)) return false;
  if (!int(b.score, 0, 100)) return false;
  if (typeof b.hours !== "number" || !(b.hours >= 0 && b.hours <= 24) || b.hours * 2 !== Math.round(b.hours * 2)) return false;
  if ("regular" in b && !int(b.regular, 0, 100)) return false;
  if ("nights" in b && (b.span !== "week" || !int(b.nights, 1, 7))) return false;
  return true;
}

/* ---------- 城里的分享和评论 ---------- */

/** @typedef {{ id: string, type: string, by: string, links: string[], body: any, at: number }} Rec */

/** 一座城里的分享：新的在前；同一个人同一段（昨晚、这一周）分享了几次只留最新的；撤下的不算 @param {(t: string) => Rec[]} query @param {string} city */
export function feedOf(query, city) {
  const here = (/** @type {Rec} */ r) => r.links[0] === city;
  const off = new Set(query("sleep/off").filter(here).map((r) => r.by + ":" + r.links[1]));
  const gone = (/** @type {Rec} */ r) => off.has(r.by + ":" + r.id);
  /** @type {Map<string, Rec>} */
  const latest = new Map();
  for (const r of query("sleep/share")) {
    if (!here(r) || gone(r) || !shareOk(r.body)) continue;
    const k = r.by + ":" + r.body.span + ":" + r.body.day;
    const had = latest.get(k);
    if (!had || r.at > had.at) latest.set(k, r);
  }
  /** @type {Map<string, Rec[]>} */
  const says = new Map();
  for (const r of query("sleep/say")) {
    if (!here(r) || gone(r) || typeof r.body?.text !== "string" || !r.body.text.trim()) continue;
    const list = says.get(r.links[1]) || [];
    list.push(r);
    says.set(r.links[1], list);
  }
  for (const list of says.values()) list.sort((a, b) => a.at - b.at);
  const shares = [...latest.values()].sort((a, b) => b.at - a.at).map((r) => ({ ...r, says: says.get(r.id) || [] }));
  return shares;
}
