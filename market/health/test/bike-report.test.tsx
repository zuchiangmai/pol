// @vitest-environment happy-dom
import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { BikeReport, BikeReportRow } from "../src/client/devices/bike/bike-report.tsx";
import type { BikeRide } from "../src/client/lib/health/lab/bike.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => document.body.replaceChildren());

const T0 = Date.UTC(2026, 10, 20, 9, 0);
const ride: BikeRide = {
  uid: "t",
  source_id: 1,
  device: "kickr-bike-01",
  start_ms: T0,
  end_ms: T0 + 20 * 60_000,
  tz_min: 0,
  values: { "x:bike/power_avg": 150 },
  np: 160,
  fitness: { efforts: [], peak: null, hasHr: false, kg: null, rest: null },
};

const mount = (node: React.ReactNode) => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() => root.render(node));
  return box;
};

test("the bike report and its home row name the device, as the seca and ForceDecks reports do", async () => {
  const row = mount(<BikeReportRow ride={ride} go={() => {}} />);
  expect(row.querySelector(".h-report-t b")?.textContent).toBe("VO2 max");

  const page = mount(<BikeReport rides={[ride]} series={async () => null} rider={null} go={() => {}} back={() => {}} />);
  await act(async () => {});
  expect(page.querySelector("h1")?.textContent).toBe("VO2 max");
});

test("the report shows the ride's VO2 max with what it used, or why there is none and what would help", async () => {
  await applyLanguages(["en"]);
  const fitness = {
    efforts: [{ power: 140, hr: 138, late: false }],
    peak: null,
    hasHr: true,
    kg: { value: 75, at: T0 },
    rest: 60,
  };
  const rider = { birth: "1986-05", bpMed: false, pregnant: false, careful: false };
  const go = vi.fn();
  const show = async (r: BikeRide, who = rider) => {
    const box = mount(<BikeReport rides={[r]} series={async () => null} rider={who} go={go} back={() => {}} />);
    await act(async () => {});
    return box.querySelector('[aria-label="Maximal oxygen uptake"]');
  };
  const ok = (await show({ ...ride, fitness }))?.textContent ?? "";
  expect(ok).toMatch(/^Maximal oxygen uptakeVO2 maxThe most oxygen your body can use.*4\d mL\/kg\/min/);
  expect(ok).toContain("Weight used75 kg");
  expect(ok).toContain("Max heart rate, from your age180 /min");
  expect(ok).toContain("sometimes more than 20% off");
  expect((await show({ ...ride, fitness }, { ...rider, bpMed: true }))?.textContent).toContain("You take blood pressure medicine.");
  const easy = { ...ride, fitness: { ...fitness, efforts: [{ power: 60, hr: 90, late: false }] } };
  expect((await show(easy))?.textContent).toContain("ride a little harder");
  expect((await show(easy, { ...rider, careful: true }))?.textContent).not.toContain("harder");
  expect((await show({ ...ride, fitness: { ...fitness, rest: null } }))?.textContent).toContain(
    "A resting heart rate from a watch or ring makes this result more reliable.",
  );
  expect((await show({ ...ride, fitness }, { ...rider, pregnant: true }))?.textContent).toContain("Pregnancy raises heart rate");
  expect(
    (await show({ ...ride, start_ms: Date.now() - 100 * 86_400_000, fitness: { ...fitness, kg: null } }))?.querySelector(".h-res-go"),
  ).toBeNull();
  const noKg = await show({ ...ride, start_ms: Date.now() - 86_400_000, fitness: { ...fitness, kg: null } });
  noKg?.querySelector<HTMLButtonElement>(".h-res-go")?.click();
  expect(go).toHaveBeenCalledWith("health/profile");
});
