// The city's log on the device (zumind 0148; ARCHITECTURE.md "设备和主机之间"):
// the device keeps a copy of the city's whole public log, read from its start
// once and then on from the number it stopped at; a set of the city's public
// data is kept in line from it, not by comparing, and once the copy is whole
// a new set needs no reading of its own. An event, a stream that opens, the
// timer, and a link that comes back each make one pull. With `logKeep`
// "sets" only the records of the sets asked for are kept. A host without the
// log, and a set outside the city's public classes, are kept in line as before.

import { recordCid } from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import { BOB, bob, CITY, type Made, make, type Rig, type RigOptions, rig, T } from "./rig.ts";

const POST = "ev/post";
const OTHER = "ev/other";
/** What the probe asks after: the highest number there can be. */
const LAST = "9223372036854775807";
let r: Rig;

afterEach(async () => {
  await r?.stop();
});

const texts = async (): Promise<string[]> => (await r.device.store.query({ type: POST, to: CITY })).map((h) => String(h.body?.text));
const count = (call: string): number => r.calls.filter((c) => c === call).length;
const down = (): Promise<void> => vi.waitFor(() => expect(r.device.link.state).toBe("down"));
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const post = (key: string, at: number, text: string): Promise<Made> => make(bob, { by: BOB, to: CITY, type: POST, key, at }, { text });
const other = (key: string, at: number, text: string): Promise<Made> => make(bob, { by: BOB, to: CITY, type: OTHER, key, at }, { text });
/** The stream is open and nothing is being read. */
const settled = (): Promise<void> =>
  vi.waitFor(() => {
    expect(r.opts.live?.size).toBe(1);
    expect(r.device.sync.status()).toMatchObject({ live: true, syncing: false });
  });
const idle = (): Promise<void> => vi.waitFor(() => expect(r.device.sync.status().syncing).toBe(false));
/** Where each pull of the log since the `from`-th request began: its `after`. The probes are left out. */
const pulled = (from = 0): string[] =>
  r.urls
    .slice(from)
    .filter((url) => url.pathname.endsWith("/pol-log") && url.searchParams.get("after") !== LAST)
    .map((url) => url.searchParams.get("after") ?? "");

test("a set of the city's public data catches up from the city's log, not by comparing", async () => {
  r = await rig({ log: ["ev"] });
  const first = await post("a", T, "first");
  await r.hostGets(first, await post("gone", T + 1, "to be removed"));
  expect(await texts()).toEqual(["to be removed", "first"]);
  await settled();
  const reads = count("GET zu-recs");

  r.online(false);
  await down();
  await r.hostGets(
    await make(bob, { by: BOB, to: CITY, type: POST, key: "a", at: T + 5, prev: [recordCid(first.header)] }, { text: "second" }),
    await make(bob, { by: BOB, to: CITY, type: POST, key: "gone", at: T + 6 }, null),
    await post("new", T + 7, "new"),
  );
  r.online(true);
  await vi.waitFor(async () => expect(await texts()).toEqual(["new", "second"]));
  expect(pulled().length).toBeGreaterThan(0);
  expect(count("POST zu-diff")).toBe(0);
  expect(count("GET zu-recs")).toBe(reads);
  // The bodies came with the log, not one by one.
  expect(count("GET rasl")).toBe(0);
});

test("keeping sets only, a set read for the first time: the log is read on from its head before the reading, so what came meanwhile arrives", async () => {
  const late = await post("late", T + 1, "came during the reading");
  let once = true;
  r = await rig({
    log: ["ev"],
    // No stream and no timer: only the reading and the pull after it.
    sync: { logKeep: "sets", live: false, staleMs: 3_600_000 },
    intercept: async (call, _url, answer) => {
      if (call !== "GET zu-recs" || !once) return undefined;
      once = false;
      const res = await answer();
      // The host has answered the reading; a record reaches it before the device has the answer.
      await r.hostGets(late);
      return res;
    },
  });
  await r.hostGets(await post("early", T, "was there before"));
  await vi.waitFor(async () => expect(await texts()).toEqual(["came during the reading", "was there before"]));
  // The log held one record when the device first asked; the reading did not hold the late one.
  expect(pulled()).toEqual(["1"]);
  expect(count("GET zu-recs")).toBe(1);
  expect(count("POST zu-diff")).toBe(0);
  expect(count("GET rasl")).toBe(0);
});

test("keeping sets only, a record of the log that no set holds is skipped, and the next pull starts after it", async () => {
  r = await rig({ log: ["ev"], sync: { logKeep: "sets", live: false, staleMs: 3_600_000 } });
  await r.hostGets(await post("a", T, "one"));
  expect(await texts()).toEqual(["one"]);
  await idle();
  const skipped = await other("x", T + 1, "no set asks for it");
  await r.hostGets(await post("b", T + 2, "two"), skipped);
  await r.device.sync.now();
  expect(await texts()).toEqual(["two", "one"]);
  expect(r.device.store.has(skipped.id)).toBe(false);
  await r.device.sync.now();
  expect(pulled().at(-1)).toBe("3");
});

