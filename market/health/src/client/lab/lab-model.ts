import type { LatestRow } from "../lib/health/db/latest.ts";
import { localDay } from "../lib/health/score/sleep/clock.ts";

export type Panel = "blood" | "sugar" | "lipid" | "liver" | "kidney" | "thyroid" | "mineral" | "heart" | "clot" | "urine" | "other";

const PANELS: readonly [Panel, RegExp][] = [
  ["urine", /\burine\b/i],
  ["sugar", /glucose(?!-6)|hemoglobin a1c|\binsulin\b(?!-like)|c peptide/i],
  ["lipid", /cholesterol|triglyceride|lipoprotein/i],
  ["clot", /prothrombin|\bINR\b|fibrinogen|\baPTT\b|thromboplastin|fibrin d-dimer|coagulation|^(?:PT|D-dimer)\b/i],
  ["heart", /troponin|natriuretic|creatine kinase|c reactive protein|homocysteine|myoglobin/i],
  ["thyroid", /(?<!para)thyro|triiodothyronine/i],
  ["kidney", /creatinine|\burea\b|\burate\b|uric acid|glomerular|cystatin/i],
  [
    "blood",
    /erythrocyte|leukocyte|neutrophil|lymphocyte|monocyte|eosinophil|basophil|platelet|granulocyte|reticulocyte|hematocrit|\bMCHC?\b|\bMCV\b|^hemoglobin \[|blood cells?|^hemoglobin$/i,
  ],
  [
    "mineral",
    /sodium|potassium|chloride|calcium|magnesium|phosph(?:ate|orus)|\biron\b|ferritin|transferrin|folate|cobalamin|vitamin|bicarbonate|carbon dioxide|anion gap|\bzinc\b|copper/i,
  ],
  ["liver", /aminotransferase|bilirubin|alkaline phosphatase|gamma.glutamyl|albumin|globulin|^protein|total protein|bile acid/i],
];

const ORDER: readonly Panel[] = ["blood", "sugar", "lipid", "liver", "kidney", "thyroid", "heart", "mineral", "clot", "urine", "other"];

const LIVER_FIRST = /alkaline phosphatase|albumin\/globulin/i;

export const panelOf = (name: string): Panel =>
  LIVER_FIRST.test(name) && !/\burine\b/i.test(name) ? "liver" : (PANELS.find(([, re]) => re.test(name))?.[0] ?? "other");

export interface LabTest {
  code: string;
  name: string;
  results: [LatestRow, ...LatestRow[]];
}

export function testsOf(rows: readonly LatestRow[]): LabTest[] {
  const by = new Map<string, LabTest>();
  for (const r of rows) {
    const had = by.get(r.code);
    if (had) had.results.push(r);
    else by.set(r.code, { code: r.code, name: r.name, results: [r] });
  }
  for (const x of by.values()) x.results.sort((a, b) => b.start_ms - a.start_ms);
  return [...by.values()];
}

export function panelsOf<T extends { name: string }>(tests: readonly T[]): { panel: Panel; tests: T[] }[] {
  return ORDER.flatMap((panel) => {
    const mine = tests.filter((x) => panelOf(x.name) === panel);
    return mine.length ? [{ panel, tests: mine }] : [];
  });
}

const dayOf = (r: Pick<LatestRow, "start_ms" | "tz_min">): string => localDay(r.start_ms, r.tz_min);

export const earlierOf = ({ results }: LabTest): LatestRow | undefined => {
  const today = dayOf(results[0]);
  return results.find((r) => dayOf(r) !== today);
};

export function daysOf(rows: readonly LatestRow[]): { day: string; rows: [LatestRow, ...LatestRow[]] }[] {
  const by = new Map<string, [LatestRow, ...LatestRow[]]>();
  for (const r of rows) {
    const day = dayOf(r);
    const had = by.get(day);
    if (had) had.push(r);
    else by.set(day, [r]);
  }
  return [...by].map(([day, list]) => ({ day, rows: list })).sort((a, b) => (a.day < b.day ? 1 : -1));
}

interface Point {
  at: number;
  v: number;
}

export const pointsOf = (results: readonly LatestRow[]): Point[] =>
  results.flatMap((r) => (typeof r.value === "number" && !r.cmp ? [{ at: r.start_ms, v: r.value }] : [])).sort((a, b) => a.at - b.at);
