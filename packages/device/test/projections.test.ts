import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { evaluateBundle, guarded } from "@pol/boot/sandbox";
import { EMPTY_PATHS, entriesOf, keyedUnit, latest, type Paths, type Unit } from "@pol/contract/projection";
import { derive, type Source } from "@pol/contract/source";
import { ViewService } from "@pol/views";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { CityService } from "../src/city.ts";
import { ClockService } from "../src/clock.ts";
import { KeyService } from "../src/keys.ts";
import { ProjectionService } from "../src/projections.ts";
import { RecordClient } from "../src/records.ts";
import { BOB, bob, make } from "./rig.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
});

async function setup(): Promise<Context> {
  root = new Context();
  await root.plugin(KeyService, { sensitive: [] });
  await root.plugin(RecordClient, { directory: "https://dir.test", dev: true, keep: "memory", name: "proj-test" });
  await root.plugin(CityService, { city: CITY, label: "测试城", freshMs: 5000 });
  await root.plugin(ClockService);
  await root.plugin(ProjectionService);
  await root.plugin(ViewService);
  root.keys.load({ did: ALICE, signer: secretKeySigner(randomSecretKey()) });
  return root;
}

const noticeUnit: Unit<Paths<string>, readonly string[]> = {
  key: "test.notices",
  reads: [{ to: CITY, type: "notice/post" }],
  version: 1,
  init: () => EMPTY_PATHS,
  apply(state, record) {
    if (record.header.type !== "notice/post") return state;
    return latest(state, record, (r) => (typeof r.body?.text === "string" ? r.body.text : undefined));
  },
  view(state) {
    return entriesOf(state)
      .slice()
      .sort((a, b) => b.at - a.at)
      .map((e) => e.value);
  },
};

test("register drives a unit from store/batch, clears removed records, and cleans up on unload", async () => {
  const ctx = await setup();
  const writer = ctx.intercept("keys", { types: ["notice/post"] });
  let source!: ReturnType<ProjectionService["register"]>;
  let changes = 0;

  const reader = ctx.plugin({
    name: "reader",
    inject: ["projections"],
    apply(c) {
      source = c.projections.register(noticeUnit);
      source.subscribe(() => {
        changes++;
      });
    },
  });
  await reader;
  await vi.waitFor(() => expect(source.status.getSnapshot()).toEqual({ ready: true }));
  expect(source.getSnapshot()).toEqual([]);

  await writer.store.write({ type: "notice/post", key: "n1", to: CITY, body: { text: "first" } });
  await vi.waitFor(() => expect(source.getSnapshot()).toEqual(["first"]));
  expect(changes).toBeGreaterThan(0);

  await writer.store.remove({ type: "notice/post", key: "n1", to: CITY });
  await vi.waitFor(() => expect(source.getSnapshot()).toEqual([]));

  const beforeDispose = changes;
  await reader.dispose();
  await writer.store.write({ type: "notice/post", key: "n2", to: CITY, body: { text: "after-unload" } });
  await new Promise((r) => setTimeout(r, 30));
  expect(changes).toBe(beforeDispose);
});

test("an error in one unit stays isolated and does not affect other units", async () => {
  const ctx = await setup();
  const writer = ctx.intercept("keys", { types: ["notice/post"] });

  const broken: Unit<number, number> = {
    key: "test.broken",
    reads: [{ to: CITY, type: "notice/post" }],
    version: 1,
    init: () => 0,
    apply(_s, rec) {
      if (rec.body?.boom === true) throw new Error("kaboom");
      return 1;
    },
    view: (s) => s,
  };

  const goodSrc = ctx.projections.register(noticeUnit);
  const badSrc = ctx.projections.register(broken);
  await vi.waitFor(() => {
    expect(goodSrc.status.getSnapshot().ready).toBe(true);
    expect(badSrc.status.getSnapshot().ready).toBe(true);
  });

  await writer.store.write({ type: "notice/post", key: "b1", to: CITY, body: { text: "ok", boom: true } });
  await vi.waitFor(() => expect(badSrc.status.getSnapshot().error).toBe("kaboom"));
  await vi.waitFor(() => expect(goodSrc.getSnapshot()).toEqual(["ok"]));
  expect(goodSrc.status.getSnapshot()).toEqual({ ready: true });
});

