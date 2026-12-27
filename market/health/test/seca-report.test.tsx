// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act, useState } from "react";
import { beforeAll, expect, test, vi } from "vitest";
import { SecaReport } from "../src/client/devices/seca/seca.tsx";
import { adultAt, arcPoint, bandAt, bmiScale, C, SSMM, SSMM_BI } from "../src/client/devices/seca/seca-model.ts";
import { type PdfFor, SecaPdfLink } from "../src/client/devices/seca/seca-pdf.tsx";
import { StampBookProvider } from "../src/client/devices/visit/book.ts";
import { mount, settle, setupHealthTestEnv } from "./health-harness.tsx";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});
setupHealthTestEnv();
beforeAll(async () => {
  await applyLanguages(["en"]);
});

const AT = Date.UTC(2026, 11, 22, 8);
const scan = (values: Record<string, number | string | null>) => ({ start_ms: AT, tz_min: 0, device: "seca-mbca-01", values });
const adult = { get: async () => ({ birth: "1990-05" }) };

const KEY = [
  "Skeletal muscle mass",
  "Body fat percentage",
  "Visceral adipose tissue",
  "Segmental skeletal muscle mass",
  "Body composition chart",
  "Body mass index",
];
const MORE = [
  "Fat mass index",
  "Fat-free mass index",
  "Skeletal muscle index (MRI)",
  "Skeletal muscle mass over age",
  "Phase angle",
  "Water ratio",
  "Appendicular skeletal muscle index (DXA)",
  "Waist circumference",
  "Body water",
  "Skeletal muscle mass over age (BMI-independent)",
  "Segmental skeletal muscle mass (BMI-independent)",
  "Bioelectrical impedance vector analysis",
  "TRU Body Score",
  "Resting energy expenditure",
  "Weight",
];

const bands = [
  { start: 0, end: 2, tone: "ok" as const },
  { start: 2, end: 4, tone: "warn" as const },
  { start: 4, end: 6, tone: "bad" as const },
];

test("a value falls in the band that starts at or below it, and the last band keeps its top", () => {
  expect(bandAt(bands, 0)).toBe(0);
  expect(bandAt(bands, 1.99)).toBe(0);
  expect(bandAt(bands, 2)).toBe(1);
  expect(bandAt(bands, 4)).toBe(2);
  expect(bandAt(bands, 6)).toBe(2);
  expect(bandAt(bands, -1)).toBe(0);
  expect(bandAt(bands, 9)).toBe(2);
  expect(bandAt([], 1)).toBe(-1);
});

test("the BMI scale always spans the WHO cut-offs and the value", () => {
  expect(bmiScale(22)).toEqual({ min: 15, max: 40 });
  expect(bmiScale(13.2)).toEqual({ min: 12, max: 40 });
  expect(bmiScale(44.5)).toEqual({ min: 15, max: 46 });
});

test("adult means 18 or older on the day of the test, from a valid birth month", () => {
  expect(adultAt("2008-12", AT)).toBe(true);
  expect(adultAt("2009-01", AT)).toBe(false);
  expect(adultAt(null, AT)).toBe(false);
  expect(adultAt("2008", AT)).toBe(false);
});

test("the muscle gauge runs from left at -3 through the top at 0 to right at +3", () => {
  expect(arcPoint(-3, 50, 60, 60)).toEqual({ x: 10, y: 60 });
  expect(arcPoint(0, 50, 60, 60)).toEqual({ x: 60, y: 10 });
  expect(arcPoint(3, 50, 60, 60)).toEqual({ x: 110, y: 60 });
  expect(arcPoint(9, 50, 60, 60)).toEqual({ x: 110, y: 60 });
});

const older = { ...scan({ "x:body_skeletal_muscle_mass": 24, [C.fmp]: 20, [SSMM.torso]: 11 }), start_ms: AT - 30 * 86_400_000 };

const full = scan({
  ...Object.fromEntries([...Object.values(C), ...Object.values(SSMM), ...Object.values(SSMM_BI)].map((c) => [c, 20])),
  [C.bcc]: "Normal",
});

test("the six key cards come first, and the other fifteen wait closed under More measurements", async () => {
  const box = mount(<SecaReport scans={[full]} back={() => {}} />);
  await settle(2);
  const titles = (root: Element) => [...root.querySelectorAll(".h-sec h3")].map((h) => h.textContent);
  expect(titles(box)).toEqual([...KEY, ...MORE]);
  const more = box.querySelector("details") as HTMLDetailsElement;
  expect(more.querySelector("summary")?.textContent).toContain("More measurements");
  expect(more.open).toBe(false);
  expect(titles(more)).toEqual(MORE);
  const helps = [...box.querySelectorAll(".h-sec-why")].map((b) => b.getAttribute("aria-label"));
  expect(helps).toEqual(KEY.map((k) => `What is ${k}?`));
});

