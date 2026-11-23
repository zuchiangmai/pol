// The guide's model (src/guide.ts): what the upgrade's interface is handed.
// The table of steps stays as the table gives it; beside it are the old
// identities the person may go on as, by their numbers and names only, with
// what the city knows of each. An old recovery key is read here and kept in
// memory; nothing that signs is in a snapshot. Made-up keys only.

import { expect, test } from "vitest";
import { upgradeGuide } from "../src/guide.ts";
import type { OldIdentity } from "../src/identity.ts";
import type { Preview, Snapshot, UpgradeModel } from "../src/model.ts";
import type { OldEntry } from "../src/old.ts";
import { parseOldKey } from "../src/oldKey.ts";
import { keyStringOf } from "./key-text.ts";

const seedOf = (n: number): Uint8Array => new Uint8Array(32).fill(n);
const A = "a".repeat(64);
const B = "b".repeat(64);
const ada: OldEntry = { id: A, v: 2, name: " Ada ", created: 1, sign: { privateKey: { type: "seed", seed: seedOf(1) } } };
const bo: OldEntry = { id: B, v: 2, created: 2, sign: { privateKey: { type: "seed", seed: seedOf(2) } } };

/** The identity V0.2's recovery key of a seed gives. */
function keyed(n: number): { text: string; id: string } {
  const text = keyStringOf(seedOf(n));
  const read = parseOldKey(text);
  if (!("old" in read)) throw new Error("the test's key does not read");
  return { text, id: read.old.id };
}

const knows = (id: string, over: Partial<Preview> = {}): Preview => ({
  id,
  member: true,
  roles: ["curator"],
  records: 12,
  waiting: 0,
  office: 0,
  link: { state: "none" },
  ...over,
});