test("CityService.source updates on keys/loaded and ClockService.day exposes local day bounds", async () => {
  const ctx = await setup();
  expect(ctx.city.source.getSnapshot().me).toBe(ALICE);
  const [from, to] = ctx.clock.day.getSnapshot();
  expect(to - from).toBe(86_400_000);
  expect(ctx.clock.now()).toBeGreaterThanOrEqual(from);
  expect(ctx.clock.now()).toBeLessThan(to);
});

test("a unit defined inside a real SES compartment runs through ctx.projections.register", async () => {
  const ctx = await setup();
  const writer = ctx.intercept("keys", { types: ["notice/post"] });
  const bundle = `
    (require) => ({
      name: "demo",
      inject: ["projections", "views", "city", "clock"],
      apply(ctx) {
        const list = ctx.projections.register({
          key: "demo.list",
          reads: [{ to: "${CITY}", type: "notice/post" }],
          version: 1,
          init: () => [],
          apply(state, rec) {
            if (!rec.body || typeof rec.body.text !== "string") return state;
            return [...state, rec.body.text].sort();
          },
          view: (state) => state,
        });
        ctx.provide("model.demo", {
          sources: { list, city: ctx.city.source, day: ctx.clock.day },
        });
      },
    })
  `;

  const mod = evaluateBundle("demo", bundle);
  const appFiber = ctx.plugin(guarded(mod, "demo"));
  await appFiber;

  const model = ctx.get("model.demo") as {
    sources: { list: Source<readonly string[]>; city: Source<{ did: string }>; day: Source<readonly [number, number]> };
  };
  expect(model).toBeDefined();
  expect(model.sources.city.getSnapshot().did).toBe(CITY);
  expect(model.sources.day.getSnapshot()).toHaveLength(2);

  await writer.store.write({ type: "notice/post", key: "s1", to: CITY, body: { text: "hello-ses" } });
  await vi.waitFor(() => expect(model.sources.list.getSnapshot()).toEqual(["hello-ses"]));
});

test("register publishes local records immediately without blocking on slow initial host sync", async () => {
  const ctx = await setup();
  const writer = ctx.intercept("keys", { types: ["notice/post"] });
  await writer.store.write({ type: "notice/post", key: "local-1", to: CITY, body: { text: "cached-locally" } });

  let finishWant!: () => void;
  const wantGate = new Promise<void>((resolve) => {
    finishWant = resolve;
  });
  vi.spyOn(ctx.store, "want").mockImplementation(() => wantGate);

  const source = ctx.projections.register(noticeUnit);
  await vi.waitFor(() => {
    expect(source.status.getSnapshot()).toEqual({ ready: true, syncing: true });
    expect(source.getSnapshot()).toEqual(["cached-locally"]);
  });

  await writer.store.write({ type: "notice/post", key: "local-2", to: CITY, body: { text: "arrived-fast" } });
  await vi.waitFor(() => expect(source.getSnapshot()).toEqual(["arrived-fast", "cached-locally"]));
  expect(source.status.getSnapshot()).toEqual({ ready: true, syncing: true });

  finishWant();
  await expect(source.settled()).resolves.toEqual(["arrived-fast", "cached-locally"]);
  expect(source.status.getSnapshot()).toEqual({ ready: true });
});

test("projection commits value and status in a single atomic batch turn without torn snapshots", async () => {
  const ctx = await setup();
  const writer = ctx.intercept("keys", { types: ["notice/post"] });
  await writer.store.write({ type: "notice/post", key: "init-1", to: CITY, body: { text: "seeded" } });

  const slice = ctx.projections.register(noticeUnit);
  const snapshots: Array<{ readonly items: readonly string[]; readonly ready: boolean; readonly syncing: boolean }> = [];
  const board = derive([slice, slice.status], (items, status) => {
    const snap = { items, ready: status.ready, syncing: status.syncing === true };
    snapshots.push(snap);
    return snap;
  });

  let events = 0;
  const stop = board.subscribe(() => {
    events++;
  });
  snapshots.length = 0;

  await vi.waitFor(() => expect(board.getSnapshot()).toEqual({ items: ["seeded"], ready: true, syncing: false }));
  expect(snapshots.some((s) => s.items.length > 0 && !s.ready)).toBe(false);
  expect(snapshots).toEqual([
    { items: ["seeded"], ready: true, syncing: true },
    { items: ["seeded"], ready: true, syncing: false },
  ]);
  expect(events).toBe(2);

  await writer.store.write({ type: "notice/post", key: "init-2", to: CITY, body: { text: "next" } });
  await vi.waitFor(() => expect(board.getSnapshot()).toEqual({ items: ["next", "seeded"], ready: true, syncing: false }));
  expect(events).toBe(3);

  stop();
});

