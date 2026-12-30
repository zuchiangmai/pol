// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { BikePage } from "../src/client/board/bike-page.tsx";
import { DynamoReport } from "../src/client/devices/dynamo/dynamo-report.tsx";
import { FdReport } from "../src/client/devices/forcedecks/fd-report.tsx";
import { ReportWait } from "../src/client/devices/report-wait.tsx";
import { SecaReport } from "../src/client/devices/seca/seca.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(async () => void (await applyLanguages(["en"])));
beforeEach(() => void vi.useFakeTimers({ now: Date.UTC(2026, 11, 24) }));
afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

const show = async (node: React.ReactNode) => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(node));
  return { box, end: () => act(async () => root.unmount()) };
};
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const SLOW = "Taking a little longer than usual.";

test("each report shows its outline while it opens, with words only for a screen reader", async () => {
  for (const page of [
    <SecaReport key="s" scans={null} back={() => {}} />,
    <FdReport key="f" sessions={null} back={() => {}} />,
    <DynamoReport key="d" tests={null} series={async () => []} back={() => {}} />,
  ]) {
    const { box, end } = await show(page);
    expect(box.querySelectorAll(".h-rw .h-card").length).toBeGreaterThan(1);
    expect(box.querySelector('[role="status"]')?.textContent).toMatch(/^Opening \w/);
    expect(box.querySelector('[role="status"] > :not(.visually-hidden)')).toBeNull();
    expect(box.textContent).not.toMatch(/Opening…|Loading…/);
    await end();
  }
});

test("a long wait gets one line, and the clock carries over from one outline to the next", async () => {
  await pass(1_000);
  const shell = await show(<ReportWait kind="bike" silent />);
  await pass(5_000);
  expect(shell.box.textContent).not.toContain(SLOW);
  await shell.end();
  const page = await show(<ReportWait kind="bike" />);
  expect(page.box.querySelector<HTMLElement>(".h-rw")?.style.animationDelay).toBe("-4800ms");
  await pass(3_000);
  expect(page.box.textContent).toContain(SLOW);
  await page.end();
  await pass(1_000);
  const later = await show(<ReportWait kind="bike" />);
  expect(later.box.querySelector<HTMLElement>(".h-rw")?.style.animationDelay).toBe("200ms");
  expect(later.box.textContent).not.toContain(SLOW);
});

test("the bike page waits for what the VO2 max needs, but not for long", async () => {
  const ride = {
    source_id: 1,
    uid: "t",
    device: "kickr-bike-01",
    start_ms: Date.UTC(2026, 11, 20),
    end_ms: Date.UTC(2026, 11, 20, 0, 20),
    tz_min: 0,
    values: {},
    np: null,
    fitness: { efforts: [], peak: null, hasHr: false, kg: null, rest: null },
  };
  const open = (record: () => Promise<never>, rides: (typeof ride)[]) => {
    const deps = { db: { rpc: { cvdRecord: record }, revision: () => 0 }, profile: { get: async () => ({}) } };
    return show(
      <BikePage
        deps={deps as unknown as Parameters<typeof BikePage>[0]["deps"]}
        rides={rides}
        series={async () => null}
        stamp={0}
        on
        go={() => {}}
        back={() => {}}
      />,
    );
  };
  const never = () => new Promise<never>(() => {});
  const { box } = await open(never, [ride]);
  expect(box.querySelector(".h-rw")).not.toBeNull();
  await pass(2_000);
  expect(box.querySelector(".h-rw")).toBeNull();
  expect(box.querySelector(".h-bike-figs")).not.toBeNull();
  expect((await open(() => Promise.reject(new Error("down")), [ride])).box.querySelector(".h-rw")).toBeNull();
  expect((await open(never, [])).box.textContent).toContain("No rides yet");
});