test("a card with nothing measured is left out, and visceral fat still says what it needs", async () => {
  const box = mount(<SecaReport scans={[scan({ "loinc:29463-7": 70 })]} back={() => {}} />);
  await settle(2);
  const titles = [...box.querySelectorAll(".h-sec h3")].map((h) => h.textContent);
  expect(titles).toEqual(["Visceral adipose tissue", "Body mass index", "Weight"]);
  expect(box.textContent).not.toContain("No data");
});

test("the muscle history sits between the fat tiles and the body figure, for an earlier test too", async () => {
  const box = mount(
    <SecaReport scans={[scan({ "x:body_skeletal_muscle_mass": 25, [C.fmp]: 20, [SSMM.torso]: 11 }), older]} back={() => {}} />,
  );
  await settle(2);
  const heads = () => [...box.querySelectorAll(".h-sec :is(h2, h3)")].map((h) => h.textContent).slice(0, 5);
  const order = ["Skeletal muscle mass", "Body fat percentage", "Visceral adipose tissue", "Over time", "Segmental skeletal muscle mass"];
  expect(heads()).toEqual(order);
  const press = async (find: (b: HTMLButtonElement) => boolean) =>
    act(async () => ([...box.querySelectorAll("button")].find(find) as HTMLButtonElement).click());
  await press((b) => b.getAttribute("aria-label") === "History");
  await press((b) => b.closest(".h-sec-hist") !== null && b.getAttribute("aria-current") === null);
  expect(box.textContent).toContain("Back to Latest");
  expect(heads().slice(0, 3)).toEqual(order.slice(0, 3));
});

test("the muscle card carries that day's stamp once the visit was stamped, and none before", async () => {
  const shown = async (stamped: { seca: number } | null) => {
    const book = { results: { scans: [scan({}), older], fd: null, rides: null, dynamo: null }, stamped, reviews: 0, keep: () => {} };
    const box = mount(
      <StampBookProvider value={book}>
        <SecaReport scans={[scan({ "x:body_skeletal_muscle_mass": 25 }), older]} back={() => {}} />
      </StampBookProvider>,
    );
    await settle(2);
    return box.querySelector('[aria-label="Skeletal muscle mass"] .h-smm-stamp')?.textContent ?? null;
  };
  expect(await shown({ seca: AT })).toContain("Dec 22");
  expect(await shown({ seca: older.start_ms })).toBeNull();
});

test("a help button opens and closes its card's explanation", async () => {
  const box = mount(<SecaReport scans={[scan({ "x:visceral_adipose_tissue": 1.5 })]} back={() => {}} />);
  await settle(2);
  const card = box.querySelector('[aria-label="Visceral adipose tissue"]') as HTMLElement;
  const btn = card.querySelector(".h-sec-why") as HTMLButtonElement;
  const about = card.querySelector(`#${CSS.escape(btn.getAttribute("aria-controls") ?? "")}`) as HTMLElement;
  expect(btn.getAttribute("aria-expanded")).toBe("false");
  expect(about.hidden).toBe(true);
  expect(about.textContent).toContain("Lower is better.");
  expect(about.textContent).not.toContain("The bar shows");
  await act(async () => btn.click());
  expect(btn.getAttribute("aria-expanded")).toBe("true");
  expect(about.hidden).toBe(false);
  await act(async () => btn.click());
  expect(about.hidden).toBe(true);
});

test("an adult's BMI gets the WHO bar, with the level judged on the true value", async () => {
  const at = async (bmi: number) => {
    const box = mount(<SecaReport scans={[scan({ "loinc:39156-5": bmi })]} back={() => {}} profile={adult} />);
    await settle(3);
    const card = box.querySelector('[aria-label="Body mass index"]') as HTMLElement;
    return {
      shown: card.querySelector(".h-sec-v")?.textContent,
      level: card.querySelector(".h-bands-lv span")?.textContent,
      aria: card.querySelector(".h-bands")?.getAttribute("aria-label"),
      ticks: [...card.querySelectorAll(".h-bands-ticks small")].map((s) => s.textContent),
    };
  };
  expect((await at(18.49)).level).toBe("Underweight");
  expect((await at(18.5)).level).toBe("Normal");
  const edge = await at(24.99);
  expect(edge.level).toBe("Normal");
  expect(edge.shown).toBe("24.99 kg/m²");
  expect((await at(25)).level).toBe("Overweight");
  expect((await at(29.99)).level).toBe("Overweight");
  const obese = await at(30);
  expect(obese.level).toBe("Obese");
  expect(obese.ticks).toEqual(["18.5", "25", "30"]);
  expect(obese.aria).toBe(
    "Body mass index 30.0 kg/m², Obese. Underweight: below 18.5. Normal: 18.5 to 25. Overweight: 25 to 30. Obese: from 30.",
  );
});

