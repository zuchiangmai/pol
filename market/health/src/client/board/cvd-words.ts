import { domain, fmt, lang } from "@pol/locale/words";
import type { Assessment, GroupWhy, InputKey, ModelId, Question } from "../lib/health/score/cvd/assess.ts";
import { MG_PER_MMOL } from "../lib/health/score/cvd/facts.ts";
import type { Nudge, Tile } from "../lib/health/score/cvd/labs.ts";
import { MODELS } from "../lib/health/score/cvd/registry.ts";

const t = domain("health");

export const modelName = (m: ModelId): string => MODELS[m].name;

export function outcomeLabel(m: ModelId): string {
  return MODELS[m].outcome === "ascvd"
    ? t("Chance of a heart attack or stroke in the next 10 years")
    : t("Chance of a heart attack, stroke or death from heart or blood vessel disease in the next 10 years");
}

export function bandLabel(band: string): string {
  switch (band) {
    case "low":
      return t("Low", { $ctx: "cardiovascular risk level" });
    case "moderate":
      return t("Moderate", { $ctx: "cardiovascular risk level" });
    case "high":
      return t("High", { $ctx: "cardiovascular risk level" });
    case "lowModerate":
      return t("Low to moderate", { $ctx: "cardiovascular risk level" });
    default:
      return t("Very high", { $ctx: "cardiovascular risk level" });
  }
}

export function bandNote(m: ModelId): string {
  return m === "chinaPar"
    ? t("Chinese guideline levels: low below 5%, moderate 5% to 9.9%, high 10% or more.")
    : t(
        "ESC 2021 levels depend on age: under 50, high from 2.5% and very high from 7.5%; 50 to 69, from 5% and 10%; 70 and over, from 7.5% and 15%.",
      );
}

export function readingsText(n: number, days: number): string {
  if (n === 1) return t("One reading");
  return t("{n, plural, one {# reading} other {average of # readings}} over {d, plural, one {# day} other {# days}}", { n, d: days });
}

export function inputLabel(k: InputKey): string {
  switch (k) {
    case "age":
      return t("Age");
    case "sbp":
      return t("Systolic blood pressure");
    case "tc":
      return t("Total cholesterol");
    case "hdl":
      return t("HDL cholesterol");
    case "waist":
      return t("Waist");
    default:
      return t("eGFR (kidney function)");
  }
}

export function questionLabel(q: Question): string {
  switch (q) {
    case "region":
      return t("Where you live");
    case "chinese":
      return t("Chinese descent");
    case "north":
      return t("North or south of the Yangtze");
    case "urban":
      return t("City or countryside");
    case "smoking":
      return t("Smoking");
    case "diabetes":
      return t("Diabetes");
    case "bpMed":
      return t("Blood pressure medicine");
    case "lipidMed":
      return t("Cholesterol medicine");
    case "known":
      return t("Heart or blood vessel disease");
    case "fh":
      return t("Inherited high cholesterol");
    case "ckd":
      return t("Kidney disease");
    case "family":
      return t("Family history");
    default:
      return t("Pregnancy");
  }
}

export function groupText(why: GroupWhy): string {
  switch (why) {
    case "known":
      return t(
        "Risk scores are for people without heart or blood vessel disease. Follow-up for people who have it is planned with a doctor.",
      );
    case "fh":
      return t("Risk scores don't apply to inherited high cholesterol. Guidelines suggest planning follow-up with a doctor.");
    case "pregnant":
      return t("Risk scores don't apply during pregnancy. Ask about heart health at your pregnancy check-ups.");
    case "ldl":
      return t(
        "Guidelines place an LDL cholesterol of 4.9 mmol/L (190 mg/dL) or more in a higher-risk group without a score. Guidelines suggest discussing it with a doctor.",
      );
    case "tc":
      return t(
        "Guidelines place a total cholesterol this high in a higher-risk group without a score. Guidelines suggest discussing it with a doctor.",
      );
    case "cnDiabetes":
      return t(
        "Chinese guidelines place people with diabetes aged 40 or over in a higher-risk group without a score. Guidelines suggest discussing it with a doctor.",
      );
    case "ckd":
      return t(
        "Guidelines place chronic kidney disease in a higher-risk group without a score. Guidelines suggest discussing it with a doctor.",
      );
    default:
      return t("Guidelines place an eGFR below 60 in a higher-risk group without a score. Guidelines suggest discussing it with a doctor.");
  }
}

