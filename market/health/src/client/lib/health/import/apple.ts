import type { ObsRow } from "../db/write.ts";
import { toCanonical } from "../metrics/units.ts";

export type AppleRow = ObsRow & { source: string };

export class AppleFormatError extends Error {
  readonly code = "not_apple";
  constructor() {
    super("not_apple");
    this.name = "AppleFormatError";
  }
}
const MAX_LINE = 1024 * 1024;

interface Map1 {
  metric: string;
  kind: "instant" | "sum";
  unit?: string;
}

const Q = "HKQuantityTypeIdentifier";
const MAP: Record<string, Map1> = {
  [`${Q}HeartRate`]: { metric: "loinc:8867-4", kind: "instant" },
  [`${Q}RestingHeartRate`]: { metric: "loinc:40443-4", kind: "instant" },
  [`${Q}WalkingHeartRateAverage`]: { metric: "x:walking_heart_rate", kind: "instant" },
  [`${Q}HeartRateVariabilitySDNN`]: { metric: "loinc:112429-6", kind: "instant" },
  [`${Q}HeartRateRecoveryOneMinute`]: { metric: "x:recovery_time", kind: "instant" },
  [`${Q}OxygenSaturation`]: { metric: "loinc:59408-5", kind: "instant" },
  [`${Q}BodyTemperature`]: { metric: "loinc:8310-5", kind: "instant" },
  [`${Q}BloodPressureSystolic`]: { metric: "loinc:8480-6", kind: "instant" },
  [`${Q}BloodPressureDiastolic`]: { metric: "loinc:8462-4", kind: "instant" },
  [`${Q}RespiratoryRate`]: { metric: "loinc:9279-1", kind: "instant" },
  [`${Q}VO2Max`]: { metric: "x:vo2_max", kind: "instant" },
  [`${Q}WalkingSpeed`]: { metric: "x:walking_speed", kind: "instant" },
  [`${Q}WalkingAsymmetryPercentage`]: { metric: "x:walking_asymmetry_percentage", kind: "instant" },
  [`${Q}WalkingDoubleSupportPercentage`]: { metric: "loinc:112434-6", kind: "instant" },
  [`${Q}StairAscentSpeed`]: { metric: "loinc:112431-2", kind: "instant" },
  [`${Q}StairDescentSpeed`]: { metric: "loinc:112430-4", kind: "instant" },
  [`${Q}SixMinuteWalkTestDistance`]: { metric: "loinc:64098-7", kind: "instant" },
  [`${Q}BodyMass`]: { metric: "loinc:29463-7", kind: "instant" },
  [`${Q}Height`]: { metric: "loinc:8302-2", kind: "instant" },
  [`${Q}BodyMassIndex`]: { metric: "loinc:39156-5", kind: "instant" },
  [`${Q}BodyFatPercentage`]: { metric: "loinc:41982-0", kind: "instant" },
  [`${Q}LeanBodyMass`]: { metric: "loinc:91557-9", kind: "instant" },
  [`${Q}WaistCircumference`]: { metric: "x:waist_circumference", kind: "instant" },
  [`${Q}AppleSleepingWristTemperature`]: { metric: "x:wrist_temperature", kind: "instant" },
  [`${Q}BloodGlucose`]: { metric: "loinc:2339-0", kind: "instant" },
  [`${Q}PeripheralPerfusionIndex`]: { metric: "loinc:61006-3", kind: "instant" },
  [`${Q}StepCount`]: { metric: "loinc:55423-8", kind: "sum", unit: "{#}" },
  [`${Q}DistanceWalkingRunning`]: { metric: "loinc:112427-0", kind: "sum", unit: "m" },
  [`${Q}FlightsClimbed`]: { metric: "loinc:100304-5", kind: "sum", unit: "{#}" },
  [`${Q}ActiveEnergyBurned`]: { metric: "loinc:41981-2", kind: "sum", unit: "kcal" },
  [`${Q}BasalEnergyBurned`]: { metric: "x:calories_basal", kind: "sum", unit: "kcal" },
  [`${Q}AppleExerciseTime`]: { metric: "x:active_time", kind: "sum", unit: "min" },
};