/** A table of steps that does nothing by itself: a snapshot the test sets, what the city says, and what was asked of it. */
function table(first: Partial<Snapshot> = {}) {
  let snapshot: Snapshot = { old: undefined, outcome: undefined, busy: false, steps: [], ...first };
  const listeners = new Set<() => void>();
  const began: (OldIdentity & { readonly name?: string })[] = [];
  const asked: string[] = [];
  const said = new Map<string, Preview>();
  let resumed = 0;
  const model: UpgradeModel = {
    city: "did:zu:city",
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async begin(old) {
      began.push(old);
    },
    async checkName() {
      return "unknown";
    },
    async setName() {},
    async resume() {
      resumed++;
    },
    async preview(id) {
      asked.push(id);
      return said.get(id);
    },
    wake() {},
    stop() {},
  };
  return {
    model,
    began,
    asked,
    said,
    resumed: () => resumed,
    set(next: Partial<Snapshot>): void {
      snapshot = { ...snapshot, ...next };
      for (const listener of [...listeners]) listener();
    },
  };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test("the keyring is read when the interface first follows the guide: its identities by number and name, in its order, and no key in the snapshot", async () => {
  const t = table();
  let reads = 0;
  const guide = upgradeGuide(t.model, {
    olds: async () => {
      reads++;
      return [ada, bo];
    },
  });
  expect(guide.getSnapshot().found).toBeUndefined();
  expect(reads).toBe(0);

  let told = 0;
  const off = guide.subscribe(() => told++);
  await settle();
  expect(reads).toBe(1);
  expect(guide.getSnapshot().found).toEqual([{ id: A, name: "Ada" }, { id: B }]);
  expect(told).toBeGreaterThan(0);
  // Nothing that signs leaves the object layer.
  expect(JSON.stringify(guide.getSnapshot())).not.toMatch(/seed|privateKey|sign/);

  // A second follower reads nothing again.
  guide.subscribe(() => {})();
  await settle();
  expect(reads).toBe(1);
  off();
});

test("what the city knows of each is asked and laid beside it; one it cannot tell of now is asked again when the guide is opened again, and takes the city's name", async () => {
  const t = table();
  t.said.set(A, knows(A, { name: "Ada Lovelace", handle: { name: "ada", id: "c".repeat(64), at: 5 } }));
  const guide = upgradeGuide(t.model, { olds: async () => [ada, bo] });
  guide.subscribe(() => {});
  await settle();
  expect(t.asked.sort()).toEqual([A, B]);
  const [first, second] = guide.getSnapshot().found ?? [];
  // The keyring's own name stands; the city's word is beside it.
  expect(first).toEqual({ id: A, name: "Ada", preview: t.said.get(A) });
  // Offline, or a city that has no upgrade to ask: no preview, and the page still has the identity.
  expect(second).toEqual({ id: B });

  t.said.set(B, knows(B, { name: "Bo", member: false, roles: [], records: 0 }));
  guide.subscribe(() => {});
  await settle();
  expect(t.asked).toEqual([A, B, B]);
  // Following the guide starts nothing in the table: its steps go on by themselves.
  expect(t.resumed()).toBe(0);
  expect(guide.getSnapshot().found?.[1]).toEqual({ id: B, name: "Bo", preview: t.said.get(B) });
});

test("the snapshot is the same object until something changes, and carries the table's own as the table gives it", async () => {
  const t = table();
  const guide = upgradeGuide(t.model, { olds: async () => [ada] });
  let told = 0;
  guide.subscribe(() => told++);
  await settle();
  const before = guide.getSnapshot();
  expect(guide.getSnapshot()).toBe(before);
  expect(before).toMatchObject({ old: undefined, outcome: undefined, busy: false, steps: [] });

  const told0 = told;
  t.set({ old: { id: A, name: "Ada" }, outcome: "wait", steps: [{ id: "identity", state: "offline", detail: { why: "offline" }, at: 7 }] });
  expect(told).toBe(told0 + 1);
  const after = guide.getSnapshot();
  expect(after).not.toBe(before);
  expect(after.outcome).toBe("wait");
  expect(after.steps).toBe(t.model.getSnapshot().steps);
  expect(after.found).toEqual(before.found);
  expect(guide.getSnapshot()).toBe(after);
});

test("an old recovery key: nothing typed, a wrong character, something that is no key; one that reads joins the list as typed, spaces and line breaks aside", async () => {
  const t = table();
  const guide = upgradeGuide(t.model, { olds: async () => [] });
  const key = keyed(7);
  expect(await guide.readKey("  \n")).toEqual({ refused: "empty" });
  const wrong = `${key.text.slice(0, -1)}${key.text.endsWith("2") ? "3" : "2"}`;
  expect(await guide.readKey(wrong)).toEqual({ refused: "wrong" });
  // A V0.3 recovery key, or any other text: not one of V0.2's.
  expect(await guide.readKey("p256:Xr7mQ2c-Kd9Tn4VbY8sWf3HjL6pZaE1uGt5oRyNiB0_")).toEqual({ refused: "wrong" });
  expect(guide.getSnapshot().found).toBeUndefined();

  t.said.set(key.id, knows(key.id, { name: "Logan" }));
  const spaced = `${key.text.slice(0, 20)} ${key.text.slice(20, 30)}\n${key.text.slice(30)}`;
  expect(await guide.readKey(spaced)).toEqual({ id: key.id });
  await settle();
  expect(guide.getSnapshot().found).toEqual([{ id: key.id, name: "Logan", typed: true, preview: t.said.get(key.id) }]);
  expect(JSON.stringify(guide.getSnapshot())).not.toContain(key.text.slice(13));

  // Beginning as it hands the table the identity with its seed, which only the object layer held, and the name.
  await guide.begin(key.id);
  expect(t.began).toHaveLength(1);
  expect(t.began[0]).toMatchObject({ id: key.id, name: "Logan", privateKey: { type: "seed", seed: seedOf(7) } });
});

test("beginning as one of the keyring's hands the table that identity with its key; one that is not on this device is refused", async () => {
  const t = table();
  const guide = upgradeGuide(t.model, { olds: async () => [ada, bo] });
  await guide.begin(B);
  expect(t.began).toEqual([bo]);
  await guide.begin(A);
  expect(t.began[1]).toMatchObject({ id: A, name: "Ada", sign: ada.sign });
  await expect(guide.begin("f".repeat(64))).rejects.toThrow(/not on this device/);
  expect(t.began).toHaveLength(2);
});

test("a key read for the upgrade that stopped for want of it goes on with it; a key of another identity begins nothing by itself", async () => {
  const key = keyed(9);
  const t = table({
    old: { id: key.id },
    outcome: "new",
    steps: [{ id: "identity", state: "waiting", detail: { did: "did:zu:new", made: true, why: "old-key" }, at: 1 }],
  });
  const guide = upgradeGuide(t.model, { olds: async () => [] });
  expect(await guide.readKey(keyed(3).text)).toEqual({ id: keyed(3).id });
  expect(t.began).toEqual([]);
  expect(await guide.readKey(key.text)).toEqual({ id: key.id });
  await settle();
  expect(t.began).toHaveLength(1);
  expect(t.began[0]).toMatchObject({ id: key.id, privateKey: { type: "seed", seed: seedOf(9) } });
  // The last key read is the one the list holds.
  expect(guide.getSnapshot().found).toEqual([{ id: key.id, typed: true }]);
});

test("an identity both in the keyring and read from a key is listed once, as typed; setName goes to the table", async () => {
  const key = keyed(5);
  const inRing: OldEntry = { id: key.id, v: 2, name: "Kei", sign: { privateKey: { type: "seed", seed: seedOf(6) } } };
  const names: string[] = [];
  const t = table();
  const guide = upgradeGuide({ ...t.model, setName: async (name) => void names.push(name) }, { olds: async () => [ada, inRing] });
  await guide.readKey(key.text);
  expect(guide.getSnapshot().found).toEqual([
    { id: A, name: "Ada" },
    { id: key.id, typed: true },
  ]);
  await guide.setName("kei");
  expect(names).toEqual(["kei"]);
});

test("stopped with its row: nothing is told afterwards", async () => {
  const t = table();
  const guide = upgradeGuide(t.model, { olds: async () => [ada] });
  let told = 0;
  guide.subscribe(() => told++);
  await settle();
  const last = guide.getSnapshot();
  const told0 = told;
  guide.stop();
  t.set({ outcome: "taken" });
  await settle();
  expect(told).toBe(told0);
  expect(guide.getSnapshot()).toBe(last);
});
