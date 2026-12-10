// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { BikeRide } from "../src/client/devices/bike/bike-model.ts";
import { BikeReport, BikeReportRow } from "../src/client/devices/bike/bike-report.tsx";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => document.body.replaceChildren());

const T0 = Date.UTC(2026, 10, 20, 9, 0);
const ride: BikeRide = {
  source_id: 1,
  device: "kickr-bike-01",
  start_ms: T0,
  end_ms: T0 + 20 * 60_000,
  tz_min: 0,
  values: { "x:bike/power_avg": 150 },
  np: 160,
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
  expect(row.querySelector(".h-report-t b")?.textContent).toBe("骑行功率");

  const page = mount(<BikeReport rides={[ride]} series={async () => null} back={() => {}} />);
  await act(async () => {});
  expect(page.querySelector("h1")?.textContent).toBe("骑行功率");
});