test("no BMI bar without a known adult age", async () => {
  for (const profile of [undefined, { get: async () => ({}) }, { get: async () => ({ birth: "2012-01" }) }]) {
    const box = mount(<SecaReport scans={[scan({ "loinc:39156-5": 22 })]} back={() => {}} {...(profile ? { profile } : {})} />);
    await settle(3);
    const card = box.querySelector('[aria-label="Body mass index"]') as HTMLElement;
    expect(card.querySelector(".h-sec-v")?.textContent).toBe("22.0 kg/m²");
    expect(card.querySelector(".h-bands")).toBeNull();
  }
});

test("the muscle gauge shows the z-score, flags values beyond the scale, and is absent without one", async () => {
  const card = async (z: number | null) => {
    const box = mount(<SecaReport scans={[scan({ "x:body_skeletal_muscle_mass": 25, "x:seca/zsmi": z })]} back={() => {}} />);
    await settle(2);
    return box.querySelector('[aria-label="Skeletal muscle mass"]') as HTMLElement;
  };
  const mid = await card(-0.4);
  expect(mid.querySelector(".h-smm")?.getAttribute("aria-label")).toBe("Muscle mass z-score -0.40");
  expect(mid.textContent).not.toContain("Beyond the scale.");
  expect((await card(3.6)).textContent).toContain("Beyond the scale.");
  const none = await card(null);
  expect(none.querySelector(".h-smm")).toBeNull();
  expect(none.querySelector(".h-sec-about")?.textContent).not.toContain("half circle");
});

test("the VAT card shows the level in words, the bands, the boundaries and this time's waist", async () => {
  const box = mount(
    <SecaReport
      scans={[
        scan({
          "x:visceral_adipose_tissue": 2.5,
          "x:seca/vat_increased_from": 2.3,
          "x:seca/vat_high_from": 3.6,
          "x:seca/vat_level": "Increased",
          "x:waist_circumference": 0.89,
        }),
      ]}
      back={() => {}}
    />,
  );
  await settle(2);
  const card = box.querySelector('[aria-label="Visceral adipose tissue"]') as HTMLElement;
  expect(card.querySelector(".h-sec-v")?.textContent).toBe("2.5 L");
  expect(card.querySelector(".h-bands-lv span")?.textContent).toBe("Increased");
  expect(card.querySelector(".h-bands")?.getAttribute("aria-label")).toBe(
    "Visceral fat 2.5 L, Increased. Normal: below 2.3. Increased: 2.3 to 3.6. High: from 3.6.",
  );
  expect([...card.querySelectorAll(".h-bands-ticks small")].map((s) => s.textContent)).toEqual(["2.3", "3.6"]);
  expect(card.textContent).toContain("Waist this time: 89 cm");
});

test("a VAT just under a boundary is shown with enough decimals to stay on its side", async () => {
  const box = mount(
    <SecaReport
      scans={[scan({ "x:visceral_adipose_tissue": 2.29, "x:seca/vat_increased_from": 2.3, "x:seca/vat_high_from": 3.6 })]}
      back={() => {}}
    />,
  );
  await settle(2);
  const card = box.querySelector('[aria-label="Visceral adipose tissue"]') as HTMLElement;
  expect(card.querySelector(".h-sec-v")?.textContent).toBe("2.29 L");
  expect(card.querySelector(".h-bands-lv span")?.textContent).toBe("Normal");
});

test("without both boundaries the VAT card shows only the value", async () => {
  const box = mount(<SecaReport scans={[scan({ "x:visceral_adipose_tissue": 2.5, "x:seca/vat_increased_from": 2.3 })]} back={() => {}} />);
  await settle(2);
  const card = box.querySelector('[aria-label="Visceral adipose tissue"]') as HTMLElement;
  expect(card.querySelector(".h-sec-v")?.textContent).toBe("2.5 L");
  expect(card.querySelector(".h-bands")).toBeNull();
  expect(card.textContent).not.toContain("Waist this time");
});

