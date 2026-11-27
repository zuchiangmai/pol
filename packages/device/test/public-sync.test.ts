// A city's public data on the device (zumind 0158; ARCHITECTURE.md "Device and host sync"):
// a set written to the city in a class, of no one writer, is a set like any
// other. It is read with queries the first time, newest first, with records
// of several people and of the city itself, then compared (zu-diff); a record
// the host's stream tells of is fetched by its CID. With no network it is
// answered from the device, and what came meanwhile is found by comparing. A
// first reading cut off goes on from where it stopped, also after the page is
// opened again, and a row an earlier version kept for the city's log is not
// taken for a set.

import { recordCid, type ValueMap } from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import type { StoredSet } from "../src/index.ts";
import { ALICE, alice, BOB, bob, CITY, city, type Made, make, type Rig, rig, T } from "./rig.ts";

const PUBLIC = { to: CITY, type: "ev/*" };
const OTHER_CITY = "did:zu:otherotherotherotherothe";
let r: Rig;

afterEach(async () => {
  await r?.stop();
});

const texts = async (q: { to: string; type: string } = PUBLIC): Promise<string[]> =>
  (await r.device.store.query(q)).map((h) => String(h.body?.text));
const count = (call: string): number => r.calls.filter((c) => c === call).length;
const down = (): Promise<void> => vi.waitFor(() => expect(r.device.link.state).toBe("down"));
/** The stream is open and the comparison it started is done. */
const settled = (): Promise<void> =>
  vi.waitFor(() => {
    expect(r.opts.live?.size).toBe(1);
    expect(r.device.sync.status()).toMatchObject({ live: true, syncing: false });
  });
/** The zu-recs requests since the `from`-th request, as their parameters. */
const queries = (from = 0): URLSearchParams[] =>
  r.urls.slice(from).flatMap((url) => (url.pathname.endsWith("/zu-recs") ? [url.searchParams] : []));

const event = (by: "alice" | "bob" | "city", key: string, at: number, text: string, to = CITY): Promise<Made> => {
  const [signer, did] = by === "alice" ? [alice, ALICE] : by === "bob" ? [bob, BOB] : [city, CITY];
  const body: ValueMap = { text };
  return make(signer, { by: did, to, type: key.startsWith("j") ? "ev/join" : "ev/event", key, at }, body);
};

