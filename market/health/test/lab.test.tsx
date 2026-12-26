// @vitest-environment happy-dom
import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Deps } from "../src/client/deps.ts";
import { panelOf, testsOf } from "../src/client/lab/lab-model.ts";
import type { LatestRow } from "../src/client/lib/health/db/latest.ts";
import { standardName } from "../src/client/names.ts";
import { flush, openApp } from "./open-app.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => applyLanguages(["en"]));

afterEach(() => {
  applyLanguages(["zh-Hans"]);
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const day = (m: number, d: number): number => Date.UTC(2026, m - 1, d, 2);
let n = 0;

async function save(deps: Deps, at: number, rows: { metric: string; name: string; value: number; unit: string }[]) {
  n++;
  const r = await deps.db.rpc.ingestOcr({
    sha: n.toString(16).padStart(64, "0"),
    source: "ai",
    items: rows.map((x) => ({ name: x.name, v: x.value, unit: x.unit, named: x.metric, text: x.name })),
    text: "",
    at,
    tz: 480,
    dated: true,
  });
  await deps.db.rpc.confirmReview({
    importId: r.importId,
    rows: rows.map((x) => ({ metric: x.metric, start_ms: at, tz_min: 480, value: x.value, unit: x.unit })),
    strict: true,
    noOverwrite: true,
  });
}

const GLUCOSE = "loinc:2345-7";
const CHOLESTEROL = "loinc:2093-3";

const seed = async (d: Deps) => {
  await save(d, day(1, 3), [
    { metric: GLUCOSE, name: "Glucose", value: 97, unit: "mg/dL" },
    { metric: CHOLESTEROL, name: "Cholesterol", value: 180, unit: "mg/dL" },
  ]);
  await save(d, day(3, 20), [{ metric: GLUCOSE, name: "Glucose", value: 110, unit: "mg/dL" }]);
};

const items = (box: ParentNode) => [...box.querySelectorAll<HTMLElement>(".h-lab-r")];
const tap = async (el: Element | null | undefined) => {
  if (!(el instanceof HTMLElement)) throw new Error("nothing to tap");
  await act(async () => el.click());
  await flush();
};

test("the lab page opens on the newest result of every item, with the time before and a name to copy", async () => {
  const wrote: string[] = [];
  const { box, went } = await openApp("lab", async (d) => {
    await seed(d);
    d.copy = async (line) => wrote.push(line) > 0;
  });
  await flush();
  const rows = items(box);
  expect(rows).toHaveLength(2);
  const glucose = rows.find((r) => r.textContent?.includes("110"));
  expect(glucose?.querySelector(".h-lab-was")?.textContent).toContain("97");
  for (const r of rows) expect(r.querySelector(".h-std")).not.toBeNull();
  await tap(glucose?.querySelector(".h-std"));
  expect(wrote).toHaveLength(1);
  expect(wrote[0]).toContain("Glucose");
  expect(wrote[0]).not.toContain("2345-7");
  expect(box.textContent).not.toContain("2345-7");
  await tap(glucose?.querySelector(".h-open"));
  expect(went.at(-1)).toBe(`health/lab/item/${encodeURIComponent(GLUCOSE)}`);
  await tap([...box.querySelectorAll("button")].find((b) => b.textContent?.includes("Lab history")));
  expect(went.at(-1)).toBe("health/lab/history");
});

test("the time before is an earlier day, not a second source of the same test", async () => {
  const { box } = await openApp("lab", async (d) => {
    await save(d, day(1, 3), [{ metric: GLUCOSE, name: "Glucose", value: 97, unit: "mg/dL" }]);
    await save(d, day(3, 20), [{ metric: GLUCOSE, name: "Glucose", value: 109, unit: "mg/dL" }]);
    await save(d, day(3, 20) + 60_000, [{ metric: GLUCOSE, name: "Glucose", value: 110, unit: "mg/dL" }]);
  });
  await flush();
  const was = items(box)[0]?.querySelector(".h-lab-was")?.textContent;
  expect(was).toContain("97");
  expect(was).not.toContain("109");
});

test("lab history lists test days, newest first, and a day shows only what was tested then", async () => {
  const { box, went, show } = await openApp("lab/history", seed);
  await flush();
  const days = [...box.querySelectorAll<HTMLElement>(".h-page .h-rows:first-of-type .h-rowbtn")];
  expect(days).toHaveLength(2);
  expect(days[0]?.textContent).toContain("1 result");
  expect(days[1]?.textContent).toContain("2 results");
  await tap(days[1]);
  expect(went.at(-1)).toBe("health/lab/day/2026-01-03");
  await show("lab/day/2026-01-03");
  await flush();
  expect(items(box)).toHaveLength(2);
  expect(box.textContent).toContain("97");
  expect(box.textContent).not.toContain("110");
});

test("one lab item shows all its results, newest first, with one name to copy", async () => {
  const { box } = await openApp(`lab/item/${encodeURIComponent(GLUCOSE)}`, seed);
  await flush();
  expect(items(box).map((r) => r.querySelector(".h-v")?.textContent)).toEqual([
    expect.stringContaining("110"),
    expect.stringContaining("97"),
  ]);
  expect(box.querySelectorAll(".h-std")).toHaveLength(1);
  expect(box.querySelector(".h-chg-plot")).not.toBeNull();
});

test("the lab page keeps its room while results load, says when they cannot be read, and invites a first upload", async () => {
  const waiting = await openApp("lab", async (d) => {
    const { rpc } = d.db;
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (k === "history" ? () => new Promise(() => {}) : Reflect.get(o, k)) }) };
  });
  await flush();
  expect(waiting.box.querySelector(".h-page .h-bones")).not.toBeNull();
  expect(waiting.box.textContent).not.toContain("No lab results yet");

  const broken = await openApp("lab", async (d) => {
    const { rpc } = d.db;
    d.db = {
      ...d.db,
      rpc: new Proxy(rpc, { get: (o, k) => (k === "history" ? () => Promise.reject(new Error("x")) : Reflect.get(o, k)) }),
    };
  });
  await flush();
  expect(broken.box.querySelector(".h-page .h-bones")).toBeNull();
  expect(broken.box.textContent).toContain("Can’t read the data.");
  expect(broken.box.textContent).not.toContain("No lab results yet");

  const empty = await openApp("lab", () => {});
  await flush();
  expect(empty.box.textContent).toContain("No lab results yet");
});

