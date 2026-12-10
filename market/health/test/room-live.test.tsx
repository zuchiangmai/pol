// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { BikeSample, BikeState, LiveHandlers } from "../src/client/devices/bike/bike-flow.ts";
import { BikeRoom, RoomGuard } from "../src/client/devices/bike/bike-room.tsx";
import { DOWN_MS, dueForRestart, keepLive, QUIET_MS, reloadWhenReachable, type Wake } from "../src/client/devices/bike/room-live.ts";
import { otherSpeed, speedIn, speedLabel, speedUnitOf } from "../src/client/devices/bike/speed.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STATE: BikeState = { state: "available", detail: "idle", since: 0, open: 0 };
const sample = (over: Partial<BikeSample> = {}): BikeSample => ({
  at: Date.now(),
  power: 180,
  cadence: 85,
  speed: 10,
  distance: 1200,
  hr: 132,
  ...over,
});

function rig() {
  const opened: LiveHandlers[] = [];
  let closed = 0;
  const open = (h: LiveHandlers) => {
    opened.push(h);
    return () => {
      closed += 1;
    };
  };
  const seen = { state: [] as BikeState[], samples: [] as BikeSample[], connected: [] as boolean[] };
  const on: LiveHandlers = {
    state: (s) => seen.state.push(s),
    sample: (s) => seen.samples.push(s),
    connected: (c) => seen.connected.push(c),
  };
  let woken: (() => void) | undefined;
  const wake: Wake = (fn) => {
    woken = fn;
    return () => {
      woken = undefined;
    };
  };
  return { opened, closed: () => closed, open, on, seen, wake, wakeUp: () => woken?.() };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

test("a stream that falls silent is reopened, and one that keeps talking is left alone", () => {
  const r = rig();
  const stop = keepLive(r.open, r.on, r.wake);
  expect(r.opened).toHaveLength(1);
  r.opened[0]?.connected(true);
  for (let i = 0; i < 60; i++) {
    vi.advanceTimersByTime(1_000);
    r.opened[0]?.sample(sample());
  }
  expect(r.opened).toHaveLength(1);
  vi.advanceTimersByTime(QUIET_MS + 5_000);
  expect(r.opened).toHaveLength(2);
  expect(r.closed()).toBe(1);
  expect(r.seen.connected).toEqual([true]);
  stop();
  expect(r.closed()).toBe(2);
});

test("a connection that keeps failing is closed and opened again with growing waits, and the screen says it is down", () => {
  const r = rig();
  const stop = keepLive(r.open, r.on, r.wake);
  r.opened[0]?.connected(false);
  vi.advanceTimersByTime(DOWN_MS);
  expect(r.closed()).toBe(1);
  expect(r.seen.connected.at(-1)).toBe(false);
  vi.advanceTimersByTime(2_000);
  expect(r.opened).toHaveLength(2);
  r.opened[1]?.connected(false);
  vi.advanceTimersByTime(DOWN_MS + 2_000);
  expect(r.opened).toHaveLength(2);
  vi.advanceTimersByTime(2_000);
  expect(r.opened).toHaveLength(3);
  r.opened[2]?.connected(true);
  r.opened[2]?.state(STATE);
  expect(r.seen.connected.at(-1)).toBe(true);
  expect(r.seen.state).toEqual([STATE]);
  stop();
});

test("a connection that recovers by itself within the grace period is kept", () => {
  const r = rig();
  const stop = keepLive(r.open, r.on, r.wake);
  r.opened[0]?.connected(false);
  vi.advanceTimersByTime(DOWN_MS - 1_000);
  r.opened[0]?.connected(true);
  vi.advanceTimersByTime(DOWN_MS * 3);
  expect(r.opened).toHaveLength(1);
  expect(r.closed()).toBe(0);
  stop();
});

test("the network or the page coming back reopens the stream at once, and nothing reopens after the stop", () => {
  const r = rig();
  const stop = keepLive(r.open, r.on, r.wake);
  r.wakeUp();
  expect(r.opened).toHaveLength(2);
  stop();
  r.wakeUp();
  vi.advanceTimersByTime(QUIET_MS * 3);
  expect(r.opened).toHaveLength(2);
});

test("the daily restart waits for the small hours, a screen loaded hours ago, and nobody riding", () => {
  const at = (h: number) => new Date(2026, 10, 30, h, 15);
  const loaded = new Date(2026, 10, 29, 9, 0).getTime();
  expect(dueForRestart(at(4), loaded, 0)).toBe(true);
  expect(dueForRestart(at(4), loaded, 1)).toBe(false);
  expect(dueForRestart(at(3), loaded, 0)).toBe(false);
  expect(dueForRestart(at(4), at(3).getTime(), 0)).toBe(false);
});

test("the screen reloads only when the server answers, so it never reloads into an offline page", async () => {
  const reload = vi.fn();
  expect(await reloadWhenReachable(async () => true, reload)).toBe(true);
  expect(await reloadWhenReachable(async () => false, reload)).toBe(false);
  expect(await reloadWhenReachable(() => Promise.reject(new TypeError("offline")), reload)).toBe(false);
  expect(reload).toHaveBeenCalledTimes(1);
});

test("speed is shown in the unit chosen before, else in the one the device's region uses", () => {
  expect(speedUnitOf(["zh-CN"])).toBe("kmh");
  expect(speedUnitOf(["en-US"])).toBe("mph");
  expect(speedUnitOf(["en-GB"])).toBe("mph");
  expect(speedUnitOf(["de-DE", "en-US"])).toBe("kmh");
  expect(speedUnitOf(["en-US"], "kmh")).toBe("kmh");
  expect(speedUnitOf(["zh-CN"], "mph")).toBe("mph");
  expect(speedUnitOf(["zh-CN"], "furlongs")).toBe("kmh");
  expect(speedUnitOf([])).toBe("kmh");
  expect(speedIn(10, "kmh")).toBeCloseTo(36);
  expect(speedIn(10, "mph")).toBeCloseTo(22.369, 2);
  expect(speedLabel("mph")).toBe("mph");
  expect(speedLabel("kmh")).toBe("km/h");
  expect(otherSpeed("kmh")).toBe("mph");
  expect(otherSpeed("mph")).toBe("kmh");
});

async function draw(node: React.ReactNode) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(node));
  return { box, unmount: () => act(() => root.unmount()) };
}