test("a missing VAT says why from whether the result has a waist", async () => {
  const text = async (values: Record<string, number>) => {
    const box = mount(<SecaReport scans={[scan(values)]} back={() => {}} />);
    await settle(2);
    return (
      (
        box.querySelector(
          '[aria-label="Visceral adipose tissue"] .h-sec-vrow, [aria-label="Visceral adipose tissue"] .h-note',
        ) as HTMLElement
      ).textContent ?? ""
    );
  };
  expect(await text({ "x:waist_circumference": 0.84 })).toBe("Visceral fat couldn’t be worked out this time.");
  expect(await text({ "loinc:29463-7": 70 })).toBe(
    "Visceral fat needs your waist. Next time, enter it on the seca screen in the cm field with the waist icon.",
  );
});

test("the waist from the device is shown to one decimal, without a trailing .0", async () => {
  const shown = async (m: number) => {
    const box = mount(<SecaReport scans={[scan({ "x:visceral_adipose_tissue": 1.5, "x:waist_circumference": m })]} back={() => {}} />);
    await settle(2);
    return (box.querySelector('[aria-label="Visceral adipose tissue"]') as HTMLElement).textContent ?? "";
  };
  expect(await shown(0.845)).toContain("Waist this time: 84.5 cm");
  expect(await shown(0.84)).toContain("Waist this time: 84 cm");
});

const report = (pdfFor: PdfFor, at = AT) =>
  mount(<SecaReport scans={[{ ...scan({ [C.smm]: 24 }), start_ms: at }]} back={() => {}} pdfFor={pdfFor} profile={adult} />);

test("the PDF kept with the measurement opens from the report, however old the measurement is", async () => {
  const box = await report(async () => ({ got: "file", file: new Blob(["%PDF-"], { type: "application/pdf" }) }), AT - 400 * 86_400_000);
  await settle();
  expect(box.querySelector<HTMLAnchorElement>(".h-sec-pdf")?.href).toMatch(/^blob:/);
});

test("a download that failed can be tried again in place", async () => {
  let up = false;
  const box = await report(async () => (up ? { got: "file", file: new Blob(["%PDF-"]) } : { got: "failed" }));
  await settle();
  expect(box.querySelector(".h-sec-nopdf")?.textContent).toContain("The PDF report didn’t download.");
  up = true;
  await act(async () => box.querySelector<HTMLButtonElement>(".h-sec-nopdf button")?.click());
  await settle();
  expect(box.querySelector(".h-sec-pdf")).not.toBeNull();
  expect(box.querySelector(".h-sec-nopdf")).toBeNull();
});

test("without a PDF the report says where to get it only while the server still has it", async () => {
  const none: PdfFor = async () => ({ got: "none" });
  vi.spyOn(Date, "now").mockReturnValue(AT + 86_400_000);
  const fresh = await report(none);
  await settle();
  expect(fresh.textContent).toContain("in another browser");
  vi.spyOn(Date, "now").mockReturnValue(AT + 8 * 86_400_000);
  const old = await report(none);
  await settle();
  expect(old.textContent).not.toContain("in another browser");
  vi.restoreAllMocks();
});

function Refreshing({ pdfFor }: { pdfFor: PdfFor }) {
  const [n, setN] = useState(0);
  return (
    <>
      <button type="button" id="again" onClick={() => setN(n + 1)} />
      {n < 2 ? <SecaPdfLink scan={scan({ n })} pdfFor={pdfFor} /> : null}
    </>
  );
}

test("a refresh of the data leaves the open PDF's address alone, and leaving the report frees it", async () => {
  const freed = vi.spyOn(URL, "revokeObjectURL");
  const read = vi.fn<PdfFor>(async () => ({ got: "file", file: new Blob(["%PDF-"]) }));
  const box = await mount(<Refreshing pdfFor={read} />);
  await settle();
  const href = box.querySelector<HTMLAnchorElement>(".h-sec-pdf")?.href;
  const again = () => act(async () => box.querySelector<HTMLButtonElement>("#again")?.click());
  await again();
  await settle();
  expect(box.querySelector<HTMLAnchorElement>(".h-sec-pdf")?.href).toBe(href);
  expect(freed).not.toHaveBeenCalled();
  await again();
  expect(freed).toHaveBeenCalledWith(href);
  freed.mockRestore();
});
