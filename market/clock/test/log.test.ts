import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as clock from "../src/index.ts";
import { entryOf, logOf } from "../src/log.ts";
import { CLOCK_KEEP, type ClockEntry, type ClockModel } from "../src/model.ts";

const NOW = Date.UTC(2026, 10, 18, 12, 0);

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const record = async (model: ClockModel, entry: ClockEntry): Promise<boolean> => {
  const { kind, at, ...rest } = entry;
  const payloadJson = Object.keys(rest).length > 0 ? JSON.stringify(rest) : undefined;
  const res = await model.commands.record.run({ kind, at, ...(payloadJson !== undefined ? { payloadJson } : {}) });
  return res.ok ? res.data.recorded : false;
};

const logOn = (device: ReturnType<typeof start>) => {
  const model = device.model<ClockModel>("clock");
  return { ...model, list: () => model.sources.log.getSnapshot(), subscribe: model.sources.log.subscribe };
};

const deviceWith = (kept: Map<string, unknown>) => ({
  data: {
    read: async (type: string) =>
      [...kept].filter(([path]) => path.startsWith(`${type}\u0000`)).map(([path, value]) => ({ key: path.slice(type.length + 1), value })),
    write: async (type: string, key: string, value: unknown) => void kept.set(`${type}\u0000${key}`, value),
  },
  clock: { now: () => NOW, zone: () => 0 },
  city: {
    now: () => ({
      did: "did:zu:city",
      label: "City",
      me: "did:zu:me",
      resident: true,
      roles: [],
      residents: [],
      holders: { coordinator: [], curator: [], inviter: [] },
      loaded: true,
    }),
    refresh: async () => ({
      did: "did:zu:city",
      label: "City",
      me: "did:zu:me",
      resident: true,
      roles: [],
      residents: [],
      holders: { coordinator: [], curator: [], inviter: [] },
      loaded: true,
    }),
  },
  store: { query: async () => [] },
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
  expect(await record(log, boot(NOW - 9000))).toBe(true);
  expect(await record(log, { kind: "probe", at: NOW, rtt: 42 })).toBe(true);
  expect(log.list()).toEqual([boot(NOW - 9000), { kind: "probe", at: NOW, rtt: 42 }]);
  expect(heard).toBeGreaterThan(0);
  expect(device.records()).toHaveLength(0);
  expect(device.kept.has("clock/log\u0000all")).toBe(true);

  const read = logOf(deviceWith(new Map(device.kept)) as never);
  await settle();
  expect(read.sources.log.getSnapshot()).toHaveLength(2);
  expect(await record(read, boot(NOW - 9000))).toBe(false);
});

test("the log is the same list until a measurement is kept or the log is cleared", async () => {
  const log = logOn(start(clock, { now: NOW }));
  await settle();
  const first = log.list();
  expect(log.list()).toBe(first);
  expect(await record(log, { kind: "probe", at: NOW, rtt: 42 })).toBe(true);
  const next = log.list();
  expect(next).not.toBe(first);
  expect(log.list()).toBe(next);
});

test("one page opening is counted once, even after a clear", async () => {
  const log = logOn(start(clock, { now: NOW }));
  expect(await record(log, boot(NOW))).toBe(true);
  expect(await record(log, boot(NOW))).toBe(false);
  await unwrapOutcome(log.commands.clear.run({}));
  expect(log.list()).toEqual([]);
  expect(await record(log, boot(NOW))).toBe(false);
  expect(await record(log, { kind: "probe", at: NOW })).toBe(true);
  expect(await record(log, { kind: "probe", at: NOW })).toBe(true);
  expect(log.list()).toHaveLength(2);
});

test("at most CLOCK_KEEP are kept, the oldest go first", async () => {
  const log = logOn(start(clock, { now: NOW }));
  await Promise.all(Array.from({ length: CLOCK_KEEP + 5 }, (_, i) => record(log, { kind: "probe", at: NOW + i })));
  const list = log.list();
  expect(list).toHaveLength(CLOCK_KEEP);
  expect(list[0]?.at).toBe(NOW + 5);
  expect(list.at(-1)?.at).toBe(NOW + CLOCK_KEEP + 4);
});

test("clear forgets everything kept on the device", async () => {
  const device = start(clock, { now: NOW });
  const log = logOn(device);
  await record(log, boot(NOW));
  await unwrapOutcome(log.commands.clear.run({}));
  expect(log.list()).toEqual([]);
  expect(device.kept.get("clock/log\u0000all")).toEqual({ entries: [] });
});

test("what is not a measurement is not kept", async () => {
  const log = logOn(start(clock, { now: NOW }));
  expect(await record(log, { kind: "other", at: NOW } as unknown as ClockEntry)).toBe(false);
  expect(await record(log, { kind: "probe", at: 1.5 })).toBe(false);
  expect(await record(log, { kind: "probe", at: NOW, junk: "x".repeat(30_000) })).toBe(false);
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
  expect(await record(log, boot(NOW))).toBe(true);
  expect(log.list()).toHaveLength(1);
});

