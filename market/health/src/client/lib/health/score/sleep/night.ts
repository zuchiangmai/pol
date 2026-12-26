import { localDay, MIN } from "./clock.ts";

type Kind = "staged" | "total" | "bed";

export interface SleepRow {
  metric: string;
  sourceId: number;
  start: number;
  end: number | null;
  tz: number;
  value: number | string | null;
  cut?: boolean;
  back?: number;
}

export interface Span {
  start: number;
  end: number;
  tz: number;
}

interface Stages {
  core: number;
  deep: number;
  rem: number;
  unspecified: number;
  awake: number;
}

export interface Night {
  day: string;
  sourceId: number;
  kind: Kind;
  start: number;
  end: number;
  tz: number;
  asleepMs: number | null;
  bedMs: number;
  naps: Span[];
  napMs: number;
  stages: Stages | null;
  efficiency: number | null;
}

const STAGE_METRICS = {
  core: "x:sleep_asleep_core",
  deep: "x:sleep_asleep_deep",
  rem: "x:sleep_asleep_rem",
  unspecified: "x:sleep_unspecified",
} as const;
const AWAKE = "x:sleep_awake";
const IN_BED = "loinc:103213-5";
const ASLEEP_SPAN = "loinc:93832-4";
const NAP = "x:sleep_nap";
const TOTAL = "x:daily_total_sleep_time";
const LIGHT = "x:daily_light_sleep";
const DEEP = "x:daily_deep_sleep";
const REM = "x:daily_rem_sleep";
const AWAKE_TIME = "x:daily_awake_time";
const EFFICIENCY = "x:sleep_efficiency";

export const SLEEP_METRICS: readonly string[] = [
  ...Object.values(STAGE_METRICS),
  AWAKE,
  IN_BED,
  ASLEEP_SPAN,
  NAP,
  TOTAL,
  LIGHT,
  DEEP,
  REM,
  AWAKE_TIME,
  EFFICIENCY,
];

const MERGE_GAP_MS = 60 * MIN;
const ASLEEP_SET = new Set<string>(Object.values(STAGE_METRICS));
const RANK: Record<Kind, number> = { staged: 0, total: 1, bed: 2 };

interface Seq {
  start: number;
  end: number;
  tz: number;
  kind: Kind;
  asleepMs: number | null;
  bedMs: number;
  stages: Stages | null;
  efficiency: number | null;
}

const spanOf = (r: SleepRow): Span | null => (r.end !== null && r.end > r.start ? { start: r.start, end: r.end, tz: r.tz } : null);
const num = (v: SleepRow["value"]): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function union(spans: readonly Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out.at(-1);
    if (last && s.start <= last.end) {
      if (s.end > last.end) {
        last.end = s.end;
        last.tz = s.tz;
      }
    } else out.push({ ...s });
  }
  return out;
}

const overlap = (a: Span, b: Span): number => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
const total = (spans: readonly Span[], within: Span): number => spans.reduce((t, s) => t + overlap(s, within), 0);

function groupSeqs(asleep: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const s of union(asleep)) {
    const last = out.at(-1);
    if (last && s.start - last.end < MERGE_GAP_MS) {
      last.end = s.end;
      last.tz = s.tz;
    } else out.push({ ...s });
  }
  return out;
}

function stagedSeqs(rows: readonly SleepRow[]): Seq[] {
  const by = (metric: string) =>
    rows
      .filter((r) => r.metric === metric)
      .map(spanOf)
      .filter((s): s is Span => s !== null);
  const parts = {
    core: union(by(STAGE_METRICS.core)),
    deep: union(by(STAGE_METRICS.deep)),
    rem: union(by(STAGE_METRICS.rem)),
    unspecified: union(by(STAGE_METRICS.unspecified)),
  };
  const awake = union(by(AWAKE));
  const beds = union(by(IN_BED));
  const asleep = union([...parts.core, ...parts.deep, ...parts.rem, ...parts.unspecified]);
  const seqs = groupSeqs(asleep);
  const at = (metric: string, wake: number) =>
    num(rows.find((r) => r.metric === metric && r.end === null && r.start === wake)?.value ?? null);
  const bedOnly: Seq[] = beds
    .filter((b) => !seqs.some((s) => overlap(b, s) > 0))
    .map((b): Seq => {
      const asleepMs = at(TOTAL, b.end);
      return {
        ...b,
        kind: asleepMs === null ? "bed" : "total",
        asleepMs,
        bedMs: b.end - b.start,
        stages: null,
        efficiency: at(EFFICIENCY, b.end),
      };
    });
  const staged = seqs.map((seq): Seq => {
    const asleepMs = total(asleep, seq);
    const touching = beds.filter((b) => overlap(b, seq) > 0);
    const lo = Math.min(seq.start, ...touching.map((b) => b.start));
    const hi = Math.max(seq.end, ...touching.map((b) => b.end));
    const bedMs = hi - lo;
    return {
      ...seq,
      kind: "staged",
      asleepMs,
      bedMs,
      stages: {
        core: total(parts.core, seq),
        deep: total(parts.deep, seq),
        rem: total(parts.rem, seq),
        unspecified: total(parts.unspecified, seq),
        awake: total(awake, seq),
      },
      efficiency: touching.length && bedMs > 0 ? (asleepMs / bedMs) * 100 : null,
    };
  });
  return [...staged, ...bedOnly];
}

