import { MIN } from "./clock.ts";
import type { SleepRow, Span } from "./night.ts";

const OCCUPIED = "x:bed_occupied";
const STAGE = "x:bed_sleep_stage";
const SLEPT = "x:bed_time_slept";

export const BED_SLEEP_METRICS: readonly string[] = [OCCUPIED, STAGE, SLEPT];

const STAGES: Record<number, string> = {
  0: "x:sleep_awake",
  1: "x:sleep_asleep_core",
  2: "x:sleep_asleep_deep",
  3: "x:sleep_asleep_rem",
};
const GAP_MS = 60 * MIN;
const SHORTEST_MS = 60 * MIN;
const RESULT_AFTER_MS = 3 * 60 * MIN;
const RESULT_WITHIN_MS = 12 * 60 * MIN;

type Held = Span & { value: number };

function held(rows: readonly SleepRow[]): Held[] {
  const sorted = [...rows].sort((a, b) => a.start - b.start);
  return sorted.flatMap((r, i) => {
    const next = sorted[i + 1];
    return typeof r.value === "number" && next && next.start > r.start
      ? [{ start: r.start, end: next.start, tz: next.tz, value: r.value }]
      : [];
  });
}

function sessionsOf(spans: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const s of spans) {
    const last = out.at(-1);
    if (last && s.start - last.end < GAP_MS) {
      last.end = s.end;
      last.tz = s.tz;
    } else out.push({ start: s.start, end: s.end, tz: s.tz });
  }
  return out.filter((s) => s.end - s.start >= SHORTEST_MS);
}

function oneBed(sourceId: number, rows: readonly SleepRow[]): SleepRow[] {
  const of = (metric: string) => rows.filter((r) => r.metric === metric);
  const inBed = held(of(OCCUPIED)).filter((s) => s.value === 1);
  const stages = held(of(STAGE));
  const within = inBed.length ? inBed : stages.filter((s) => s.value > 0);
  const sessions = sessionsOf(within);
  const slept = of(SLEPT).sort((a, b) => a.start - b.start);
  return sessions.flatMap((s, i) => {
    const row = (metric: string, start: number, end: number | null, value: number | null = null): SleepRow => ({
      metric,
      sourceId,
      start,
      end,
      tz: s.tz,
      value,
    });
    const out = [row("loinc:103213-5", s.start, s.end)];
    const parts = stages.flatMap((g) => {
      const metric = STAGES[g.value];
      if (!metric) return [];
      const bounds = inBed.length ? inBed : [s];
      return bounds.flatMap((b) => {
        const start = Math.max(g.start, b.start, s.start);
        const end = Math.min(g.end, b.end, s.end);
        return end > start ? [row(metric, start, end)] : [];
      });
    });
    out.push(...parts);
    if (parts.some((p) => p.metric !== STAGES[0]) || s.end - s.start < RESULT_AFTER_MS) return out;
    const until = Math.min(sessions[i + 1]?.start ?? Number.POSITIVE_INFINITY, s.end + RESULT_WITHIN_MS);
    const result = slept.filter((r) => r.start >= s.start + RESULT_AFTER_MS && r.start < until && typeof r.value === "number").at(-1);
    const ms = Math.min(Number(result?.value ?? 0) * 1000, s.end - s.start);
    if (ms > 0)
      out.push(row("x:daily_total_sleep_time", s.end, null, ms), row("x:sleep_efficiency", s.end, null, (ms / (s.end - s.start)) * 100));
    return out;
  });
}

export function bedSleepRows(rows: readonly SleepRow[]): SleepRow[] {
  const ids = [...new Set(rows.map((r) => r.sourceId))];
  return ids.flatMap((id) =>
    oneBed(
      id,
      rows.filter((r) => r.sourceId === id),
    ),
  );
}
