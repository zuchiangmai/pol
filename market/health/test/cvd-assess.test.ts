import { describe, expect, it } from "vitest";
import { assess, modelFor } from "../src/client/lib/health/score/cvd/assess.ts";
import type { Facts, Measure } from "../src/client/lib/health/score/cvd/facts.ts";
import { guideOf, labRows, nudges } from "../src/client/lib/health/score/cvd/labs.ts";

const NOW = Date.UTC(2026, 11, 13);
const DAY = 86_400_000;
const m = (value: number, unit: string, ago = 30, extra: Partial<Measure> = {}): Measure => ({
  value,
  unit,
  at: NOW - ago * DAY,
  source: "Lab",
  connector: "lab",
  ...extra,
});

const pairOf = (l: Facts["labs"]): Facts["lipids"] =>
  l.tc && l.hdl && !l.tc.cmp && !l.hdl.cmp && Math.abs(l.tc.at - l.hdl.at) <= DAY ? { tc: l.tc, hdl: l.hdl } : null;

function facts(over: Partial<Facts> = {}): Facts {
  const f: Omit<Facts, "lipids"> & Partial<Pick<Facts, "lipids">> = {
    sex: "male",
    age: 50,
    region: "DE",
    north: null,
    urban: null,
    chinese: null,
    answers: {
      smoking: "current",
      diabetes: "no",
      bpMed: "no",
      lipidMed: "no",
      known: "no",
      fh: "no",
      ckd: "no",
      family: "no",
      pregnant: null,
    },
    bp: { ...m(140, "mm[Hg]", 3), dbp: 85, n: 10, days: 5, from: NOW - 9 * DAY },
    waist: m(0.8, "m"),
    labs: { tc: m(6.3 * 38.67, "mg/dL"), hdl: m(1.4 * 38.67, "mg/dL") },
    restingHr: null,
    hrv: null,
    vo2max: null,
    ...over,
  };
  return { ...f, lipids: over.lipids !== undefined ? over.lipids : pairOf(f.labs) };
}

describe("model choice", () => {
  it("routes by residence and descent", () => {
    expect(modelFor({ region: "CN", chinese: "yes", age: 50 })).toBe("chinaPar");
    expect(modelFor({ region: "CN", chinese: "no", age: 50 })).toBe("prevent");
    expect(modelFor({ region: "CN", chinese: "unsure", age: 50 })).toBeNull();
    expect(modelFor({ region: "FR", chinese: null, age: 69 })).toBe("score2");
    expect(modelFor({ region: "FR", chinese: null, age: 70 })).toBe("score2op");
    expect(modelFor({ region: "US", chinese: null, age: 50 })).toBe("prevent");
    expect(modelFor({ region: "HK", chinese: null, age: 50 })).toBe("prevent");
  });
});

