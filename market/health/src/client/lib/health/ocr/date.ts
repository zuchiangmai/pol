/* 从化验单的文字里找检验日期（采样、采集、检验、报告日期）。只认不会弄错的写法：
   2021-11-07、2021/11/07、2021年11月7日，以及 dd/mm/yyyy 里日大于 12（只能是日/月）或月大于 12（只能是月/日）的。
   「07/11/2021」这种日月都不超过 12 的，日/月和月/日分不出来，不猜：返回 null，让用户自己填（日和月相同的「09/09」两种读法一样，认）。
   两位的年份（「09/09/26」）当 20xx，但不能晚于明年（泰国的报告也有用佛历两位年份的，「69」就不认）。纯函数。 */
import type { OcrLine } from "./types.ts";

export interface Ymd {
  y: number;
  m: number;
  d: number;
}

/** 采样日期优先；其次是报告日期。单独的「date」不认（会匹配出生日期），带出生、生日、DOB 的行一律跳过 */
const LABELS: RegExp[] = [
  /(采样|采集|送检|检验日期|检测日期|检查日期|collected|collection|sample\s*date|sampled|specimen\s*date|test\s*date)/i,
  /(报告日期|报告时间|reported|report\s*date)/i,
];
const BIRTH = /(birth|dob|出生|生日)/i;

const valid = (y: number, m: number, d: number): Ymd | null =>
  y >= 1990 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? { y, m, d } : null;

export function parseYmd(raw: string, thisYear = new Date().getFullYear()): Ymd | null {
  const s = raw.normalize("NFKC");
  let m = /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/.exec(s);
  if (m) return valid(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{4})/.exec(s);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = Number(m[3]);
    if (a === b || (a > 12 && b <= 12)) return valid(y, b, a);
    if (b > 12 && a <= 12) return valid(y, a, b);
  }
  m = /(?<!\d)(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{2})(?!\d)/.exec(s);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = 2000 + Number(m[3]);
    if (y > thisYear + 1) return null;
    if (a === b || (a > 12 && b <= 12)) return valid(y, b, a);
    if (b > 12 && a <= 12) return valid(y, a, b);
  }
  return null;
}

/** 带日期标签的行里第一个能确定的日期（采样日期优先）；没有就 null。标签和日期可能在两个相邻的格子里，所以同一行（竖向重叠）的格子拼起来看。 */
export function reportDate(lines: readonly OcrLine[]): Ymd | null {
  const cy = (l: OcrLine) => l.box.y + l.box.h / 2;
  for (const label of LABELS) {
    for (const l of lines) {
      if (!label.test(l.text)) continue;
      const row = lines.filter((x) => Math.abs(cy(x) - cy(l)) < l.box.h * 0.6).sort((a, b) => a.box.x - b.box.x);
      const text = row.map((x) => x.text).join(" ");
      if (BIRTH.test(text)) continue;
      const found = parseYmd(text);
      if (found) return found;
    }
  }
  return null;
}