test("the first time, the whole log is copied from its start, a page at a time; the set opened first is read newest first meanwhile", async () => {
  // Two records a page, one page a pull or a reading.
  r = await rig({ log: ["ev"], sync: { maxPages: 1 } });
  const others = await Promise.all([1, 2].map((i) => other(`o${i}`, T + 10 + i, `other ${i}`)));
  await r.hostGets(...(await Promise.all([1, 2, 3].map((i) => post(`k${i}`, T + i, `post ${i}`)))), ...others);
  // The newest of the set, from a query, before the copy has come that far.
  expect(await texts()).toContain("post 3");
  await vi.waitFor(async () => expect(await texts()).toHaveLength(3));
  // Records of a type no set asked for are kept too.
  await vi.waitFor(() => expect(others.every((m) => r.device.store.has(m.id))).toBe(true));
  await idle();
  expect(pulled()[0]).toBe("0");
  expect(pulled()).toEqual(expect.arrayContaining(["0", "2", "4"]));
  expect(r.device.sync.status().cut).toEqual([]);
  expect(count("GET zu-recs")).toBe(1);
  expect(count("POST zu-diff")).toBe(0);
});

test("with the whole log here, a set of a public type asked for later is answered with no reading of its own", async () => {
  r = await rig({ log: ["ev"] });
  const first = await other("o1", T + 1, "other one");
  await r.hostGets(await post("a", T, "one"), first);
  expect(await texts()).toEqual(["one"]);
  await settled();
  await vi.waitFor(() => expect(r.device.store.has(first.id)).toBe(true));
  // A record of the other type, which no set asks for, comes by the stream and the log.
  const second = await other("o2", T + 2, "other two");
  await r.hostGets(second);
  await vi.waitFor(() => expect(r.device.store.has(second.id)).toBe(true));
  await idle();
  const reads = count("GET zu-recs");
  expect((await r.device.store.query({ type: OTHER, to: CITY })).map((h) => h.body?.text)).toEqual(["other two", "other one"]);
  expect(count("GET zu-recs")).toBe(reads);
  expect(count("POST zu-diff")).toBe(0);
  expect(count("GET rasl")).toBe(0);
});

test("an event makes one pull of the log; a burst of events during a pull makes exactly one more", async () => {
  let gate: Promise<void> | undefined;
  r = await rig({
    log: ["ev"],
    // A page holds every record here, so each pull is one request.
    sync: { page: 100 },
    intercept: async (call) => {
      if (call === "GET pol-log") await gate;
      return undefined;
    },
  });
  expect(await texts()).toEqual([]);
  await settled();
  await sleep(50);
  const before = pulled().length;

  await r.hostGets(await post("one", T, "one"));
  await vi.waitFor(async () => expect(await texts()).toEqual(["one"]));
  await settled();
  await sleep(100);
  expect(pulled().length - before).toBe(1);
  // Not fetched by its CID, and nothing compared.
  expect(count("GET rasl")).toBe(0);

  // The next pull is held at the host while three more records arrive.
  let open!: () => void;
  gate = new Promise((resolve) => {
    open = resolve;
  });
  await r.hostGets(await post("two", T + 1, "two"));
  await vi.waitFor(() => expect(pulled().length - before).toBe(2));
  for (const i of [3, 4, 5]) await r.hostGets(await post(`k${i}`, T + i, `post ${i}`));
  // Their events have come while the pull waits.
  await sleep(100);
  gate = undefined;
  open();
  await vi.waitFor(async () => expect(await texts()).toHaveLength(5));
  await settled();
  await sleep(100);
  expect(pulled().length - before).toBe(3);
  expect(count("POST zu-diff")).toBe(0);
  expect(count("GET rasl")).toBe(0);
});

test("where the device stands in the log is kept: opened again, it reads on from there", async () => {
  r = await rig({ log: ["ev"], sync: { live: false, staleMs: 100 } });
  await r.hostGets(await post("a", T, "one"), await post("b", T + 1, "two"));
  expect(await texts()).toEqual(["two", "one"]);
  await idle();
  const head = String(r.storage.cityLog(CITY)?.head());
  expect(head).toBe("2");

  const from = r.urls.length;
  await r.reopen();
  await r.hostGets(await post("c", T + 2, "three"));
  await vi.waitFor(async () => expect(await texts()).toEqual(["three", "two", "one"]));
  expect(pulled(from)[0]).toBe(head);
  // Neither read again nor compared.
  const after = r.calls.slice(from);
  expect(after.filter((c) => c === "GET zu-recs" || c === "POST zu-diff")).toEqual([]);
});

/**
 * A set the log does not serve is read once, its new records fetched by CID,
 * and what was missed found by comparing. `asked`: how many times the log is
 * asked for, when it is to be checked.
 */
