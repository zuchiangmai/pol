// @vitest-environment happy-dom
import { applyLanguages } from "@pol/locale/words";
import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { dueStamps } from "../src/client/board/check-ins.tsx";
import { StampBookProvider, visitsOf } from "../src/client/devices/visit/book.ts";
import { Finish } from "../src/client/devices/visit/finish.tsx";
import type { Stamped } from "../src/client/devices/visit/visits.ts";
import type { BodyScan } from "../src/client/lib/health/db/lab-results.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date(2026, 11, 26, 10, 0).getTime();
const DAY = 86_400_000;
const roots: Root[] = [];
const kept: [string, number][] = [];
const went: string[] = [];
let pins = 0;

beforeEach(async () => {
  await applyLanguages(["en"]);
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.replaceChildren();
  kept.length = 0;
  went.length = 0;
  pins = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const scan = (at: number): BodyScan => ({ start_ms: at, tz_min: 0, device: "s", values: { "x:body_skeletal_muscle_mass": 30 } });
const deps = {
  now: () => Date.now(),
  shell: { go: (to: string) => void went.push(to) },
  db: {
    pin: () => {
      pins++;
      let held = true;
      return () => {
        if (held) pins--;
        held = false;
      };
    },
  },
} as unknown as Parameters<typeof Finish>[0]["deps"];

let set: (next: { scans?: BodyScan[] | null; stamped?: Stamped | null; reviews?: number }) => void = () => {};
let current: { scans: BodyScan[] | null; stamped: Stamped | null; reviews: number };

function Page({ from, children }: { from: typeof current; children: ReactNode }) {
  const [s, setS] = useState(from);
  current = s;
  set = (next) => setS((was) => ({ ...was, ...next }));
  return (
    <StampBookProvider
      value={{
        results: { scans: s.scans, fd: [], rides: [], dynamo: [] },
        stamped: s.stamped,
        reviews: s.reviews,
        keep: (kind, at) => {
          kept.push([kind, at]);
          setS((was) => ({ ...was, stamped: { ...was.stamped, [kind]: at } }));
        },
      }}
    >
      {children}
    </StampBookProvider>
  );
}

const open = (scans: BodyScan[] | null, stamped: Stamped | null = {}, at = NOW) => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  act(() =>
    root.render(
      <Page from={{ scans, stamped, reviews: 0 }}>
        <Finish deps={deps} test={{ kind: "seca", device: "s", at }} />
      </Page>,
    ),
  );
  return box;
};
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = (box: HTMLElement) => box.querySelector<HTMLButtonElement>('button[aria-label="Stamp"]');
const status = (box: HTMLElement) => box.querySelector('[role="status"]')?.textContent;

test("the ring inks by itself, the figures show before the stamp, and one press keeps this measurement's time", async () => {
  const box = open([scan(NOW), scan(NOW - 30 * DAY)]);
  expect(box.textContent).toContain("Your result is in");
  expect(press(box)).toBeNull();
  await pass(2_000);
  expect(box.querySelector("dl")?.textContent).toContain("30.0kg");
  expect(status(box)).toBe("Result saved. Skeletal muscle mass 30.0 kg");
  expect(box.textContent).toContain("Visit 2");
  expect(document.activeElement).toBe(press(box));
  expect(pins).toBe(1);
  const button = press(box);
  act(() => {
    button?.click();
    button?.click();
  });
  expect(kept).toEqual([["seca", NOW]]);
  expect(document.activeElement?.textContent).toBe("See report");
  expect(box.textContent).toContain("Stamp 2");
  expect(status(box)).toBe("Stamp 2");
  expect(pins).toBe(0);
  expect(dueStamps(visitsOf({ scans: current.scans, fd: [], rides: [], dynamo: [] }), current.stamped ?? {}, NOW)).toEqual({});
});

test("a second test the same day shows the stamped ticket at once", () => {
  const box = open([scan(NOW), scan(NOW - 3_600_000)], { seca: NOW - 3_600_000 });
  expect(press(box)).toBeNull();
  expect(box.textContent).toContain("This visit is already stamped.");
  expect(box.querySelector("dl")?.textContent).toContain("30.0kg");
  expect(kept).toEqual([]);
});

test("stamps read late show the visit as stamped instead of offering it again", () => {
  const box = open([scan(NOW)], null);
  expect(press(box)).toBeNull();
  act(() => set({ stamped: { seca: NOW } }));
  expect(press(box)).toBeNull();
  expect(box.textContent).toContain("This visit is already stamped.");
});

test("reduced motion skips the ink", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  expect(press(open([scan(NOW)]))).not.toBeNull();
});

test("a test finished before midnight and stamped after it is not given again", async () => {
  const late = new Date(2026, 11, 25, 23, 59).getTime();
  const box = open([scan(late)], {}, late);
  await pass(2_000);
  expect(box.textContent).toContain("Stamp this visit.");
  act(() => press(box)?.click());
  expect(dueStamps(visitsOf({ scans: current.scans, fd: [], rides: [], dynamo: [] }), current.stamped ?? {}, NOW)).toEqual({});
});

test("waits for the list to catch up, and says so when the result needs a look instead", async () => {
  const box = open([]);
  expect(box.textContent).toContain("Putting your data together…");
  act(() => set({ scans: [scan(NOW)] }));
  expect(box.textContent).toContain("Your result is in");
  const other = open([]);
  act(() => set({ reviews: 1 }));
  expect(other.textContent).toContain("needs your confirmation");
});

test("when the stamps can't be read the figures still show and the stamp is left to the home page", () => {
  const box = open([scan(NOW)], null);
  expect(press(box)).toBeNull();
  expect(box.querySelector("dl")?.textContent).toContain("30.0kg");
  expect(box.textContent).toContain("See report");
});

test("an unstamped ticket lets the database go after ten minutes", async () => {
  open([scan(NOW)]);
  await pass(2_000);
  expect(pins).toBe(1);
  await pass(10 * 60_000);
  expect(pins).toBe(0);
});

test("a result that never shows up ends the wait and points to the report", async () => {
  open([]);
  expect(document.body.textContent).toContain("Putting your data together…");
  await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
  expect(document.body.textContent).not.toContain("Putting your data together…");
  expect(document.body.textContent).toContain("Open the report to check it.");
});
