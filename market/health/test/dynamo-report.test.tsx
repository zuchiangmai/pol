// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { DynamoTest } from "../src/client/devices/dynamo/dynamo-model.ts";
import { DynamoReport } from "../src/client/devices/dynamo/dynamo-report.tsx";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => document.body.replaceChildren());

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 10, 6, 0);
const test1 = (
  n: number,
  movement: string,
  mode: "force" | "rom",
  side: "left" | "right",
  at: number,
  best: number,
  bad_s = 0,
): DynamoTest => ({
  uid: "t",
  source_id: n,
  device: "dynamo-01",
  start_ms: at,
  end_ms: at + 20_000,
  tz_min: 0,
  side,
  movement,
  mode,
  best,
  bad_s,
  reps: 3,
});
const TESTS = [
  test1(6, "grip", "force", "right", T0 + 60_000, 268),
  test1(5, "grip", "force", "left", T0, 312),
  test1(4, "shoulder_flexion", "rom", "right", T0 - DAY + 60_000, 142, 1),
  test1(3, "shoulder_flexion", "rom", "left", T0 - DAY, 156),
  test1(2, "shoulder_flexion", "rom", "right", T0 - 6 * DAY, 131),
  test1(1, "shoulder_flexion", "rom", "left", T0 - 6 * DAY, 148),
];

const mount = async (tests: DynamoTest[] | null, asked: string[] = []) => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const series = async (x: DynamoTest) => {
    asked.push(`${x.side}:${x.start_ms}`);
    return [
      [x.start_ms, 0],
      [x.start_ms + 200, x.best ?? 0],
      [x.start_ms + 400, 0],
    ] as [number, number][];
  };
  await act(async () => root.render(<DynamoReport tests={tests} series={series} back={() => {}} />));
  await act(async () => {});
  return box;
};

test("the report compares the latest test of each side for one movement at a time, with the change since last time", async () => {
  const asked: string[] = [];
  const page = await mount(TESTS, asked);
  expect([...page.querySelectorAll(".h-seg button")].map((b) => b.textContent)).toEqual(["握力", "肩前屈"]);
  expect(page.querySelector(".h-dyn-verdict")?.textContent).toBe("左侧比右侧强 14%。");
  expect([...page.querySelectorAll(".h-dyn-bar b")].map((b) => b.textContent)).toEqual(["312 N", "268 N"]);
  expect(page.querySelector('.h-dyn-bar[data-side="left"]')?.hasAttribute("data-top")).toBe(true);
  expect(page.querySelectorAll(".h-dyn-plot polyline")).toHaveLength(2);

  await act(async () =>
    ([...page.querySelectorAll<HTMLButtonElement>(".h-seg button")].find((b) => b.textContent === "肩前屈") as HTMLButtonElement).click(),
  );
  await act(async () => {});
  expect(page.querySelector(".h-dyn-verdict")?.textContent).toBe("左侧活动幅度比右侧大 9%。");
  expect([...page.querySelectorAll(".h-dyn-bar small")].map((s) => s.textContent)).toEqual(["较上次8°", "较上次11°"]);
  const rows = [...page.querySelectorAll<HTMLButtonElement>(".h-dyn-item")];
  expect(rows).toHaveLength(2);
  expect(rows[0]?.textContent).toContain("有数据丢失");
  expect(rows[0]?.textContent).toContain("142°");
});

const click = async (b: Element | null | undefined) => {
  await act(async () => (b as HTMLButtonElement).click());
  await act(async () => {});
};

test("selecting a test shows only its curve, and selecting it again goes back to both sides", async () => {
  const asked: string[] = [];
  const page = await mount(
    TESTS.filter((x) => x.movement === "shoulder_flexion"),
    asked,
  );
  const rows = () => [...page.querySelectorAll<HTMLButtonElement>(".h-dyn-item")];
  await click(rows()[1]);
  expect(rows()[1]?.getAttribute("aria-pressed")).toBe("true");
  expect(page.querySelectorAll(".h-dyn-plot polyline")).toHaveLength(1);
  expect(asked.at(-1)).toBe(`left:${T0 - DAY}`);
  await click(rows()[1]);
  expect(rows()[1]?.getAttribute("aria-pressed")).toBe("false");
  expect(page.querySelectorAll(".h-dyn-plot polyline")).toHaveLength(2);
  expect([...page.querySelectorAll("h2")].map((x) => x.textContent)).toContain("肩前屈");
});

test("the history lists the days of the chosen movement, and an earlier day shows the page as it stood then", async () => {
  const page = await mount(TESTS);
  const days = () => [...page.querySelectorAll<HTMLButtonElement>(".h-sec-hist button")];
  await click(page.querySelector(".h-top-r button"));
  expect(days()).toHaveLength(1);
  await click([...page.querySelectorAll(".h-seg button")].find((b) => b.textContent === "肩前屈"));
  expect(days().map((d) => d.querySelector("small")?.textContent)).toEqual(["左侧 156° · 右侧 142°", "左侧 148° · 右侧 131°"]);
  await click(days()[1]);
  expect(days()).toHaveLength(0);
  expect(page.querySelector(".h-banner")?.textContent).toContain("2026年12月4日");
  expect([...page.querySelectorAll(".h-dyn-bar b")].map((b) => b.textContent)).toEqual(["148°", "131°"]);
  expect(page.querySelector(".h-dyn-bar .h-sec-d")).toBeNull();
  await click(page.querySelector(".h-banner button"));
  expect(page.querySelector(".h-banner")).toBeNull();
});

test("a side last tested on an earlier day says when", async () => {
  const page = await mount([test1(2, "grip", "force", "right", T0, 268), test1(1, "grip", "force", "left", T0 - DAY, 312)]);
  const sides = [...page.querySelectorAll(".h-dyn-bar")].map((x) => x.querySelector("small")?.textContent ?? "");
  expect(sides[0]).toMatch(/9/);
  expect(sides[1]).toBe("");
});

test("one side alone asks for the other side, and no test says how to start one", async () => {
  const one = await mount([test1(1, "grip", "force", "left", T0, 300)]);
  expect(one.querySelector(".h-dyn-verdict")?.textContent).toBe("再测另一侧，就能看到左右不对称。");
  expect(one.querySelector('.h-dyn-bar[data-side="right"] small')?.textContent).toBe("还没测");
  const none = await mount([]);
  expect(none.textContent).toContain("还没有握力的检测记录。");
  expect(none.textContent).toContain("在检测室扫描设备上的二维码");
});
