// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { daysFrom, NightRows } from "../src/client/board/sleep-chart.tsx";
import { deltaOf, isSound, readingsOf, sessionsOf, soundBest } from "../src/client/devices/forcedecks/fd-model.ts";
import { FdReport } from "../src/client/devices/forcedecks/fd-report.tsx";
import { outcomeOf } from "../src/client/devices/visit/outcome.ts";
import { isHighest } from "../src/client/lib/health/score/change.ts";
import type { RoomNight } from "../src/client/lib/health/score/room/report.ts";
import type { Night } from "../src/client/lib/health/score/sleep/night.ts";
import { summarize } from "../src/client/lib/health/score/sleep/summary.ts";
import { StageBars, StageTotals } from "../src/client/room/night-sky.tsx";

vi.hoisted(() => {
  process.env.TZ = "UTC";
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(async () => void (await applyLanguages(["en"])));
afterEach(() => document.body.replaceChildren());

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 1, 3);
const H = "x:fd/cmj/jump_height_imp_mom";
const F = "x:fd/cmj/jump_height_flight_time";
const mount = async (node: React.ReactNode) => {
  const box = document.createElement("div");
  document.body.append(box);
  await act(async () => createRoot(box).render(node));
  return box;
};
const jump = (at: number, high: number, flight: number | null) => ({
  uid: "t",
  device: "forcedecks-01",
  test: "cmj",
  start_ms: at,
  end_ms: at + 1000,
  tz_min: 0,
  values: { [H]: high, ...(flight === null ? {} : { [F]: flight }) },
});

test("charts start at the first night with data, and keep at least a week", () => {
  const days = Array.from({ length: 30 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`);
  expect(daysFrom([{ day: "2026-10-29" }, { day: "2026-10-30" }], days)).toEqual(days.slice(23));
  expect(daysFrom([{ day: "2026-10-12" }], days)[0]).toBe("2026-10-12");
  expect(daysFrom([], days)).toHaveLength(30);
});

test("each night is a row of its own, newest first, with no row for a night without data", async () => {
  const night = (day: string, from: number, hours: number) => ({
    day,
    start: Date.parse(`${day}T00:00:00Z`) + from * 3_600_000,
    end: Date.parse(`${day}T00:00:00Z`) + (from + hours) * 3_600_000,
    tz: 0,
    naps: [],
    sourceId: 1,
    asleep: hours * 60,
    bed: hours * 60,
  });
  const box = await mount(<NightRows nights={[night("2026-10-02", -1, 7), night("2026-10-05", 0.5, 6)]} />);
  const rows = [...box.querySelectorAll("li")];
  expect(rows.map((r) => r.querySelector(".h-nights-d")?.firstChild?.textContent)).toEqual(["10/5", "10/2"]);
  expect(rows.map((r) => r.querySelector(".h-nights-v > small")?.textContent)).toEqual(["00:30 – 06:30", "23:00 – 06:00"]);
  const bars = [...box.querySelectorAll<HTMLElement>(".h-nights-t i")].map((b) => Number.parseFloat(b.style.inlineSize));
  expect(bars.every((w) => w > 60)).toBe(true);
});

test("a night with only its waking known is one bar with the waking marked on it", async () => {
  const at = Date.UTC(2026, 9, 1, 17);
  const waking = [{ start: at + 3_600_000, end: at + 4_200_000, stage: "awake" }];
  const night = {
    window: { start: at, end: at + 7 * 3_600_000, tz: 0 },
    stages: waking,
    sleep: { start: at, end: at + 7 * 3_600_000, asleepMs: 24_600_000, bedMs: 25_200_000 },
  } as unknown as RoomNight;
  const box = await mount(
    <>
      <StageBars n={night} />
      <StageTotals n={night} />
    </>,
  );
  expect(box.querySelectorAll(".h-sky-s[data-bed] > span")).toHaveLength(2);
  expect([...box.querySelectorAll("li")].map((x) => x.textContent)).toEqual(["Asleep 6 hr 50 min", "Awake 10 min"]);
});

test("regularity says how many more nights it needs, by the kind of data the source gives", () => {
  const today = "2026-10-10";
  const needs = (kind: Night["kind"], ...days: string[]) =>
    summarize({
      candidates: days.map((day) => {
        const start = Date.parse(`${day}T00:00:00Z`);
        const end = start + 7 * 3_600_000;
        const slept = kind === "bed" ? null : end - start;
        return {
          day,
          sourceId: 1,
          kind,
          start,
          end,
          tz: 0,
          asleepMs: slept,
          bedMs: end - start,
          naps: [],
          napMs: 0,
          efficiency: null,
          stages: null,
        };
      }),
      today,
      age: 40,
      goal: { min: null, max: null },
      workdays: 31,
      asleepOf: () => [],
    }).regularityNeeds;
  expect(needs("staged", "2026-10-10")).toBe(5);
  expect(needs("staged", "2026-10-09", "2026-10-10")).toBe(4);
  expect(needs("staged", "2026-10-02", "2026-10-03")).toBe(5);
  expect(needs("total", "2026-10-04", "2026-10-06", "2026-10-08", "2026-10-10")).toBe(1);
  expect(needs("bed", "2026-10-10")).toBe(4);
});

test("a nap keeps its own colour when the night itself falls outside the chart", async () => {
  const at = (h: number) => Date.UTC(2026, 9, 2, h);
  const night = {
    day: "2026-10-02",
    start: at(19),
    end: at(23),
    tz: 0,
    naps: [{ start: at(13), end: at(14), tz: 0 }],
    asleep: 240,
    bed: 240,
  };
  const box = await mount(<NightRows nights={[night]} />);
  expect([...box.querySelectorAll(".h-nights-t i")].map((x) => x.hasAttribute("data-nap"))).toEqual([true]);
});

test("the report states a tracked change once, so no chip can contradict it", async () => {
  const box = await mount(
    <FdReport sessions={sessionsOf([jump(T0, 28, null), jump(T0 + DAY, 34, null), jump(T0 + 2 * DAY, 31, null)])} back={() => {}} />,
  );
  expect(box.querySelector(".h-chg-l")?.textContent).toContain("About the same");
  expect(box.querySelector(".h-sec-d")).toBeNull();
});

test("the visit's jump list leaves out a jump that can't be trusted", () => {
  const sessions = sessionsOf([jump(T0, 31, 29), jump(T0 + 60_000, 72, 17), jump(T0 + 120_000, 30, 28)]);
  const seen = outcomeOf(
    { scans: null, dynamo: null, rides: null, fd: sessions },
    { kind: "fd", device: "forcedecks-01", ids: [], since: T0 },
  );
  expect(seen?.figures.map((f) => f.value)).toEqual(["31.0", "30.0"]);
});

test("a jump whose two heights disagree is never the best nor compared when a sound one exists", () => {
  const odd = jump(T0 + DAY, 72, 17);
  expect(isSound(odd, "cmj")).toBe(false);
  expect(isSound(jump(T0, 30, 27), "cmj")).toBe(true);
  expect(isSound(jump(T0, 30, null), "cmj")).toBe(true);
  const mixed = sessionsOf([jump(T0, 30, 28), odd, jump(T0 + DAY + 60_000, 31, 29)]);
  expect(mixed[0]?.trials[mixed[0].best]?.values[H]).toBe(31);
  const list = sessionsOf([jump(T0, 30, 28), odd, jump(T0 + 2 * DAY, 32, 30)]);
  expect(list.map(soundBest)).toEqual([true, false, true]);
  expect(deltaOf(list, 0, H)).toBe(2);
  expect(readingsOf(list, 0, H).map((r) => r.v)).toEqual([30, 32]);
  expect([deltaOf(list, 1, H), readingsOf(list, 1, H)]).toEqual([null, []]);
});

test("a jump that can't be trusted is shown with the reason and no comparison", async () => {
  const box = await mount(<FdReport sessions={sessionsOf([jump(T0, 30, 28), jump(T0 + DAY, 72, 17)])} back={() => {}} />);
  expect(box.textContent).toContain("disagree, so it isn’t compared with other tests.");
  expect(box.querySelector(".h-chg")).toBeNull();
  expect(box.querySelector(".h-sec-d")).toBeNull();
});

test("the highest so far needs three days and a clear first place", () => {
  const days = (...v: number[]) => v.map((x, i) => ({ v: x, at: T0 + i * DAY, tz: 0 }));
  expect([isHighest(days(1, 2), 0), isHighest(days(1, 2, 3), 0), isHighest(days(1, 3, 3), 0)]).toEqual([false, true, false]);
  expect(isHighest(days(41.2, 41.3, 41.4), 0)).toBe(false);
});

test("an empty report offers the way to get tested", async () => {
  const start = vi.fn();
  const box = await mount(<FdReport sessions={[]} back={() => {}} start={start} />);
  const button = [...box.querySelectorAll("button")].find((b) => b.textContent === "How to get tested");
  await act(async () => button?.click());
  expect(start).toHaveBeenCalledOnce();
});
