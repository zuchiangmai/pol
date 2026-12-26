// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Deps } from "../src/client/deps.ts";
import type { DynamoCheck, DynamoLive, DynamoSession } from "../src/client/devices/dynamo/dynamo-flow.ts";
import type { DynamoTest } from "../src/client/devices/dynamo/dynamo-model.ts";
import { DynamoSelf } from "../src/client/devices/dynamo/dynamo-self.tsx";
import { StampBookProvider } from "../src/client/devices/visit/book.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date(2026, 11, 26, 10, 0).getTime();
const roots: Root[] = [];
const nothing = () => {};

beforeEach(async () => {
  await applyLanguages(["en"]);
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
});

type Pick = { mode: "force" | "rom"; side: "left" | "right"; movement: string };

function rig(o: { kept?: DynamoSession } = {}) {
  const started: Pick[] = [];
  let live: DynamoLive | null = null;
  let tell: (r: DynamoCheck) => void = () => {};
  let session: DynamoSession | null = o.kept ?? null;
  let stops = 0;
  const say = (more: Partial<Extract<DynamoCheck, { ok: true }>> = {}) => {
    if (session) tell({ ok: true, session, taken: 0, bad: 0, unsaved: false, older: 0, ...more });
  };
  const deps = {
    now: () => Date.now(),
    visible: () => true,
    onVisible: () => () => {},
    shell: { go: () => {} },
    db: { pin: () => () => {} },
    dynamoLive: (_: string, on: DynamoLive) => {
      live = on;
      on.state({ state: "available", detail: "idle", since: null, open: 0 });
      return () => {};
    },
    dynamo: {
      saved: async () => (session ? { session: session.id, feed: "f" } : null),
      follow: (_: string, w: { onResult(r: DynamoCheck): void }) => {
        tell = w.onResult;
        say();
        return () => {};
      },
      start: async (_: string, pick: Pick) => {
        started.push(pick);
        session = { id: `s${started.length}`, state: "open", from: Date.now(), to: null, result: null, reason: null, ...pick };
        return { ok: true, session: session.id };
      },
      stop: async () => {
        stops++;
        return { ok: true };
      },
    },
  } as unknown as Deps;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const draw = (dynamo: DynamoTest[]) =>
    act(async () =>
      root.render(
        <StampBookProvider value={{ results: { scans: [], fd: [], rides: [], dynamo }, stamped: {}, reviews: 0, keep: () => {} }}>
          <DynamoSelf deps={deps} device="dynamo-01" name="VALD DynaMo Plus" back={() => {}} changed={nothing} />
        </StampBookProvider>,
      ),
    );
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const sample = async (v: number[], bad = false) => {
    await act(async () => live?.sample({ at: Date.now(), mode: "force", v, peak: Math.max(...v), battery: 80, bad }));
    await pass(1000);
  };
  return {
    box,
    started,
    draw,
    pass,
    sample,
    stops: () => stops,
    squeeze: async (n: number, peak = 300) => {
      for (let i = 0; i < n; i++) await sample([0, 100, peak, 100, 0]);
    },
    close: async (o: { older?: number; reason?: DynamoSession["reason"] } = {}) => {
      if (session) session = { ...session, state: "closed", to: Date.now(), result: "ready", reason: o.reason ?? "user" };
      await act(async () => say({ older: o.older ?? 0 }));
    },
    tap: (text: string) =>
      act(async () => {
        const b = [...box.querySelectorAll("button")].find((x) => x.textContent?.trim() === text);
        if (!b) throw new Error(`${text}: ${box.textContent}`);
        b.click();
      }),
    press: () => act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="Stamp"]')?.click()),
    has: (text: string) => !!box.textContent?.includes(text),
  };
}

const saved = (uid: string, side: "left" | "right", best: number, at: number): DynamoTest => ({
  uid,
  source_id: 1,
  device: "dynamo-01",
  start_ms: at,
  end_ms: at + 20_000,
  tz_min: 0,
  side,
  movement: "grip",
  mode: "force",
  best,
  bad_s: 0,
  reps: 3,
});

