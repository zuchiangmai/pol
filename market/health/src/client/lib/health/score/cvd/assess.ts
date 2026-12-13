import { CHINA_PAR_RANGE, chinaPar, chinaParBand } from "./china-par.ts";
import { ckdEpi2021 } from "./egfr.ts";
import type { Answers, Facts, Measure } from "./facts.ts";
import { PREVENT_RANGE, preventAscvd } from "./prevent.ts";
import { ESC_REGION } from "./regions.ts";
import { isOlder, SCORE2_RANGE, score2, score2Band } from "./score2.ts";

export type ModelId = "chinaPar" | "score2" | "score2op" | "prevent";
export type InputKey = "age" | "sbp" | "tc" | "hdl" | "waist" | "egfr";
export type GroupWhy = "known" | "fh" | "pregnant" | "ldl" | "tc" | "cnDiabetes" | "ckd" | "egfr";
export type Question = keyof Answers | "north" | "urban" | "chinese" | "region";
export type Flag = "notValidatedHere" | "lipidMed" | "lipidMedUnsure" | "nice";

export interface Used {
  key: InputKey;
  value: number;
  unit: string;
  at?: number;
  source?: string;
  connector?: string;
  derived?: boolean;
  n?: number;
  days?: number;
  stale?: boolean;
}

export type Assessment =
  | { kind: "risk"; model: ModelId; pct: number; band: string | null; flags: Flag[]; used: Used[] }
  | { kind: "group"; why: GroupWhy }
  | { kind: "none"; model: ModelId | null; why: "profile" }
  | { kind: "none"; model: ModelId | null; why: "unanswered" | "unsure"; questions: Question[] }
  | { kind: "none"; model: ModelId; why: "older" }
  | { kind: "none"; model: ModelId; why: "age"; min: number; max: number }
  | { kind: "none"; model: ModelId; why: "missing"; inputs: InputKey[] }
  | { kind: "none"; model: ModelId; why: "range"; input: InputKey; min: number; max: number; unit: string }
  | { kind: "none"; model: ModelId; why: "scoreDiabetes" };

const DAY = 86_400_000;
const YEAR = 365.25 * DAY;
const BP_MAX_AGE = YEAR;
export const LAB_MAX_AGE = 5 * YEAR;
export const LAB_STALE = YEAR;

export const MG_PER_MMOL = 38.6654;
const GATE_EPS = 1e-6;
const SCORE2_MG_PER_MMOL = 38.67;
const LDL_GROUP_MGDL = 4.9 * MG_PER_MMOL - GATE_EPS;
const CN_TC_GROUP_MGDL = 7.2 * MG_PER_MMOL - GATE_EPS;
const ESC_TC_GROUP_MGDL = 8 * MG_PER_MMOL;
const DIABETES_AGE_CN = 40;

const fresh = <M extends Measure>(m: M | null | undefined, now: number, max = LAB_MAX_AGE): M | null =>
  m && !m.cmp && now - m.at <= max && m.at <= now + DAY ? m : null;

const dated = (m: Measure | null | undefined, now: number): Measure | null =>
  m && now - m.at <= LAB_MAX_AGE && m.at <= now + DAY ? m : null;

function atLeast(m: Measure | null, line: number, strict = false): boolean {
  if (!m) return false;
  if (!m.cmp) return strict ? m.value > line : m.value >= line;
  return (m.cmp === ">" || m.cmp === ">=") && m.value >= line;
}

function below(m: Measure | null, line: number): boolean {
  if (!m) return false;
  if (!m.cmp) return m.value < line;
  return (m.cmp === "<" && m.value <= line) || (m.cmp === "<=" && m.value < line);
}

export const WAIST_MAX_AGE = 2 * YEAR;

export function modelFor(f: Pick<Facts, "region" | "chinese" | "age">): ModelId | null {
  if (!f.region) return null;
  if (f.region === "CN") {
    if (f.chinese === "yes") return "chinaPar";
    if (f.chinese === "no") return "prevent";
    return null;
  }
  if (ESC_REGION.has(f.region)) return f.age !== null && isOlder(f.age) ? "score2op" : "score2";
  return "prevent";
}

export function needs(model: ModelId, sex: "male" | "female"): Question[] {
  const base: Question[] = ["known", "fh", "smoking", "diabetes", "lipidMed"];
  if (sex === "female") base.push("pregnant");
  if (model === "chinaPar") return [...base, "ckd", "bpMed", "north", ...(sex === "male" ? (["urban", "family"] as const) : [])];
  if (model === "prevent") return [...base, "bpMed"];
  return [...base, "ckd"];
}