test("wantAll and foldAll drop redundant subset/prefix reads and batch local bodies in one getBodies pass", async () => {
  const { dedupLocalReads } = await import("../src/projections.ts");
  expect(
    dedupLocalReads([
      { to: CITY, type: "ev/*" },
      { to: CITY, by: CITY, type: "ev/*" },
      { to: CITY, by: CITY, type: "ev/event" },
      { to: CITY, type: "arc/*" },
      { to: CITY, by: CITY, type: "arc/item" },
      { to: CITY, by: CITY, type: "v02/link" },
    ]),
  ).toEqual([
    { to: CITY, type: "ev/*" },
    { to: CITY, type: "arc/*" },
    { to: CITY, by: CITY, type: "v02/link" },
  ]);

  const ctx = await setup();
  const writer = ctx.intercept("keys", { types: ["notice/post", "notice/pin"] });
  await writer.store.write({ type: "notice/post", key: "n1", to: CITY, body: { text: "one" } });
  await writer.store.write({ type: "notice/pin", key: "p1", to: CITY, body: { text: "two" } });

  const wanted: unknown[] = [];
  vi.spyOn(ctx.store, "want").mockImplementation(async (q) => {
    wanted.push(q);
  });
  const localQueryAllSpy = vi.spyOn(ctx.store, "localQueryAll");

  const multiUnit: Unit<readonly string[]> = {
    key: "test.multi",
    reads: [
      { to: CITY, type: "notice/*" },
      { to: CITY, by: CITY, type: "notice/*" },
      { to: CITY, by: CITY, type: "notice/post" },
    ],
    version: 1,
    init: () => [],
    apply: (state, rec) => (rec.body && typeof rec.body.text === "string" ? [...state, rec.body.text].sort() : state),
    view: (state) => state,
  };
  const source = ctx.projections.register(multiUnit);
  await expect(source.settled()).resolves.toEqual(["one", "two"]);
  expect(wanted).toEqual([{ to: CITY, type: "notice/*" }]);
  expect(localQueryAllSpy).toHaveBeenCalledTimes(1);

  expect(
    dedupLocalReads([
      { to: CITY, type: "ev/*", since: 100, until: 200 },
      { to: CITY, by: CITY, type: "ev/event" },
    ]),
  ).toEqual([
    { to: CITY, type: "ev/*", since: 100, until: 200 },
    { to: CITY, by: CITY, type: "ev/event" },
  ]);
  expect(
    dedupLocalReads([
      { to: CITY, type: "ev/*", since: 50, until: 300 },
      { to: CITY, by: CITY, type: "ev/event", since: 100, until: 200 },
    ]),
  ).toEqual([{ to: CITY, type: "ev/*", since: 50, until: 300 }]);
});

