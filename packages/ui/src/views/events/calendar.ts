/* 城的日历怎么排（home.tsx 用，纯函数）：照哪个时区写，一场归今天、这周还是以后。顶上的标签筛选项是 lib/ev.js 的 tagCounts */
import { HOUR, wall } from "./lib/ev.js";

const plus = (key: string, days: number) => new Date(Date.parse(key + "T12:00Z") + days * 24 * HOUR).toISOString().slice(0, 10);

/* 城的日历照哪个时区写（城自己没写时区）：这些场次里用得最多的那个，一样多取先见到的；一场都没有就是 fallback（这台设备的） */
export function zoneOf(list: { tz: string }[], fallback: string): string {
  const n = new Map<string, number>();
  for (const e of list) if (e.tz) n.set(e.tz, (n.get(e.tz) || 0) + 1);
  let best = fallback,
    most = 0;
  for (const [tz, k] of n)
    if (k > most) {
      best = tz;
      most = k;
    }
  return best;
}

/* 按 tz 分日子（城的日历用 zoneOf 那个时区）：今天开始的、今天以前开始还没过去的是今天；到这一周最后一天（ws 是一周从星期几排起，0 是周日）是这周；再往后是以后 */
export function groupOf(start: number, now: number, tz: string, ws: number): "today" | "week" | "later" {
  const today = wall(now, tz),
    key = wall(start, tz).key;
  if (key <= today.key) return "today";
  return key < plus(today.key, (ws - today.wd + 7) % 7 || 7) ? "week" : "later";
}
