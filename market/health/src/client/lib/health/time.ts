export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

export function tzMin(s: unknown): number | null {
  if (s === "Z") return 0;
  const m = typeof s === "string" ? /^([+-])(\d{2}):(\d{2})$/.exec(s) : null;
  if (!m) return null;
  const h = Number(m[2]);
  const min = Number(m[3]);
  if (h > 14 || min >= 60 || h * 60 + min > 840) return null;
  return (m[1] === "-" ? -1 : 1) * (h * 60 + min);
}

export function offsetIn(zone: unknown, at: number): number | null {
  if (typeof zone !== "string" || !zone) return null;
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
      .formatToParts(at)
      .find((p) => p.type === "timeZoneName")?.value;
    if (part === "GMT") return 0;
    const m = part ? /^GMT([+-])(\d{2}):(\d{2})$/.exec(part) : null;
    if (!m) return null;
    const v = (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
    return Math.abs(v) <= 840 ? v : null;
  } catch {
    return null;
  }
}