function intervalSeqs(rows: readonly SleepRow[]): Seq[] {
  const atWake = new Map<string, number>();
  for (const r of rows) {
    const v = num(r.value);
    if (r.end === null && v !== null) atWake.set(`${r.metric}@${r.start}`, v);
  }
  const at = (metric: string, wake: number) => atWake.get(`${metric}@${wake}`) ?? null;
  const spans = rows
    .filter((r) => r.metric === IN_BED || r.metric === ASLEEP_SPAN)
    .map(spanOf)
    .filter((s): s is Span => s !== null);
  const sessions = new Map<number, number>();
  for (const s of spans) sessions.set(s.end, Math.min(sessions.get(s.end) ?? s.start, s.start));
  return union(spans).map((s): Seq => {
    const valued = [...sessions]
      .sort((x, y) => x[0] - y[0])
      .filter(([end, start]) => start >= s.start && end <= s.end)
      .map(([end, start]) => {
        const light = at(LIGHT, end);
        const deep = at(DEEP, end);
        const rem = at(REM, end);
        const staged = light !== null && deep !== null && rem !== null ? { light, deep, rem } : null;
        const asleep = at(TOTAL, end) ?? (staged ? staged.light + staged.deep + staged.rem : null);
        return { start, end, asleep, staged, awake: at(AWAKE_TIME, end) ?? 0, efficiency: at(EFFICIENCY, end), bed: end - start };
      })
      .filter((p) => p.asleep !== null || p.efficiency !== null);
    const parts: typeof valued = [];
    for (const p of valued) {
      const prev = parts.at(-1);
      if (prev && p.start < prev.end) parts[parts.length - 1] = p;
      else parts.push(p);
    }
    const sum = (f: (p: (typeof parts)[number]) => number) => parts.reduce((t, p) => t + f(p), 0);
    const asleepMs = parts.some((p) => p.asleep !== null) ? sum((p) => p.asleep ?? 0) : null;
    const staged = parts.length > 0 && parts.every((p) => p.staged !== null);
    const rated = parts.filter((p) => p.efficiency !== null);
    const ratedBed = rated.reduce((t, p) => t + p.bed, 0);
    return {
      ...s,
      kind: asleepMs === null ? "bed" : "total",
      asleepMs,
      bedMs: s.end - s.start,
      stages: staged
        ? {
            core: sum((p) => p.staged?.light ?? 0),
            deep: sum((p) => p.staged?.deep ?? 0),
            rem: sum((p) => p.staged?.rem ?? 0),
            unspecified: 0,
            awake: sum((p) => p.awake),
          }
        : null,
      efficiency:
        rated.length === 1
          ? (rated[0]?.efficiency ?? null)
          : ratedBed > 0
            ? rated.reduce((t, p) => t + (p.efficiency ?? 0) * p.bed, 0) / ratedBed
            : null,
    };
  });
}