test("the room's screen shows live readings in English, clears them once they go stale, and uses the speed unit it was given", async () => {
  let h: LiveHandlers | undefined;
  const live = (_device: string, on: LiveHandlers) => {
    h = on;
    return () => {};
  };
  const screen = vi.fn(() => () => {});
  const onSpeed = vi.fn();
  const { box, unmount } = await draw(<BikeRoom device="kickr-01" live={live} speed="mph" onSpeed={onSpeed} screen={screen} />);
  expect(box.textContent).toContain("Connecting to the bike…");
  expect(box.textContent).toContain("Reconnecting…");
  await act(async () => {
    h?.connected(true);
    h?.state({ ...STATE, open: 1 });
    h?.sample(sample());
  });
  const figs = () => [...box.querySelectorAll(".h-room-fig")].map((f) => f.textContent);
  expect(figs()).toEqual(["Power180W", "Heart rate132bpm", "Cadence85rpm", "Speed22.4mph"]);
  expect(box.textContent).toContain("Bike and heart rate strap are ready");
  expect(box.textContent).toContain("1 test in progress");
  expect(box.textContent).toContain("Live");
  expect(box.querySelector("[lang='en']")).not.toBeNull();
  const press = box.querySelector<HTMLButtonElement>(".h-room-press");
  expect(press?.getAttribute("aria-label")).toBe("Show speed in km/h");
  await act(async () => press?.click());
  expect(figs()[3]).toBe("Speed36.0km/h");
  expect(onSpeed).toHaveBeenLastCalledWith("kmh");
  await act(async () => press?.click());
  expect(figs()[3]).toBe("Speed22.4mph");
  expect(onSpeed).toHaveBeenLastCalledWith("mph");
  await act(async () => {
    vi.advanceTimersByTime(6_000);
  });
  expect(figs()).toEqual(["Power–W", "Heart rate–bpm", "Cadence–rpm", "Speed–mph"]);
  await act(async () => h?.state({ state: "unavailable", detail: "no_heartbeat", since: 0, open: 0 }));
  expect(box.textContent).toContain("The bike is offline, please ask the staff");
  expect(screen).toHaveBeenCalledTimes(1);
  unmount();
});

function Broken(): never {
  throw new Error("boom");
}

test("a crash on the room's screen shows a calm notice and starts the reload", async () => {
  const stop = vi.fn();
  const restart = vi.fn(() => stop);
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const { box, unmount } = await draw(
    <RoomGuard restart={restart}>
      <Broken />
    </RoomGuard>,
  );
  quiet.mockRestore();
  expect(box.textContent).toContain("Restarting the screen…");
  expect(restart).toHaveBeenCalledTimes(1);
  unmount();
  expect(stop).toHaveBeenCalledTimes(1);
});
