// 水钟's model, driven as its interface plugin drives it: the measurements,
// kept on this device only, at most CLOCK_KEEP, each page opening once, and
// forgotten on clear; its log source the same list until it changes.

import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as clock from "../src/index.ts";
import { entryOf, logOf } from "../src/log.ts";
import { CLOCK_KEEP, type ClockEntry, type ClockModel } from "../src/model.ts";

const NOW = Date.UTC(2026, 10, 18, 12, 0);

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

/** The model, with the reading of its log source as `list()`. */
const logOn = (device: ReturnType<typeof start>) => {
  const model = device.model<ClockModel>("clock");
  return { ...model, list: () => model.sources.log.getSnapshot(), subscribe: model.sources.log.subscribe };
};

/** A device's ctx.data that already holds `kept`, for a run of the app that reads what an earlier one left. */
const deviceWith = (kept: Map<string, unknown>) => ({
  data: {
    read: async (type: string) =>
      [...kept].filter(([path]) => path.startsWith(`${type}\u0000`)).map(([path, value]) => ({ key: path.slice(type.length + 1), value })),
    write: async (type: string, key: string, value: unknown) => void kept.set(`${type}\u0000${key}`, value),
  },
  effect: (fn: () => () => void) => fn,
});

const boot = (at: number): ClockEntry => ({
  kind: "boot",
  at,
  cold: true,
  t: { desk: 812, paint: 120.5 },
  env: { screen: [390, 844, 2.625] },
});

test("a measurement is kept on the device, as it was given, and the page hears of it", async () => {
  const device = start(clock, { now: NOW });
  const log = logOn(device);
  expect(log.list()).toEqual([]);
  let heard = 0;
  log.subscribe(() => heard++);
  expect(await log.add(boot(NOW - 9000))).toBe(true);
  expect(await log.add({ kind: "probe", at: NOW, rtt: 42 })).toBe(true);
  expect(log.list()).toEqual([boot(NOW - 9000), { kind: "probe", at: NOW, rtt: 42 }]);
  expect(heard).toBeGreaterThan(0);
  // Kept with ctx.data only: nothing signed, nothing sent.
  expect(device.records()).toHaveLength(0);
  expect(device.kept.has("clock/log\u0000all")).toBe(true);

  // Another run of the app on the same device reads what was kept; the opening in it is counted already.
  const read = logOf(deviceWith(new Map(device.kept)) as never);
  await settle();
  expect(read.sources.log.getSnapshot()).toHaveLength(2);
  expect(await read.add(boot(NOW - 9000))).toBe(false);
});

test("the log is the same list until a measurement is kept or the log is cleared", async () => {
  const log = logOn(start(clock, { now: NOW }));
  await settle();
  const first = log.list();
  expect(log.list()).toBe(first);
  expect(await log.add({ kind: "probe", at: NOW, rtt: 42 })).toBe(true);
  const next = log.list();
  expect(next).not.toBe(first);
  expect(log.list()).toBe(next);
});

test("one page opening is counted once, even after a clear", async () => {
  const log = logOn(start(clock, { now: NOW }));
  expect(await log.add(boot(NOW))).toBe(true);
  expect(await log.add(boot(NOW))).toBe(false);
  await log.clear();
  expect(log.list()).toEqual([]);
  expect(await log.add(boot(NOW))).toBe(false);
  // Probes are not openings: each is kept.
  expect(await log.add({ kind: "probe", at: NOW })).toBe(true);
  expect(await log.add({ kind: "probe", at: NOW })).toBe(true);
  expect(log.list()).toHaveLength(2);
});

test("at most CLOCK_KEEP are kept, the oldest go first", async () => {
  const log = logOn(start(clock, { now: NOW }));
  await Promise.all(Array.from({ length: CLOCK_KEEP + 5 }, (_, i) => log.add({ kind: "probe", at: NOW + i })));
  const list = log.list();
  expect(list).toHaveLength(CLOCK_KEEP);
  expect(list[0]?.at).toBe(NOW + 5);
  expect(list.at(-1)?.at).toBe(NOW + CLOCK_KEEP + 4);
});

test("clear forgets everything kept on the device", async () => {
  const device = start(clock, { now: NOW });
  const log = logOn(device);
  await log.add(boot(NOW));
  await log.clear();
  expect(log.list()).toEqual([]);
  expect(device.kept.get("clock/log\u0000all")).toEqual({ entries: [] });
});

test("what is not a measurement is not kept", async () => {
  const log = logOn(start(clock, { now: NOW }));
  expect(await log.add({ kind: "other", at: NOW } as unknown as ClockEntry)).toBe(false);
  expect(await log.add({ kind: "probe", at: 1.5 })).toBe(false);
  expect(await log.add({ kind: "probe", at: NOW, junk: "x".repeat(30_000) })).toBe(false);
  expect(log.list()).toEqual([]);
  expect(entryOf(null)).toBeUndefined();
  expect(entryOf([])).toBeUndefined();
});

test("a kept list that is not the app's is read as empty, and what it cannot parse is left out", async () => {
  const kept = new Map<string, unknown>([
    ["clock/log\u0000all", { entries: ["{", JSON.stringify({ kind: "probe", at: NOW }), JSON.stringify({ kind: "x", at: 1 })] }],
  ]);
  const log = logOf(deviceWith(kept) as never);
  await settle();
  expect(log.sources.log.getSnapshot()).toEqual([{ kind: "probe", at: NOW }]);
});

test("with no way to the city, measurements are kept all the same", async () => {
  const log = logOn(start(clock, { now: NOW, offline: true }));
  expect(await log.add(boot(NOW))).toBe(true);
  expect(log.list()).toHaveLength(1);
});
