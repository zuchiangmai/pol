// @vitest-environment happy-dom

import { domain } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import lex from "../src/client/lib/health/ocr/loinc.json" with { type: "json" };
import { indexOf, type Lexicon } from "../src/client/lib/health/ocr/loinc.ts";
import { REPORT_METRICS } from "../src/client/lib/health/ocr/metrics.ts";
import { lineCode, metricTerm, termLine, termTag, withoutAbbr } from "../src/client/names.ts";
import { MetricName } from "../src/client/parts.tsx";
import { reportTerms, termOfRow } from "../src/client/report-terms.ts";
import { lineName } from "../src/client/review-form.ts";

vi.hoisted(() => {
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => document.body.replaceChildren());

const index = indexOf(lex as Lexicon, REPORT_METRICS);

test("a known lab result carries its local name, abbreviation, English name and LOINC code on one line", () => {
  const hb = metricTerm("loinc:718-7", "Hemoglobin [Mass/volume] in Blood");
  expect(hb).toEqual({ local: "血红蛋白", abbr: "HGB", en: "Hemoglobin", loinc: "718-7" });
  expect(termTag(hb)).toBe("HGB");
  expect(termLine(hb)).toBe("血红蛋白 · HGB · Hemoglobin · LOINC 718-7");
});

test("an abbreviation already in the local name is not said twice", () => {
  const alt = metricTerm("loinc:1742-6", "Alanine aminotransferase");
  expect(alt.local).toBe("谷丙转氨酶");
  expect(termLine(alt)).toBe("谷丙转氨酶 · ALT · Alanine aminotransferase · LOINC 1742-6");
});

test("a mass or molar twin shares its seed's names", () => {
  expect(metricTerm("loinc:2000-8", "Calcium [Moles/volume] in Serum or Plasma")).toMatchObject({ abbr: "Ca", en: "Calcium" });
});

test("an uncurated LOINC code shows no tag, keeps its English name without the bracketed axes, and other codes show nothing", () => {
  const other = metricTerm("loinc:99999-9", "Something rare [Mass/volume] in Serum");
  expect(other).toMatchObject({ abbr: null, en: "Something rare", loinc: "99999-9" });
  expect(termTag(other)).toBeNull();
  const steps = metricTerm("x:steps", "Steps");
  expect(steps).toMatchObject({ abbr: null, en: null, loinc: null });
  expect(termTag(steps)).toBeNull();
});

test("a report row gets the same international names as the saved metric, under its printed name", () => {
  const row = termOfRow(index, { name: "血红蛋白(HGB)", analyte: "Hemoglobin", unit: "g/L", v: 145 });
  const saved = metricTerm("loinc:718-7", "Hemoglobin");
  expect(row).toEqual(saved);
  expect(termLine(row ?? saved)).toBe("血红蛋白 · HGB · Hemoglobin · LOINC 718-7");
});

test("an abbreviation the name already carries in brackets or after a slash is taken out of it", () => {
  expect(withoutAbbr("血红蛋白(HGB)", "HGB")).toBe("血红蛋白");
  expect(withoutAbbr("估算肾小球滤过率（eGFR，2021）", "eGFR")).toBe("估算肾小球滤过率（2021）");
  expect(withoutAbbr("SGPT/ALT", "ALT")).toBe("SGPT");
  expect(withoutAbbr("HGB", "HGB", "Hemoglobin")).toBe("Hemoglobin");
  expect(withoutAbbr("血红蛋白(g/L)", "HGB")).toBe("血红蛋白(g/L)");
  expect(withoutAbbr("白蛋白/球蛋白比值(A/G)", "A/G")).toBe("白蛋白/球蛋白比值");
  expect(withoutAbbr("25-羟基维生素D3(25(OH)D3)", "25(OH)D3")).toBe("25-羟基维生素D3");
  expect(withoutAbbr("血红蛋白(HGB, g/L)", "HGB")).toBe("血红蛋白(g/L)");
  expect(withoutAbbr("Creatinine (CREA, serum)", "CREA")).toBe("Creatinine (serum)");
  expect(metricTerm("loinc:98979-8", "eGFR").local).not.toContain("eGFR");
});

test("a row whose recognized analyte disagrees with the lexicon match shows only its printed name", () => {
  expect(termOfRow(index, { name: "血红蛋白", analyte: "Ferritin", unit: "g/L", v: 145 })).toBeNull();
  expect(termOfRow(index, { name: "血红蛋白", unit: "g/L", v: 145 })).toBeNull();
  expect(termOfRow(index, { name: "XQ-77", analyte: "Hemoglobin", unit: "g/L", v: 145 })).toBeNull();
});

test("a row printed only as its abbreviation gets the short name in the person's language, never the catalog's long name", () => {
  expect(termOfRow(index, { name: "CO2", analyte: "Carbon dioxide", unit: "mmol/L", v: 24 })).toMatchObject({
    local: domain("health")("Carbon dioxide"),
    abbr: "CO2",
  });
  const local = metricTerm("loinc:2028-9", "Carbon dioxide, total [Moles/volume] in Serum or Plasma").local;
  expect(local).toBe(domain("health")("Carbon dioxide"));
  expect(local).not.toBe("Carbon dioxide");
});

test("the namer loads the lexicon once and tries again after a failed load", async () => {
  const load = vi
    .fn<() => Promise<Lexicon>>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(lex as Lexicon);
  const names = reportTerms(load);
  const rows = [{ name: "血红蛋白", analyte: "Hemoglobin", unit: "g/L", v: 145 }];
  await expect(names(rows)).rejects.toThrow("offline");
  expect((await names(rows))[0]?.abbr).toBe("HGB");
  await names(rows);
  expect(load).toHaveBeenCalledTimes(2);
});

test("clicking the abbreviation copies the whole line without opening the row; without a copier it is plain text", () => {
  const copied: string[] = [];
  const opened = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  document.body.addEventListener("click", opened);
  const root = createRoot(host);
  const term = metricTerm("loinc:718-7", "Hemoglobin");
  act(() =>
    root.render(
      <>
        <MetricName term={term} copy={(line) => copied.push(line)} />
        <MetricName term={term} />
      </>,
    ),
  );
  const [chip, plain] = [...host.querySelectorAll(".h-mn-x")];
  expect(chip?.tagName).toBe("BUTTON");
  expect(chip?.textContent).toBe("HGB");
  expect(chip?.getAttribute("data-tip")).toContain("Hemoglobin");
  for (const shown of [chip?.getAttribute("data-tip"), chip?.getAttribute("aria-label"), plain?.getAttribute("title"), host.textContent])
    expect(shown).not.toMatch(/LOINC|718-7/);
  act(() => (chip as HTMLButtonElement).click());
  expect(copied).toEqual(["血红蛋白 · HGB · Hemoglobin · LOINC 718-7"]);
  expect(opened).not.toHaveBeenCalled();
  expect(plain?.tagName).toBe("SPAN");
  document.body.removeEventListener("click", opened);
  act(() => root.unmount());
});

test("every code for one test shares one name, so a person never sees the same test named two ways", () => {
  const names = ["loinc:1742-6", "loinc:1743-4", "loinc:1744-2"].map((code) => metricTerm(code, "x").local);
  expect(new Set(names).size).toBe(1);
  expect(names[0]).not.toBe("Alanine aminotransferase");
});

test("report review lines name a LOINC-coded item without its code and keep other source codes", () => {
  expect(lineCode("loinc:718-7")).toBeNull();
  expect(lineName("loinc:718-7")).toBe(domain("health")("Hemoglobin"));
  expect(lineName("loinc:718-7")).not.toMatch(/718-7/);
  expect(lineName("loinc:99999-9")).toBe("");
  expect(lineCode("lab:hb")).toBe("lab:hb");
  expect(lineName("lab:hb")).toBe("lab:hb");
});