test("keyedUnit retracts single edited, settled, and removed paths in O(1) without refolding the slice", async () => {
  const ctx = await setup();
  const writer = ctx.intercept("keys", { types: ["notice/post"] });

  for (let i = 0; i < 40; i++) {
    await writer.store.write({
      type: "notice/post",
      key: `seed-${String(i).padStart(2, "0")}`,
      to: CITY,
      at: 1_000 + i,
      body: { text: `seed-${i}` },
    });
  }

  let initCalls = 0;
  let applyCalls = 0;
  let retractCalls = 0;
  const base = keyedUnit({
    key: "test.incremental",
    reads: [{ to: CITY, type: "notice/post" }],
    decode: (r) => (typeof r.body?.text === "string" ? `${r.body.text}:${r.pending === true ? "p" : "s"}` : undefined),
    view: (state) =>
      entriesOf(state)
        .slice()
        .sort((a, b) => b.at - a.at)
        .map((e) => e.value),
  });
  const tracked: Unit<Paths<string>, readonly string[]> = {
    ...base,
    init() {
      initCalls++;
      return base.init();
    },
    apply(state, rec) {
      applyCalls++;
      return base.apply(state, rec);
    },
    retract(state, path) {
      retractCalls++;
      return base.retract ? base.retract(state, path) : state;
    },
  };

  const source = ctx.projections.register(tracked);
  const initial = await source.settled();
  expect(initial).toHaveLength(40);
  expect(initCalls).toBe(2);
  expect(applyCalls).toBe(40);
  expect(retractCalls).toBe(0);

  const h1 = await writer.store.write({
    type: "notice/post",
    key: "live-item",
    to: CITY,
    at: 5_000,
    body: { text: "v1" },
  });
  await vi.waitFor(() => expect(source.getSnapshot()[0]).toBe("v1:p"));
  expect(initCalls).toBe(2);
  expect(applyCalls).toBe(41);
  expect(retractCalls).toBe(0);

  const cid1 = (await ctx.store.localQuery({ by: h1.by, type: h1.type, key: h1.key }))[0]?.cid.toString() as string;
  await ctx.store.settle(cid1, "ok");
  await vi.waitFor(() => expect(source.getSnapshot()[0]).toBe("v1:s"));
  expect(initCalls).toBe(2);
  expect(retractCalls).toBe(1);
  expect(applyCalls).toBe(42);

  await writer.store.write({
    type: "notice/post",
    key: "live-item",
    to: CITY,
    at: 6_000,
    body: { text: "v2" },
  });
  await vi.waitFor(() => expect(source.getSnapshot()[0]).toBe("v2:p"));
  expect(initCalls).toBe(2);
  expect(retractCalls).toBe(2);
  expect(applyCalls).toBe(43);

  await writer.store.remove({
    type: "notice/post",
    key: "live-item",
    to: CITY,
    at: 7_000,
  });
  await vi.waitFor(() => expect(source.getSnapshot()).toHaveLength(40));
  expect(initCalls).toBe(2);
  expect(retractCalls).toBe(3);
  expect(applyCalls).toBe(43);
});

test("first local fold completes and publishes before store.want starts host sync", async () => {
  const ctx = await setup();
  const writer = ctx.intercept("keys", { types: ["notice/post"] });
  await writer.store.write({ type: "notice/post", key: "local-first", to: CITY, body: { text: "instant" } });

  const order: string[] = [];
  const origLocalQueryAll = ctx.store.localQueryAll.bind(ctx.store);
  vi.spyOn(ctx.store, "localQueryAll").mockImplementation(async (qs) => {
    order.push("localQueryAll:start");
    const res = await origLocalQueryAll(qs);
    order.push("localQueryAll:end");
    return res;
  });
  vi.spyOn(ctx.store, "want").mockImplementation(async () => {
    order.push("store.want");
  });

  const source = ctx.projections.register(noticeUnit);
  source.subscribe(() => {
    if (source.getSnapshot().length > 0) order.push("published");
  });
  await source.settled();
  expect(order.indexOf("localQueryAll:end")).toBeLessThan(order.indexOf("store.want"));
  expect(order.indexOf("published")).toBeLessThan(order.indexOf("store.want"));
});

test("held-back future records automatically release on clock advance and wake active projections without manual queries", async () => {
  const ctx = await setup();
  ctx.on("store/is-key", async () => true);
  const base = ctx.clock.now();
  ctx.clock.advanceTo(base);

  const source = ctx.projections.register(noticeUnit);
  await source.settled();
  expect(source.getSnapshot()).toEqual([]);

  const future = await make(
    bob,
    { by: BOB, type: "notice/post", key: "ahead-1", at: base + 360_000, to: CITY },
    { text: "from-the-future" },
  );
  expect(await ctx.store.accept(future.header, future.body ?? undefined)).toBe("kept");
  expect(source.getSnapshot()).toEqual([]);

  ctx.clock.advanceBy(59_999);
  await new Promise((r) => setTimeout(r, 10));
  expect(source.getSnapshot()).toEqual([]);

  ctx.clock.advanceBy(1);
  await vi.waitFor(() => expect(source.getSnapshot()).toEqual(["from-the-future"]));
});

