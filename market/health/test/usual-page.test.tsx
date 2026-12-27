// @vitest-environment happy-dom
import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { Today, tilesOf } from "../src/client/board/today.tsx";
import { codeIn, UsualPage } from "../src/client/board/usual-page.tsx";
import type { Deps } from "../src/client/deps.ts";
import { Spark } from "../src/client/devices/spark.tsx";
import type { LatestRow } from "../src/client/lib/health/db/latest.ts";
import type { DayValue } from "../src/client/lib/health/db/recent-days.ts";
import { addDays } from "../src/client/lib/health/score/sleep/clock.ts";

beforeAll(() => applyLanguages(["en"]));
beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 24, 12), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

const TODAY = "2026-12-24";
const RHR = "loinc:40443-4";
const STEPS = "loinc:55423-8";
const row = (code: string): LatestRow => ({
  code,
  name: code,
  unit: code === RHR ? "/min" : "",
  agg: code === RHR ? "instant" : "cumulative",
  start_ms: new Date(2026, 11, 24, 8).getTime(),
  end_ms: null,
  tz_min: 0,
  value: 61,
  corrected: false,
  connector: "apple",
  externalId: "",
  sourceName: "",
});
const daysOf = (code: string, n: number): DayValue[] =>
  Array.from({ length: n }, (_, i) => ({ code, day: addDays(TODAY, i - n + 1), value: 60 + (i % 5) }));

async function open(code: string, read: () => Promise<DayValue[]>) {
  const box = document.createElement("div");
  document.body.append(box);
  const deps = { db: { rpc: { recentDays: read } } } as object as Deps;
  await act(async () => {
    createRoot(box).render(
      <UsualPage deps={deps} code={code} row={row(code)} stamp={0} on failed={false} retry={() => {}} back={() => {}} />,
    );
  });
  return box;
}
const press = (box: HTMLElement, name: string) =>
  act(async () => [...box.querySelectorAll("button")].find((b) => b.textContent === name)?.click());

test("each line compared with your usual opens the page of that figure", async () => {
  const box = document.createElement("div");
  const went: string[] = [];
  await act(async () => {
    createRoot(box).render(<Today tiles={tilesOf([row(RHR)], [], TODAY)} now={Date.now()} go={(p) => went.push(p)} />);
  });
  await act(async () => box.querySelector("button")?.click());
  expect(went).toHaveLength(1);
  expect(codeIn((went[0] as string).slice("health/".length))).toBe(RHR);
});

test("shows the newest day, the usual range, a line, and each day of the period picked", async () => {
  const box = await open(RHR, async () => daysOf(RHR, 60));
  expect(box.textContent).toContain("Usually 60–64");
  expect(box.querySelector(".h-sl-path")).not.toBeNull();
  expect(box.querySelectorAll(".h-lab-r")).toHaveLength(30);
  expect(box.textContent).not.toContain("Showing the newest");
  await press(box, "90 days");
  expect(box.textContent).toContain("Showing the newest 30");
});

test("steps leave out the day that is not over", async () => {
  const box = await open(STEPS, async () => daysOf(STEPS, 5));
  expect(box.querySelectorAll(".h-lab-r")).toHaveLength(4);
  expect(box.querySelector(".h-lab-r")?.textContent).toContain("Yesterday");
});

test("the wording follows the figures shown, not the decimals behind them", async () => {
  const days = daysOf(RHR, 20).map((d, i) => ({ ...d, value: i === 19 ? 64.4 : i % 2 ? 60 : 64.1 }));
  const box = await open(RHR, async () => days);
  expect(box.textContent).toContain("Within your usual range");
});

test("steps counted only today still show, as on the home screen", async () => {
  const box = await open(STEPS, async () => daysOf(STEPS, 1));
  expect(box.querySelector(".h-lab-big")?.textContent).toContain("61");
});

test("offers to try again when the days can't be read", async () => {
  let bad = true;
  const box = await open(RHR, async () => {
    if (bad) throw new Error("no");
    return daysOf(RHR, 10);
  });
  bad = false;
  await press(box, "Try Again");
  expect(box.querySelectorAll(".h-lab-r")).toHaveLength(10);
});

test("draws no line until there are three results", async () => {
  const points = [1, 2, 3].map((n) => ({ at: n * 86_400_000, v: 20 + n, tz: 0 }));
  const draw = (n: number) => renderToStaticMarkup(<Spark days={points.slice(0, n)} noise={{ share: 0.05 }} />);
  expect(draw(1)).toBe("");
  expect(draw(2)).toBe("");
  expect(draw(3)).toContain("polyline");
  const box = await open(RHR, async () => daysOf(RHR, 2));
  expect(box.querySelector(".h-sl-path")).toBeNull();
  expect(box.querySelectorAll(".h-lab-r")).toHaveLength(2);
});