export function buildNights(rows: readonly SleepRow[]): Night[] {
  const bySource = new Map<number, SleepRow[]>();
  for (const r of rows) {
    if (!SLEEP_METRICS.includes(r.metric)) continue;
    const list = bySource.get(r.sourceId) ?? [];
    list.push(r);
    bySource.set(r.sourceId, list);
  }
  const out: Night[] = [];
  for (const [sourceId, list] of bySource) {
    const staged = list.some((r) => ASLEEP_SET.has(r.metric));
    const seqs = staged ? stagedSeqs(list) : intervalSeqs(list);
    const naps = list
      .filter((r) => r.metric === NAP)
      .map(spanOf)
      .filter((s): s is Span => s !== null);
    const days = new Map<string, { seqs: Seq[]; naps: Span[] }>();
    const slot = (day: string) => {
      const d = days.get(day) ?? { seqs: [], naps: [] };
      days.set(day, d);
      return d;
    };
    for (const s of seqs) slot(localDay(s.end, s.tz)).seqs.push(s);
    for (const n of naps) slot(localDay(n.end, n.tz)).naps.push(n);
    for (const [day, d] of days) {
      const main = [...d.seqs].sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start)[0];
      if (!main) continue;
      const extra = [...d.seqs.filter((s) => s !== main).map(({ start, end, tz }) => ({ start, end, tz })), ...d.naps].sort(
        (a, b) => a.start - b.start,
      );
      out.push({
        day,
        sourceId,
        kind: main.kind,
        start: main.start,
        end: main.end,
        tz: main.tz,
        asleepMs: main.asleepMs,
        bedMs: main.bedMs,
        naps: extra,
        napMs: extra.reduce((t, n) => t + n.end - n.start, 0),
        stages: main.stages,
        efficiency: main.efficiency,
      });
    }
  }
  return out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.sourceId - b.sourceId));
}

const addStages = (a: Stages | null, b: Stages | null): Stages | null =>
  a && b
    ? {
        core: a.core + b.core,
        deep: a.deep + b.deep,
        rem: a.rem + b.rem,
        unspecified: a.unspecified + b.unspecified,
        awake: a.awake + b.awake,
      }
    : null;

function joined(a: Night, b: Night): Night {
  const bedMs = a.bedMs + b.bedMs;
  return {
    ...a,
    sourceId: b.bedMs > a.bedMs ? b.sourceId : a.sourceId,
    end: b.end,
    tz: b.tz,
    asleepMs: a.asleepMs === null || b.asleepMs === null ? null : a.asleepMs + b.asleepMs,
    bedMs,
    naps: [...a.naps, ...b.naps],
    napMs: a.napMs + b.napMs,
    stages: addStages(a.stages, b.stages),
    efficiency:
      a.efficiency === null || b.efficiency === null || bedMs <= 0 ? null : (a.efficiency * a.bedMs + b.efficiency * b.bedMs) / bedMs,
  };
}

export function joinRooms(nights: readonly Night[], roomOf: (sourceId: number) => string | null): Night[] {
  const out: Night[] = [];
  const last = new Map<string, { at: number; room: string }>();
  for (const n of [...nights].sort((a, b) => a.start - b.start)) {
    const room = roomOf(n.sourceId);
    if (room === null) {
      out.push(n);
      continue;
    }
    const before = last.get(n.day);
    const prev = before && out[before.at];
    if (before && prev && before.room !== room && prev.kind === n.kind && n.start >= prev.end && n.start - prev.end < MERGE_GAP_MS) {
      out[before.at] = joined(prev, n);
      last.set(n.day, { at: before.at, room });
    } else {
      last.set(n.day, { at: out.length, room });
      out.push(n);
    }
  }
  return out;
}

export function better(a: Night, b: Night): number {
  return RANK[a.kind] - RANK[b.kind] || b.end - b.start - (a.end - a.start) || a.sourceId - b.sourceId;
}

const NONE: ReadonlySet<number> = new Set();

export function pickNights(candidates: readonly Night[], spare: ReadonlySet<number> = NONE): Night[] {
  const standIn = (n: Night) => spare.has(n.sourceId);
  const wins = (n: Night, cur: Night): boolean => {
    if (standIn(n) === standIn(cur)) return better(n, cur) < 0;
    const own = standIn(n) ? cur : n;
    return own.asleepMs !== null ? own === n : better(n, cur) < 0;
  };
  const byDay = new Map<string, Night>();
  for (const n of candidates) {
    const cur = byDay.get(n.day);
    if (!cur) byDay.set(n.day, n);
    else if (wins(n, cur)) byDay.set(n.day, n);
  }
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

export function asleepSpans(rows: readonly SleepRow[], sourceId: number): Span[] {
  return union(
    rows
      .filter((r) => r.sourceId === sourceId && (ASLEEP_SET.has(r.metric) || r.metric === NAP))
      .map(spanOf)
      .filter((s): s is Span => s !== null),
  );
}
