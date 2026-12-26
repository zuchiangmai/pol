import {
  ANSWER_CODES,
  type Answer,
  type Answers,
  type BpWindow,
  type LabKey,
  type Measure,
  MG_PER_MMOL,
  TG_MG_PER_MMOL,
} from "../score/cvd/facts.ts";
import { DAY_MS } from "../time.ts";
import type { Db } from "./engine.ts";
import { getSettings, type SettingValue, setSetting } from "./setting.ts";
import { begin, finish, HealthDbError, write } from "./write.ts";

const MINUTE = 60_000;
const YEAR = 365.25 * DAY_MS;
const ANSWER_MAX_AGE = YEAR;
const PREGNANCY_MAX_AGE = 300 * DAY_MS;
const LAB_WINDOW = 5 * YEAR;

const SURVEY_SOURCE = { connector: "survey", externalId: "cvd", name: "survey", priority: 0 } as const;

const CVD_SETTINGS = [
  "board.panel.cvd",
  "cvd.region",
  "cvd.cn.north",
  "cvd.cn.urban",
  "cvd.cn.chinese",
  "cvd.nudge.add",
  "cvd.nudge.lpa",
  "cvd.nudge.bp",
  "cvd.nudge.flag",
] as const;

const LABS: Record<LabKey, readonly [code: string, factor: number][]> = {
  tc: [
    ["loinc:2093-3", 1],
    ["x:cholesterol_total", MG_PER_MMOL],
  ],
  hdl: [
    ["loinc:2085-9", 1],
    ["x:cholesterol_hdl", MG_PER_MMOL],
  ],
  ldl: [
    ["loinc:18262-6", 1],
    ["loinc:13457-7", 1],
    ["x:cholesterol_ldl", MG_PER_MMOL],
  ],
  tg: [
    ["loinc:2571-8", 1],
    ["loinc:3043-7", 1],
    ["x:cholesterol_triglycerides", TG_MG_PER_MMOL],
  ],
  apob: [
    ["loinc:1884-6", 1],
    ["loinc:1871-3", 1],
  ],
  lpaMass: [["loinc:10835-7", 1]],
  lpaMol: [["loinc:43583-4", 1]],
  hba1c: [
    ["loinc:4548-4", 1],
    ["loinc:17856-6", 1],
  ],
  egfr: [
    ["loinc:98979-8", 1],
    ["loinc:62238-1", 1],
  ],
  creatinine: [["loinc:2160-0", 1]],
  uacr: [
    ["loinc:9318-7", 1],
    ["loinc:14959-1", 1],
  ],
};

interface Row {
  value: number | string | null;
  start_ms: number;
  tz_min: number;
  unit: string;
  detail: string | null;
  corrected: number;
  connector: string;
  source: string;
}

const ROWS = `SELECT o.value, o.start_ms, o.tz_min, m.unit, o.detail, o.corrected, s.connector, s.name AS source
  FROM v_observation o JOIN metric m ON m.id = o.metric_id JOIN source s ON s.id = o.source_id
 WHERE m.code = ?`;

function printed(r: Row): Pick<Measure, "flag" | "cmp"> {
  if (!r.detail || r.corrected) return {};
  try {
    const d = JSON.parse(r.detail) as { comparator?: unknown; printed?: { flag?: unknown } };
    const cmp = d.comparator;
    const flag = d.printed?.flag;
    return {
      ...(cmp === "<" || cmp === ">" || cmp === "<=" || cmp === ">=" ? { cmp } : {}),
      ...(flag === "H" || flag === "L" ? { flag } : {}),
    };
  } catch {
    return {};
  }
}

function recent(db: Db, codes: readonly (readonly [string, number])[], since: number, until: number): Measure[] {
  const out: Measure[] = [];
  for (const [code, factor] of codes)
    for (const r of db.all<Row>(
      `${ROWS} AND o.start_ms >= ? AND o.start_ms <= ? AND typeof(o.value) IN ('integer', 'real') ORDER BY o.start_ms DESC, s.priority`,
      [code, since, until],
    )) {
      const m = {
        value: Number(r.value) * factor,
        unit: factor === 1 ? r.unit : "mg/dL",
        at: Number(r.start_ms),
        tz_min: Number(r.tz_min),
        source: r.source,
        connector: r.connector,
        ...printed(r),
      };
      if (!m.cmp) out.push(m);
    }
  return out.sort((a, b) => b.at - a.at);
}

