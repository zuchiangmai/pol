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
  expect([...page.querySelectorAll(".h-dyn-bar small")].map((s) => s.textContent)).toEqual(["较上次 +8°", "较上次 +11°"]);
  const rows = [...page.querySelectorAll<HTMLButtonElement>(".h-dyn-item")];
  expect(rows).toHaveLength(4);
  expect(rows[0]?.textContent).toContain("有数据丢失");
  expect(rows[0]?.textContent).toContain("142°");
});

test("selecting a test shows only its curve, and selecting it again goes back to both sides", async () => {
  const asked: string[] = [];
  const page = await mount(
    TESTS.filter((x) => x.movement === "shoulder_flexion"),
    asked,
  );
  const rows = () => [...page.querySelectorAll<HTMLButtonElement>(".h-dyn-item")];
  await act(async () => rows()[3]?.click());
  await act(async () => {});
  expect(rows()[3]?.getAttribute("aria-pressed")).toBe("true");
  expect(page.querySelectorAll(".h-dyn-plot polyline")).toHaveLength(1);
  expect(asked.at(-1)).toBe(`left:${T0 - 6 * DAY}`);
  await act(async () => rows()[3]?.click());
  await act(async () => {});
  expect(rows()[3]?.getAttribute("aria-pressed")).toBe("false");
  expect(page.querySelectorAll(".h-dyn-plot polyline")).toHaveLength(2);
  expect(page.querySelector(".h-dyn-head")?.textContent).toBe("肩前屈");
});

test("one side alone asks for the other side, and no test says how to start one", async () => {
  const one = await mount([test1(1, "grip", "force", "left", T0, 300)]);
  expect(one.querySelector(".h-dyn-verdict")?.textContent).toBe("再测另一侧，就能看到左右不对称。");
  expect(one.querySelector('.h-dyn-bar[data-side="right"] small')?.textContent).toBe("还没测");
  const none = await mount([]);
  expect(none.textContent).toContain("还没有肌力与活动度的检测记录。");
  expect(none.textContent).toContain("在检测室扫描设备上的二维码");
});
