// What waits for the host goes to it together (sync.ts "To the host"; ARCHITECTURE.md "Device and host sync"): a
// request carries the records at the front of the queue, in their order, and its words are kept in one write and
// told of once. A host that lost records this device took for delivered gets them again in as many requests as
// they make batches, not one for each; a record the host cannot take now holds back what is behind it; one it
// refuses is listed for the person; the person's own write is answered as before; and with no network what waits
// is kept, and goes out in batches when the host is back.

import { decode, encode, type Header, recordCid, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import type { Arrival, RecordError } from "../src/index.ts";
import { ALICE, alice, BOB, bob, CITY, city, type Made, make, type Rig, rig, T } from "./rig.ts";

const SET = { to: CITY, type: "ev/*" };
const EVENT = "ev/event";
const POST = "ev/post";
const SIGNERS = [
  [alice, ALICE],
  [bob, BOB],
  [city, CITY],
] as const;
let r: Rig;
/** What each delivery that reached the host carried: the CIDs of its records, in the order sent. */
let sent: string[][] = [];

afterEach(async () => {
  await r?.stop();
  sent = [];
});

/** Notes a delivery on its way to the host; answers the CIDs it carries, undefined for any other request. */
async function note(call: string, request: Request): Promise<string[] | undefined> {
  if (call !== "POST zu-recs") return undefined;
  const { recs } = decode(new Uint8Array(await request.arrayBuffer())) as unknown as { recs: Header[] };
  const ids = recs.map((header) => recordCid(header).toString());
  sent.push(ids);
  return ids;
}
const noting = async (call: string, _url: URL, _answer: () => Promise<Response>, request: Request): Promise<undefined> => {
  await note(call, request);
  return undefined;
};

/** `n` events written to the city, signed in turn by Alice, Bob and the city, oldest first. */
async function events(n: number): Promise<Made[]> {
  const out: Made[] = [];
  for (let i = 0; i < n; i++) {
    const [signer, did] = SIGNERS[i % 3] as (typeof SIGNERS)[number];
    out.push(await make(signer, { by: did, to: CITY, type: EVENT, key: `e${i}`, at: T + i }, { text: `event ${i}` }));
  }
  return out;
}

const arrivals = (recs: readonly Made[]): Arrival[] =>
  recs.map((m) => (m.body ? { header: m.header, body: m.body } : { header: m.header }));

/**
 * The device has read the set and listens to its stream; then it holds these records as if the host had given
 * them, which the host has not: what a host that went back to an earlier copy of its data leaves a device with.
 */
async function lacking(recs: readonly Made[]): Promise<void> {
  await r.device.store.query(SET);
  await vi.waitFor(() => {
    expect(r.opts.live?.size).toBe(1);
    expect(r.device.sync.status()).toMatchObject({ live: true, syncing: false });
  });
  await r.device.store.acceptAll(arrivals(recs));
}

/** What a device tells of its records: the calls of a watcher of everything, and how many records came in each batch. */
function watching(device: Context): { watcher: number; batches: number[] } {
  const seen = { watcher: 0, batches: [] as number[] };
  device.store.watch({}, () => {
    seen.watcher += 1;
  });
  device.on("store/batch", (headers) => {
    seen.batches.push(headers.length);
  });
  return seen;
}

const count = (call: string): number => r.calls.filter((c) => c === call).length;
const sizes = (): number[] => sent.map((ids) => ids.length);
/** The link finds out that the host cannot be reached: a query asks for the host, and answers from the device. */
async function down(device: Context = r.device): Promise<void> {
  await device.store.query({ type: POST, to: CITY });
  await vi.waitFor(() => expect(device.link.state).toBe("down"));
}
const delivered = (device: Context = r.device): Promise<void> =>
  vi.waitFor(() => expect(device.sync.status()).toMatchObject({ pending: 0, syncing: false }), { timeout: 10_000 });
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** How many of these records the host holds. */
const onHost = (recs: readonly { header: Header }[]): number =>
  recs.filter((m) => r.storage.existing(m.header.by)?.get(recordCid(m.header)) !== undefined).length;
/** The person writes a post to the city. */
const write = (key: string, confirmed = false): Promise<Header> =>
  r.granted([POST], (store) => store.write({ type: POST, key, to: CITY, body: { text: key }, confirmed }));
const idOf = (header: Header): string => recordCid(header).toString();

test("records the host has lost go to it again a batch in a request, oldest first, and whoever watches is told once for each batch", async () => {
  // Few records, in small requests: the same batches as a large gap, without the signing and checking of hundreds of
  // records that made this test outrun its time on a busy machine.
  r = await rig({ intercept: noting, sync: { deliverLimit: 5 } });
  const recs = await events(46);
  await lacking(recs);
  const seen = watching(r.device);
  let statuses = 0;
  r.device.on("sync/status", () => {
    statuses += 1;
  });

  await r.device.sync.now(SET);
  await delivered();
  // 46 records, 5 to a request: ten requests, not one for each record.
  expect(sizes()).toEqual([5, 5, 5, 5, 5, 5, 5, 5, 5, 1]);
  expect(count("POST zu-recs")).toBe(10);
  // In the order they were signed, whatever order the comparison found them in.
  expect(sent.flat()).toEqual(recs.map((m) => m.id));
  // Told of once when they were put in the queue together, then once for the words of each request.
  expect(seen.batches).toEqual([46, ...sizes()]);
  expect(seen.watcher).toBe(11);
  // The status is told of for each request, not for each record.
  expect(statuses).toBeLessThan(40);
  expect(onHost(recs)).toBe(46);
  const held = await r.device.store.query({ ...SET, all: true });
  expect(held).toHaveLength(46);
  expect(held.some((h) => h.pending)).toBe(false);
  expect(r.device.sync.status().refused).toEqual([]);

  // In line again: a comparison finds nothing to give.
  await r.device.sync.now(SET);
  await delivered();
  expect(count("POST zu-recs")).toBe(10);
});

test("the queue goes out in the order it was written, and a record the host cannot take now holds back everything behind it", async () => {
  let busy = true;
  r = await rig({
    offline: true,
    intercept: noting,
    check: (header) => (busy && header.key === "k4" ? "busy" : undefined),
    sync: { deliverLimit: 3 },
  });
  await down();
  const written: Header[] = [];
  for (let i = 0; i < 7; i++) written.push(await write(`k${i}`));
  const ids = written.map(idOf);
  expect(r.device.sync.status().pending).toBe(7);
  const refused: string[] = [];
  r.device.on("sync/refused", (header) => void refused.push(header.key));

  r.online(true);
  await vi.waitFor(() => expect(r.device.sync.status().pending).toBe(3));
  // k0 to k2 in one request; then k3 to k5, of which the host could not take k4.
  expect(sent.slice(0, 2)).toEqual([ids.slice(0, 3), ids.slice(3, 6)]);
  // It is tried again with what waits, from k4 on, in order; nothing behind k4 is settled meanwhile.
  await sleep(80);
  expect(r.device.sync.status().pending).toBe(3);
  expect(sent.length).toBeGreaterThan(2);
  for (const again of sent.slice(2)) expect(again).toEqual(ids.slice(4, 7));
  // The host takes a request record by record, so it holds k5 and k6; here they still wait behind k4.
  expect(onHost(written.map((header) => ({ header })))).toBe(6);
  expect(r.storage.existing(ALICE)?.atPath(POST, "k4")).toHaveLength(0);
  const shown = await r.device.store.query({ type: POST, to: CITY });
  expect(
    shown
      .filter((h) => h.pending)
      .map((h) => h.header.key)
      .sort(),
  ).toEqual(["k4", "k5", "k6"]);

  busy = false;
  await delivered();
  expect(sent.at(-1)).toEqual(ids.slice(4, 7));
  expect(onHost(written.map((header) => ({ header })))).toBe(7);
  expect(refused).toEqual([]);
  expect((await r.device.store.query({ type: POST, to: CITY })).some((h) => h.pending)).toBe(false);
});

test("a record of a batch that the host refuses is listed for the person, and the others are settled", async () => {
  r = await rig({ intercept: noting, accepts: (header) => header.key !== "e7" });
  const recs = await events(20);
  await lacking(recs);
  const refused: [string, string][] = [];
  r.device.on("sync/refused", (header, word) => void refused.push([header.key, word]));
  const seen = watching(r.device);

  await r.device.sync.now(SET);
  await delivered();
  expect(sizes()).toEqual([20]);
  expect(refused).toEqual([["e7", "deny"]]);
  expect(r.device.sync.status().refused.map((x) => [x.key, x.word])).toEqual([["e7", "deny"]]);
  // Queued together and settled together: two notices for twenty records.
  expect(seen).toEqual({ watcher: 2, batches: [20, 20] });
  expect(onHost(recs)).toBe(19);
  // The refused one answers no query; the others do, and none of them waits.
  const held = await r.device.store.query({ ...SET, all: true });
  expect(held.map((h) => h.header.key)).not.toContain("e7");
  expect(held).toHaveLength(19);
  expect(held.some((h) => h.pending)).toBe(false);
});

test("a record the person writes goes out alone and is answered at once; written while a queue goes out, it gets its word in its turn", async () => {
  r = await rig({ intercept: noting, sync: { deliverLimit: 20 } });
  const mine = await write("mine", true);
  expect(sent).toEqual([[idOf(mine)]]);
  expect((await r.device.store.query({ type: POST, to: CITY }))[0]?.pending).toBeUndefined();

  const recs = await events(60);
  await lacking(recs);
  sent = [];
  // The sixty are queued and the first request is on its way when the person writes.
  await r.device.sync.now(SET);
  const late = await write("late", true);
  // The write waited for the host's word and got it: its record went last, behind what waited before it.
  expect(sizes()).toEqual([20, 20, 20, 1]);
  expect(sent.at(-1)).toEqual([idOf(late)]);
  expect(r.device.sync.status().pending).toBe(0);
  expect(onHost([...recs, { header: late }])).toBe(61);
});

test("a write the host refuses in a request with other records fails with the host's word, and the others are settled", async () => {
  r = await rig({ intercept: noting, accepts: (header) => header.key !== "no", sync: { deliverLimit: 5 } });
  const recs = await events(28);
  await lacking(recs);
  const refused: string[] = [];
  r.device.on("sync/refused", (header) => void refused.push(header.key));
  // The 28 are queued and the first request is on its way when the person writes: the write goes last, with three of them.
  await r.device.sync.now(SET);
  const failed = await write("no", true).catch((err: RecordError) => err);
  expect(failed).toMatchObject({ name: "RecordError", word: "deny" });
  await delivered();
  expect(sizes()).toEqual([5, 5, 5, 5, 5, 4]);
  expect(onHost(recs)).toBe(28);
  // The write said so itself and forgot its record: nothing is listed for the person.
  expect(refused).toEqual([]);
  expect(r.device.sync.status().refused).toEqual([]);
  expect(await r.device.store.query({ type: POST, to: CITY })).toEqual([]);
});

test("with no network nothing is lost, also when the page is opened again, and what waited goes out in batches when the host is back", async () => {
  r = await rig({ offline: true, intercept: noting, sync: { deliverLimit: 10 } });
  await down();
  const written: Header[] = [];
  for (let i = 0; i < 23; i++) written.push(await write(`k${i}`));
  expect(r.device.sync.status()).toMatchObject({ link: "down", pending: 23 });
  expect(await r.device.store.query({ type: POST, to: CITY })).toHaveLength(23);
  await r.device.sync.now();

  // The page opened again, still with no network: all of it is here and still waits.
  const again = await r.reopen();
  await again.store.ready();
  await down(again);
  expect(again.sync.status().pending).toBe(23);
  const shown = await again.store.query({ type: POST, to: CITY });
  expect(shown).toHaveLength(23);
  expect(shown.every((h) => h.pending)).toBe(true);
  expect(sent).toEqual([]);
  expect(count("POST zu-recs")).toBe(0);

  r.online(true);
  await delivered(again);
  // Three requests for 23 records, in the order they were written.
  const ids = written.map(idOf);
  expect(sent).toEqual([ids.slice(0, 10), ids.slice(10, 20), ids.slice(20)]);
  expect(onHost(written.map((header) => ({ header })))).toBe(23);
  expect((await again.store.query({ type: POST, to: CITY })).some((h) => h.pending)).toBe(false);
});

test("a request refused as a whole is given again with half as many, and no record is refused for it", async () => {
  // A proxy in front of the host that lets through no more than eight records at a time.
  r = await rig({
    intercept: async (call, _url, _answer, request) => {
      const ids = await note(call, request);
      return ids && ids.length > 8 ? new Response(null, { status: 413 }) : undefined;
    },
    sync: { deliverLimit: 30 },
  });
  const recs = await events(30);
  await lacking(recs);
  await r.device.sync.now(SET);
  await delivered();
  // Halved after each request that failed as a whole, doubled after each that was answered.
  expect(sizes()).toEqual([30, 15, 8, 16, 8, 14, 7, 7]);
  expect(r.device.sync.status().refused).toEqual([]);
  expect(onHost(recs)).toBe(30);
});

test("a record refused even alone takes the word of that refusal, as it did before", async () => {
  r = await rig({
    intercept: async (call, _url, _answer, request) => ((await note(call, request)) ? new Response(null, { status: 413 }) : undefined),
    sync: { deliverLimit: 4 },
  });
  const recs = await events(3);
  await lacking(recs);
  await r.device.sync.now(SET);
  await delivered();
  expect(sizes()).toEqual([3, 2, 1, 1, 1]);
  expect(r.device.sync.status().refused.map((x) => x.word)).toEqual(["big", "big", "big"]);
  expect(onHost(recs)).toBe(0);
});

test("a request the host does not answer in time waits, and the next carries half as many", async () => {
  r = await rig({
    intercept: async (call, _url, _answer, request) => {
      const ids = await note(call, request);
      if (!ids || ids.length <= 5) return undefined;
      // Longer than the link waits for an answer (rig.ts LINK.deadlineMs).
      await sleep(500);
      return new Response(null, { status: 503 });
    },
    sync: { deliverLimit: 10 },
  });
  const recs = await events(10);
  await lacking(recs);
  await r.device.sync.now(SET);
  await delivered();
  expect(sizes()).toEqual([10, 5, 5]);
  expect(r.device.sync.status().refused).toEqual([]);
  expect(onHost(recs)).toBe(10);
});

test("a host that answers for part of a request gets the rest again, in order; a record it gives no word for alone is refused", async () => {
  let words = 4;
  r = await rig({
    intercept: async (call, _url, answer, request) => {
      const ids = await note(call, request);
      if (!ids) return undefined;
      const res = await answer();
      const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as unknown as { stat: ValueMap };
      const part: ValueMap = {};
      for (const id of ids.slice(0, words)) part[id] = stat[id] as string;
      return new Response(encode({ stat: part }).slice(), { status: res.status, headers: res.headers });
    },
    sync: { deliverLimit: 10 },
  });
  const recs = await events(10);
  await lacking(recs);
  await r.device.sync.now(SET);
  await delivered();
  const ids = recs.map((m) => m.id);
  expect(sent).toEqual([ids, ids.slice(4, 8), ids.slice(8)]);
  expect(r.device.sync.status().refused).toEqual([]);

  words = 0;
  const failed = await write("unanswered").catch((err: RecordError) => err);
  expect(failed).toMatchObject({ name: "RecordError", word: "bad" });
});

test("while a queue goes out, an app that reads the city on every change of the store does not ask the host for the chain each time", async () => {
  r = await rig({ city: true, intercept: noting, sync: { deliverLimit: 25 } });
  const town = r.device.city;
  // The chain is read once; from then on its two sets (roles, invitations) are compared.
  await town.refresh();
  const recs = await events(100);
  await lacking(recs);
  let reads = 0;
  r.device.store.watch({}, () => {
    reads += 1;
    void town.refresh();
  });
  const diffs = count("POST zu-diff");

  await r.device.sync.now(SET);
  await delivered();
  expect(sizes()).toEqual([25, 25, 25, 25]);
  expect(reads).toBe(5);
  // One comparison, the one that found what the host lacks: no refresh in the burst asked the host.
  expect(count("POST zu-diff") - diffs).toBe(1);
  // A caller that needs what the host holds now asks for it: the chain's two sets are compared.
  await town.refresh({ force: true });
  expect(count("POST zu-diff") - diffs).toBe(3);
  await town.refresh();
  expect(count("POST zu-diff") - diffs).toBe(3);
});

/** The person signs `n` posts at once (RecordClient.writeAll). */
const writeAll = (keys: readonly string[]): Promise<Header[]> =>
  r.granted([POST], (store) => store.writeAll(keys.map((key) => ({ type: POST, key, to: CITY, body: { text: key } }))));
const keysOf = (n: number, from = 0): string[] => Array.from({ length: n }, (_, i) => `w${from + i}`);

test("records signed at once are kept here in one write and told of once, and go to the host a batch in a request, waiting for no word", async () => {
  r = await rig({ intercept: noting, sync: { deliverLimit: 10 } });
  await r.device.store.query({ type: POST, to: CITY });
  const seen = watching(r.device);
  const signed = await writeAll(keysOf(25));
  // Kept here at once, all of them, in one batch the watchers were told of once.
  expect(seen.batches).toEqual([25]);
  expect(await r.device.store.query({ type: POST, to: CITY })).toHaveLength(25);
  // Each later than the one before, as the signer's own records are.
  expect(signed.every((h, i) => i === 0 || BigInt(h.at) > BigInt(signed[i - 1]?.at ?? 0))).toBe(true);
  await delivered();
  // Three requests for 25 records, in the order they were signed.
  const ids = signed.map(idOf);
  expect(sent).toEqual([ids.slice(0, 10), ids.slice(10, 20), ids.slice(20)]);
  expect(onHost(signed.map((header) => ({ header })))).toBe(25);
});

test("records signed at once that the host refuses are listed for the person; the others are kept", async () => {
  r = await rig({ intercept: noting, accepts: (header) => header.key !== "w3" });
  const refused: string[] = [];
  r.device.on("sync/refused", (header) => void refused.push(header.key));
  const signed = await writeAll(keysOf(6));
  await delivered();
  expect(refused).toEqual(["w3"]);
  expect(r.device.sync.status().refused.map((x) => x.key)).toEqual(["w3"]);
  expect(onHost(signed.map((header) => ({ header })))).toBe(5);
});

test("records signed at once with no network are all kept here, and go out in batches when the host is back", async () => {
  r = await rig({ offline: true, intercept: noting, sync: { deliverLimit: 10 } });
  await down();
  const signed = await writeAll(keysOf(23));
  expect(r.device.sync.status()).toMatchObject({ link: "down", pending: 23 });
  expect(count("POST zu-recs")).toBe(0);
  r.online(true);
  await r.device.sync.now();
  await delivered();
  expect(sizes()).toEqual([10, 10, 3]);
  expect(onHost(signed.map((header) => ({ header })))).toBe(23);
});

test("what counts only with the host's word, and two records of one path, are not signed at once", async () => {
  r = await rig({ intercept: noting });
  const confirmed = await r
    .granted([POST], (store) => store.writeAll([{ type: POST, key: "a", to: CITY, body: { text: "a" }, confirmed: true }]))
    .catch((err: RecordError) => err);
  expect(confirmed).toMatchObject({ name: "RecordError", word: "bad" });
  const twice = await r
    .granted([POST], (store) =>
      store.writeAll([
        { type: POST, key: "a", to: CITY, body: { text: "1" } },
        { type: POST, key: "a", to: CITY, body: { text: "2" } },
      ]),
    )
    .catch((err: RecordError) => err);
  expect(twice).toMatchObject({ name: "RecordError", word: "bad" });
  expect(await r.device.store.query({ type: POST, to: CITY })).toEqual([]);
});
