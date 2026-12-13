import { LAB_MAX_AGE, LAB_STALE, MG_PER_MMOL } from "./assess.ts";
import type { Facts, LabKey, Measure } from "./facts.ts";
import { ESC_REGION } from "./regions.ts";

type Guide = "cn" | "esc" | "other";
export type Tile = "ldl" | "nonHdl" | "tg" | "lpa" | "apob" | "hba1c" | "egfr" | "uacr";
type Level = "ok" | "near" | "over";

export interface LabRow {
  tile: Tile;
  value: number;
  unit: string;
  at: number;
  source: string;
  connector: string;
  level: Level | null;
  line: { value: number; unit: string; below?: boolean } | null;
  stale: boolean;
  cmp?: string;
}

const TG_MG_PER_MMOL = 88.57;

export const guideOf = (region: string | null): Guide => (region === "CN" ? "cn" : region && ESC_REGION.has(region) ? "esc" : "other");

const mmol = (g: Guide) => g !== "other";

function lipid(m: Measure, g: Guide, per: number, lines: Partial<Record<Guide, [number | null, number]>>) {
  const shownMmol = mmol(g);
  const value = shownMmol ? m.value / per : m.value;
  const l = lines[g];
  if (!l) return { value, unit: shownMmol ? "mmol/L" : "mg/dL", level: null, line: null };
  const [near, over] = l;
  const v = m.value / per;
  const level: Level = v >= over ? "over" : near !== null && v >= near ? "near" : "ok";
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
  const push = (tile: Tile, m: Measure, r: { value: number; unit: string; level: Level | null; line: LabRow["line"] }) =>
    rows.push({
      tile,
      ...r,
      at: m.at,
      source: m.source,
      connector: m.connector,
      stale: now - m.at > LAB_STALE,
      ...(m.cmp ? { cmp: m.cmp, level: null } : {}),
    });

  const ldl = recent(L.ldl, now);
  if (ldl)
    push("ldl", ldl, lipid(ldl, g, MG_PER_MMOL, { cn: [3.4, 4.1], esc: [null, 4.9], other: [160 / MG_PER_MMOL, 190 / MG_PER_MMOL] }));
  else missing.push("ldl");

  const tc = recent(L.tc, now);
  const hdl = recent(L.hdl, now);
  if (tc && hdl && Math.abs(tc.at - hdl.at) <= 7 * 86_400_000) {
    const nonHdl = { ...tc, value: tc.value - hdl.value };
    push("nonHdl", nonHdl, lipid(nonHdl, g, MG_PER_MMOL, { cn: [4.1, 4.9], other: [null, 190 / MG_PER_MMOL] }));
  } else missing.push("nonHdl");

  const tg = recent(L.tg, now);
  if (tg) push("tg", tg, lipid(tg, g, TG_MG_PER_MMOL, { cn: [1.7, 2.3], esc: [null, 1.7], other: [null, 175 / TG_MG_PER_MMOL] }));
  else missing.push("tg");

  const lpaM = L.lpaMass ?? null;
  const lpaN = L.lpaMol ?? null;
  const lpa = lpaM && (!lpaN || lpaM.at >= lpaN.at) ? lpaM : lpaN;
  if (lpa) {
    const mass = lpa === lpaM;
    const over = mass ? (g === "cn" ? 30 : 50) : g === "cn" ? null : g === "esc" ? 105 : 125;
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

  const egfr = recent(L.egfr, now);
  if (egfr)
    push("egfr", egfr, {
      value: egfr.value,
      unit: "mL/min/{1.73_m2}",
      level: egfr.value < 60 ? "over" : "ok",
      line: { value: 60, unit: "mL/min/{1.73_m2}", below: true },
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
  const m = f.labs.lpaMass;
  const n = f.labs.lpaMol;
  const lpa = [m && m.value >= 50 ? m : null, n && n.value >= 125 ? n : null].filter((x): x is Measure => !!x);
  if (lpa.length) out.push({ why: "lpa", at: Math.max(...lpa.map((x) => x.at)) });
  const bp = f.bp;
  if (bp && now - bp.at <= 30 * 86_400_000 && bp.days >= 3 && (bp.value >= 135 || (bp.dbp ?? 0) >= 85)) out.push({ why: "bp", at: bp.at });
  const flagged = FLAG_LABS.map((k) => f.labs[k]).filter((x): x is Measure => !!x && x.flag === "H" && now - x.at <= 365 * 86_400_000);
  if (flagged.length) out.push({ why: "flag", at: Math.max(...flagged.map((x) => x.at)) });
  return out;
}