function answerOf(f: Facts, q: Question): string | null {
  if (q === "north") return f.north;
  if (q === "urban") return f.urban;
  if (q === "chinese") return f.chinese;
  if (q === "region") return f.region;
  return f.answers[q];
}

function egfrOf(f: Facts, now: number): { value: number; at: number; source: string; connector: string; derived: boolean } | null {
  const e = fresh(f.labs.egfr, now);
  const c = fresh(f.labs.creatinine, now);
  if (e && (!c || e.at >= c.at)) return { value: e.value, at: e.at, source: e.source, connector: e.connector, derived: false };
  if (c && f.sex && f.age !== null)
    return { value: ckdEpi2021(c.value, f.age, f.sex), at: c.at, source: c.source, connector: c.connector, derived: true };
  return null;
}

const used = (key: InputKey, m: Measure, now: number, unit = m.unit, value = m.value): Used => ({
  key,
  value,
  unit,
  at: m.at,
  source: m.source,
  connector: m.connector,
  ...(now - m.at > LAB_STALE ? { stale: true } : {}),
});

function inRange(v: number, [lo, hi]: readonly [number, number]): boolean {
  return v >= lo && v <= hi;
}

interface Release {
  older: boolean;
}

export function assess(f: Facts, now: number, release: Release): Assessment {
  if (!f.sex || f.age === null) return { kind: "none", model: null, why: "profile" };
  const a = f.answers;
  if (a.known === "yes") return { kind: "group", why: "known" };
  if (a.fh === "yes") return { kind: "group", why: "fh" };
  if (f.sex === "female" && a.pregnant === "yes") return { kind: "group", why: "pregnant" };
  if (atLeast(dated(f.labs.ldl, now), LDL_GROUP_MGDL)) return { kind: "group", why: "ldl" };
  if (f.region === null || (f.region === "CN" && f.chinese === null))
    return { kind: "none", model: null, why: "unanswered", questions: [f.region === null ? "region" : "chinese"] };
  if (f.region === "XX") return { kind: "none", model: null, why: "unsure", questions: ["region"] };
  const model = modelFor(f);
  if (!model) return { kind: "none", model: null, why: "unsure", questions: ["chinese"] };

  const tcLatest = dated(f.labs.tc, now);
  if (model === "chinaPar" && atLeast(tcLatest, CN_TC_GROUP_MGDL)) return { kind: "group", why: "tc" };
  if ((model === "score2" || model === "score2op") && atLeast(tcLatest, ESC_TC_GROUP_MGDL, true)) return { kind: "group", why: "tc" };
  const egfr = egfrOf(f, now);
  if (model !== "prevent") {
    if (a.ckd === "yes") return { kind: "group", why: "ckd" };
    const raw = dated(f.labs.egfr, now);
    const cr = fresh(f.labs.creatinine, now);
    const low = raw?.cmp && (!cr || raw.at >= cr.at) ? below(raw, 60) : egfr !== null && egfr.value < 60;
    if (low) return { kind: "group", why: "egfr" };
  }
  if (model === "chinaPar" && a.diabetes === "yes" && f.age >= DIABETES_AGE_CN) return { kind: "group", why: "cnDiabetes" };

  const asked = needs(model, f.sex);
  const unanswered = asked.filter((q) => answerOf(f, q) === null);
  if (unanswered.length) return { kind: "none", model, why: "unanswered", questions: unanswered };
  const unsure = asked.filter((q) => answerOf(f, q) === "unsure" && (model === "prevent" || q !== "lipidMed"));
  if (unsure.length) return { kind: "none", model, why: "unsure", questions: unsure };
  if ((model === "score2" || model === "score2op") && a.diabetes === "yes") return { kind: "none", model, why: "scoreDiabetes" };
  if (model === "score2op" && !release.older) return { kind: "none", model, why: "older" };

  const ageRange: readonly [number, number] =
    model === "chinaPar" ? CHINA_PAR_RANGE.age : model === "prevent" ? PREVENT_RANGE.age : SCORE2_RANGE.age;
  if (!inRange(f.age, ageRange)) return { kind: "none", model, why: "age", min: ageRange[0], max: ageRange[1] };

  const bp = fresh(f.bp, now, BP_MAX_AGE);
  const tcM = fresh(f.lipids?.tc, now);
  const hdlM = tcM ? fresh(f.lipids?.hdl, now) : null;
  const waist = model === "chinaPar" ? fresh(f.waist, now, WAIST_MAX_AGE) : null;
  const missing: InputKey[] = [];
  if (!bp) missing.push("sbp");
  if (!tcM && !fresh(f.labs.tc, now)) missing.push("tc");
  if (!hdlM) missing.push("hdl");
  if (model === "chinaPar" && !waist) missing.push("waist");
  if (model === "prevent" && !egfr) missing.push("egfr");
  if (missing.length || !bp || !tcM || !hdlM) return { kind: "none", model, why: "missing", inputs: missing };

  const sbp = bp.value;
  const out: Used[] = [
    { ...used("sbp", bp, now), n: bp.n, days: bp.days, ...(now - bp.at > LAB_STALE ? { stale: true } : {}) },
    used("tc", tcM, now),
    used("hdl", hdlM, now),
  ];
  const smoker = a.smoking === "current";
  const flags: Flag[] = [];
  let pct: number;
  let band: string | null;

  if (model === "chinaPar") {
    const w = (waist as Measure).value * 100;
    const r = CHINA_PAR_RANGE;
    const bad =
      (!inRange(sbp, r.sbp) && (["sbp", r.sbp, "mmHg"] as const)) ||
      (!inRange(tcM.value, r.tcMgdl) && (["tc", r.tcMgdl, "mg/dL"] as const)) ||
      (!inRange(hdlM.value, r.hdlMgdl) && (["hdl", r.hdlMgdl, "mg/dL"] as const)) ||
      (!inRange(w, r.waistCm) && (["waist", r.waistCm, "cm"] as const));
    if (bad) return { kind: "none", model, why: "range", input: bad[0], min: bad[1][0], max: bad[1][1], unit: bad[2] };
    out.push(used("waist", waist as Measure, now, "cm", w));
    pct =
      chinaPar({
        sex: f.sex,
        age: f.age,
        sbp,
        bpTreated: a.bpMed === "yes",
        tcMgdl: tcM.value,
        hdlMgdl: hdlM.value,
        waistCm: w,
        smoker,
        diabetes: a.diabetes === "yes",
        north: f.north === "north",
        urban: f.urban === "urban",
        family: a.family === "yes",
      }) * 100;
    band = chinaParBand(pct);
  } else if (model === "prevent") {
    const r = PREVENT_RANGE;
    const e = egfr as NonNullable<typeof egfr>;
    const bad =
      (!inRange(sbp, r.sbp) && (["sbp", r.sbp, "mmHg"] as const)) ||
      (!inRange(tcM.value, r.tcMgdl) && (["tc", r.tcMgdl, "mg/dL"] as const)) ||
      (!inRange(hdlM.value, r.hdlMgdl) && (["hdl", r.hdlMgdl, "mg/dL"] as const)) ||
      (!inRange(e.value, r.egfr) && (["egfr", r.egfr, "mL/min/1.73m²"] as const));
    if (bad) return { kind: "none", model, why: "range", input: bad[0], min: bad[1][0], max: bad[1][1], unit: bad[2] };
    out.push({
      key: "egfr",
      value: e.value,
      unit: "mL/min/{1.73_m2}",
      at: e.at,
      source: e.source,
      connector: e.connector,
      ...(e.derived ? { derived: true } : {}),
      ...(now - e.at > LAB_STALE ? { stale: true } : {}),
    });
    pct =
      preventAscvd({
        sex: f.sex,
        age: f.age,
        tcMgdl: tcM.value,
        hdlMgdl: hdlM.value,
        sbp,
        egfr: e.value,
        diabetes: a.diabetes === "yes",
        smoker,
        bpTreated: a.bpMed === "yes",
        statin: a.lipidMed === "yes",
      }) * 100;
    band = null;
    if (f.region !== "US") flags.push("notValidatedHere");
  } else {
    const tc = tcM.value / SCORE2_MG_PER_MMOL;
    const hdl = hdlM.value / SCORE2_MG_PER_MMOL;
    const r = SCORE2_RANGE;
    const bad =
      (!inRange(sbp, r.sbp) && (["sbp", r.sbp, "mmHg"] as const)) ||
      (!inRange(tc, r.tcMmol) && (["tc", r.tcMmol, "mmol/L"] as const)) ||
      (!inRange(hdl, r.hdlMmol) && (["hdl", r.hdlMmol, "mmol/L"] as const));
    if (bad) return { kind: "none", model, why: "range", input: bad[0], min: bad[1][0], max: bad[1][1], unit: bad[2] };
    pct = score2({ sex: f.sex, age: f.age, smoker, sbp, tcMmol: tc, hdlMmol: hdl }, ESC_REGION.get(f.region as string) ?? "low") * 100;
    band = score2Band(f.age, pct);
    if (f.region === "GB") flags.push("nice");
  }
  if (model !== "prevent" && a.lipidMed === "yes") flags.push("lipidMed");
  if (model !== "prevent" && a.lipidMed === "unsure") flags.push("lipidMedUnsure");
  return { kind: "risk", model, pct, band, flags, used: [{ key: "age", value: f.age, unit: "a" }, ...out] };
}
