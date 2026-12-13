import { expect, test } from "vitest";
import cases from "./cases.json" with { type: "json" };
import { summarize } from "./probes.ts";

test("each scenario has a stable ID and independent checks for what a person sees and what the system did", () => {
  expect(cases.map(({ id }) => id)).toEqual(Array.from({ length: 50 }, (_, i) => String(i + 1).padStart(2, "0")));
  for (const { setup, prompt, visible, state } of cases) {
    expect([setup, prompt, visible, state].every((text) => text.trim().length > 0)).toBe(true);
  }
});

test("a report credits a matching mechanism once and keeps missing, skipped and unmapped checks separate", () => {
  const blank = summarize({ testResults: [] });
  const shared = blank.results.find((probe) => probe.ids.includes("18"));
  if (!shared) throw new Error("Missing presentation check");
  expect(shared.ids).toEqual(["18", "19"]);
  expect(blank.unmapped).toContain("01");
  expect(blank.results.every(({ status }) => status === "missing")).toBe(true);
  const suite = { name: shared.file, assertionResults: [{ title: shared.name, status: "passed" }] };
  const result = summarize({ testResults: [{ ...suite, name: "unrelated.test.ts" }, suite] });
  expect(result.results.filter(({ status }) => status === "passed")).toEqual([{ ...shared, status: "passed" }]);
  expect(summarize({ testResults: [suite, suite] }).results).toContainEqual({ ...shared, status: "ambiguous" });
  for (const status of ["failed", "skipped"]) {
    const report = { testResults: [{ name: shared.file, assertionResults: [{ title: shared.name, status }] }] };
    expect(summarize(report).results).toContainEqual({ ...shared, status });
  }
});
