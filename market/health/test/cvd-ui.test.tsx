// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CvdCardView } from "../src/client/board/cvd-card.tsx";
import { viewOf } from "../src/client/board/cvd-data.ts";
import { CvdPageView } from "../src/client/board/cvd-page.tsx";
import { type SurveyResult, SurveyView, shownQuestions } from "../src/client/board/cvd-survey.tsx";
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

describe("dashboard card", () => {
  it("offers to add the card until the person says not now", async () => {
    const go = vi.fn();
    const dismiss = vi.fn();
    const host = await draw(
      <CvdCardView view={viewOf(record({ panel: false, labs: {}, bp: null }), PROFILE, NOW)} go={go} dismiss={dismiss} showRisk />,
    );
    expect(host.textContent).toContain("Answer a few questions");
    const [add, later] = [...host.querySelectorAll("button")];
    add?.click();
    later?.click();
    expect(go).toHaveBeenCalledWith("health/cvd/survey");
    expect(dismiss).toHaveBeenCalled();
    const gone = await draw(
      <CvdCardView
        view={viewOf(record({ panel: false, labs: {}, bp: null, dismissed: { add: NOW, lpa: null, bp: null, flag: null } }), PROFILE, NOW)}
        go={go}
        dismiss={dismiss}
        showRisk
      />,
    );
    expect(gone.textContent).toBe("");
  });

  it("comes back with the reason when a new result is past a guideline line", async () => {
    const r = record({ panel: false, dismissed: { add: NOW - 90 * DAY, lpa: NOW - 90 * DAY, bp: null, flag: null } });
    const host = await draw(<CvdCardView view={viewOf(r, PROFILE, NOW)} go={vi.fn()} dismiss={vi.fn()} showRisk />);
    expect(host.textContent).toContain("lipoprotein(a) result is in the range guidelines treat as raised");
  });

  it("shows the estimate, its level and the model", async () => {
    const go = vi.fn();
    const host = await draw(<CvdCardView view={viewOf(record(), PROFILE, NOW)} go={go} dismiss={vi.fn()} showRisk />);
    expect(host.querySelector(".h-cvd-num")?.textContent).toBe("8.1%High");
    expect(host.textContent).toContain("10-year estimate · SCORE2");
    expect(host.textContent).toContain("3 of 8 heart-related lab tests on file");
    expect(host.textContent).toContain("At or past the guideline line: Lipoprotein(a)");
    host.querySelector<HTMLButtonElement>(".h-sl-open")?.click();
    expect(go).toHaveBeenCalledWith("health/cvd");
  });

  it("shows no percentage until risk estimates are released", async () => {
    const host = await draw(<CvdCardView view={viewOf(record(), PROFILE, NOW)} go={vi.fn()} dismiss={vi.fn()} showRisk={false} />);
    expect(host.textContent).not.toMatch(/\d%/);
    expect(host.textContent).toContain("SCORE2 applies to you");
  });

  it("explains why there is no number", async () => {
    const known = record({ answers: { ...record().answers, known: "yes" } });
    expect((await draw(<CvdCardView view={viewOf(known, PROFILE, NOW)} go={vi.fn()} dismiss={vi.fn()} showRisk />)).textContent).toContain(
      "Risk scores are for people without heart or blood vessel disease",
    );
    const blank = record({ answers: { ...record().answers, smoking: null, ckd: null } });
    expect((await draw(<CvdCardView view={viewOf(blank, PROFILE, NOW)} go={vi.fn()} dismiss={vi.fn()} showRisk />)).textContent).toContain(
      "Answer 2 more questions to see an estimate.",
    );
    const noBp = record({ bp: null });
    expect((await draw(<CvdCardView view={viewOf(noBp, PROFILE, NOW)} go={vi.fn()} dismiss={vi.fn()} showRisk />)).textContent).toContain(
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
    expect(host.querySelectorAll("fieldset[aria-invalid=true]").length).toBe(6);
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
    const host = await draw(<CvdPageView view={viewOf(record(), PROFILE, NOW)} go={vi.fn()} remove={vi.fn()} showRisk preview={false} />);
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
    expect(text).not.toContain("Preview for testing");
  });

  it("hides the number but keeps everything else until release", async () => {
    const host = await draw(
      <CvdPageView view={viewOf(record(), PROFILE, NOW)} go={vi.fn()} remove={vi.fn()} showRisk={false} preview={false} />,
    );
    expect(host.querySelector(".h-cvd-num")).toBeNull();
    expect(host.textContent).toContain("Lab tests");
  });

  it("removes the card and offers a start when it is not added", async () => {
    const remove = vi.fn();
    const host = await draw(<CvdPageView view={viewOf(record(), PROFILE, NOW)} go={vi.fn()} remove={remove} showRisk preview />);
    expect(host.textContent).toContain("Preview for testing. Not yet medically reviewed.");
    [...host.querySelectorAll("button")].find((b) => b.textContent === "Remove card")?.click();
    expect(remove).toHaveBeenCalled();
    const go = vi.fn();
    const off = await draw(
      <CvdPageView view={viewOf(record({ panel: false }), PROFILE, NOW)} go={go} remove={vi.fn()} showRisk preview={false} />,
    );
    off.querySelector("button")?.click();
    expect(go).toHaveBeenCalledWith("health/cvd/survey");
  });
});
