// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { sessionsOf } from "../src/client/devices/forcedecks/fd-model.ts";
import { FdReport, FdReportRow } from "../src/client/devices/forcedecks/fd-report.tsx";
import type { FdTrial } from "../src/client/lib/health/db/lab-results.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => document.body.replaceChildren());

const H = "x:fd/cmj/jump_height_imp_mom";
const T0 = Date.UTC(2026, 10, 20, 9, 0);
const DAY = 86_400_000;
const jump = (at: number, h: number, power: number): FdTrial => ({
  uid: "t",
  start_ms: at,
  tz_min: 0,
  device: "forcedecks-01",
  test: "cmj",
  values: { [H]: h, "x:fd/cmj/peak_power": power },
});
const sessions = sessionsOf([
  jump(T0, 18, 2000),
  jump(T0 + DAY, 20.5, 2100),
  jump(T0 + 2 * DAY, 19, 2050),
  jump(T0 + 2 * DAY + 60_000, 23.25, 2300),
  jump(T0 + 2 * DAY + 120_000, 21, 2200),
]);

const mount = (node: React.ReactNode) => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() => root.render(node));
  return box;
};
const press = (box: HTMLElement, text: string) =>
  act(() => [...box.querySelectorAll("button")].find((b) => b.textContent?.includes(text))?.click());
const value = (box: HTMLElement, name: string) =>
  [...box.querySelectorAll(".h-fd-vals > div")].find((d) => d.querySelector("dt")?.textContent === name)?.querySelector("dd")
    ?.textContent ?? "";

test("shows the latest time's best jump, its change from the time before's best, each jump, and the trend", () => {
  const box = mount(<FdReport sessions={sessions} back={() => {}} />);
  expect(box.textContent).toContain("反向纵跳（CMJ）");
  expect(box.querySelectorAll(".h-fd-jumps button")).toHaveLength(3);
  const result = () => box.querySelector(".h-sec-vrow")?.textContent;
  expect(result()).toBe("23.3 cm第 2 跳 · 最好");
  expect(value(box, "跳跃高度（冲量-动量法）")).toContain("23.3");
  expect(value(box, "跳跃高度（冲量-动量法）")).toBe("23.3 cm");
  expect(box.textContent).toContain("各项指标较上次");
  expect(box.querySelector(".h-chg")?.textContent).toMatch(/^历次变化跳跃高度/);
  expect(box.querySelectorAll(".h-chg-plot i")).toHaveLength(3);
  expect(value(box, "峰值功率")).toContain("200");
  press(box, "第 3 跳");
  expect(result()).toMatch(/^21 cm第 3 跳 · /);
  expect(value(box, "跳跃高度（冲量-动量法）")).toContain("21");
  expect(box.querySelector(".h-fd-vals .h-sec-d")).toBeNull();
  expect(box.textContent).not.toContain("各项指标较上次");
  expect(box.querySelector(".h-chg-l b")?.textContent).toBe("23.3 cm");
});

test("lists every time in the history, and an earlier one opens with a way back", () => {
  const box = mount(<FdReport sessions={sessions} back={() => {}} />);
  press(box, "历史");
  expect(box.textContent).toContain("3 次测试");
  const items = [...box.querySelectorAll(".h-sec-hist li")];
  expect(items).toHaveLength(3);
  act(() => items[2]?.querySelector("button")?.click());
  expect(box.textContent).toContain("这次跳了一下");
  expect(box.textContent).toContain("回到最新");
  expect(box.querySelector(".h-chg")).toBeNull();
  expect(box.querySelector(".h-fd-vals .h-sec-d")).toBeNull();
  expect(box.textContent).not.toContain("各项指标较上次");
});

test("says so when there's no test yet, and the home page's row opens the record", () => {
  const empty = mount(<FdReport sessions={[]} back={() => {}} />);
  expect(empty.textContent).toContain("暂无 VALD ForceDecks 测试");
  const went: string[] = [];
  const first = sessions[0];
  if (!first) throw new Error("no session");
  const row = mount(<FdReportRow session={first} go={(p) => went.push(p)} />);
  expect(row.querySelector(".h-report-t b")?.textContent).toBe("弹跳与爆发力");
  expect(row.textContent).toContain("3 跳");
  expect(row.textContent).toContain("23.3");
  press(row, "弹跳与爆发力");
  expect(went).toEqual(["health/fd"]);
});

test("calls a jump changed only beyond what two tests normally differ by", () => {
  const said = (second: number) =>
    mount(<FdReport sessions={sessionsOf([jump(T0, 20, 2000), jump(T0 + DAY, second, 2000)])} back={() => {}} />).querySelector(".h-chg")
      ?.textContent;
  expect(said(23.6)).toContain("和上次差不多");
  expect(said(24.4)).not.toContain("和上次差不多");
});