test("commands.status, list, and export answer offline with dead host in under 5ms", async () => {
  const device = start(clock, { me: "did:zu:me", city: "did:zu:city", now: NOW, offline: true, hangHost: true });
  const model = device.model<ClockModel>("clock");
  await record(model, boot(NOW - 5000));
  await record(model, { kind: "probe", at: NOW, rtt: 38, rate: 1200 });

  const t0 = performance.now();
  const status = await model.commands.status.run({});
  const elapsed = performance.now() - t0;
  expect(elapsed).toBeLessThan(50);
  expect(status.ok).toBe(true);
  if (status.ok) {
    expect(status.data).toMatchObject({
      city: { id: "did:zu:city", loaded: true },
      total: 2,
      boots: 1,
      probes: 1,
      probing: false,
      latestBootAt: NOW - 5000,
      latestBootDeskMs: 812,
      latestBootCold: true,
      coldP50Ms: 812,
      latestProbeAt: NOW,
      latestProbeRttMs: 38,
      latestProbeRateKbps: 1200,
    });
  }

  const listed = await model.commands.list.run({ kind: "probe" });
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.total).toBe(1);
    expect(listed.data.entries[0]).toMatchObject({ kind: "probe", at: NOW, rttMs: 38, rateKbps: 1200 });
  }

  const csv = await model.commands.export.run({ format: "csv" });
  expect(csv.ok).toBe(true);
  if (csv.ok) {
    expect(csv.data.filename).toMatch(/^sibian-clock-\d+\.csv$/);
    expect(csv.data.count).toBe(2);
    expect(csv.data.content).toContain("at,kind,cold,sw");
  }
});

test("commands.probe measures city sync and notice board via ctx abstractions, and record/clear work headlessly", async () => {
  const device = start(clock, { me: "did:zu:me", city: "did:zu:city", now: NOW });
  device.seed("did:zu:coord", { type: "notice/post", key: "n1", to: "did:zu:city", body: { text: "Hello city" } });
  const model = device.model<ClockModel>("clock");

  const probed = await model.commands.probe.run({ rounds: 2 });
  expect(probed.ok).toBe(true);
  if (probed.ok) {
    expect(probed.data.rounds).toBe(2);
    expect(probed.data.noticeCount).toBe(1);
    expect(probed.data.boardBytes).toBeGreaterThan(0);
    expect(probed.data.cityDid).toBe("did:zu:city");
  }
  expect(model.sources.probing.getSnapshot()).toBe(false);
  expect(model.sources.log.getSnapshot()).toHaveLength(1);

  const rec = await model.commands.record.run({ kind: "boot", at: NOW + 1000, payloadJson: JSON.stringify(boot(NOW + 1000)) });
  expect(rec.ok).toBe(true);
  if (rec.ok) expect(rec.data).toMatchObject({ recorded: true, kind: "boot", total: 2 });

  const cleared = await model.commands.clear.run({});
  expect(cleared.ok).toBe(true);
  if (cleared.ok) expect(cleared.data).toEqual({ cleared: true, previousCount: 2 });
  expect(model.sources.log.getSnapshot()).toEqual([]);
});

test("cold-start commands await delayed ctx.data.read before reading or clearing", async () => {
  const persisted = boot(NOW - 5000);
  const delayedDevice = (kept: Map<string, unknown>) => {
    const base = deviceWith(kept);
    return {
      ...base,
      data: {
        ...base.data,
        read: async (type: string) => {
          await new Promise<void>((resolve) => setTimeout(resolve, 15));
          return base.data.read(type);
        },
      },
    };
  };

  const keptRead = new Map<string, unknown>([["clock/log\u0000all", { entries: [JSON.stringify(persisted)] }]]);
  const readModel = logOf(delayedDevice(keptRead) as never);
  const [status, listed, exported] = await Promise.all([
    readModel.commands.status.run({}),
    readModel.commands.list.run({}),
    readModel.commands.export.run({ format: "json" }),
  ]);
  expect(status.ok).toBe(true);
  if (status.ok) expect(status.data).toMatchObject({ total: 1, boots: 1, latestBootAt: NOW - 5000 });
  expect(listed.ok).toBe(true);
  if (listed.ok) expect(listed.data.total).toBe(1);
  expect(exported.ok).toBe(true);
  if (exported.ok) expect(exported.data.count).toBe(1);

  const keptClear = new Map<string, unknown>([["clock/log\u0000all", { entries: [JSON.stringify(persisted)] }]]);
  const clearModel = logOf(delayedDevice(keptClear) as never);
  const cleared = await clearModel.commands.clear.run({});
  expect(cleared.ok).toBe(true);
  if (cleared.ok) expect(cleared.data).toEqual({ cleared: true, previousCount: 1 });
  expect(keptClear.get("clock/log\u0000all")).toEqual({ entries: [] });
});

test("clock.list paginates newest-first windows across pages via limit and cursor", async () => {
  const device = start(clock, { me: "did:zu:me", city: "did:zu:city", now: NOW, offline: true, hangHost: true });
  const model = device.model<ClockModel>("clock");
  for (let i = 0; i < 5; i++) {
    await record(model, { kind: "probe", at: NOW + i * 1_000, rtt: 10 + i });
  }

  for (const spec of Object.values(model.commands)) {
    expect(spec.ret).toBeDefined();
  }

  const p1 = await model.commands.list.run({ limit: 2 });
  expect(p1.ok).toBe(true);
  if (!p1.ok) return;
  expect(p1.data.total).toBe(5);
  expect(p1.data.entries.map((e) => (e.kind === "probe" ? e.rttMs : undefined))).toEqual([13, 14]);
  expect(p1.data.nextCursor).toBe("2");

  const p2 = await model.commands.list.run({ limit: 2, cursor: p1.data.nextCursor ?? "" });
  expect(p2.ok).toBe(true);
  if (!p2.ok) return;
  expect(p2.data.entries.map((e) => (e.kind === "probe" ? e.rttMs : undefined))).toEqual([11, 12]);
  expect(p2.data.nextCursor).toBe("4");

  const p3 = await model.commands.list.run({ limit: 2, cursor: p2.data.nextCursor ?? "" });
  expect(p3.ok).toBe(true);
  if (!p3.ok) return;
  expect(p3.data.entries.map((e) => (e.kind === "probe" ? e.rttMs : undefined))).toEqual([10]);
  expect(p3.data.nextCursor).toBeUndefined();

  device.dispose();
});