test("a city's public set is read with queries, compared after, kept up by the stream, and answered with no network", async () => {
  // The pages after the first wait until the test lets them go.
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  r = await rig({
    intercept: async (call, url) => {
      if (call === "GET zu-recs" && url.searchParams.has("from")) await held;
      return undefined;
    },
  });
  const original = await event("alice", "e1", T, "alice's event");
  await r.hostGets(
    original,
    await event("bob", "j1", T + 1, "bob joins"),
    // The city is a user: it signs to itself like anyone.
    await event("city", "e2", T + 2, "the city's event"),
    await event("bob", "e3", T + 3, "bob's event"),
    await event("alice", "j2", T + 4, "alice joins"),
    // Not of the set: to another city, and of another class.
    await event("bob", "e4", T + 5, "elsewhere", OTHER_CITY),
    await make(alice, { by: ALICE, to: CITY, type: "doc/page", key: "p", at: T + 6 }, { text: "a page" }),
  );

  // The newest page first: the query answers with it, and the rest is read behind the answer.
  expect(await texts()).toEqual(["alice joins", "bob's event"]);
  release();
  await vi.waitFor(async () =>
    expect(await texts()).toEqual(["alice joins", "bob's event", "the city's event", "bob joins", "alice's event"]),
  );
  // Read with queries, with `all`, each page from where the one before stopped.
  const read = queries();
  expect(read).toHaveLength(3);
  expect(read.every((params) => params.get("to") === CITY && params.get("type") === "ev/*" && params.has("all"))).toBe(true);
  expect(read.map((params) => params.has("from"))).toEqual([false, true, true]);
  // Then compared, when the stream opened.
  await settled();
  expect(count("POST zu-diff")).toBeGreaterThan(0);
  const reads = count("GET zu-recs");

  // A record that reaches the host later is told of on the stream, which carries it: nothing is asked of the host.
  const diffs = count("POST zu-diff");
  const asked = r.calls.length;
  await r.hostGets(await event("bob", "j3", T + 10, "bob joins again"));
  await vi.waitFor(async () => expect((await texts())[0]).toBe("bob joins again"));
  expect(r.calls.length).toBe(asked);
  expect(count("POST zu-diff")).toBe(diffs);

  // With no network the set is answered from the device, and nothing is asked of the host for it.
  r.online(false);
  await down();
  const changed = await make(
    alice,
    { by: ALICE, to: CITY, type: "ev/event", key: "e1", at: T + 11, prev: [recordCid(original.header)] },
    { text: "alice's event, changed" },
  );
  await r.hostGets(changed, await event("city", "e5", T + 12, "the city's new event"));
  expect(await texts()).toEqual(["bob joins again", "alice joins", "bob's event", "the city's event", "bob joins", "alice's event"]);
  expect(r.tried.filter((call) => call === "GET zu-recs" || call === "POST zu-diff")).toEqual([]);

  // Back: what came meanwhile is found by comparing, not by reading the set again. The comparison comes when
  // the stream opens again, which waits a moment after a stream that broke.
  r.online(true);
  await vi.waitFor(
    async () =>
      expect(await texts()).toEqual([
        "the city's new event",
        "alice's event, changed",
        "bob joins again",
        "alice joins",
        "bob's event",
        "the city's event",
        "bob joins",
      ]),
    { timeout: 5_000 },
  );
  expect(count("POST zu-diff")).toBeGreaterThan(diffs);
  expect(count("GET zu-recs")).toBe(reads);
});

test("a first reading cut off goes on from where it stopped when the page is opened again, and then compares the set", async () => {
  let cut = true;
  r = await rig({
    sync: { live: false, staleMs: 3_600_000 },
    // The network goes as the second page is asked for.
    intercept: (call, url) => {
      if (!cut || call !== "GET zu-recs" || !url.searchParams.has("from")) return undefined;
      cut = false;
      r.online(false);
      throw new TypeError("fetch failed");
    },
  });
  await r.hostGets(await event("alice", "e1", T, "one"), await event("bob", "e2", T + 1, "two"), await event("city", "e3", T + 2, "three"));
  expect(await texts()).toEqual(["three", "two"]);
  await down();
  const kept = r.device.store.sets().find((set) => set.to === CITY && set.type === "ev/*");
  expect(kept?.from).toBe(queries()[1]?.get("from"));

  // Opened again with no network: the newest page is here.
  await r.reopen();
  await down();
  expect(await texts()).toEqual(["three", "two"]);

  // Back: the reading goes on from the cursor it kept, and the set is compared once it ends.
  const before = r.urls.length;
  await r.hostGets(await event("bob", "e4", T + 3, "four"));
  r.online(true);
  await vi.waitFor(async () => expect(await texts()).toEqual(["four", "three", "two", "one"]));
  await vi.waitFor(() => expect(r.device.sync.status().syncing).toBe(false));
  expect(queries(before).map((params) => params.get("from"))).toEqual([kept?.from]);
  expect(count("POST zu-diff")).toBe(1);
  expect(r.device.store.sets().find((set) => set.to === CITY && set.type === "ev/*")?.from).toBeUndefined();
});

test("a row an earlier version kept for the city's log is not taken for a set: the city's sets are read as any other", async () => {
  r = await rig();
  await r.hostGets(await event("bob", "e1", T, "one"));
  // Device 0.3.15 to 0.3.23 noted how far it had read the city's log in a row beside the sets.
  const row = { id: `log|${CITY}`, to: CITY, syncedAt: Date.now(), seq: "7", copy: "whole", classes: ["ev"] };
  await r.db.putSet(row as StoredSet);
  await r.reopen();
  expect(await texts()).toEqual(["one"]);
  expect(count("GET zu-recs")).toBe(1);
});