describe("assess", () => {
  it("reproduces SCORE2 for a moderate-risk country", () => {
    const r = assess(facts(), NOW);
    expect(r.kind).toBe("risk");
    if (r.kind !== "risk") return;
    expect(r.model).toBe("score2");
    expect(r.pct).toBeCloseTo(8.11, 1);
    expect(r.band).toBe("high");
    expect(r.flags).toEqual([]);
  });

  it("needs the profile and every question the model uses", () => {
    const blank = {
      smoking: null,
      diabetes: null,
      bpMed: null,
      lipidMed: null,
      known: null,
      fh: null,
      ckd: null,
      family: null,
      pregnant: null,
    };
    expect(assess(facts({ answers: blank }), NOW)).toMatchObject({
      kind: "none",
      why: "unanswered",
      questions: ["known", "fh", "smoking", "diabetes", "lipidMed", "ckd"],
    });
    expect(assess(facts({ region: null }), NOW)).toMatchObject({ why: "unanswered", questions: ["region"] });
    expect(assess(facts({ region: "XX" }), NOW)).toMatchObject({ why: "unsure", questions: ["region"] });
    expect(assess(facts({ region: "CN" }), NOW)).toMatchObject({ why: "unanswered", questions: ["chinese"] });
    const cnWoman = facts({
      sex: "female",
      region: "CN",
      chinese: "yes",
      north: "south",
      urban: "unsure",
      answers: { ...facts().answers, family: "unsure", pregnant: "no" },
    });
    expect(assess(cnWoman, NOW)).toMatchObject({ kind: "risk", model: "chinaPar" });
    expect(assess(facts({ sex: null }), NOW)).toMatchObject({ kind: "none", why: "profile" });
  });

  it("puts known disease, FH and pregnancy outside the scores", () => {
    const a = facts().answers;
    expect(assess(facts({ answers: { ...a, known: "yes" } }), NOW)).toEqual({ kind: "group", why: "known" });
    expect(assess(facts({ answers: { ...a, fh: "yes" } }), NOW)).toEqual({ kind: "group", why: "fh" });
    expect(assess(facts({ sex: "female", answers: { ...a, pregnant: "yes" } }), NOW)).toEqual({ kind: "group", why: "pregnant" });
  });

  it("gives no number when a needed answer is not sure", () => {
    const a = facts().answers;
    const r = assess(facts({ answers: { ...a, smoking: "unsure", lipidMed: "unsure" } }), NOW);
    expect(r).toMatchObject({ kind: "none", why: "unsure", questions: ["smoking"] });
    const us = facts({ region: "US", answers: { ...a, lipidMed: "unsure" }, labs: { ...facts().labs, egfr: m(90, "") } });
    expect(assess(us, NOW)).toMatchObject({ kind: "none", why: "unsure", questions: ["lipidMed"] });
    expect(assess(facts({ sex: "female", answers: { ...a, pregnant: null } }), NOW)).toMatchObject({
      why: "unanswered",
      questions: ["pregnant"],
    });
    expect(assess(facts({ region: "CN", chinese: "unsure" }), NOW)).toMatchObject({ why: "unsure", questions: ["chinese"] });
  });

  it("routes high LDL, CKD and diabetes as guidelines do", () => {
    const a = facts().answers;
    expect(assess(facts({ labs: { ...facts().labs, ldl: m(190, "mg/dL") } }), NOW)).toEqual({ kind: "group", why: "ldl" });
    expect(assess(facts({ labs: { ...facts().labs, ldl: m(4.9 * 38.6654, "mg/dL") } }), NOW)).toEqual({ kind: "group", why: "ldl" });
    expect(assess(facts({ labs: { ...facts().labs, ldl: m(4.8 * 38.6654, "mg/dL") } }), NOW).kind).toBe("risk");
    const cnTc = facts({
      region: "CN",
      chinese: "yes",
      north: "north",
      urban: "urban",
      labs: { tc: m(7.2 * 38.6654, "mg/dL"), hdl: m(50, "mg/dL") },
    });
    expect(assess(cnTc, NOW)).toEqual({ kind: "group", why: "tc" });
    expect(assess(facts({ labs: { tc: m(8.1 * 38.6654, "mg/dL"), hdl: m(50, "mg/dL") } }), NOW)).toEqual({ kind: "group", why: "tc" });
    expect(assess(facts({ answers: { ...a, ckd: "yes" } }), NOW)).toEqual({ kind: "group", why: "ckd" });
    expect(assess(facts({ labs: { ...facts().labs, egfr: m(55, "mL/min/{1.73_m2}") } }), NOW)).toEqual({ kind: "group", why: "egfr" });
    expect(assess(facts({ answers: { ...a, diabetes: "yes" } }), NOW)).toMatchObject({ kind: "none", why: "scoreDiabetes" });
    const cn = facts({ region: "CN", chinese: "yes", north: "north", urban: "urban", answers: { ...a, diabetes: "yes" } });
    expect(assess(cn, NOW)).toEqual({ kind: "group", why: "cnDiabetes" });
    const us = assess(
      facts({ region: "US", answers: { ...a, ckd: "yes" }, labs: { ...facts().labs, egfr: m(55, "mL/min/{1.73_m2}") } }),
      NOW,
    );
    expect(us.kind).toBe("risk");
  });

  it("keeps each model inside its age range", () => {
    expect(assess(facts({ age: 39 }), NOW)).toMatchObject({ kind: "none", why: "age", min: 40, max: 89 });
    expect(assess(facts({ age: 90 }), NOW)).toMatchObject({ kind: "none", why: "age" });
    const cn = { region: "CN", chinese: "yes" as const, north: "north" as const, urban: "urban" as const };
    expect(assess(facts({ ...cn, age: 34 }), NOW)).toMatchObject({ why: "age", min: 35, max: 74 });
    expect(assess(facts({ region: "US", age: 80, labs: { ...facts().labs, egfr: m(90, "") } }), NOW)).toMatchObject({
      why: "age",
      min: 30,
      max: 79,
    });
  });

  it("ignores values printed with a comparator and HDL from another test", () => {
    const cmp = facts({ region: "US", labs: { ...facts().labs, egfr: m(90, "", 30, { cmp: ">" }) } });
    expect(assess(cmp, NOW)).toMatchObject({ why: "missing", inputs: ["egfr"] });
    const split = facts({ labs: { tc: m(240, "mg/dL", 30), hdl: m(54, "mg/dL", 60) } });
    expect(assess(split, NOW)).toMatchObject({ why: "missing", inputs: ["hdl"] });
  });

  it("routes out on bounded results that are past a guideline line", () => {
    const ldl = facts({ region: "US", labs: { ...facts().labs, ldl: m(250, "mg/dL", 30, { cmp: ">" }), egfr: m(90, "") } });
    expect(assess(ldl, NOW)).toEqual({ kind: "group", why: "ldl" });
    const low = facts({ labs: { ...facts().labs, egfr: m(60, "", 30, { cmp: "<" }) } });
    expect(assess(low, NOW)).toEqual({ kind: "group", why: "egfr" });
    const notLow = facts({ labs: { ...facts().labs, egfr: m(90, "", 30, { cmp: ">" }) } });
    expect(assess(notLow, NOW).kind).toBe("risk");
  });

  it("puts a higher-risk group ahead of unsure answers, and doesn't ask PREVENT about kidney disease", () => {
    const unsure = { ...facts().answers, smoking: "unsure" as const };
    expect(assess(facts({ answers: unsure, labs: { ...facts().labs, ldl: m(200, "mg/dL") } }), NOW)).toEqual({
      kind: "group",
      why: "ldl",
    });
    expect(assess(facts({ answers: { ...unsure, ckd: "yes" } }), NOW)).toEqual({ kind: "group", why: "ckd" });
    const us = facts({ region: "US", answers: { ...facts().answers, ckd: "unsure" }, labs: { ...facts().labs, egfr: m(90, "") } });
    expect(assess(us, NOW).kind).toBe("risk");
  });

  it("lists missing or stale measurements", () => {
    expect(assess(facts({ bp: null, labs: {} }), NOW)).toMatchObject({ kind: "none", why: "missing", inputs: ["sbp", "tc", "hdl"] });
    const old = facts({ bp: { ...m(140, "mm[Hg]", 400), dbp: 85, n: 3, days: 2, from: NOW - 402 * DAY } });
    expect(assess(old, NOW)).toMatchObject({ why: "missing", inputs: ["sbp"] });
    const cn = facts({ region: "CN", chinese: "yes", north: "north", urban: "urban", waist: null });
    expect(assess(cn, NOW)).toMatchObject({ why: "missing", inputs: ["waist"] });
    expect(assess(facts({ region: "US" }), NOW)).toMatchObject({ why: "missing", inputs: ["egfr"] });
  });

  it("refuses inputs outside the model range", () => {
    const r = assess(
      facts({
        region: "US",
        bp: { ...m(205, "mm[Hg]", 3), dbp: 90, n: 4, days: 2, from: NOW - 5 * DAY },
        labs: { ...facts().labs, egfr: m(90, "") },
      }),
      NOW,
    );
    expect(r).toMatchObject({ kind: "none", why: "range", input: "sbp", min: 90, max: 200 });
  });

  it("computes China-PAR with waist in centimetres", () => {
    const a = facts().answers;
    const r = assess(
      facts({
        sex: "male",
        age: 40,
        region: "CN",
        chinese: "yes",
        north: "north",
        urban: "urban",
        answers: { ...a, smoking: "never", family: "yes" },
        bp: { ...m(145, "mm[Hg]", 3), dbp: 85, n: 6, days: 3, from: NOW - 6 * DAY },
        waist: m(0.8, "m"),
        labs: { tc: m(5.2 / 0.0259, "mg/dL"), hdl: m(1.3 / 0.0259, "mg/dL") },
      }),
      NOW,
    );
    expect(r).toMatchObject({ kind: "risk", model: "chinaPar", band: "low" });
    if (r.kind === "risk") expect(r.pct).toBeCloseTo(4.717, 2);
  });

  it("computes PREVENT with eGFR from creatinine and flags it outside the US", () => {
    const r = assess(facts({ region: "JP", labs: { ...facts().labs, creatinine: m(1.0, "mg/dL") } }), NOW);
    expect(r).toMatchObject({ kind: "risk", model: "prevent", band: null, flags: ["notValidatedHere"] });
    if (r.kind === "risk") expect(r.used.find((u) => u.key === "egfr")).toMatchObject({ derived: true });
    const us = assess(facts({ region: "US", labs: { ...facts().labs, egfr: m(90, "") } }), NOW);
    expect(us).toMatchObject({ kind: "risk", flags: [] });
  });

  it("shows an eGFR worked out from creatinine with the lab results, unless a later one was printed", () => {
    const egfr = (labs: Facts["labs"], over: Partial<Facts> = {}) =>
      labRows(facts({ labs, ...over }), NOW).rows.find((r) => r.tile === "egfr");
    expect(egfr({ creatinine: m(1.0, "mg/dL") })).toMatchObject({ derived: true, level: "ok" });
    expect(egfr({ creatinine: m(1.0, "mg/dL", 60), egfr: m(75, "") })?.derived).toBeUndefined();
    expect(egfr({ creatinine: m(1.0, "mg/dL", 60), egfr: m(90, "", 30, { cmp: ">" }) })).toMatchObject({
      value: 90,
      cmp: ">",
      level: null,
    });
    expect(egfr({ creatinine: m(1.0, "mg/dL"), egfr: m(75, "", 60) }, { sex: null })).toMatchObject({ value: 75 });
  });

  it("flags cholesterol medicine for SCORE2 and the NICE tool in the UK", () => {
    const a = facts().answers;
    const r = assess(facts({ region: "GB", answers: { ...a, lipidMed: "yes" } }), NOW);
    expect(r).toMatchObject({ kind: "risk", flags: ["nice", "lipidMed"] });
    const u = assess(facts({ region: "GB", answers: { ...a, lipidMed: "unsure" } }), NOW);
    expect(u).toMatchObject({ kind: "risk", flags: ["nice", "lipidMedUnsure"] });
  });

  it("marks inputs older than a year", () => {
    const r = assess(facts({ labs: { tc: m(240, "mg/dL", 500), hdl: m(54, "mg/dL", 500) } }), NOW);
    if (r.kind !== "risk") throw new Error(r.kind);
    expect(r.used.find((u) => u.key === "tc")?.stale).toBe(true);
    expect(r.used.find((u) => u.key === "sbp")?.stale).toBeUndefined();
  });
});

