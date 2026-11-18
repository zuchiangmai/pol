// The record store by itself, with no host and no sync (ARCHITECTURE.md
// "内核": device-store): it answers from what the device holds, by the rules
// of specs/record.md for which record a path refers to, and it keeps only
// records that check.

import { recordCid } from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ALICE, alice, BOB, bob, CITY, make, type Rig, rig, T } from "./rig.ts";

const NOTE = "pol/note";
let r: Rig;

beforeEach(async () => {
  r = await rig({ storeOnly: true });
});

afterEach(async () => {
  await r.stop();
});

const write = (key: string, text: string, at: number) =>
  r.granted([NOTE], (store) => store.write({ type: NOTE, key, body: { text }, at, to: CITY }));

test("a path answers with the record it refers to now; `all` gives every version; a removal answers nothing", async () => {
  await write("a", "first", T);
  await write("a", "second", T + 1);
  await write("b", "other", T + 2);
  const store = r.device.store;
  expect((await store.query({ type: NOTE })).map((h) => h.body?.text)).toEqual(["other", "second"]);
  expect((await store.query({ type: NOTE, key: "a", all: true })).map((h) => h.body?.text)).toEqual(["second", "first"]);
  expect((await store.query({ by: ALICE, type: "pol/*" })).length).toBe(2);
  expect(await store.query({ by: BOB, type: NOTE })).toEqual([]);

  await r.granted([NOTE], (s) => s.remove({ type: NOTE, key: "a", to: CITY, at: T + 3 }));
  expect((await store.query({ type: NOTE })).map((h) => h.body?.text)).toEqual(["other"]);
  expect(await store.query({ type: NOTE, key: "a", all: true })).toHaveLength(3);
});

test("with no sync the record is kept on the device and waits; a query never needs a network", async () => {
  await write("a", "first", T);
  expect(r.calls).toEqual([]);
  expect(r.device.store.pending().map((e) => e.header.key)).toEqual(["a"]);
  expect((await r.device.store.query({ type: NOTE }))[0]?.pending).toBe(true);
});

test("watching a query is told of what changes it, and of nothing else, until it stops", async () => {
  const seen: string[] = [];
  const stop = r.device.store.watch({ type: NOTE, key: "a" }, () => void seen.push("a"));
  await write("b", "not watched", T);
  expect(seen).toEqual([]);
  await write("a", "watched", T + 1);
  expect(seen).toEqual(["a"]);
  stop();
  await write("a", "after", T + 2);
  expect(seen).toEqual(["a"]);
});

test("a record from elsewhere is kept only if it checks; its body only if it is the one the header names", async () => {
  const store = r.device.store;
  const good = await make(bob, { by: BOB, type: NOTE, key: "x", at: T }, { text: "bob's" });
  expect(await store.accept(good.header, { text: "not the body" })).toBe("kept");
  expect((await store.query({ by: BOB, type: NOTE }))[0]?.body).toBeUndefined();
  expect(await store.accept(good.header, { text: "bob's" })).toBe("held");
  expect((await store.query({ by: BOB, type: NOTE }))[0]?.body).toEqual({ text: "bob's" });

  // Signed by Bob's key in Alice's name: the signature is good, the key is not hers.
  const forged = await make(bob, { by: ALICE, type: NOTE, key: "y", at: T }, { text: "not alice's" });
  expect(await store.accept(forged.header, { text: "not alice's" })).toBe("bad");
  expect(store.has(recordCid(forged.header).toString())).toBe(false);
  expect(store.rejected).toBe(1);
  expect(await store.verify(good.header)).toBe(true);
  expect(await store.verify(forged.header)).toBe(false);
});

test("what was held is read back by a store opened on the same database", async () => {
  await write("a", "kept", T);
  const again = await r.reopen();
  const [held] = await again.store.query({ type: NOTE });
  expect(held?.body?.text).toBe("kept");
  expect(held?.header.pub).toBe(alice.pub);
  expect(held?.pending).toBe(true);
});