const SLEEP = "HKCategoryTypeIdentifierSleepAnalysis";
const STAGE: Record<string, string> = {
  HKCategoryValueSleepAnalysisInBed: "loinc:103213-5",
  HKCategoryValueSleepAnalysisAsleepREM: "x:sleep_asleep_rem",
  HKCategoryValueSleepAnalysisAsleepDeep: "x:sleep_asleep_deep",
  HKCategoryValueSleepAnalysisAsleepCore: "x:sleep_asleep_core",
  HKCategoryValueSleepAnalysisAwake: "x:sleep_awake",
  HKCategoryValueSleepAnalysisAsleepUnspecified: "x:sleep_unspecified",
  HKCategoryValueSleepAnalysisAsleep: "x:sleep_unspecified",
};

const UNIT: Record<string, string> = {
  "count/min": "/min",
  count: "{#}",
  "km/hr": "km/h",
  "mL/min·kg": "mL/min/kg",
  degC: "Cel",
  "mi/hr": "[mi_i]/h",
  "ft/s": "[ft_i]/s",
  st: "[stone_av]",
  Cal: "kcal",
  degF: "[degF]",
  lb: "[lb_av]",
  mmHg: "mm[Hg]",
  hr: "h",
  in: "[in_i]",
  ft: "[ft_i]",
  mi: "[mi_i]",
};
const unitOf = (u: string): string => (Object.hasOwn(UNIT, u) ? (UNIT[u] as string) : /^mmol<[\d.]+>\/L$/.test(u) ? "mmol/L" : u);

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const codePoint = (n: number, raw: string): string => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : raw);
const unentity = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === "#" ? codePoint(e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1)), m) : (ENT[e] ?? m),
  );

function appleTime(s: string | undefined): { ms: number; tz: number } | null {
  const m = s ? /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(s) : null;
  if (!m) return null;
  const tz = (m[7] === "-" ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9]));
  const local = Date.UTC(
    +(m[1] as string),
    +(m[2] as string) - 1,
    +(m[3] as string),
    +(m[4] as string),
    +(m[5] as string),
    +(m[6] as string),
  );
  const d = new Date(local);
  if (
    d.getUTCMonth() !== +(m[2] as string) - 1 ||
    d.getUTCDate() !== +(m[3] as string) ||
    d.getUTCHours() !== +(m[4] as string) ||
    d.getUTCMinutes() !== +(m[5] as string) ||
    d.getUTCSeconds() !== +(m[6] as string)
  )
    return null;
  const ms = local - tz * 60_000;
  return Number.isFinite(ms) ? { ms, tz } : null;
}

const ATTR = / (\w+)="([^"]*)"/g;
const SLOT = 15 * 60_000;
const MAX_SPREAD = 7 * 24 * 3_600_000;
const BATCH = 5_000;
const OWN_SOURCE = "PhysiMind";

interface AppleStats {
  records: number;
  mapped: number;
  skippedTypes: Record<string, number>;
  broken: number;
  own: number;
}

