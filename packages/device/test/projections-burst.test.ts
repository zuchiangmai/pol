import { EMPTY_PATHS, entriesOf, latest, type Paths, type Unit } from "@pol/contract/projection";
import type { RecordQuery } from "@pol/contract/records";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { KeyService } from "../src/keys.ts";
import { ProjectionService } from "../src/projections.ts";
import { RecordClient } from "../src/records.ts";
import { BOB, bob, make } from "./rig.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const NOTE = "notice/post";
const T = 1794528000000;

let root: Context | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await root?.fiber.dispose();
  root = undefined;
});

async function setup(settleMs: number): Promise<Context> {
  root = new Context();
  root.on("store/is-key", async () => true);
  await root.plugin(KeyService, { sensitive: [] });
  await root.plugin(RecordClient, { directory: "https://dir.test", dev: true, keep: "memory", name: "burst-test" });
  await root.plugin(ProjectionService, { settleMs });
  root.keys.load({ did: ALICE, signer: secretKeySigner(randomSecretKey()) });
  return root;
}

function counted(skip = "notice/skip"): { unit: Unit<Paths<string>, readonly string[]>; views: () => number } {
  let views = 0;
  return {
    views: () => views,
    unit: {
      key: "burst.notes",
      reads: [{ to: CITY, type: "notice/*" }],
      version: 1,
      init: () => EMPTY_PATHS,
      apply(state, record, draft) {
        if (record.header.type === skip) return state;
        return latest(state, record, (r) => (typeof r.body?.text === "string" ? r.body.text : undefined), draft);
      },
      view(state) {
        views += 1;
        return entriesOf(state)
          .map((e) => e.value)
          .sort();
      },
    },
  };
}

test("a burst folds at once when it starts after a quiet spell, and once more when its window is over", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T);
  const ctx = await setup(10_000);
  const { unit, views } = counted();
  const source = ctx.projections.register(unit);
  await source.settled();
  const afterFirst = views();

  vi.setSystemTime(T + 60_000);
  const first = await make(bob, { by: BOB, type: NOTE, key: "a", to: CITY, at: T + 1 }, { text: "a" });
  await ctx.store.accept(first.header, first.body ?? undefined);
  await vi.waitFor(() => expect(source.getSnapshot()).toEqual(["a"]));
  expect(views()).toBe(afterFirst + 1);

  for (const [i, key] of ["b", "c", "d", "e"].entries()) {
    const rec = await make(bob, { by: BOB, type: NOTE, key, to: CITY, at: T + 2 + i }, { text: key });
    await ctx.store.accept(rec.header, rec.body ?? undefined);
  }
  await new Promise((r) => setTimeout(r, 50));
  expect(source.getSnapshot()).toEqual(["a"]);
  expect(views()).toBe(afterFirst + 1);

  expect(await source.settled()).toEqual(["a", "b", "c", "d", "e"]);
  expect(views()).toBe(afterFirst + 2);
});

test("local write and remove bypass settleMs and cancel any pending remote burst timer", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T);
  const ctx = await setup(10_000);
  const writer = ctx.intercept("keys", { types: [NOTE] });
  const { unit } = counted();
  const source = ctx.projections.register(unit);
  await source.settled();

  vi.setSystemTime(T + 60_000);
  const r1 = await make(bob, { by: BOB, type: NOTE, key: "r1", to: CITY, at: T + 1 }, { text: "r1" });
  await ctx.store.accept(r1.header, r1.body ?? undefined);
  await vi.waitFor(() => expect(source.getSnapshot()).toEqual(["r1"]));

  const r2 = await make(bob, { by: BOB, type: NOTE, key: "r2", to: CITY, at: T + 2 }, { text: "r2" });
  await ctx.store.accept(r2.header, r2.body ?? undefined);
  await new Promise((r) => setTimeout(r, 20));
  expect(source.getSnapshot()).toEqual(["r1"]);

  await writer.store.write({ type: NOTE, key: "mine", to: CITY, body: { text: "mine" }, at: T + 3 });
  await vi.waitFor(() => expect(source.getSnapshot()).toEqual(["mine", "r1", "r2"]), { timeout: 500 });

  await writer.store.remove({ type: NOTE, key: "mine", to: CITY, at: T + 4 });
  await vi.waitFor(() => expect(source.getSnapshot()).toEqual(["r1", "r2"]), { timeout: 500 });
});

test("a unit's own settleMs of 0 folds every batch at once", async () => {
  const ctx = await setup(10_000);
  const writer = ctx.intercept("keys", { types: [NOTE] });
  const { unit } = counted();
  const source = ctx.projections.register({ ...unit, settleMs: 0 });
  await source.settled();
  for (const key of ["a", "b", "c"]) {
    await writer.store.write({ type: NOTE, key, to: CITY, body: { text: key }, at: T });
    await vi.waitFor(() => expect(source.getSnapshot()).toContain(key), { timeout: 500 });
  }
});

test("the changed paths of a batch are asked of the store in one reading", async () => {
  const ctx = await setup(0);
  const { unit } = counted();
  const source = ctx.projections.register(unit);
  await source.settled();

  const readings: (readonly RecordQuery[])[] = [];
  const all = ctx.store.localQueryAll.bind(ctx.store);
  ctx.store.localQueryAll = async (queries) => {
    readings.push(queries);
    return all(queries);
  };
  const one = vi.spyOn(ctx.store, "localQuery");

  const page = await Promise.all(
    Array.from({ length: 20 }, (_, i) => make(bob, { by: BOB, type: NOTE, key: `k${i}`, at: T + i, to: CITY }, { text: `bob ${i}` })),
  );
  await ctx.store.acceptAll(page.map((m) => (m.body ? { header: m.header, body: m.body } : { header: m.header })));
  await vi.waitFor(() => expect(source.getSnapshot()).toHaveLength(20));
  expect(readings).toHaveLength(1);
  expect(readings[0]).toHaveLength(20);
  expect(one).not.toHaveBeenCalled();
});

test("a batch of records the unit ignores leaves its view and its snapshot as they were", async () => {
  const ctx = await setup(0);
  const writer = ctx.intercept("keys", { types: [NOTE, "notice/skip"] });
  const { unit, views } = counted();
  const source = ctx.projections.register(unit);
  await writer.store.write({ type: NOTE, key: "a", to: CITY, body: { text: "a" }, at: T });
  await vi.waitFor(() => expect(source.getSnapshot()).toEqual(["a"]));
  const before = source.getSnapshot();
  const viewsBefore = views();

  await writer.store.write({ type: "notice/skip", key: "s", to: CITY, body: { text: "skip" }, at: T + 1 });
  expect(await source.settled()).toBe(before);
  expect(views()).toBe(viewsBefore);

  await writer.store.write({ type: NOTE, key: "b", to: CITY, body: { text: "b" }, at: T + 2 });
  await vi.waitFor(() => expect(source.getSnapshot()).toEqual(["a", "b"]));
});