export function noneText(a: Extract<Assessment, { kind: "none" }>): string {
  switch (a.why) {
    case "profile":
      return t("Add your sex and birth month to see an estimate.");
    case "unanswered":
      return t("{n, plural, one {Answer # more question to see an estimate.} other {Answer # more questions to see an estimate.}}", {
        n: a.questions.length,
      });
    case "unsure":
      return t("No estimate while these answers are “Not sure”: {list}.", { list: fmt.list(a.questions.map(questionLabel)) });
    case "age":
      return t("{model} is for ages {min} to {max}, so it doesn't give an estimate for your age.", {
        model: modelName(a.model),
        min: MODELS[a.model].ages[0],
        max: MODELS[a.model].ages[1],
      });
    case "missing":
      return t("Needs {list} to give an estimate.", { list: fmt.list(a.inputs.map(missingLabel)) });
    case "range": {
      const mmol = a.model === "chinaPar" && a.unit === "mg/dL";
      const at = (v: number) => (mmol ? fmt.number(v / MG_PER_MMOL, { maximumFractionDigits: 1 }) : v);
      return t("{input} is outside the range {model} was built on ({min}–{max} {unit}), so there's no estimate.", {
        input: inputLabel(a.input),
        model: modelName(a.model),
        min: at(a.min),
        max: at(a.max),
        unit: mmol ? "mmol/L" : a.unit,
      });
    }
    default:
      return t("SCORE2 doesn't apply to people with diabetes. The version for diabetes isn't available here yet.");
  }
}

function missingLabel(k: InputKey): string {
  switch (k) {
    case "sbp":
      return t("a blood pressure reading from the past year");
    case "tc":
      return t("total cholesterol from the past 5 years");
    case "hdl":
      return t("HDL cholesterol from the same test as total cholesterol");
    case "waist":
      return t("a waist measurement from the past 2 years");
    default:
      return t("eGFR or creatinine from the past 5 years");
  }
}

export function tileLabel(k: Tile): string {
  switch (k) {
    case "ldl":
      return t("LDL cholesterol");
    case "nonHdl":
      return t("Non-HDL cholesterol");
    case "tg":
      return t("Triglycerides");
    case "lpa":
      return t("Lipoprotein(a)");
    case "apob":
      return t("Apolipoprotein B");
    case "hba1c":
      return t("HbA1c");
    case "egfr":
      return t("eGFR (kidney function)");
    default:
      return t("Urine albumin-to-creatinine ratio");
  }
}

export function nudgeText(n: Nudge): string {
  switch (n) {
    case "lpa":
      return t("Your lipoprotein(a) result is in the range guidelines treat as raised.");
    case "bp":
      return t("Your recent blood pressure readings averaged 135/85 or more.");
    default:
      return t("A recent cholesterol or HbA1c result was marked high on the lab report.");
  }
}

export function countryName(code: string): string {
  if (code === "XX") return t("Not sure");
  try {
    return new Intl.DisplayNames([lang()], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

export function groupShort(why: GroupWhy): string {
  switch (why) {
    case "known":
      return t("Known heart disease");
    case "fh":
      return t("Inherited high cholesterol");
    case "pregnant":
      return t("During pregnancy");
    case "ldl":
      return t("High LDL cholesterol");
    case "tc":
      return t("High total cholesterol");
    case "cnDiabetes":
      return t("Diabetes at 40 or over");
    case "ckd":
      return t("Chronic kidney disease");
    default:
      return t("eGFR below 60");
  }
}

export function nudgeShort(n: Nudge): string {
  switch (n) {
    case "lpa":
      return t("Lp(a) at the guideline line");
    case "bp":
      return t("Recent blood pressure is raised");
    default:
      return t("A lab result was marked high");
  }
}

export type Tone = "ok" | "warn" | "bad";

export function bandTone(model: ModelId, band: string): Tone {
  if (band === "low" || band === "lowModerate") return "ok";
  if (band === "veryHigh" || (band === "high" && model === "chinaPar")) return "bad";
  return "warn";
}

export function bandLines(model: ModelId, age: number): { lines: [number, number]; bands: [string, string, string] } | null {
  if (model === "chinaPar") return { lines: [5, 10], bands: ["low", "moderate", "high"] };
  if (model === "prevent") return null;
  return { lines: age < 50 ? [2.5, 7.5] : age < 70 ? [5, 10] : [7.5, 15], bands: ["lowModerate", "high", "veryHigh"] };
}
