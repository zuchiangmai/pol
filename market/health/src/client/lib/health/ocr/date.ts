interface Ymd {
  y: number;
  m: number;
  d: number;
}

const valid = (y: number, m: number, d: number): Ymd | null =>
  y >= 1990 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate() ? { y, m, d } : null;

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
