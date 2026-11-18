// The device with and without its host (ARCHITECTURE.md "内核": device-link,
// device-store, device-sync): a set is read once and then answered from the
// device; what is written with no network is kept, shown, and delivered when
// the host is back; what others write arrives by itself; what was missed
// while away is found by comparing, not by reading everything again.

import { ROLE_TYPE, recordCid } from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import type { RecordError } from "../src/index.ts";
import { ALICE, alice, BOB, bob, CITY, make, type Rig, rig, T } from "./rig.ts";

const POST = "ev/post";
let r: Rig;

afterEach(async () => {
  await r?.stop();
});

const texts = async (): Promise<string[]> => (await r.device.store.query({ type: POST, to: CITY })).map((h) => String(h.body?.text));
const count = (call: string): number => r.calls.filter((c) => c === call).length;
const down = (): Promise<void> => vi.waitFor(() => expect(r.device.link.state).toBe("down"));
const up = (): Promise<void> => vi.waitFor(() => expect(r.device.link.state).toBe("up"));

test("a set is read from the host once, in pages, and then answered from the device, host or no host", async () => {
  r = await rig();
  await r.hostGets(
    await make(bob, { by: BOB, to: CITY, type: POST, key: "a", at: T }, { text: "one" }),
    await make(bob, { by: BOB, to: CITY, type: POST, key: "b", at: T + 1 }, { text: "two" }),
    await make(bob, { by: BOB, to: CITY, type: POST, key: "c", at: T + 2 }, { text: "three" }),
  );
  expect(await texts()).toEqual(["three", "two", "one"]);
  // Three records, two to a page.
  expect(count("GET zu-recs")).toBe(2);
  expect(await texts()).toEqual(["three", "two", "one"]);
  expect(count("GET zu-recs")).toBe(2);

  r.online(false);
  expect(await texts()).toEqual(["three", "two", "one"]);
  // A narrower question is answered from the same set.
  expect((await r.device.store.query({ by: BOB, to: CITY, type: POST, key: "b" })).map((h) => h.body?.text)).toEqual(["two"]);
  expect(count("GET zu-recs")).toBe(2);
});

test("while a set is read for the first time the status says how far the device is; with no network it says nothing", async () => {
  r = await rig();
  await r.hostGets(await make(bob, { by: BOB, to: CITY, type: POST, key: "a", at: T }, { text: "one" }));
  const seen: ReturnType<typeof r.device.sync.status>["first"][] = [];
  r.device.on("sync/status", () => void seen.push(r.device.sync.status().first));
  expect(await texts()).toEqual(["one"]);
  // While the set was being read, it was one of the sets not here yet.
  expect(seen.some((first) => first !== undefined && first.done < first.of)).toBe(true);
  expect(r.device.sync.status().first).toBeUndefined();

  r.online(false);
  await down();
  // A set asked for with no network is not being read: there is nothing to count.
  await r.device.store.query({ type: "ev/other", to: CITY });
  expect(r.device.sync.status().first).toBeUndefined();
});

test("a record written with no network is kept here, shown as pending, and delivered when the host is back", async () => {
  r = await rig({ offline: true });
  // Nothing was ever read from the host: the query answers from the device, and does not fail.
  expect(await texts()).toEqual([]);
  await down();

  const header = await r.granted([POST], (store) =>
    store.write({ type: POST, key: "k", to: CITY, body: { text: "written offline" }, at: T }),
  );
  const [held] = await r.device.store.query({ type: POST, to: CITY });
  expect(held?.body?.text).toBe("written offline");
  expect(held?.pending).toBe(true);
  expect(r.device.sync.status()).toMatchObject({ link: "down", pending: 1 });
  expect(r.storage.existing(ALICE)).toBeUndefined();

  r.online(true);
  await vi.waitFor(() => expect(r.device.sync.status().pending).toBe(0));
  expect(
    r.storage
      .existing(ALICE)
      ?.atPath(POST, "k")
      .map((h) => h.header.sig),
  ).toEqual([header.sig]);
  expect((await r.device.store.query({ type: POST, to: CITY }))[0]?.pending).toBeUndefined();
  expect(r.device.link.state).toBe("up");
});

