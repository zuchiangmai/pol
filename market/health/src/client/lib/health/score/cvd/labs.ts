import { EGFR_UNIT, egfrOf, LAB_MAX_AGE, LAB_STALE } from "./assess.ts";
import { type Facts, type LabKey, type Measure, MG_PER_MMOL, TG_MG_PER_MMOL } from "./facts.ts";
import { ESC_REGION } from "./regions.ts";

type Guide = "cn" | "esc" | "other";
export type Tile = "ldl" | "nonHdl" | "tg" | "lpa" | "apob" | "hba1c" | "egfr" | "uacr";
type Level = "ok" | "near" | "over";

export interface LabRow {
  tile: Tile;
  value: number;
  unit: string;
  at: number;
  tz_min?: number;
  source: string;
  connector: string;
  level: Level | null;
  line: { value: number; unit: string; below?: boolean } | null;
  stale: boolean;
  cmp?: string;
  derived?: true;
}

export const guideOf = (region: string | null): Guide => (region === "CN" ? "cn" : region && ESC_REGION.has(region) ? "esc" : "other");

const mmol = (g: Guide) => g !== "other";
const LINE_EPS = 1e-9;

const lpaLine = (mass: boolean, g: Guide): number | null => (mass ? (g === "cn" ? 30 : 50) : g === "cn" ? null : g === "esc" ? 105 : 125);

function lpaOf(f: Facts): { m: Measure; mass: boolean } | null {
  const a = f.labs.lpaMass ?? null;
  const b = f.labs.lpaMol ?? null;
  if (a && (!b || a.at >= b.at)) return { m: a, mass: true };
  return b ? { m: b, mass: false } : null;
}

function lipid(m: Measure, g: Guide, per: number, lines: Partial<Record<Guide, [number | null, number]>>) {
  const shownMmol = mmol(g);
  const value = shownMmol ? m.value / per : m.value;
  const l = lines[g];
  if (!l) return { value, unit: shownMmol ? "mmol/L" : "mg/dL", level: null, line: null };
  const [near, over] = l;
  const v = m.value / per;
  const level: Level = v >= over - LINE_EPS ? "over" : near !== null && v >= near - LINE_EPS ? "near" : "ok";
  return {
    value,
    unit: shownMmol ? "mmol/L" : "mg/dL",
    level,
    line: { value: shownMmol ? over : Math.round(over * per), unit: shownMmol ? "mmol/L" : "mg/dL" },
  };
}

const recent = (m: Measure | undefined, now: number): Measure | null => (m && now - m.at <= LAB_MAX_AGE ? m : null);

export function labRows(f: Facts, now: number): { rows: LabRow[]; missing: Tile[] } {
  const g = guideOf(f.region);
  const L = f.labs;
  const rows: LabRow[] = [];
  const missing: Tile[] = [];
  const push = (
    tile: Tile,
    m: Measure & { derived?: true },
    r: { value: number; unit: string; level: Level | null; line: LabRow["line"] },
  ) =>
    rows.push({
      tile,
      ...r,
      at: m.at,
      ...(m.tz_min === undefined ? {} : { tz_min: m.tz_min }),
      source: m.source,
      connector: m.connector,
      stale: now - m.at > LAB_STALE,
      ...(m.cmp ? { cmp: m.cmp, level: null } : {}),
      ...(m.derived ? { derived: true } : {}),
    });

  const ldl = recent(L.ldl, now);
  if (ldl)
    push("ldl", ldl, lipid(ldl, g, MG_PER_MMOL, { cn: [3.4, 4.1], esc: [null, 4.9], other: [160 / MG_PER_MMOL, 190 / MG_PER_MMOL] }));
  else missing.push("ldl");

  const pair = f.lipids;
  const tc = pair ? recent(pair.tc, now) : null;
  const hdl = pair ? recent(pair.hdl, now) : null;
  if (tc && hdl) {
    const nonHdl = { ...tc, value: tc.value - hdl.value };
    push("nonHdl", nonHdl, lipid(nonHdl, g, MG_PER_MMOL, { cn: [4.1, 4.9], other: [null, 190 / MG_PER_MMOL] }));
  } else missing.push("nonHdl");

  const tg = recent(L.tg, now);
  if (tg) push("tg", tg, lipid(tg, g, TG_MG_PER_MMOL, { cn: [1.7, 2.3], esc: [null, 1.7], other: [null, 175 / TG_MG_PER_MMOL] }));
  else missing.push("tg");

  const lp = lpaOf(f);
  if (lp) {
    const { m: lpa, mass } = lp;
    const over = lpaLine(mass, g);
    push("lpa", lpa, {
      value: lpa.value,
      unit: mass ? "mg/dL" : "nmol/L",
      level: over === null ? null : lpa.value >= over ? "over" : "ok",
      line: over === null ? null : { value: over, unit: mass ? "mg/dL" : "nmol/L" },
    });
  } else missing.push("lpa");

  const apob = recent(L.apob, now);
  if (apob)
    push("apob", apob, {
      value: apob.value,
      unit: "mg/dL",
      level: g === "other" ? (apob.value >= 130 ? "over" : "ok") : null,
      line: g === "other" ? { value: 130, unit: "mg/dL" } : null,
    });
  else missing.push("apob");

  const a1c = recent(L.hba1c, now);
  if (a1c)
    push("hba1c", a1c, {
      value: a1c.value,
      unit: "%",
      level: a1c.value >= 6.5 ? "over" : a1c.value >= 5.7 ? "near" : "ok",
      line: { value: 6.5, unit: "%" },
    });
  else missing.push("hba1c");

  const egfr = egfrOf(f, now, true);
  if (egfr)
    push("egfr", egfr, {
      value: egfr.value,
      unit: EGFR_UNIT,
      level: egfr.value < 60 ? "over" : "ok",
      line: { value: 60, unit: EGFR_UNIT, below: true },
    });
  else missing.push("egfr");

  const uacr = recent(L.uacr, now);
  if (uacr)
    push("uacr", uacr, { value: uacr.value, unit: "mg/g", level: uacr.value >= 30 ? "over" : "ok", line: { value: 30, unit: "mg/g" } });
  else missing.push("uacr");

  return { rows, missing };
}

export type Nudge = "lpa" | "bp" | "flag";

const FLAG_LABS: readonly LabKey[] = ["tc", "ldl", "tg", "apob", "hba1c"];

export function nudges(f: Facts, now: number): { why: Nudge; at: number }[] {
  const out: { why: Nudge; at: number }[] = [];
  const lp = lpaOf(f);
  const line = lp && lpaLine(lp.mass, guideOf(f.region));
  if (lp && line !== null && !lp.m.cmp && lp.m.value >= line) out.push({ why: "lpa", at: lp.m.at });
  const bp = f.bp;
  if (bp && now - bp.at <= 30 * 86_400_000 && bp.days >= 3 && (bp.value >= 135 || (bp.dbp ?? 0) >= 85)) out.push({ why: "bp", at: bp.at });
  const flagged = FLAG_LABS.map((k) => f.labs[k]).filter((x): x is Measure => !!x && x.flag === "H" && now - x.at <= 365 * 86_400_000);
  if (flagged.length) out.push({ why: "flag", at: Math.max(...flagged.map((x) => x.at)) });
  return out;
}
