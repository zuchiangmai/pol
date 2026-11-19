// @vitest-environment happy-dom
//
// 水钟's view: V0.2's clock, given V0.2's api built on
// the log the app hands over (flows.js). It draws a kept measurement, clears
// through the app after asking on a sheet, and takes one measurement of the
// page's opening.

import type { ClockEntry, ClockLog } from "@pol/app-kit/views/clock";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { ViewOs } from "../../src/os.ts";
import { summarize } from "../../src/v02/lib/perf.js";
import { ClockPage, takeOnce } from "../../src/views/clock/flows.js";

// The words are V0.2's language packs; these tests read the source words (as in ui.test.tsx).
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const roots: Root[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};
const drawn = (box: HTMLElement, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });

/**
 * The part of the shell's os the clock asks of: its name, a toast, the city, and V0.2's sheet, which puts the
 * HTML at the foot of the page and hands it to onMount. (The view is drawn here without the device: composing
 * it through UiService brings in @pol/device, whose types packages/ui/tsconfig.json does not check cleanly.)
 */
function shell(): ViewOs {
  const sheet: ViewOs["sheet"] = (html, onMount) => {
    const el = document.createElement("div");
    el.className = "sheet";
    el.innerHTML = html;
    document.body.append(el);
    const close = (): void => el.remove();
    for (const button of el.querySelectorAll("[data-close]")) (button as HTMLElement).onclick = close;
    onMount?.(el, close);
    return close;
  };
  return { title: () => "水钟", toast: () => {}, sheet, city: { now: () => null } } as unknown as ViewOs;
}

const draw = (api: ClockLog): HTMLElement => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  act(() => root.render(<ClockPage os={shell()} api={api} sub="" renderSlot={() => null} />));
  return box;
};

const AT = Date.UTC(2026, 10, 18, 4);

/** A page opening as V0.2's perf.js sums one up: the desk drawn at 812 ms. */
const opening = (): ClockEntry =>
  summarize({
    at: AT,
    path: "/",
    nav: { type: "navigate", proto: "h2", worker: false, connectStart: 5, connectEnd: 40, requestStart: 41, responseStart: 90, responseEnd: 120 },
    paints: [["first-paint", 150]],
    marks: { landing: 130, desk: 812, landed: 900 },
    res: [{ path: "/assets/main-abcdefgh.js", type: "script", start: 125, headers: 160, end: 300, transfer: 40_960, body: 40_000 }],
    tasks: [],
    env: { lang: "zh-CN", visits: 3, build: null },
  });

/** A log as 水钟 would hand it over, kept in memory. */
function log(entries: ClockEntry[]) {
  const listeners = new Set<() => void>();
  let list = entries;
  const say = (): void => {
    for (const listener of listeners) listener();
  };
  const calls = { clear: 0, added: [] as ClockEntry[] };
  const api: ClockLog = {
    list: () => list,
    has: (at) => list.some((e) => e.kind === "boot" && e.at === at),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async add(entry) {
      calls.added.push(entry);
      list = [...list, entry];
      say();
      return true;
    },
    async clear() {
      calls.clear++;
      list = [];
      say();
    },
  };
  return { api, calls };
}

test("the clock draws the kept opening and probe, and its parts", async () => {
  const { api } = log([
    opening(),
    {
      kind: "probe",
      at: AT + 60_000,
      rtt: 42,
      html: { ms: 30, bytes: 2048 },
      wave: { ms: 200, bytes: 409_600, n: 3, groups: {} },
      board: { ms: 50, bytes: 1024 },
      rate: 2000,
    },
  ]);
  const box = draw(api);
  await drawn(box, ".ck-head h1");
  expect(box.querySelector(".ck-head h1")?.textContent).toBe("水钟");
  expect(box.querySelector(".ck-probe")?.textContent).toBe("测试网络");
  // This opening: the desk in big type, the timeline's parts, the budget's marks, the folds.
  expect(box.querySelector(".ck-big b")?.textContent).toContain("812");
  expect(box.querySelector(".ck-big")?.textContent).toContain("桌面");
  expect(box.querySelectorAll(".ck-legend li").length).toBeGreaterThan(2);
  expect(box.querySelectorAll(".ck-checks li").length).toBeGreaterThan(0);
  expect([...box.querySelectorAll(".ck-fold summary")].map((s) => s.textContent)).toEqual(expect.arrayContaining(["设备与网络", "数据"]));
  // The probe, under 网络.
  expect(box.querySelector(".ck-probes li")?.textContent).toContain("往返");
  expect(box.querySelector(".ck-probes li")?.textContent).toContain("42");
});

test("nothing kept: the clock says so", async () => {
  const box = draw(log([]).api);
  await drawn(box, ".ck .empty");
  expect(box.querySelector(".ck .empty")?.textContent).toBe("暂无记录");
  expect(box.querySelector(".ck-data")).toBeNull();
});

test("清空 asks on a sheet, then reaches the app, and the clock follows", async () => {
  const { api, calls } = log([opening()]);
  const box = draw(api);
  await drawn(box, ".ck-data");
  (box.querySelector(".ck-data .danger") as HTMLElement).click();
  await settle();
  expect(calls.clear).toBe(0);
  // V0.2's sheet, word for word.
  expect(document.body.textContent).toContain("清空本机记录？");
  expect(document.body.textContent).toContain("删除后无法恢复");
  (document.querySelector("[data-yes]") as HTMLElement).click();
  await settle();
  expect(calls.clear).toBe(1);
  await drawn(box, ".ck .empty");
});

test("an opening is taken once the loading page is gone, and only once", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { api, calls } = log([]);
  performance.mark("sibian:landed");
  const stop = takeOnce(api);
  await vi.advanceTimersByTimeAsync(6000);
  expect(calls.added).toHaveLength(1);
  expect(calls.added[0]).toMatchObject({ kind: "boot", at: Math.round(performance.timeOrigin) });
  stop();
  // The same page again: already counted, nothing more.
  takeOnce(api)();
  const again = takeOnce(api);
  await vi.advanceTimersByTimeAsync(6000);
  again();
  expect(calls.added).toHaveLength(1);
});
