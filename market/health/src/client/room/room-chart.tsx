import { domain, fmt } from "@pol/locale/words";
import type { RoomBucket } from "../lib/health/db/room.ts";
import { BED_CODES } from "../lib/health/metrics/bed.ts";
import { digits, unitLabel } from "../model.ts";

const t = domain("health");

const ROOM_UNITS: Record<string, string> = {
  "x:room_temperature": "Cel",
  "x:bed_temperature": "Cel",
  "x:room_humidity": "%",
  "x:room_co2": "[ppm]",
  "x:room_pm25": "ug/m3",
  "x:bed_target_temperature": "Cel",
  "x:bed_level_temperature": "Cel",
  "x:bed_level": "%",
  "x:bed_sleep_fitness_score": "%",
  "x:bed_sleep_quality_score": "%",
  "x:bed_sleep_routine_score": "%",
  "loinc:8867-4": "/min",
  "x:daily_sleep_avg_hrv": "ms",
  "x:daily_sleep_respiratory_rate": "/min",
};

export const AIR_CODES = ["x:room_temperature", "x:room_humidity", "x:room_co2", "x:room_pm25"];
export const ROOM_CODES: ReadonlySet<string> = new Set([...AIR_CODES, ...[...BED_CODES].filter((c) => c.startsWith("x:bed_"))]);

type Tone = "ok" | "fair" | "poor";

interface Band {
  scale: [number, number];
  ok: [number, number];
  below?: () => string;
  above: () => string;
  poor?: number;
  good: () => string;
}

const COMFORT: Record<string, Band> = {
  "x:room_temperature": { scale: [12, 32], ok: [18, 25], below: () => t("Cool"), above: () => t("Warm"), good: () => t("Comfortable") },
  "x:room_humidity": { scale: [0, 100], ok: [30, 60], below: () => t("Dry"), above: () => t("Humid"), good: () => t("Comfortable") },
  "x:room_co2": { scale: [400, 2000], ok: [0, 800], above: () => t("Fair"), poor: 1200, good: () => t("Good") },
  "x:room_pm25": { scale: [0, 50], ok: [0, 15], above: () => t("Fair"), poor: 35, good: () => t("Good") },
};

export function gaugeOf(code: string, v: number): { ok: [number, number]; at: number } | null {
  const b = COMFORT[code];
  if (!b) return null;
  const [lo, hi] = b.scale;
  const pos = (x: number) => Math.min(100, Math.max(0, ((x - lo) / (hi - lo)) * 100));
  return { ok: [pos(b.ok[0]), pos(b.ok[1])], at: pos(v) };
}

export function comfortOf(code: string, v: number): { tone: Tone; text: string } | null {
  const b = COMFORT[code];
  if (!b) return null;
  if (b.poor !== undefined && v > b.poor) return { tone: "poor", text: t("Poor") };
  if (v > b.ok[1]) return { tone: "fair", text: b.above() };
  if (v < b.ok[0] && b.below) return { tone: "fair", text: b.below() };
  return { tone: "ok", text: b.good() };
}

export const num = (v: number): string => fmt.number(v, digits(v));

export function withUnit(code: string, v: number): string {
  const u = ROOM_UNITS[code];
  if (!u) return num(v);
  return u === "%" ? `${num(v)}%` : `${num(v)} ${unitLabel(u)}`;
}

export function unitOf(code: string): string {
  const u = ROOM_UNITS[code];
  return u ? (u === "%" ? "%" : unitLabel(u)) : "";
}

export function summaryOf(buckets: readonly RoomBucket[]): { avg: number; min: number; max: number } | null {
  const ms = buckets.reduce((s, b) => s + b.ms, 0);
  if (!ms) return null;
  return {
    avg: buckets.reduce((s, b) => s + b.avg * b.ms, 0) / ms,
    min: Math.min(...buckets.map((b) => b.min)),
    max: Math.max(...buckets.map((b) => b.max)),
  };
}

const NIGHT_FROM = 22;
const NIGHT_TO = 7;
const HOUR = 3_600_000;

const usable = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

