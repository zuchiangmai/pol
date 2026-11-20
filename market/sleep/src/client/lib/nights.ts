/* 睡眠：从导出里读出的样本算出每一夜（V0.2 的算法）。不碰 DOM、不碰存储，导入的 worker 和测试用的都是这一份。

   样本 { s, e, k, src, off }：开始、结束（毫秒），k 是哪一种（bed 在床上、awake 醒着、asleep 睡着了但没分阶段、
   light 浅睡（苹果叫核心）、deep 深睡、rem 快速眼动、out 下了床），src 是哪个来源（苹果健康的 sourceName、Health Connect 的应用），
   off 是记录时的时区（分钟）。

   一夜（model.ts 的 SleepNight）：day 是醒来那天的本地日期，分钟数都是整数，eff 是睡着的时间占在床上的多少（算不出来是 null），
   mid 是睡着那一段的正中间离醒来那天 0 点多少分钟（前一天夜里是负的），segs 是 [离入睡多少分钟, 多长, 0 醒 1 浅 2 深 3 快速眼动]，
   画一夜的阶段用。指数在应用那一面算（score.ts）。 */

import type { SleepNight } from "../../model.ts";

/** What a sample says the person was doing. */
export type SampleKind = "bed" | "awake" | "asleep" | "light" | "deep" | "rem" | "out";

export interface Sample {
  readonly s: number;
  readonly e: number;
  readonly k: SampleKind;
  readonly src: string;
  readonly off: number;
}

const MIN = 60000;
const SLEEPING = new Set<SampleKind>(["asleep", "light", "deep", "rem"]);
const CODE: Partial<Record<SampleKind, number>> = { awake: 0, asleep: 1, light: 1, deep: 2, rem: 3 };
/* 两个样本之间空了这么久，就算两段睡眠 */
const GAP = 90 * MIN;

/** 本地日期：YYYY-MM-DD */
const dayOf = (t: number, off: number): string => new Date(t + off * MIN).toISOString().slice(0, 10);

/** 几段时间合在一起有多长（重叠的只算一次），毫秒 */
function union(spans: readonly (readonly [number, number])[]): number {
  const xs = spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0;
  let a = Number.NEGATIVE_INFINITY;
  let b = Number.NEGATIVE_INFINITY;
  for (const [s, e] of xs) {
    if (s > b) {
      if (b > a) total += b - a;
      a = s;
      b = e;
    } else if (e > b) b = e;
  }
  if (b > a) total += b - a;
  return total;
}

/** 样本按来源分开，每个来源里按空档切成一段一段 */
function sessions(samples: readonly Sample[]): { readonly src: string; readonly xs: Sample[] }[] {
  const bySrc = new Map<string, Sample[]>();
  for (const x of samples) {
    if (!(x.e > x.s) || x.k === "out") continue;
    const list = bySrc.get(x.src) ?? [];
    list.push(x);
    bySrc.set(x.src, list);
  }
  const out: { src: string; xs: Sample[] }[] = [];
  for (const [src, list] of bySrc) {
    list.sort((a, b) => a.s - b.s || a.e - b.e);
    let cur: Sample[] = [];
    let end = Number.NEGATIVE_INFINITY;
    for (const x of list) {
      if (cur.length && x.s > end + GAP) {
        out.push({ src, xs: cur });
        cur = [];
      }
      cur.push(x);
      end = cur.length === 1 ? x.e : Math.max(end, x.e);
    }
    if (cur.length) out.push({ src, xs: cur });
  }
  return out;
}

/** 一段睡眠算成一夜；睡着的不到一小时（打个盹）不算 */
function nightOf(src: string, xs: readonly Sample[]): SleepNight | null {
  const sleep = xs.filter((x) => SLEEPING.has(x.k));
  if (!sleep.length) return null;
  const asleepMs = union(sleep.map((x) => [x.s, x.e] as const));
  if (asleepMs < 60 * MIN) return null;
  const first = Math.min(...sleep.map((x) => x.s));
  const last = Math.max(...sleep.map((x) => x.e));
  const lastX = sleep.reduce((a, b) => (b.e > a.e ? b : a));
  const off = lastX.off;
  const day = dayOf(last, off);
  const minutes = (k: SampleKind): number => Math.round(union(xs.filter((x) => x.k === k).map((x) => [x.s, x.e] as const)) / MIN);
  const staged = sleep.some((x) => x.k !== "asleep");
  const awakeMs = union(
    xs.filter((x) => x.k === "awake" && x.e > first && x.s < last).map((x) => [Math.max(x.s, first), Math.min(x.e, last)] as const),
  );
  const bedMs = union(xs.filter((x) => x.k === "bed").map((x) => [x.s, x.e] as const));
  const asleep = Math.round(asleepMs / MIN);
  const awake = Math.round(awakeMs / MIN);
  /* 连续：有醒着的记录（或者分了阶段，没有醒着就是一直睡着）就用它；只有在床上的时间就拿睡着的比在床上的 */
  const eff =
    awakeMs > 0 || staged ? asleepMs / (asleepMs + awakeMs) : bedMs > 0 ? Math.min(1, asleepMs / Math.max(bedMs, asleepMs)) : null;
  const midnight = Date.parse(`${day}T00:00:00Z`);
  const mid = Math.round(((first + last) / 2 + off * MIN - midnight) / MIN);
  /* 阶段：按时间排好，同一种连着的合成一段，只留睡着和醒着 */
  const segs: number[][] = [];
  for (const x of xs.filter((y) => y.k in CODE && y.e > first && y.s < last).sort((a, b) => a.s - b.s)) {
    const code = CODE[x.k] as number;
    const at = Math.max(0, Math.round((x.s - first) / MIN));
    const len = Math.round((Math.min(x.e, last) - Math.max(x.s, first)) / MIN);
    if (len <= 0) continue;
    const prev = segs[segs.length - 1];
    if (prev && prev[2] === code && at <= (prev[0] as number) + (prev[1] as number) + 1) {
      prev[1] = Math.max(prev[1] as number, at + len - (prev[0] as number));
    } else if (prev && at < (prev[0] as number) + (prev[1] as number)) {
      if (code !== 1) segs.push([at, len, code]);
    } else segs.push([at, len, code]);
  }
  return {
    day,
    s: first,
    e: last,
    off,
    src,
    asleep,
    awake,
    light: minutes("light"),
    deep: minutes("deep"),
    rem: minutes("rem"),
    eff: eff === null ? null : Math.round(eff * 1000) / 1000,
    mid,
    segs,
  };
}

/** 全部样本 → 每天一夜。同一天有几段、几个来源的，挑睡得最长的那一段；分了阶段的来源优先 */
export function nightsOf(samples: readonly Sample[]): Map<string, SleepNight> {
  const best = new Map<string, SleepNight>();
  const rank = (n: SleepNight): number => (n.deep + n.rem > 0 ? 1e6 : 0) + n.asleep;
  for (const { src, xs } of sessions(samples)) {
    const n = nightOf(src, xs);
    if (!n) continue;
    const had = best.get(n.day);
    if (!had || rank(n) > rank(had)) best.set(n.day, n);
  }
  return best;
}
