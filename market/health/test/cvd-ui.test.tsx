// @vitest-environment happy-dom
import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Assessments, sleepTile, Tiles } from "../src/client/board/assessments.tsx";
import { RiskRow } from "../src/client/board/board.tsx";
import { cvdTile, RiskLine, type TileModel } from "../src/client/board/cvd-card.tsx";
import { riderOf, viewOf } from "../src/client/board/cvd-data.ts";
import type { Enter } from "../src/client/board/cvd-inputs.tsx";
import { CvdBoardCard, CvdPage, CvdPageView } from "../src/client/board/cvd-page.tsx";
import { type SurveyResult, SurveyView, shownQuestions } from "../src/client/board/cvd-survey.tsx";
import type { SleepBoard } from "../src/client/board/sleep-card.tsx";
import { localToday } from "../src/client/day.ts";
import type { Deps } from "../src/client/deps.ts";
import type { CvdRecord } from "../src/client/lib/health/db/cvd.ts";
import type { Profile } from "../src/client/profile.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(async () => {
  await applyLanguages(["en"]);
});
afterEach(() => {
  document.body.replaceChildren();
});

const NOW = Date.UTC(2026, 11, 13);
const DAY = 86_400_000;
const lab = (value: number, unit = "mg/dL", ago = 30) => ({ value, unit, at: NOW - ago * DAY, source: "Lab", connector: "lab" });
const PROFILE: Profile = { birth: "1976-06", gender: "Male" };

function record(over: Partial<CvdRecord> = {}): CvdRecord {
  const r: Omit<CvdRecord, "lipids"> & Partial<Pick<CvdRecord, "lipids">> = {
    panel: true,
    region: "DE",
    north: null,
    urban: null,
    chinese: null,
    dismissed: { add: null, lpa: null, bp: null, flag: null },
    answers: {
      smoking: "current",
      diabetes: "no",
      bpMed: "no",
      lipidMed: "no",
      known: "no",
      fh: "no",
      ckd: "no",
      family: null,
      pregnant: null,
    },
    answeredAt: NOW - DAY,
    bp: { ...lab(140, "mm[Hg]", 3), source: "Cuff", connector: "manual", dbp: 85, n: 10, days: 5, from: NOW - 9 * DAY },
    waist: null,
    labs: { tc: lab(6.3 * 38.67), hdl: lab(1.4 * 38.67), ldl: lab(4.2 * 38.6654), lpaMass: lab(60) },
    restingHr: lab(62, "/min", 1),
    hrv: null,
    vo2max: null,
    ...over,
  };
  const { tc, hdl } = r.labs;
  return { ...r, lipids: over.lipids !== undefined ? over.lipids : tc && hdl ? { tc, hdl } : null };
}

async function draw(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    createRoot(host).render(node);
  });
  return host;
}

const SLEEP: SleepBoard = {
  summary: {
    duration: { asleep: 440, bed: 480, nap: null, n: 7, bedOnly: false },
    goal: null,
    deviation: null,
    regularity: null,
    regularityNeeds: 4,
    jetlag: null,
    trend: [{ day: "2026-12-12", asleep: 457, bed: 480, shifted: false, sourceId: 1, efficiency: 90 }],
    score: {
      day: "2026-12-12",
      total: 84,
      asleep: 457,
      duration: { points: 50, max: 50 },
      efficiency: { points: 24, max: 25, value: 92 },
      bedtime: { points: 10, max: 25, shift: -84 },
    },
    recent: 7,
  },
  sources: [],
};

const noLpa = { tc: lab(6.3 * 38.67), hdl: lab(1.4 * 38.67), ldl: lab(4.2 * 38.6654) };
const quiet = { add: null, lpa: null, bp: NOW, flag: null };

function tileText(m: TileModel): string {
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    createRoot(host).render(<Tiles tiles={[m]} go={vi.fn()} />);
  });
  return host.querySelector(".h-tile")?.textContent ?? "";
}