test("history gives each item its own results, newest first, and nothing for an unknown item", async () => {
  let got: LatestRow[] = [];
  await openApp("", async (d) => {
    await seed(d);
    got = await d.db.rpc.history({ codes: [CHOLESTEROL, GLUCOSE, "loinc:0-0"] });
  });
  expect(got.map((r) => [r.code, r.value])).toEqual([
    [CHOLESTEROL, 180],
    [GLUCOSE, 110],
    [GLUCOSE, 97],
  ]);
  expect(testsOf(got).map((x) => x.results.length)).toEqual([1, 2]);
});

test.each([
  ["Glucose [Mass/volume] in Serum or Plasma", "sugar"],
  ["Glucose [Mass/volume] in Urine", "urine"],
  ["Alkaline phosphatase [Enzymatic activity/volume] in Serum or Plasma", "liver"],
  ["Phosphate [Mass/volume] in Serum or Plasma", "mineral"],
  ["Hemoglobin [Mass/volume] in Blood", "blood"],
  ["Hemoglobin A1c/Hemoglobin.total in Blood", "sugar"],
  ["Glucose-6-Phosphate dehydrogenase [Enzymatic activity/volume] in Red Blood Cells", "blood"],
  ["Insulin-like growth factor-I [Mass/volume] in Serum or Plasma", "other"],
  ["Parathyrin.intact [Mass/volume] in Serum or Plasma", "other"],
  ["Parathyroid hormone", "other"],
  ["Something never seen", "other"],
])("%s belongs to %s", (name, panel) => {
  expect(panelOf(name)).toBe(panel);
});

test("an item with only a local name has no standard name to show", () => {
  expect(standardName({ local: "X", abbr: null, en: null, loinc: null })).toBeNull();
});
