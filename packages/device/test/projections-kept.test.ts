// A unit whose state the projection service keeps between folds (projections.ts) shows what a fold from the
// start over the same records shows, whatever happened to the records in between: new paths, a record replaced,
// a removal, a record forgotten, bodies that come after their headers.

import { allUnit, EMPTY_PATHS, entriesOf, latest, type Paths, sliceUnit, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { KeyService } from "../src/keys.ts";
import { ProjectionService, pathDelta } from "../src/projections.ts";
import { RecordClient } from "../src/records.ts";
import { BOB, bob, make } from "./rig.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const NOTE = "notice/post";
const T = 1794528000000;

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
});

async function setup(): Promise<Context> {
  root = new Context();
  root.on("store/is-key", async () => true);
  await root.plugin(KeyService, { sensitive: [] });
  await root.plugin(RecordClient, { directory: "https://dir.test", dev: true, keep: "memory", name: "kept-test" });
  await root.plugin(ProjectionService);
  root.keys.load({ did: ALICE, signer: secretKeySigner(randomSecretKey()) });
  return root;
}

const texts = (records: readonly HeldRecord[]): string[] =>
  records.map((r) => `${r.header.by.slice(-3)} ${r.header.key} ${String(r.body?.text)}`).sort();

test("a unit that keeps its state shows what a fold from the start shows, after each kind of change", async () => {
  const ctx = await setup();
  const writer = ctx.intercept("keys", { types: [NOTE] });
  const current = ctx.projections.register(sliceUnit("kept.current", [{ to: CITY, type: NOTE }]));
  const every = ctx.projections.register(allUnit("kept.every", [{ to: CITY, type: NOTE, all: true }]));
  /** What a unit registered now, with no state, shows: a fold from the start. */
  let fresh = 0;
  const fromStart = async (all: boolean): Promise<string[]> => {
    const name = `kept.fresh.${fresh++}`;
    const again = all
      ? ctx.projections.register(allUnit(name, [{ to: CITY, type: NOTE, all }]))
      : ctx.projections.register(sliceUnit(name, [{ to: CITY, type: NOTE }]));
    const view = texts(await again.settled());
    again.dispose();
    return view;
  };
  const same = async (): Promise<void> => {
    await vi.waitFor(async () => {
      expect(texts(await current.settled())).toEqual(await fromStart(false));
      expect(texts(await every.settled())).toEqual(await fromStart(true));
    });
  };
  await same();

  // New paths.
  await writer.store.write({ type: NOTE, key: "a", to: CITY, body: { text: "first" }, at: T });
  await writer.store.write({ type: NOTE, key: "b", to: CITY, body: { text: "other" }, at: T + 1 });
  await same();
  expect(texts(current.getSnapshot())).toHaveLength(2);

  // A record replaced: the path refers to the new one, and `all` holds both.
  await writer.store.write({ type: NOTE, key: "a", to: CITY, body: { text: "second" }, at: T + 2 });
  await same();
  expect(texts(current.getSnapshot())).toEqual(["oiz a second", "oiz b other"]);
  expect(texts(every.getSnapshot())).toHaveLength(3);

  // A removal: the path answers nothing.
  await writer.store.remove({ type: NOTE, key: "b", to: CITY, at: T + 3 });
  await same();
  expect(texts(current.getSnapshot())).toEqual(["oiz a second"]);

  // Records from someone else, a page at a time, then one forgotten.
  const theirs = await Promise.all(
    Array.from({ length: 12 }, (_, i) => make(bob, { by: BOB, type: NOTE, key: `k${i}`, at: T + 10 + i, to: CITY }, { text: `bob ${i}` })),
  );
  await ctx.store.acceptAll(theirs.map((m) => (m.body ? { header: m.header, body: m.body } : { header: m.header })));
  await same();
  expect(texts(current.getSnapshot())).toHaveLength(13);
  const mine = ctx.store.pending()[0];
  if (mine) await ctx.store.discard(mine.id);
  await same();

  // A header that comes before its body, and the body after it.
  const late = await make(bob, { by: BOB, type: NOTE, key: "late", at: T + 40, to: CITY }, { text: "came later" });
  await ctx.store.acceptAll([{ header: late.header }]);
  await same();
  if (late.body) await ctx.store.keepBody(late.header, late.body);
  await same();
  expect(texts(current.getSnapshot())).toContain("bob late came later");
});