test("a record that reaches the host from someone else arrives by itself", async () => {
  r = await rig();
  expect(await texts()).toEqual([]);
  let changes = 0;
  r.device.store.watch({ type: POST, to: CITY }, () => {
    changes += 1;
  });
  await vi.waitFor(() => expect(r.device.sync.status().live).toBe(true));

  await r.hostGets(await make(bob, { by: BOB, to: CITY, type: POST, key: "hello", at: T }, { text: "from bob" }));
  await vi.waitFor(() => expect(changes).toBeGreaterThan(0));
  expect(await texts()).toEqual(["from bob"]);
  // It came by its CID, not by reading the set again.
  expect(count("GET zu-recs")).toBe(1);
  expect(count("GET rasl")).toBe(2);
});

test("what was written, replaced and removed while the device was away is found by comparing", async () => {
  r = await rig();
  const first = await make(bob, { by: BOB, to: CITY, type: POST, key: "a", at: T }, { text: "first" });
  const gone = await make(bob, { by: BOB, to: CITY, type: POST, key: "gone", at: T + 1 }, { text: "to be removed" });
  await r.hostGets(first, gone);
  expect(await texts()).toEqual(["to be removed", "first"]);
  const read = count("GET zu-recs");

  r.online(false);
  await down();
  await r.hostGets(
    await make(bob, { by: BOB, to: CITY, type: POST, key: "a", at: T + 5, prev: [recordCid(first.header)] }, { text: "second" }),
    await make(bob, { by: BOB, to: CITY, type: POST, key: "gone", at: T + 6 }, null),
    await make(bob, { by: BOB, to: CITY, type: POST, key: "new", at: T + 7 }, { text: "new" }),
  );
  expect(await texts()).toEqual(["to be removed", "first"]);

  r.online(true);
  await vi.waitFor(async () => expect(await texts()).toEqual(["new", "second"]));
  expect(count("POST zu-diff")).toBeGreaterThan(0);
  expect(count("GET zu-recs")).toBe(read);
});

test("a record the host refuses at once fails the write with the host's word, and nothing of it stays", async () => {
  r = await rig({ accepts: (h) => h.key !== "no" });
  expect(await texts()).toEqual([]);
  const refused = await r
    .granted([POST], (store) => store.write({ type: POST, key: "no", to: CITY, body: { text: "not welcome" }, at: T }))
    .then(
      () => undefined,
      (err: RecordError) => err,
    );
  expect(refused).toMatchObject({ word: "deny", step: "no" });
  expect(await texts()).toEqual([]);
  expect(r.device.sync.status()).toMatchObject({ pending: 0, refused: [] });
});

test("a record the host refuses later answers no query and is listed for the person, who lets it go", async () => {
  r = await rig({ accepts: (h) => h.key !== "no", offline: true });
  expect(await texts()).toEqual([]);
  await down();
  const header = await r.granted([POST], (store) => store.write({ type: POST, key: "no", to: CITY, body: { text: "not welcome" }, at: T }));
  expect(await texts()).toEqual(["not welcome"]);
  const said: string[] = [];
  r.device.on("sync/refused", (h, word) => void said.push(`${h.key}: ${word}`));

  r.online(true);
  await vi.waitFor(() => expect(r.device.sync.status().refused).toHaveLength(1));
  expect(r.device.sync.status().refused[0]).toMatchObject({ type: POST, key: "no", word: "deny", at: Number(header.at) });
  expect(said).toEqual(["no: deny"]);
  expect(await texts()).toEqual([]);

  await r.device.sync.forget(r.device.sync.status().refused[0]?.cid as string);
  expect(r.device.sync.status().refused).toEqual([]);
});

test("a city's governance record needs the host's word: with no network the write fails and nothing is kept", async () => {
  r = await rig({ offline: true });
  expect(await r.device.store.query({ type: ROLE_TYPE, to: CITY })).toEqual([]);
  await down();
  const failed = await r
    .granted([ROLE_TYPE], (store) =>
      store.write({ type: ROLE_TYPE, key: "join", to: CITY, body: { who: ALICE, kind: "resident", ok: true }, at: T }),
    )
    .then(
      () => undefined,
      (err: RecordError) => err,
    );
  expect(failed).toMatchObject({ word: "offline", step: "wait" });
  expect(await r.device.store.query({ type: ROLE_TYPE, to: CITY })).toEqual([]);
  expect(r.device.sync.status().pending).toBe(0);
});