test("left then right, one tap between them, and it ends by itself", async () => {
  const r = rig();
  await r.draw([]);
  await r.tap("Start the left hand");
  expect(r.started).toEqual([{ mode: "force", side: "left", movement: "grip" }]);
  await r.squeeze(2);
  expect(r.has("Left 2/3, right 0/3")).toBe(true);
  expect(r.has("Squeeze as hard as you can, then let go. Repeat if asked.")).toBe(true);
  await r.squeeze(1);
  expect(r.has("Left hand done. Put the device down first, then start the right hand.")).toBe(true);
  await r.tap("Start the right hand");
  expect(r.started[1]?.side).toBe("right");
  await r.squeeze(3);
  expect(r.has("Left 3/3, right 3/3")).toBe(true);
  expect(r.has("Both sides done. Ending in")).toBe(true);
  await r.pass(5_000);
  expect(r.stops()).toBe(1);
});

test("squeezing again while it counts down goes back to measuring, and the countdown starts over", async () => {
  const r = rig();
  await r.draw([]);
  await r.tap("Start the left hand");
  await r.squeeze(3);
  await r.sample([0, 100, 200, 250, 300]);
  expect(r.has("Left hand done.")).toBe(false);
  await r.sample([200, 100, 0, 0, 0]);
  await r.tap("Start the right hand");
  await r.squeeze(3);
  await r.pass(2_000);
  await r.sample([0, 100, 200, 250, 300]);
  expect(r.has("Ending in")).toBe(false);
  await r.pass(10_000);
  expect(r.stops()).toBe(0);
  await r.sample([200, 100, 0, 0, 0]);
  await r.pass(3_000);
  expect(r.stops()).toBe(0);
  await r.pass(2_000);
  expect(r.stops()).toBe(1);
});

test("a side that lost data isn't done, and can be tested again", async () => {
  const r = rig();
  await r.draw([]);
  await r.tap("Start the left hand");
  await r.sample([0, 100, 300, 100, 0], true);
  await r.squeeze(3);
  expect(r.has("Left hand done.")).toBe(false);
  expect(r.has("Some data was lost this time.")).toBe(true);
  await r.tap("Put the device down, then retest this side");
  expect(r.started.map((x) => x.side)).toEqual(["left", "left"]);
  expect(r.has("Left 0/3, right 0/3")).toBe(true);
});

test("the ticket waits for the other hand's result, at most 30 seconds", async () => {
  const r = rig();
  await r.draw([]);
  await r.tap("Start the left hand");
  await r.squeeze(3);
  await r.tap("Start the right hand");
  await r.squeeze(1);
  const right = saved("s2", "right", 429, Date.now());
  await r.close({ older: 1, reason: "idle" });
  await r.draw([right]);
  expect(r.has("Putting your data together…")).toBe(true);
  expect(r.has("No effort for 60 seconds, so the test ended.")).toBe(true);
  await r.pass(30_000);
  expect(r.has("Your result is in")).toBe(true);
  expect(r.has("No effort for 60 seconds, so the test ended.")).toBe(true);
  await r.pass(2_000);
  expect(r.box.querySelector("dl")?.textContent).toBe("Right, best429N");
  await r.draw([right, saved("s1", "left", 401, right.start_ms - 60_000)]);
  expect(r.box.querySelector("dl")?.textContent).toBe("Right, best429NLeft, best401NDifference7%");
  expect(r.has("Your result is in")).toBe(false);
});

test("after the ticket another movement can be chosen, starting from nothing", async () => {
  const r = rig();
  await r.draw([]);
  await r.tap("Start the left hand");
  await r.squeeze(3);
  await r.close();
  await r.draw([saved("s1", "left", 401, Date.now())]);
  await r.pass(2_000);
  await r.press();
  await r.tap("Test another movement");
  expect(r.box.querySelector("details")?.open).toBe(true);
  expect(r.has("Your result is in")).toBe(false);
  await r.tap("Start the left hand");
  expect(r.has("Left 0/3, right 0/3")).toBe(true);
});

test("opened again in the middle of a test, the count starts from nothing and the test can still be ended", async () => {
  const kept: DynamoSession = {
    id: "k",
    state: "open",
    from: NOW - 30_000,
    to: null,
    result: null,
    reason: null,
    mode: "force",
    side: "right",
    movement: "grip",
  };
  const r = rig({ kept });
  await r.draw([]);
  await r.squeeze(1);
  expect(r.has("Left 0/3, right 1/3")).toBe(true);
  await r.tap("End Test");
  expect(r.stops()).toBe(1);
});
