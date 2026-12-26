import { tzMin } from "../time.ts";

type Rec = Record<string, unknown>;

export const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});
export const secs = (v: unknown): number | undefined => (num(v) ? v * 1000 : undefined);

export const ms = (s: unknown): number | null => {
  if (typeof s !== "string") return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
};

export const offsetOf = (s: unknown): number | null => {
  const m = typeof s === "string" ? /(Z|[+-]\d{2}:\d{2})$/.exec(s) : null;
  return m ? tzMin(m[1]) : null;
};

export const dayStart = (day: unknown, tz: number): number | null => {
  const m = typeof day === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) : null;
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(t) ? t - tz * 60_000 : null;
};