export function createAppleParser(o: { onRows(rows: AppleRow[]): void }) {
  let carry = "";
  let inCorrelation = false;
  let batch: AppleRow[] = [];
  const sums = new Map<
    string,
    { source: string; metric: string; unit: string; tz: number; v: Map<number, number>; tzs: Map<number, number> }
  >();
  const stats: AppleStats = { records: 0, mapped: 0, skippedTypes: {}, broken: 0, own: 0 };
  const own = (s: string): string => (s.length < 64 ? ` ${s}`.slice(1) : (JSON.parse(JSON.stringify(s)) as string));
  const sources = new Map<string, string>();
  const sourceOf = (raw: string): string => {
    const known = sources.get(raw);
    if (known !== undefined) return known;
    const name = own(unentity(raw).trim().slice(0, 120)) || "Apple";
    sources.set(own(raw), name);
    return name;
  };
  const skip = (key: string) => {
    const n = stats.skippedTypes[key];
    if (n === undefined) stats.skippedTypes[own(key)] = 1;
    else stats.skippedTypes[key] = n + 1;
  };
  const emit = (r: AppleRow) => {
    batch.push(r);
    if (batch.length >= BATCH) {
      o.onRows(batch);
      batch = [];
    }
  };

  const line = (l: string) => {
    if (l.includes("<Correlation ")) inCorrelation = !/\/>\s*$/.test(l);
    if (l.includes("</Correlation>")) {
      inCorrelation = false;
      return;
    }
    if (inCorrelation) return;
    const i = l.indexOf("<Record ");
    if (i < 0) return;
    stats.records++;
    const a: Record<string, string> = {};
    for (const m of l.slice(i).matchAll(ATTR)) a[m[1] as string] = m[2] as string;
    const source = sourceOf(a.sourceName ?? "");
    if (source === OWN_SOURCE) return void stats.own++;
    const type = a.type ?? "";
    const start = appleTime(a.startDate);
    const end = appleTime(a.endDate);
    if (type === SLEEP) {
      const metric = STAGE[a.value ?? ""];
      if (!metric) return skip(`${type}/${a.value}`);
      if (!start || !end || end.ms <= start.ms) return void stats.broken++;
      stats.mapped++;
      return emit({ source, metric, start_ms: start.ms, end_ms: end.ms, tz_min: start.tz, value: null });
    }
    const map = MAP[type];
    if (!map) return skip(type);
    let value = Number(a.value);
    if (!start || a.value === undefined || a.value === "" || !Number.isFinite(value)) return void stats.broken++;
    let unit = unitOf(a.unit ?? "");
    if (unit === "%") value = Number((value * 100).toPrecision(12));
    stats.mapped++;
    if (map.kind === "instant") return emit({ source, metric: map.metric, start_ms: start.ms, tz_min: start.tz, value, unit });
    const v = toCanonical({ code: map.metric, unit: map.unit as string }, value, unit);
    if (v === null) return void stats.broken++;
    unit = map.unit as string;
    const slot = Math.floor(start.ms / SLOT);
    const gk = `${map.metric}\u0000${source}`;
    let g = sums.get(gk);
    if (!g) {
      g = { source, metric: map.metric, unit, tz: start.tz, v: new Map(), tzs: new Map() };
      sums.set(gk, g);
    }
    const long = end && end.ms - start.ms <= MAX_SPREAD ? end.ms - start.ms : 0;
    const last = long ? Math.max(slot, Math.ceil((start.ms + long) / SLOT) - 1) : slot;
    let before = 0;
    for (let k = slot; k <= last; k++) {
      const share = k === last ? v : (v * ((k + 1) * SLOT - start.ms)) / long;
      const upTo = unit === "{#}" && k !== last ? Math.round(share) : share;
      const part = upTo - before;
      before = upTo;
      if (part === 0 && k !== slot) continue;
      const prev = g.v.get(k);
      if (prev === undefined) {
        g.v.set(k, part);
        if (start.tz !== g.tz) g.tzs.set(k, start.tz);
      } else g.v.set(k, prev + part);
    }
  };

  return {
    push(text: string) {
      const parts = (carry + text).split("\n");
      carry = parts.pop() ?? "";
      for (const l of parts) line(l);
      if (carry.length > MAX_LINE) throw new AppleFormatError();
    },
    end() {
      if (carry) line(carry);
      carry = "";
      for (const g of sums.values())
        for (const [slot, value] of g.v) {
          const start = slot * SLOT;
          emit({
            source: g.source,
            metric: g.metric,
            start_ms: start,
            end_ms: start + SLOT,
            tz_min: g.tzs.get(slot) ?? g.tz,
            value: Number(value.toPrecision(12)),
            unit: g.unit,
          });
        }
      sums.clear();
      if (batch.length) o.onRows(batch);
      batch = [];
    },
    stats: () => stats,
  };
}