describe("lab tiles", () => {
  it("uses the guideline of the place of residence", () => {
    expect(guideOf("CN")).toBe("cn");
    expect(guideOf("IT")).toBe("esc");
    expect(guideOf("US")).toBe("other");
    expect(guideOf(null)).toBe("other");
  });

  it("shows Chinese LDL lines in mmol/L and lists missing tests", () => {
    const { rows, missing } = labRows(facts({ region: "CN", labs: { ldl: m(4.2 * 38.6654, "mg/dL") } }), NOW);
    expect(rows[0]).toMatchObject({ tile: "ldl", unit: "mmol/L", level: "over", line: { value: 4.1, unit: "mmol/L" } });
    expect(rows[0]?.value).toBeCloseTo(4.2, 5);
    expect(missing).toEqual(["nonHdl", "tg", "lpa", "apob", "hba1c", "egfr", "uacr"]);
  });

  it("never converts Lp(a) between units", () => {
    const r = labRows(facts({ region: "US", labs: { lpaMol: m(130, "nmol/L") } }), NOW).rows[0];
    expect(r).toMatchObject({ tile: "lpa", value: 130, unit: "nmol/L", level: "over", line: { value: 125 } });
    const e = labRows(facts({ region: "FR", labs: { lpaMass: m(45, "mg/dL") } }), NOW).rows[0];
    expect(e).toMatchObject({ unit: "mg/dL", level: "ok", line: { value: 50 } });
  });

  it("bands HbA1c and eGFR", () => {
    const { rows } = labRows(facts({ labs: { hba1c: m(6.0, "%"), egfr: m(58, "") } }), NOW);
    expect(rows.find((r) => r.tile === "hba1c")?.level).toBe("near");
    expect(rows.find((r) => r.tile === "egfr")?.level).toBe("over");
  });
});

describe("nudges", () => {
  it("fires on Lp(a), home BP and lab flags", () => {
    const f = facts({
      labs: { lpaMass: m(60, "mg/dL"), ldl: m(170, "mg/dL", 10, { flag: "H" }) },
      bp: { ...m(138, "mm[Hg]", 1), dbp: 80, n: 12, days: 6, from: NOW - 7 * DAY },
    });
    expect(nudges(f, NOW).map((n) => n.why)).toEqual(["lpa", "bp", "flag"]);
    const quiet = facts({ bp: { ...m(138, "mm[Hg]", 1), dbp: 80, n: 2, days: 2, from: NOW - 2 * DAY } });
    expect(nudges(quiet, NOW)).toEqual([]);
  });
});
