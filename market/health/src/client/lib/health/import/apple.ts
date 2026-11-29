/* Apple 健康导出（export.xml / 导出.xml）→ 观测行。纯函数，按块喂文字（push），不碰文件、不碰库。
   - 一行一个元素（Apple 的导出就是这样排的），只看 <Record 开头的行；<Workout>、<ActivitySummary> 等第一版不导入；
   - 字段到指标照 mirobody res/crosswalks/apple.tsv，代码都在目录里；没对上的类型只计数；
   - 瞬时值（心率、血氧……）每条一行；累计量（步数、能量、距离……）每个来源每 15 分钟合成一行（Apple 每几分钟一条，原样存一年就是几十万行），
     按 UTC 的 15 分钟分段（一条跨段的记录整条算在开始的那一段），先换成目录的单位再相加；全部读完才交出去（不靠类型连续：同一段的记录分散在文件里也不会只记一部分）；
   - 睡眠分期是区间，值为空；
   - 时间带 Apple 写的当地时区（"2026-11-18 07:00:00 +0800"）；百分比 Apple 存成 0–1，乘 100；
   - 来源按 sourceName 分（每台手表、手机各一个来源，日汇总时按来源选一个，不会把手表和手机的步数加在一起）。 */
import type { ObsRow } from "../db/write.ts";
import { toCanonical } from "../metrics/units.ts";

export type AppleRow = ObsRow & { source: string };

/** 内容不像 Apple 健康的导出（比如一行长得离谱） */
export class AppleFormatError extends Error {
  readonly code = "not_apple";
  constructor() {
    super("not_apple");
    this.name = "AppleFormatError";
  }
}
/* 导出里一条记录一行，几百字节；一行超过 1 MB 就不是这种文件，别一直攒下去把内存撑爆 */
const MAX_LINE = 1024 * 1024;

interface Map1 {
  metric: string;
  /** sum：每 15 分钟合计；instant：每条一行 */
  kind: "instant" | "sum";
  /** sum 的目录单位（先换成它再相加） */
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
  /* iOS 16 以前的写法 */
  HKCategoryValueSleepAnalysisAsleep: "x:sleep_unspecified",
};

/** Apple 的单位写法 → 目录（UCUM）的写法；百分比另算 */
const UNIT: Record<string, string> = {
  "count/min": "/min",
  count: "{#}",
  "km/hr": "km/h",
  "mL/min·kg": "mL/min/kg",
  degC: "Cel",
  "mi/hr": "[mi_i]/h",
  "ft/s": "[ft_i]/s",
  st: "[stone_av]",
  /* 营养标签上的大卡 */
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
/** 超出 Unicode 范围的编号原样留着（String.fromCodePoint 会抛错，一个怪名字不能让整个导入失败） */
const codePoint = (n: number, raw: string): string => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : raw);
const unentity = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === "#" ? codePoint(e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1)), m) : (ENT[e] ?? m),
  );

/** "2026-11-18 07:00:00 +0800" → UTC 毫秒和时区（分钟） */
export function appleTime(s: string | undefined): { ms: number; tz: number } | null {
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
  /* 不存在的日期（2 月 30 日、24 点）Date.UTC 会悄悄进位：读回来对不上就不要 */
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
/** 累计量合计的时段 */
const SLOT = 15 * 60_000;
/** 攒够这么多行交一次 */
const BATCH = 5_000;
const OWN_SOURCE = "PhysiMind";

export interface AppleStats {
  /** 看到的 <Record> 条数 */
  records: number;
  /** 变成观测的条数（累计量合计以前） */
  mapped: number;
  /** 不导入的类型 → 条数 */
  skippedTypes: Record<string, number>;
  /** 时间、数值坏了的条数 */
  broken: number;
  /** Records whose source is exactly PhysiMind: the native client wrote them into Apple Health from results already here, so they are not imported */
  own: number;
}

export function createAppleParser(o: { onRows(rows: AppleRow[]): void }) {
  let carry = "";
  /* 在 <Correlation> 里面：血压这类组合会把同样的读数再列一遍，外面已经有一条单独的，里面的不算 */
  let inCorrelation = false;
  let batch: AppleRow[] = [];
  /* 累计量的合计：按（指标、来源）分组，组里按段的序号存数值；时区只在和组里第一条不同时另记。
     数字键、数字值，比「字符串键 + 对象」省好几倍内存（几年的手表数据有上百万段，手机上的 worker 吃不消，审核 2026-11-18） */
  const sums = new Map<
    string,
    { source: string; metric: string; unit: string; tz: number; v: Map<number, number>; tzs: Map<number, number> }
  >();
  const stats: AppleStats = { records: 0, mapped: 0, skippedTypes: {}, broken: 0, own: 0 };
  /* 名字是从大块文字里切出来的：直接拿来当 Map 的键，会把整块文字一直留在内存里，所以复制一份 */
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
    /* 0.29 × 100 = 28.999999999999996：去掉浮点尾巴 */
    if (unit === "%") value = Number((value * 100).toPrecision(12));
    stats.mapped++;
    if (map.kind === "instant") return emit({ source, metric: map.metric, start_ms: start.ms, tz_min: start.tz, value, unit });
    /* 累计量：换成目录单位，按（来源、15 分钟段）相加 */
    const v = toCanonical({ code: map.metric, unit: map.unit as string }, value, unit);
    if (v === null) return void stats.broken++;
    unit = map.unit as string;
    /* 按 UTC 的 15 分钟分段：现实里的时区偏移都是 15 分钟的倍数，所以一段不会跨过当地的零点；
       而且段的起点和导出时手机在哪个时区无关，换了时区再导一次也是同一个键，覆盖而不是多算一份（审核 2026-11-18） */
    const slot = Math.floor(start.ms / SLOT);
    const gk = `${map.metric}\u0000${source}`;
    let g = sums.get(gk);
    if (!g) {
      g = { source, metric: map.metric, unit, tz: start.tz, v: new Map(), tzs: new Map() };
      sums.set(gk, g);
    }
    const prev = g.v.get(slot);
    if (prev === undefined) {
      g.v.set(slot, v);
      if (start.tz !== g.tz) g.tzs.set(slot, start.tz);
    } else g.v.set(slot, prev + v);
  };

  return {
    push(text: string) {
      const parts = (carry + text).split("\n");
      carry = parts.pop() ?? "";
      for (const l of parts) line(l);
      if (carry.length > MAX_LINE) throw new AppleFormatError();
    },
    /** 读完了：交出最后一批和所有按 15 分钟合计的累计量 */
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