function lipidPair(db: Db, now: number): { tc: Measure; hdl: Measure } | null {
  const since = now - LAB_WINDOW;
  const hdls = recent(db, LABS.hdl, since, now + DAY_MS);
  for (const tc of recent(db, LABS.tc, since, now + DAY_MS)) {
    const hdl = hdls.find((h) => Math.abs(h.at - tc.at) <= DAY_MS);
    if (hdl) return { tc, hdl };
  }
  return null;
}

function latest(db: Db, codes: readonly (readonly [string, number])[], now: number): Measure | null {
  let best: Measure | null = null;
  for (const [code, factor] of codes) {
    const r = db.all<Row>(
      `${ROWS} AND o.start_ms <= ? AND typeof(o.value) IN ('integer', 'real') ORDER BY o.start_ms DESC, s.priority LIMIT 1`,
      [code, now + DAY_MS],
    )[0];
    if (!r || (best && best.at >= Number(r.start_ms))) continue;
    best = {
      value: Number(r.value) * factor,
      unit: factor === 1 ? r.unit : "mg/dL",
      at: Number(r.start_ms),
      tz_min: Number(r.tz_min),
      source: r.source,
      connector: r.connector,
      ...printed(r),
    };
  }
  return best;
}

function mean(db: Db, code: string, from: number, to: number): Measure | null {
  const rows = db.all<Row>(
    `${ROWS} AND o.start_ms >= ? AND o.start_ms <= ? AND typeof(o.value) IN ('integer', 'real') ORDER BY o.start_ms`,
    [code, from, to],
  );
  const last = rows.at(-1);
  if (!last) return null;
  return {
    value: rows.reduce((s, r) => s + Number(r.value), 0) / rows.length,
    unit: last.unit,
    at: Number(last.start_ms),
    tz_min: Number(last.tz_min),
    source: last.source,
    connector: last.connector,
  };
}

function once(rows: Row[]): Row[] {
  const out: Row[] = [];
  for (const r of rows) {
    const prev = out.at(-1);
    if (prev && Number(r.start_ms) - Number(prev.start_ms) <= MINUTE) continue;
    out.push(r);
  }
  return out;
}

function bpWindow(db: Db, now: number): BpWindow | null {
  const last = db.all<Row>(`${ROWS} AND typeof(o.value) IN ('integer', 'real') AND o.start_ms <= ? ORDER BY o.start_ms DESC LIMIT 1`, [
    "loinc:8480-6",
    now + DAY_MS,
  ])[0];
  if (!last) return null;
  const to = Number(last.start_ms);
  const from = to - 7 * DAY_MS;
  const rows = once(
    db.all<Row>(
      `${ROWS} AND o.start_ms > ? AND o.start_ms <= ? AND typeof(o.value) IN ('integer', 'real') ORDER BY o.start_ms, s.priority`,
      ["loinc:8480-6", from, to],
    ),
  );
  const dias = once(
    db.all<Row>(
      `${ROWS} AND o.start_ms > ? AND o.start_ms <= ? AND typeof(o.value) IN ('integer', 'real') ORDER BY o.start_ms, s.priority`,
      ["loinc:8462-4", from, to],
    ),
  );
  const days = new Set(rows.map((r) => Math.floor((Number(r.start_ms) + Number(r.tz_min) * 60_000) / DAY_MS))).size;
  const sources = [...new Set(rows.map((r) => r.source))];
  return {
    value: rows.reduce((s, r) => s + Number(r.value), 0) / rows.length,
    unit: last.unit,
    at: to,
    tz_min: Number(last.tz_min),
    from: Number(rows[0]?.start_ms ?? to),
    source: sources.join(", "),
    connector: rows.every((r) => r.connector === last.connector) ? last.connector : "",
    dbp: dias.length ? dias.reduce((a, r) => a + Number(r.value), 0) / dias.length : null,
    n: rows.length,
    days,
  };
}

const ANSWER_VALUES = new Set(["yes", "no", "unsure"]);
const SMOKING_VALUES = new Set(["current", "former", "never", "unsure"]);