test("pure dsh plugin factories share frozen @pol/contract/source and execute cross-boundary derive diamonds in one turn", () => {
  const child = fileURLToPath(new URL("./fixtures/shared-source-child.ts", import.meta.url));
  const out = execFileSync(process.execPath, [child], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const report = JSON.parse(out.trim().split("\n").at(-1) ?? "{}") as {
    isolation: {
      frozenModule: boolean;
      frozenFns: boolean;
      mutatePropError: string;
      addPropError: string;
      mutateFnError: string;
      leakedSymbols: number;
      hardenedCustomValue: number;
    };
    runsAfterSeed: number;
    crossRunsAfterSeed: number;
    notificationsAfterSeed: number;
    runsAfterSync: number;
    crossRunsAfterSync: number;
    notificationsAfterSync: number;
    finalRuns: number;
    finalSeen: string[];
    crossRunsAfterWrite: number;
    notificationsAfterWrite: number;
    observed: string[];
  };
  expect(report.isolation).toEqual({
    frozenModule: true,
    frozenFns: true,
    mutatePropError: "TypeError",
    addPropError: "TypeError",
    mutateFnError: "TypeError",
    leakedSymbols: 0,
    hardenedCustomValue: 10,
  });
  expect(report.finalSeen).toEqual(["|false:false", "seeded|true:true", "seeded|true:false", "alpha,seeded|true:false"]);
  expect(report.runsAfterSeed).toBe(2);
  expect(report.crossRunsAfterSeed).toBe(2);
  expect(report.notificationsAfterSeed).toBe(1);
  expect(report.runsAfterSync).toBe(3);
  expect(report.crossRunsAfterSync).toBe(3);
  expect(report.notificationsAfterSync).toBe(2);
  expect(report.finalRuns).toBe(4);
  expect(report.crossRunsAfterWrite).toBe(4);
  expect(report.notificationsAfterWrite).toBe(3);
  expect(report.observed).toEqual(["1:seeded|true:true", "1:seeded|true:false", "2:alpha,seeded|true:false"]);
});

test("soft memory eviction releases fold paths while retaining last computed view and ready status across wake", async () => {
  const ctx = await setup();
  const writer = ctx.intercept("keys", { types: ["notice/post"] });
  await writer.store.write({ type: "notice/post", key: "n1", to: CITY, at: 1_000, body: { text: "alpha" } });
  await writer.store.write({ type: "notice/post", key: "n2", to: CITY, at: 2_000, body: { text: "beta" } });

  const source = ctx.projections.register(noticeUnit);
  expect(await source.settled()).toEqual(["beta", "alpha"]);
  expect(ctx.projections.inspect().units[0]?.paths).toBe(2);

  expect(await ctx.projections.evictInactive()).toBe(1);
  const evictedDiag = ctx.projections.inspect().units[0];
  expect(evictedDiag?.evicted).toBe(true);
  expect(evictedDiag?.paths).toBe(0);
  expect(evictedDiag?.ready).toBe(true);

  let notifications = 0;
  const unsub = source.subscribe(() => {
    notifications += 1;
  });
  expect(source.status.getSnapshot()).toEqual({ ready: true });
  expect(source.getSnapshot()).toEqual(["beta", "alpha"]);
  expect(await source.settled()).toEqual(["beta", "alpha"]);
  expect(ctx.projections.inspect().units[0]?.evicted).toBe(false);
  expect(ctx.projections.inspect().units[0]?.paths).toBe(2);
  expect(notifications).toBe(0);
  unsub();

  expect(await ctx.projections.evictInactive()).toBe(1);
  expect(ctx.projections.inspect().units[0]?.evicted).toBe(true);
  expect(ctx.projections.inspect().units[0]?.paths).toBe(0);

  await writer.store.write({ type: "notice/post", key: "n3", to: CITY, at: 3_000, body: { text: "gamma" } });
  expect(source.getSnapshot()).toEqual(["beta", "alpha"]);
  expect(source.status.getSnapshot()).toEqual({ ready: true });
  expect(await source.settled()).toEqual(["gamma", "beta", "alpha"]);
});