export const zoneOf = (tzMin: number | undefined): string => {
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (tzMin === undefined) return device;
  const m = Math.abs(tzMin);
  const offset = `${tzMin < 0 ? "-" : "+"}${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  if (usable(offset)) return offset;
  const etc = `Etc/GMT${tzMin <= 0 ? "+" : "-"}${m / 60}`;
  return m % 60 === 0 && usable(etc) ? etc : device;
};

export const showsNights = (from: number, to: number): boolean => to - from >= 6 * HOUR;

const STEP = 15 * 60_000;

function nights(from: number, to: number, tz: string): [number, number][] {
  const f = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: tz });
  const out: [number, number][] = [];
  let open: number | null = null;
  for (let at = Math.floor(from / STEP) * STEP; at < to; at += STEP) {
    const n = Number(f.format(new Date(at)));
    const h = Number.isFinite(n) ? n : 0;
    const dark = h >= NIGHT_FROM || h < NIGHT_TO;
    if (dark && open === null) open = Math.max(at, from);
    if (!dark && open !== null) {
      out.push([open, at]);
      open = null;
    }
  }
  if (open !== null) out.push([open, to]);
  return out;
}

export function RoomChart({
  name,
  code,
  buckets,
  from,
  to,
  size,
  zone: roomZone,
  compact = false,
}: {
  name: string;
  code: string;
  buckets: readonly RoomBucket[];
  from: number;
  to: number;
  size: number;
  zone?: string | undefined;
  compact?: boolean;
}) {
  const zone = roomZone ?? zoneOf(undefined);
  const s = summaryOf(buckets);
  if (!s || to <= from) return null;
  const band = COMFORT[code]?.ok;
  const avgs = buckets.map((b) => b.avg);
  const core = [Math.min(...avgs), Math.max(...avgs)] as const;
  const spiky = s.max - s.min > 3 * Math.max(core[1] - core[0], Math.abs(s.avg) * 0.05, 1);
  const top = spiky ? core[1] : s.max;
  const bottom = spiky ? core[0] : s.min;
  const pad = Math.max((top - bottom) * 0.2, Math.abs(s.avg) * 0.02, 0.5);
  const lo = bottom - pad;
  const hi = top + pad;
  const x = (ms: number): number => ((Math.min(Math.max(ms, from), to) - from) / (to - from)) * 100;
  const y = (v: number): number => 100 - ((v - lo) / (hi - lo)) * 100;
  const runs: RoomBucket[][] = [];
  for (const b of buckets) {
    const last = runs.at(-1)?.at(-1);
    if (!last || b.at - last.at > size * 1.5) runs.push([]);
    runs.at(-1)?.push(b);
  }
  const mid = (b: RoomBucket): number => b.at + size / 2;
  const line = (r: RoomBucket[]): string => r.map((b) => `${x(mid(b)).toFixed(2)},${y(b.avg).toFixed(2)}`).join(" ");
  const area = (r: RoomBucket[]): string =>
    [
      ...r.map((b) => `${x(mid(b)).toFixed(2)},${y(b.max).toFixed(2)}`),
      ...[...r].reverse().map((b) => `${x(mid(b)).toFixed(2)},${y(b.min).toFixed(2)}`),
    ].join(" ");
  const bandTop = band ? y(Math.min(band[1], hi)) : 0;
  const bandBottom = band ? y(Math.max(band[0], lo)) : 0;
  const long = to - from > 36 * HOUR;
  const tick = (ms: number): string =>
    long ? fmt.dateTime(ms, { month: "numeric", day: "numeric", timeZone: zone }) : fmt.clock(ms, zone);
  const label = t("{name}: average {avg}, low {low}, high {high}", {
    name,
    avg: withUnit(code, s.avg),
    low: withUnit(code, s.min),
    high: withUnit(code, s.max),
  });
  return (
    <figure className="h-rc" data-compact={compact ? "" : undefined} aria-label={label}>
      <div className="h-rc-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {compact || !showsNights(from, to)
            ? null
            : nights(from, to, zone).map(([a, b]) => (
                <rect key={a} className="h-rc-night" x={x(a)} y="0" width={Math.max(x(b) - x(a), 0)} height="100" />
              ))}
          {band && bandBottom > bandTop && !compact ? (
            <rect className="h-rc-band" x="0" y={bandTop} width="100" height={bandBottom - bandTop} />
          ) : null}
          {runs.map((r) => (r.length > 1 && !compact ? <polygon key={`a${r[0]?.at}`} className="h-rc-range" points={area(r)} /> : null))}
          {runs.map((r) => (
            <polyline
              key={`l${r[0]?.at}`}
              className="h-rc-line"
              points={r.length > 1 ? line(r) : `${line(r)} ${line(r)}`}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        {compact ? null : (
          <>
            <span className="h-rc-y" style={{ insetBlockStart: `${y(top)}%` }}>
              {num(top)}
            </span>
            {num(bottom) === num(top) ? null : (
              <span className="h-rc-y" style={{ insetBlockStart: `${y(bottom)}%` }}>
                {num(bottom)}
              </span>
            )}
          </>
        )}
      </div>
      {compact ? null : (
        <div className="h-rc-x" aria-hidden="true">
          <span>{tick(from)}</span>
          <span>{tick(from + (to - from) / 2)}</span>
          <span>{tick(to)}</span>
        </div>
      )}
    </figure>
  );
}