describe("health assessments", () => {
  it("puts sleep and heart first and the coming ones after, without a button", async () => {
    const go = vi.fn();
    const heart = cvdTile(viewOf(record({ dismissed: quiet, labs: noLpa }), PROFILE, NOW));
    const host = await draw(<Tiles tiles={[sleepTile(SLEEP), heart]} go={go} />);
    const names = [...host.querySelectorAll(".h-tile-n")].map((n) => n.textContent);
    expect(names).toEqual(["Sleep", "Cardiovascular", "Metabolic", "Cognition", "Cancer"]);
    expect(host.querySelectorAll("[data-soon]")).toHaveLength(3);
    expect(host.querySelector("[data-soon]")?.textContent).toContain("Coming soon");
    for (const b of host.querySelectorAll("button")) b.click();
    expect(go.mock.calls.flat()).toEqual(["health/sleep", "health/cvd"]);
  });

  it("shows the sleep level, a missing-nights count or a way to connect", () => {
    expect(tileText(sleepTile(undefined))).toBe("SleepLoading…");
    expect(tileText(sleepTile(SLEEP))).toBe("SleepGood7 hr 37 min");
    const few = { ...SLEEP, summary: { ...SLEEP.summary, score: null, recent: 2 } };
    expect(tileText(sleepTile(few))).toBe("SleepNeeds 3 more nights");
    expect(tileText(sleepTile(null))).toBe("SleepNo recent nightsConnect a device");
    const unscored = { ...SLEEP, summary: { ...SLEEP.summary, score: null, recent: 6 } };
    expect(tileText(sleepTile(unscored))).toBe("SleepAverage asleep 7 hr 20 min");
    const bedOnly = { asleep: null, bed: 480, nap: null, n: 7, bedOnly: true };
    expect(tileText(sleepTile({ ...unscored, summary: { ...unscored.summary, duration: bedOnly } }))).toBe(
      "SleepAverage in bed 8 hr 0 min",
    );
    expect(tileText(sleepTile({ ...unscored, summary: { ...unscored.summary, duration: null } }))).toBe("SleepNot enough data to judge");
    const old = { ...SLEEP, summary: { ...SLEEP.summary, score: null, duration: null, recent: 0 } };
    expect(tileText(sleepTile(old))).toBe("SleepNo recent nightsConnect a device");
    const week = { ...SLEEP, summary: { ...SLEEP.summary, trend: null } };
    expect(tileText(sleepTile(week))).toBe("SleepGood7 hr 37 min");
    expect(tileText(sleepTile(undefined, true))).toBe("SleepCan’t read the data.");
  });

  it("reads both when opened, and says so when it can't", async () => {
    const fail = async () => {
      throw new Error("read");
    };
    const rpc = { sleepSummary: fail, cvdRecord: fail, fitRides: fail };
    const deps = { db: { rpc, revision: () => 0 }, profile: { get: async () => ({}) }, shell: { go: vi.fn() } } as unknown as Deps;
    const waiting = await draw(<Assessments deps={deps} stamp={0} on={false} />);
    expect([...waiting.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["SleepLoading…", "CardiovascularLoading…"]);
    for (const tiles of [<Assessments key="a" deps={deps} stamp={0} on />, <Assessments key="b" deps={deps} stamp={0} on={false} off />]) {
      const lost = await draw(tiles);
      expect([...lost.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
        "SleepCan’t read the data.",
        "CardiovascularCan’t read the data.",
      ]);
    }
  });

  it("walks the cardiovascular tile through its states", () => {
    const at = (r: CvdRecord, p: Profile = PROFILE) => cvdTile(viewOf(r, p, NOW));
    expect(at(record({ panel: false, labs: {}, bp: null }))).toMatchObject({ to: "health/cvd", cta: "Start", dot: false });
    expect(tileText(at(record({ dismissed: quiet, labs: noLpa })))).toBe("Cardiovascular8.1%High10-year estimate");
    const nudged = at(record());
    expect(nudged).toMatchObject({ dot: true, sub: "Lp(a) at the guideline line" });
    expect(at(record({ answers: { ...record().answers, known: "yes" } }))).toMatchObject({
      dot: true,
      sub: "Known heart disease",
      cta: "See a doctor",
    });
    expect(at(record({ panel: false }))).toMatchObject({ to: "health/cvd", dot: true, sub: "Lp(a) at the guideline line" });
    const seen = viewOf(record({ dismissed: { add: null, lpa: NOW, bp: NOW, flag: null } }), PROFILE, NOW);
    expect(seen.nudges).toEqual([]);
    expect(seen.reminders).toEqual(["lpa", "bp"]);
    expect(cvdTile(seen)).toMatchObject({ dot: false, sub: "10-year estimate" });
    expect(tileText(at(record({ bp: null, labs: noLpa })))).toBe("Cardiovascular3 of 4 collectedAdd data");
    expect(tileText(at(record({ dismissed: quiet, labs: noLpa, answers: { ...record().answers, known: "yes" } })))).toBe(
      "CardiovascularHigher riskKnown heart diseaseSee a doctor",
    );
    expect(tileText(at(record({ dismissed: quiet, labs: noLpa, answers: { ...record().answers, smoking: null, ckd: null } })))).toBe(
      "Cardiovascular2 more questionsContinue",
    );
    const old = { tc: lab(6.3 * 38.67, "mg/dL", 400), hdl: lab(1.4 * 38.67, "mg/dL", 400) };
    expect(at(record({ dismissed: quiet, labs: old }))).toMatchObject({ dim: true, sub: "Over a year old", cta: "Update" });
    expect(tileText(at(record({ dismissed: quiet, labs: noLpa }), { birth: "2000-01", gender: "Male" }))).toBe(
      "CardiovascularDoesn't applyFor ages 40–89",
    );
  });
});

describe("dashboard card", () => {
  it("is one line on the dashboard: the number is always labelled as an estimate", async () => {
    const go = vi.fn();
    const host = await draw(<RiskRow view={viewOf(record(), PROFILE, NOW)} go={go} />);
    expect(host.textContent).toMatch(/Cardiovascular risk10-year risk estimate\d+\.\d%/);
    host.querySelector("button")?.click();
    expect(go).toHaveBeenCalledWith("health/cvd");
    const known = record();
    known.answers = { ...known.answers, known: "yes" };
    expect((await draw(<RiskRow view={viewOf(known, PROFILE, NOW)} go={go} />)).textContent).toBe("Cardiovascular riskHigher risk");
  });

  it("shows the estimate, its level on the guideline scale, the inputs and the reminder", async () => {
    const go = vi.fn();
    const host = await draw(<CvdBoardCard view={viewOf(record(), PROFILE, NOW)} go={go} />);
    expect(host.querySelector(".h-cvd-num")?.textContent).toBe("8.1%High");
    expect(host.querySelector(".h-cvd-band")?.getAttribute("data-tone")).toBe("warn");
    expect(host.querySelector(".h-cvd-ticks")?.textContent).toBe("Low to moderate <5%High ≥5%Very high ≥10%");
    const text = host.textContent ?? "";
    expect(text).toContain("SCORE2");
    expect(text).toContain("10-year risk estimate");
    expect(text).toContain("Systolic blood pressure140 mmHg");
    expect(text).toContain("lipoprotein(a) result is in the range guidelines treat as raised");
    expect(text).toContain("3 of 8 heart-related lab tests on file");
    host.querySelector<HTMLButtonElement>(".h-sl-open")?.click();
    expect(go).toHaveBeenCalledWith("health/cvd");
  });

  it("shows a higher-risk group with its reason and nothing until data is in", async () => {
    const known = record({ answers: { ...record().answers, known: "yes" } });
    const group = await draw(<CvdBoardCard view={viewOf(known, PROFILE, NOW)} go={vi.fn()} />);
    expect(group.textContent).toContain("Higher risk group");
    expect(group.textContent).toContain("Risk scores are for people without heart or blood vessel disease");
    const bare = record({ panel: false, bp: null });
    const warned = await draw(<CvdBoardCard view={viewOf(bare, PROFILE, NOW)} go={vi.fn()} />);
    expect(warned.textContent).toBe("CardiovascularYour lipoprotein(a) result is in the range guidelines treat as raised.");
    const seen = { ...bare, dismissed: { ...bare.dismissed, lpa: NOW } };
    expect((await draw(<CvdBoardCard view={viewOf(seen, PROFILE, NOW)} go={vi.fn()} />)).textContent).toBe("");
  });

  const fitRide = (ago: number, power: number) => ({
    start_ms: NOW - ago * DAY,
    fitness: {
      efforts: [{ power, hr: 130, late: false }],
      peak: null,
      hasHr: true,
      kg: { value: 75, at: NOW - ago * DAY },
      rest: 60,
    },
  });

  it("shows the bike's VO2 max next to the watch's, also for someone who has no risk estimate", async () => {
    const rides = [fitRide(1, 150), fitRide(5, 130), fitRide(9, 140), fitRide(120, 300)];
    const watch = { ...lab(44, "mL/min/kg", 2), source: "Watch" };
    const full = await draw(<CvdBoardCard view={viewOf(record({ vo2max: watch }), PROFILE, NOW, rides)} go={vi.fn()} />);
    expect(full.textContent).toContain("8.1%");
    expect(full.textContent).toContain("VO2 max, power bike42 mL/kg/minestimate, middle of 3 rides");
    expect(full.textContent).toContain("VO2 max44 mL/kg/min");
    const bare = record({ panel: false, bp: null, restingHr: null });
    const slim = await draw(<CvdBoardCard view={viewOf(bare, PROFILE, NOW, rides)} go={vi.fn()} />);
    expect(slim.querySelector("h2")?.textContent).toBe("Cardiovascular");
    expect(slim.textContent).toContain("VO2 max, power bike");
    expect(slim.textContent).not.toMatch(/risk|lab tests/i);
    const page = await draw(<CvdPageView view={viewOf(bare, PROFILE, NOW, rides)} go={vi.fn()} />);
    expect(page.textContent).toContain("Before you start");
    expect(page.textContent).toContain("VO2 max, power bike");
    expect(page.textContent).toContain("sometimes more than 20% off");
  });

  it("warns next to the number when the person takes blood pressure medicine, and leaves the risk estimate as it was", async () => {
    const rides = [fitRide(1, 150)];
    const med = record({ answers: { ...record().answers, bpMed: "yes" } });
    expect((await draw(<CvdBoardCard view={viewOf(med, PROFILE, NOW, rides)} go={vi.fn()} />)).textContent).toContain(
      "You take blood pressure medicine.",
    );
    expect(viewOf(record(), PROFILE, NOW, rides).result).toEqual(viewOf(record(), PROFILE, NOW).result);
    expect(viewOf(record(), { gender: "Male" }, NOW, rides).bikeVo2).toBeNull();
  });

  it("treats a raised risk, known disease and pregnancy as reasons not to suggest riding harder", () => {
    const careful = (r: CvdRecord) => riderOf(viewOf(r, PROFILE, NOW)).careful;
    const said = (o: Partial<CvdRecord["answers"]>) => record({ answers: { ...record().answers, ...o } });
    expect(viewOf(record(), PROFILE, NOW).result).toMatchObject({ kind: "risk", band: "high" });
    expect(careful(record())).toBe(true);
    expect(careful(said({ known: "yes" }))).toBe(true);
    expect(careful(said({ pregnant: "yes" }))).toBe(true);
    expect(careful(record({ bp: null }))).toBe(false);
  });

  it("explains why there is no number", async () => {
    const blank = record({ answers: { ...record().answers, smoking: null, ckd: null } });
    expect((await draw(<RiskLine result={viewOf(blank, PROFILE, NOW).result} />)).textContent).toBe(
      "Answer 2 more questions to see an estimate.",
    );
    expect((await draw(<RiskLine result={viewOf(record({ bp: null }), PROFILE, NOW).result} />)).textContent).toBe(
      "Needs a blood pressure reading from the past year to give an estimate.",
    );
  });
});

describe("questionnaire", () => {
  it("asks only what the chosen model and the gate use", () => {
    expect(shownQuestions({ region: "DE" }, "male", 50)).toEqual(["known", "fh", "diabetes", "ckd", "lipidMed", "smoking"]);
    expect(shownQuestions({ region: "US" }, "female", 50)).toEqual(["known", "fh", "pregnant", "diabetes", "bpMed", "lipidMed", "smoking"]);
    expect(shownQuestions({ region: "CN" }, "male", 50)).toEqual(["chinese", "known", "fh", "diabetes", "bpMed", "lipidMed", "smoking"]);
    expect(shownQuestions({ region: "CN", chinese: "yes" }, "male", 50)).toEqual([
      "chinese",
      "north",
      "urban",
      "known",
      "fh",
      "diabetes",
      "ckd",
      "bpMed",
      "lipidMed",
      "smoking",
      "family",
    ]);
    expect(shownQuestions({ region: "CN", chinese: "yes" }, "female", 50)).not.toContain("urban");
  });

  const blank = record({
    panel: false,
    region: null,
    answers: { smoking: null, diabetes: null, bpMed: null, lipidMed: null, known: null, fh: null, ckd: null, family: null, pregnant: null },
  });

  const pick = async (host: HTMLElement, legend: string, label: string) => {
    const set = [...host.querySelectorAll("fieldset")].find((f) => f.querySelector("legend")?.textContent === legend);
    const opt = [...(set?.querySelectorAll("label") ?? [])].find((l) => l.textContent === label)?.querySelector("input");
    if (!opt) throw new Error(`${legend} / ${label}`);
    await act(async () => opt.click());
  };
  const legendOf = (host: HTMLElement, i: number) => host.querySelectorAll("fieldset legend")[i]?.textContent ?? "";
  const choose = async (host: HTMLElement, value: string) => {
    const sel = [...host.querySelectorAll<HTMLLabelElement>(".h-field")]
      .find((l) => l.textContent?.startsWith("Country or region"))
      ?.querySelector("select");
    if (!sel) throw new Error("select");
    await act(async () => {
      sel.value = value;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };

  it("keeps the form open with a message on each unanswered question", async () => {
    const onSave = vi.fn();
    const host = await draw(<SurveyView record={blank} profile={PROFILE} now={NOW} saving={false} failed={false} onSave={onSave} />);
    await choose(host, "FR");
    await act(async () => host.querySelector<HTMLButtonElement>("button[type=submit]")?.click());
    expect(onSave).not.toHaveBeenCalled();
    expect(host.querySelectorAll('fieldset[aria-describedby$="-e"]').length).toBe(6);
    expect(host.textContent).toContain("Choose an answer. “Not sure” is fine.");
  });

  it("starts with no country and keeps focus where the person answers", async () => {
    const host = await draw(<SurveyView record={blank} profile={PROFILE} now={NOW} saving={false} failed={false} onSave={vi.fn()} />);
    const country = [...host.querySelectorAll<HTMLLabelElement>(".h-field")]
      .find((l) => l.textContent?.startsWith("Country or region"))
      ?.querySelector("select");
    expect(country?.value).toBe("");
    await choose(host, "FR");
    await act(async () => host.querySelector<HTMLButtonElement>("button[type=submit]")?.click());
    const second = host.querySelectorAll("fieldset")[1]?.querySelector("input");
    second?.focus();
    await pick(host, legendOf(host, 1), "No");
    expect(document.activeElement).toBe(second);
  });

  it("saves answers, residence and the panel together", async () => {
    let got: SurveyResult | null = null;
    const host = await draw(<SurveyView record={blank} profile={{}} now={NOW} saving={false} failed={false} onSave={(r) => (got = r)} />);
    await choose(host, "CN");
    await pick(host, "Sex", "Female");
    await pick(host, "Are you of Chinese descent?", "Yes");
    expect(host.textContent).toContain("Do you live north or south of the Yangtze River?");
    expect(host.textContent).not.toContain("city or in the countryside");
    const [year, month] = [...host.querySelectorAll<HTMLSelectElement>(".h-birth select")];
    await act(async () => {
      if (year) {
        year.value = "1980";
        year.dispatchEvent(new Event("change", { bubbles: true }));
      }
      if (month) {
        month.value = "4";
        month.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    await pick(host, "Do you live north or south of the Yangtze River?", "South");
    for (const legend of [
      "Have you ever had heart or blood vessel disease?",
      "Has a doctor told you that you have inherited high cholesterol (familial hypercholesterolaemia)?",
      "Are you pregnant now?",
      "Has a doctor told you that you have diabetes?",
      "Has a doctor told you that you have chronic kidney disease?",
      "Do you take medicine prescribed for high blood pressure?",
      "Do you take medicine prescribed to lower cholesterol?",
    ])
      await pick(host, legend, "No");
    await pick(host, "Do you smoke cigarettes?", "Not sure");
    const waist = host.querySelector<HTMLInputElement>("input[type=number]");
    await act(async () => {
      if (!waist) return;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      set?.call(waist, "82");
      waist.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => host.querySelector<HTMLButtonElement>("button[type=submit]")?.click());
    expect(got).toEqual({
      profile: { gender: "Female", birth: "1980-04" },
      answers: { known: "no", fh: "no", pregnant: "no", diabetes: "no", ckd: "no", bpMed: "no", lipidMed: "no", smoking: "unsure" },
      settings: { "board.panel.cvd": "on", "cvd.region": "CN", "cvd.cn.chinese": "yes", "cvd.cn.north": "south" },
      waistCm: 82,
    });
  });
});

describe("detail page", () => {
  it("lists the inputs, lab lines, readings and answers", async () => {
    const host = await draw(<CvdPageView view={viewOf(record(), PROFILE, NOW)} go={vi.fn()} />);
    const text = host.textContent ?? "";
    expect(text).toContain("Uses SCORE2 because you live in Germany.");
    expect(text).toContain("Systolic blood pressure140 mmHgaverage of 10 readings over 5 days");
    expect(text).toContain("LDL cholesterol4.2 mmol/L");
    expect(text).toContain("Guideline line: 4.9 mmol/L");
    expect(text).toContain("Lipoprotein(a)60 mg/dL");
    expect(text).toContain(
      "Not on file in the past 5 years: Triglycerides, Apolipoprotein B, HbA1c, eGFR (kidney function), and Urine albumin-to-creatinine ratio.",
    );
    expect(text).toContain("Resting heart rate62 bpm30-day average");
    expect(text).toContain("SmokingYes, now");
    expect(text).not.toContain("Remove card");
    expect(text).toContain("Total cholesterol6.3 mmol/L");
    expect(text).toContain("About SCORE2");
    expect(text).toContain("UsesAge, Sex, Smoking, Systolic blood pressure, Total cholesterol, and HDL cholesterol");
    expect(text).not.toContain("About the models");
    expect(text).not.toContain("China-PAR");
    expect([...host.querySelectorAll("button")].filter((b) => b.textContent === "Edit answers")).toHaveLength(1);
    expect(text).toContain("Your lipoprotein(a) result is in the range guidelines treat as raised.");
    const seen = viewOf(record({ dismissed: { add: null, lpa: NOW, bp: NOW, flag: null } }), PROFILE, NOW);
    const again = await draw(<CvdPageView view={seen} go={vi.fn()} />);
    expect(again.textContent).toContain("Your lipoprotein(a) result is in the range guidelines treat as raised.");
  });

  it("lists every number the model needs with the guideline range and saves a lipid result from one blood test", async () => {
    const cn = record({
      region: "CN",
      chinese: "yes",
      north: "south",
      urban: "urban",
      labs: {},
      lipids: null,
      waist: { ...lab(0.88, "m", 40), source: "Tape", connector: "manual" },
    });
    const enter = vi.fn<Enter>(async () => "ok");
    const host = await draw(<CvdPageView view={viewOf(cn, PROFILE, NOW)} go={vi.fn()} enter={enter} />);
    const text = host.textContent ?? "";
    expect(text).toContain("Numbers for the estimate");
    expect(text).toContain("Systolic blood pressure140/85 mmHg");
    expect(text).toContain("Normal below 120/80 mmHg; high from 140/90 mmHg (Chinese hypertension guideline 2024)");
    expect(text).toContain("Total cholesterolNot on file");
    expect(text).toContain("Desirable below 5.2 mmol/L; high from 6.2 mmol/L (Chinese lipid guideline 2023)");
    expect(text).toContain("HDL cholesterolNot on file");
    expect(text).toContain("Low below 1.0 mmol/L (Chinese lipid guideline 2023)");
    expect(text).toContain("Waist88 cm");
    expect(text).toContain("Healthy below 90 cm (Chinese standard WS/T 428)");
    expect(text).not.toContain("eGFR (kidney function)Not on file");
    const open = host.querySelector('button[aria-label="Add data: Blood lipids"]') as HTMLButtonElement;
    await act(async () => open?.click());
    const sheet = document.querySelector('[role="dialog"]') as HTMLElement;
    const field = (name: string) => {
      const label = [...sheet.querySelectorAll("label")].find((l) => l.textContent?.startsWith(name));
      return label?.querySelector("input") ?? (label?.htmlFor ? document.getElementById(label.htmlFor) : null);
    };
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    const fill = async (name: string, v: string) =>
      act(async () => {
        const input = field(name) as HTMLInputElement;
        set?.call(input, v);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    expect(sheet.textContent).toContain("Reference: Desirable below 5.2 mmol/L; high from 6.2 mmol/L");
    const mg = [...sheet.querySelectorAll("button, label")].find((e) => e.textContent === "mg/dL") as HTMLElement;
    await act(async () => mg.click());
    expect(sheet.textContent).toContain("Reference: Desirable below 200 mg/dL; high from 240 mg/dL");
    await fill("Total cholesterol", "5.6");
    expect(sheet.textContent).toContain("Enter a number from 40 to 770 mg/dL.");
    const mmol = [...sheet.querySelectorAll("button, label")].find((e) => e.textContent === "mmol/L") as HTMLElement;
    await act(async () => mmol.click());
    await fill("HDL cholesterol", "1.3");
    await fill("Date of the test", "2026-05-02");
    const save = [...sheet.querySelectorAll("button")].find((b) => b.textContent === "Save");
    await act(async () => save?.click());
    const at = { date: "2026-05-02", tz_min: -new Date("2026-05-02T12:00").getTimezoneOffset() };
    expect(enter).toHaveBeenCalledWith([
      { metric: "loinc:2093-3", value: 5.6, unit: "mmol/L", at },
      { metric: "loinc:2085-9", value: 1.3, unit: "mmol/L", at },
    ]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("shows the eGFR the estimate uses, worked out from creatinine, and a result printed with a limit as printed", async () => {
    const labs = { creatinine: lab(1.0), tc: { ...lab(500), cmp: ">" }, hdl: lab(50) };
    const view = viewOf(record({ region: "US", labs, lipids: null }), PROFILE, NOW);
    const host = await draw(<CvdPageView view={view} go={vi.fn()} enter={vi.fn<Enter>(async () => "ok")} />);
    const text = host.textContent ?? "";
    expect(text).toMatch(/eGFR \(kidney function\)\d+ mL.*?Calculated from creatinine · /);
    expect(text).not.toContain("eGFR (kidney function)Not on file");
    expect(text).toContain("Total cholesterol>500 mg/dL");
  });

  it("offers to read the page again after a failed read", async () => {
    const cvdRecord = vi.fn(async () => {
      throw new Error("read");
    });
    const rpc = { cvdRecord, fitRides: cvdRecord };
    const deps = { db: { rpc, revision: () => 0 }, profile: { get: async () => ({}) }, shell: { go: vi.fn() } } as unknown as Deps;
    const host = await draw(<CvdPage deps={deps} stamp={0} on back={vi.fn()} go={vi.fn()} changed={vi.fn()} />);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Can’t read the data.");
    const before = cvdRecord.mock.calls.length;
    await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Try Again")?.click());
    expect(cvdRecord.mock.calls.length).toBeGreaterThan(before);
  });

  it("tells the dashboard about reminders seen only once the page is left", async () => {
    const setSettings = vi.fn(async () => {});
    const rpc = { cvdRecord: async () => record(), fitRides: async () => [], setSettings };
    const deps = { db: { rpc, revision: () => 0 }, profile: { get: async () => ({}) }, shell: { go: vi.fn() } } as unknown as Deps;
    const changed = vi.fn();
    const page = (on: boolean) => (on ? <CvdPage deps={deps} stamp={0} on back={vi.fn()} go={vi.fn()} changed={changed} /> : null);
    const box = document.createElement("div");
    const root = createRoot(box);
    await act(async () => root.render(page(true)));
    await act(async () => {});
    expect(setSettings).toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    await act(async () => root.render(page(false)));
    expect(changed).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });

  it("refuses a lab date of tomorrow", async () => {
    const view = viewOf(record(), PROFILE, NOW);
    const host = await draw(<CvdPageView view={view} go={vi.fn()} enter={vi.fn<Enter>(async () => "ok")} />);
    await act(async () => (host.querySelector('button[aria-label="Add data: Blood lipids"]') as HTMLButtonElement).click());
    const sheet = document.querySelector('[role="dialog"]') as HTMLElement;
    const input = sheet.querySelector('input[type="date"]') as HTMLInputElement;
    const pick = async (ms: number) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, localToday(ms));
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const save = [...sheet.querySelectorAll("button")].find((b) => b.textContent === "Save");
    await act(async () => save?.click());
    await pick(Date.now());
    expect(sheet.textContent).not.toContain("Enter a time that isn’t in the future.");
    await pick(Date.now() + DAY);
    expect(sheet.textContent).toContain("Enter a time that isn’t in the future.");
  });

  it("does not save a blood pressure reading whose lower number is not below the upper one", async () => {
    const enter = vi.fn<Enter>(async () => "ok");
    const host = await draw(<CvdPageView view={viewOf(record({ region: "US" }), PROFILE, NOW)} go={vi.fn()} enter={enter} />);
    expect(host.textContent).toContain("Normal below 120/80 mmHg; high from 130/80 mmHg (ACC/AHA 2017)");
    expect(host.textContent).toContain("Low below 40 mg/dL (NCEP ATP III)");
    expect(host.textContent).toContain("eGFR (kidney function)Not on file");
    const open = host.querySelector('button[aria-label="Add data: Blood pressure"]') as HTMLButtonElement;
    await act(async () => open?.click());
    const sheet = document.querySelector('[role="dialog"]') as HTMLElement;
    const inputs = [...sheet.querySelectorAll("input")].filter((i) => i.inputMode === "decimal");
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    for (const [i, v] of [
      [0, "120"],
      [1, "130"],
    ] as const)
      await act(async () => {
        const input = inputs[i] as HTMLInputElement;
        set?.call(input, v);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const save = [...sheet.querySelectorAll("button")].find((b) => b.textContent === "Save");
    await act(async () => save?.click());
    expect(enter).not.toHaveBeenCalled();
    expect(sheet.textContent).toContain("The lower number must be smaller than the upper number.");
  });

  it("offers a start when the questions are not answered", async () => {
    const go = vi.fn();
    const off = await draw(<CvdPageView view={viewOf(record({ panel: false }), PROFILE, NOW)} go={go} />);
    off.querySelector("button")?.click();
    expect(go).toHaveBeenCalledWith("health/cvd/survey");
  });
});