async function asBefore(options: RigOptions, asked?: number): Promise<void> {
  r = await rig(options);
  expect(await texts()).toEqual([]);
  await settled();
  if (asked !== undefined) expect(count("GET pol-log")).toBe(asked);
  const rasl = count("GET rasl");

  await r.hostGets(await post("hello", T, "from bob"));
  await vi.waitFor(async () => expect(await texts()).toEqual(["from bob"]));
  // Its header, then its body.
  expect(count("GET rasl") - rasl).toBe(2);

  r.online(false);
  await down();
  await r.hostGets(await post("away", T + 1, "while away"));
  r.online(true);
  // Compared when the stream opens again, after the stream's own wait (about a second here).
  await vi.waitFor(async () => expect(await texts()).toEqual(["while away", "from bob"]), { timeout: 4_000 });
  expect(count("POST zu-diff")).toBeGreaterThan(0);
  if (asked !== undefined) expect(count("GET pol-log")).toBe(asked);
}

test("a host without pol-log (404) keeps a city's sets in line as before, and is asked once", async () => {
  await asBefore({ city: true }, 1);
});

test("a set whose type is outside the city's public classes is kept in line as before", async () => {
  // The log of the city's plaza is copied all the same.
  await asBefore({ log: ["plaza"] });
});

test("a set of the log is compared all the same after logCompareMs", async () => {
  r = await rig({ log: ["ev"], sync: { logCompareMs: 400 } });
  await r.hostGets(await post("a", T, "one"));
  expect(await texts()).toEqual(["one"]);
  const read = Date.now();
  await settled();
  expect(count("POST zu-diff")).toBe(0);
  await vi.waitFor(() => expect(count("POST zu-diff")).toBe(1), { timeout: 2_000 });
  expect(Date.now() - read).toBeGreaterThanOrEqual(300);
});

test("a pull the host refuses: the log is not asked again while the page lives, and its sets are compared", async () => {
  let refuse = false;
  r = await rig({
    log: ["ev"],
    sync: { live: false, staleMs: 3_600_000 },
    intercept: (call) => (refuse && call === "GET pol-log" ? new Response("no\n", { status: 400 }) : undefined),
  });
  await r.hostGets(await post("a", T, "one"));
  expect(await texts()).toEqual(["one"]);

  refuse = true;
  await r.hostGets(await post("b", T + 1, "two"));
  await r.device.sync.now();
  await vi.waitFor(async () => expect(await texts()).toEqual(["two", "one"]));
  await idle();
  expect(count("POST zu-diff")).toBe(1);

  const asked = count("GET pol-log");
  await r.hostGets(await post("c", T + 2, "three"));
  await r.device.sync.now();
  expect(await texts()).toHaveLength(3);
  expect(count("GET pol-log")).toBe(asked);
  expect(count("POST zu-diff")).toBe(2);
});

test("a pull takes at most maxPages pages: the set is listed as cut short, and the next pull goes on by itself", async () => {
  r = await rig({ log: ["ev"], sync: { maxPages: 1, live: false, staleMs: 3_600_000 } });
  expect(await texts()).toEqual([]);
  await idle();
  const cut: number[] = [];
  r.device.on("sync/status", () => void cut.push(r.device.sync.status().cut.length));
  const from = r.urls.length;
  await r.hostGets(...(await Promise.all([1, 2, 3, 4, 5].map((i) => post(`k${i}`, T + i, `post ${i}`)))));

  await r.device.sync.now();
  await vi.waitFor(async () => expect(await texts()).toHaveLength(5));
  await idle();
  // Two at a time; the set was cut short in between, and is not now.
  expect(pulled(from)).toEqual(["0", "2", "4"]);
  expect(cut).toContain(1);
  expect(r.device.sync.status().cut).toEqual([]);
  expect(count("GET zu-recs")).toBe(1);
  expect(count("POST zu-diff")).toBe(0);
});

test("with no network nothing is asked of the log; when the link is back, one pull catches up", async () => {
  r = await rig({ log: ["ev"], sync: { live: false, staleMs: 3_600_000 } });
  await r.hostGets(await post("a", T, "one"));
  expect(await texts()).toEqual(["one"]);
  await idle();

  r.online(false);
  // No stream: the link learns that the network is gone when it next asks.
  void r.device.sync.now();
  await down();
  r.tried.length = 0;
  const pulls = pulled().length;
  await r.hostGets(await post("b", T + 1, "two"), await post("c", T + 2, "three"));
  await sleep(300);
  expect(await texts()).toEqual(["one"]);
  // Only the link's own probe asks while it is down.
  expect(r.tried.filter((c) => c !== "GET zu-svc")).toEqual([]);

  r.online(true);
  await vi.waitFor(async () => expect(await texts()).toEqual(["three", "two", "one"]));
  await idle();
  await sleep(100);
  expect(pulled().length - pulls).toBe(1);
  expect(count("POST zu-diff")).toBe(0);
});