test("when the page is opened again with no network, what the device held is there, and what waited is delivered later", async () => {
  r = await rig();
  await r.hostGets(await make(bob, { by: BOB, to: CITY, type: POST, key: "a", at: T }, { text: "from the host" }));
  expect(await texts()).toEqual(["from the host"]);
  r.online(false);
  await down();
  await r.granted([POST], (store) => store.write({ type: POST, key: "mine", to: CITY, body: { text: "mine" }, at: T + 1 }));

  await r.reopen();
  expect(await texts()).toEqual(["mine", "from the host"]);
  expect(r.device.sync.status().pending).toBe(1);
  expect(count("GET zu-recs")).toBe(1);

  r.online(true);
  await up();
  await vi.waitFor(() => expect(r.device.sync.status().pending).toBe(0));
  expect(r.storage.existing(ALICE)?.atPath(POST, "mine")).toHaveLength(1);
});

test("a removal follows the record it removes, so the host discards that record's body", async () => {
  r = await rig();
  expect(await texts()).toEqual([]);
  const post = await r.granted([POST], (store) => store.write({ type: POST, key: "k", to: CITY, body: { text: "to take back" } }));
  await vi.waitFor(() => expect(r.device.sync.status().pending).toBe(0));
  const body = post.body as NonNullable<typeof post.body>;
  expect(r.storage.existing(ALICE)?.hasBody(body)).toBe(true);

  await r.granted([POST], (store) => store.remove({ type: POST, key: "k", to: CITY }));
  await vi.waitFor(() => expect(r.device.sync.status().pending).toBe(0));
  expect(r.storage.existing(ALICE)?.hasBody(body)).toBe(false);
  expect(await texts()).toEqual([]);
});

test("when the host answers `stale`, the device reads the set again before the write fails, so signing again starts from what the host holds", async () => {
  let once = true;
  r = await rig({
    // No stream and no timer: the device learns of nothing by itself in this test.
    sync: { live: false, staleMs: 3_600_000 },
    check: (header) => {
      if (header.key !== "late" || !once) return undefined;
      once = false;
      return "stale";
    },
  });
  expect(await texts()).toEqual([]);
  await r.hostGets(await make(bob, { by: BOB, to: CITY, type: POST, key: "first", at: T }, { text: "got there first" }));
  expect(await texts()).toEqual([]);

  const write = () => r.granted([POST], (store) => store.write({ type: POST, key: "late", to: CITY, body: { text: "late" } }));
  await expect(write()).rejects.toMatchObject({ word: "stale", step: "again" });
  expect(await texts()).toEqual(["got there first"]);
  await write();
  expect((await texts()).sort()).toEqual(["got there first", "late"]);
});

test("a host that sends no bodies along with its answers: the bodies are fetched by their CIDs", async () => {
  r = await rig({ noBlocks: true });
  await r.hostGets(
    await make(bob, { by: BOB, to: CITY, type: POST, key: "a", at: T }, { text: "one" }),
    await make(bob, { by: BOB, to: CITY, type: POST, key: "b", at: T + 1 }, { text: "two" }),
  );
  expect(await texts()).toEqual(["two", "one"]);
  expect(count("GET rasl")).toBe(2);
});

test("a city's governance record is signed at the later of the device's clock and the host's", async () => {
  r = await rig({ aheadMs: 40_000 });
  expect(await r.device.store.query({ type: ROLE_TYPE, to: CITY })).toEqual([]);
  const before = Date.now();
  // A record of another type is signed by the device's own clock.
  const note = await r.granted([POST], (store) => store.write({ type: POST, key: "k", to: CITY, body: { text: "hi" } }));
  expect(Number(note.at)).toBeLessThan(before + 30_000);
  const header = await r.granted([ROLE_TYPE], (store) =>
    store.write({ type: ROLE_TYPE, key: "join", to: CITY, body: { who: ALICE, kind: "resident", ok: true } }),
  );
  // The Date of an answer is in whole seconds.
  expect(Number(header.at)).toBeGreaterThanOrEqual(before + 40_000 - 1_000);
  // What the same key signs next comes after it (specs/record.md "Time"), wherever the device's clock stands.
  const next = await r.granted([POST], (store) => store.write({ type: POST, key: "k2", to: CITY, body: { text: "after" } }));
  expect(Number(next.at)).toBe(Number(header.at) + 1);
});

test("the person's own record is signed by the device, with its key", async () => {
  r = await rig();
  const header = await r.granted([POST], (store) => store.write({ type: POST, key: "k", to: CITY, body: { text: "hi" }, at: T }));
  expect(header.by).toBe(ALICE);
  expect(header.pub).toBe(alice.pub);
});