function answers(db: Db, now: number): { answers: Answers; at: number | null } {
  const out = {} as Record<keyof Answers, string | null>;
  let at: number | null = null;
  for (const [k, code] of Object.entries(ANSWER_CODES) as [keyof Answers, string][]) {
    const r = db.all<Row>(`${ROWS} AND s.connector = ? ORDER BY o.start_ms DESC LIMIT 1`, [code, SURVEY_SOURCE.connector])[0];
    if (r) at = Math.max(at ?? 0, Number(r.start_ms));
    const max = k === "pregnant" ? PREGNANCY_MAX_AGE : ANSWER_MAX_AGE;
    const ok = r && typeof r.value === "string" && (k === "smoking" ? SMOKING_VALUES : ANSWER_VALUES).has(r.value);
    out[k] = ok && now - Number(r.start_ms) <= max ? (r.value as string) : null;
  }
  return { answers: out as Answers, at };
}

const text = <T extends string>(v: SettingValue, ok: readonly T[]): T | null =>
  typeof v === "string" && (ok as readonly string[]).includes(v) ? (v as T) : null;

export interface CvdRecord {
  panel: boolean;
  region: string | null;
  north: "north" | "south" | "unsure" | null;
  urban: "urban" | "rural" | "unsure" | null;
  chinese: Answer | null;
  dismissed: { add: number | null; lpa: number | null; bp: number | null; flag: number | null };
  answers: Answers;
  answeredAt: number | null;
  bp: BpWindow | null;
  waist: Measure | null;
  labs: Partial<Record<LabKey, Measure>>;
  lipids: { tc: Measure; hdl: Measure } | null;
  restingHr: Measure | null;
  hrv: Measure | null;
  vo2max: Measure | null;
}

export function cvdRecord(db: Db, now: number): CvdRecord {
  const s = getSettings(db, CVD_SETTINGS);
  const labs: Partial<Record<LabKey, Measure>> = {};
  for (const [k, codes] of Object.entries(LABS) as [LabKey, readonly [string, number][]][]) {
    const m = latest(db, codes, now);
    if (m) labs[k] = m;
  }
  const num = (v: SettingValue) => (typeof v === "number" ? v : null);
  const month = now - 30 * DAY_MS;
  const said = answers(db, now);
  return {
    panel: s["board.panel.cvd"] === "on",
    region: typeof s["cvd.region"] === "string" ? s["cvd.region"] : null,
    north: text(s["cvd.cn.north"] ?? null, ["north", "south", "unsure"] as const),
    urban: text(s["cvd.cn.urban"] ?? null, ["urban", "rural", "unsure"] as const),
    chinese: text(s["cvd.cn.chinese"] ?? null, ["yes", "no", "unsure"] as const),
    dismissed: {
      add: num(s["cvd.nudge.add"] ?? null),
      lpa: num(s["cvd.nudge.lpa"] ?? null),
      bp: num(s["cvd.nudge.bp"] ?? null),
      flag: num(s["cvd.nudge.flag"] ?? null),
    },
    answers: said.answers,
    answeredAt: said.at,
    bp: bpWindow(db, now),
    waist: latest(db, [["x:waist_circumference", 1]], now),
    labs,
    lipids: lipidPair(db, now),
    restingHr: mean(db, "loinc:40443-4", month, now),
    hrv: mean(db, "x:hrv_rmssd", month, now) ?? mean(db, "x:hrv", month, now),
    vo2max: latest(db, [["x:vo2_max", 1]], now),
  };
}

export type SurveyAnswers = Partial<{ [K in keyof Answers]: Exclude<Answers[K], null> }>;

export function enterSurvey(
  db: Db,
  a: { answers: SurveyAnswers; settings: Record<string, SettingValue>; at: number; tz_min: number; settingAt: bigint },
): void {
  db.tx(() => {
    for (const [k, v] of Object.entries(a.answers) as [keyof Answers, string][]) {
      const ok = k === "smoking" ? SMOKING_VALUES : ANSWER_VALUES;
      if (!(k in ANSWER_CODES) || !ok.has(v)) throw new HealthDbError("rejected", k);
    }
    for (const [k, v] of Object.entries(a.settings)) setSetting(db, k, v, a.settingAt);
    const rows = (Object.entries(a.answers) as [keyof Answers, string][]).map(([k, v]) => ({
      metric: ANSWER_CODES[k],
      start_ms: a.at,
      tz_min: a.tz_min,
      value: v,
    }));
    if (!rows.length) return;
    const { importId } = begin(db, SURVEY_SOURCE, "survey");
    const res = write(db, importId, rows);
    if (Object.keys(res.rejected).length) throw new HealthDbError("rejected", JSON.stringify(res.rejected));
    finish(db, importId, { now: a.at });
  });
}