test("a path's change is folded on top only when the answer gained records and nothing it held changed", () => {
  const at = (...pairs: [string, string][]) => new Map(pairs);
  // Gained: the new records are what is folded; nothing new, nothing to fold.
  expect(pathDelta(at(), at(["a", "pb"]))).toEqual(["a"]);
  expect(pathDelta(at(["a", "sb"]), at(["a", "sb"], ["b", "sb"]))).toEqual(["b"]);
  expect(pathDelta(at(["a", "sb"]), at(["a", "sb"]))).toEqual([]);
  expect(pathDelta(at(), at())).toEqual([]);
  // A record left the answer: replaced, removed, refused or forgotten.
  expect(pathDelta(at(["a", "sb"]), at(["b", "sb"]))).toBeUndefined();
  expect(pathDelta(at(["a", "sb"]), at())).toBeUndefined();
  // A record stands differently: the host kept it, or its body came.
  expect(pathDelta(at(["a", "pb"]), at(["a", "sb"]))).toBeUndefined();
  expect(pathDelta(at(["a", "sn"]), at(["a", "sb"]))).toBeUndefined();
});

test("records at new paths are folded on top of the state; the unit is not folded again from the start", async () => {
  const ctx = await setup();
  const writer = ctx.intercept("keys", { types: [NOTE] });
  let applied = 0;
  const counting: Unit<Paths<string>, readonly string[]> = {
    key: "kept.counting",
    reads: [{ to: CITY, type: NOTE }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record) {
      applied += 1;
      return latest(state, record, (r) => (typeof r.body?.text === "string" ? r.body.text : undefined));
    },
    view: (state) =>
      entriesOf(state)
        .map((e) => e.value)
        .sort(),
  };
  const source = ctx.projections.register(counting);
  await source.settled();
  expect(applied).toBe(0);

  for (const [i, key] of ["a", "b", "c", "d"].entries()) {
    await writer.store.write({ type: NOTE, key, to: CITY, body: { text: `note ${key}` }, at: T + i });
    await vi.waitFor(() => expect(source.getSnapshot()).toHaveLength(i + 1));
  }
  // One fold for each record that came, not 1 + 2 + 3 + 4 as a fold from the start each time would be.
  expect(applied).toBe(4);

  // Someone else's page of records: each is folded once.
  const theirs = await Promise.all(
    Array.from({ length: 20 }, (_, i) => make(bob, { by: BOB, type: NOTE, key: `k${i}`, at: T + 10 + i, to: CITY }, { text: `bob ${i}` })),
  );
  await ctx.store.acceptAll(theirs.map((m) => (m.body ? { header: m.header, body: m.body } : { header: m.header })));
  await vi.waitFor(() => expect(source.getSnapshot()).toHaveLength(24));
  expect(applied).toBe(24);

  // A record replaced leaves the answer: here the unit is folded from the start, over the 24 the answer holds.
  await writer.store.write({ type: NOTE, key: "a", to: CITY, body: { text: "note a again" }, at: T + 100 });
  await vi.waitFor(() => expect(source.getSnapshot()).toContain("note a again"));
  expect(applied).toBe(48);
  expect(source.getSnapshot()).toHaveLength(24);
});

test("a unit nothing has read is not folded and asks the host for nothing; the first reading starts it", async () => {
  const ctx = await setup();
  const writer = ctx.intercept("keys", { types: [NOTE] });
  let applied = 0;
  const wanted: string[] = [];
  const want = ctx.store.want.bind(ctx.store);
  ctx.store.want = async (q) => {
    wanted.push(String(q.type));
    return want(q);
  };
  const idle: Unit<Paths<string>, readonly string[]> = {
    key: "kept.idle",
    reads: [{ to: CITY, type: NOTE }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record) {
      applied += 1;
      return latest(state, record, (r) => (typeof r.body?.text === "string" ? r.body.text : undefined));
    },
    view: (state) =>
      entriesOf(state)
        .map((e) => e.value)
        .sort(),
  };
  const source = ctx.projections.register(idle);
  for (const key of ["a", "b", "c"]) await writer.store.write({ type: NOTE, key, to: CITY, body: { text: `note ${key}` } });
  await new Promise((r) => setTimeout(r, 30));
  expect(applied).toBe(0);
  expect(wanted).toEqual([]);

  // The first reading gives what the unit starts as, and starts it; the fold over what is held follows.
  expect(source.getSnapshot()).toEqual([]);
  await vi.waitFor(() => expect(source.getSnapshot()).toEqual(["note a", "note b", "note c"]));
  expect(applied).toBe(3);
  expect(wanted).toEqual([NOTE]);
  // From then on it follows the records as they come.
  await writer.store.write({ type: NOTE, key: "d", to: CITY, body: { text: "note d" } });
  await vi.waitFor(() => expect(source.getSnapshot()).toHaveLength(4));
  expect(applied).toBe(4);
});
