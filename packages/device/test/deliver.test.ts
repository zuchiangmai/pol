import { decode, encode, type Header, recordCid, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import type { Arrival, RecordError } from "../src/index.ts";
import { ALICE, alice, BOB, bob, CITY, city, LINK, type Made, make, type Rig, rig, T } from "./rig.ts";

const SET = { to: CITY, type: "ev/*" };
const EVENT = "ev/event";
const POST = "ev/post";
const SIGNERS = [
  [alice, ALICE],
  [bob, BOB],
  [city, CITY],
] as const;
let r: Rig;
let sent: string[][] = [];

afterEach(async () => {
  await r?.stop();
  sent = [];
});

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

async function lacking(recs: readonly Made[]): Promise<void> {
  await r.device.store.query(SET);
  await vi.waitFor(() => {
    expect(r.opts.live?.size).toBe(1);
    expect(r.device.sync.status()).toMatchObject({ live: true, syncing: false });
  });
  await r.device.store.acceptAll(arrivals(recs));
}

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
async function down(device: Context = r.device): Promise<void> {
  await device.store.query({ type: POST, to: CITY });
  await vi.waitFor(() => expect(device.link.state).toBe("down"));
}
const delivered = (device: Context = r.device): Promise<void> =>
  vi.waitFor(() => expect(device.sync.status()).toMatchObject({ pending: 0, syncing: false }), { timeout: 10_000 });
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const onHost = (recs: readonly { header: Header }[]): number =>
  recs.filter((m) => r.storage.existing(m.header.by)?.get(recordCid(m.header)) !== undefined).length;
const write = (key: string, confirmed = false): Promise<Header> =>
  r.granted([POST], (store) => store.write({ type: POST, key, to: CITY, body: { text: key }, confirmed }));
const idOf = (header: Header): string => recordCid(header).toString();

test("records the host has lost go to it again a batch in a request, oldest first, and whoever watches is told once for each batch", async () => {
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
  expect(sizes()).toEqual([5, 5, 5, 5, 5, 5, 5, 5, 5, 1]);
  expect(count("POST zu-recs")).toBe(10);
  expect(sent.flat()).toEqual(recs.map((m) => m.id));
  expect(seen.batches).toEqual([46, ...sizes()]);
  expect(seen.watcher).toBe(11);
  expect(statuses).toBeLessThan(40);
  expect(onHost(recs)).toBe(46);
  const held = await r.device.store.query({ ...SET, all: true });
  expect(held).toHaveLength(46);
  expect(held.some((h) => h.pending)).toBe(false);
  expect(r.device.sync.status().refused).toEqual([]);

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
  expect(sent.slice(0, 2)).toEqual([ids.slice(0, 3), ids.slice(3, 6)]);
  await sleep(80);
  expect(r.device.sync.status().pending).toBe(3);
  expect(sent.length).toBeGreaterThan(2);
  for (const again of sent.slice(2)) expect(again).toEqual(ids.slice(4, 7));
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
  expect(seen).toEqual({ watcher: 2, batches: [20, 20] });
  expect(onHost(recs)).toBe(19);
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
  await r.device.sync.now(SET);
  const late = await write("late", true);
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
  await r.device.sync.now(SET);
  const failed = await write("no", true).catch((err: RecordError) => err);
  expect(failed).toMatchObject({ name: "RecordError", word: "deny" });
  await delivered();
  expect(sizes()).toEqual([5, 5, 5, 5, 5, 4]);
  expect(onHost(recs)).toBe(28);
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
  const ids = written.map(idOf);
  expect(sent).toEqual([ids.slice(0, 10), ids.slice(10, 20), ids.slice(20)]);
  expect(onHost(written.map((header) => ({ header })))).toBe(23);
  expect((await again.store.query({ type: POST, to: CITY })).some((h) => h.pending)).toBe(false);
});

test("a request refused as a whole is given again with half as many, and no record is refused for it", async () => {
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
  await town.refresh();
  const recs = await events(100);
  await lacking(recs);
  let reads = 0;
  r.device.store.watch({}, () => {
    reads += 1;
    void town.refresh();
  });
  const diffs = count("POST zu-diff");
  const sums = count("GET pol-diff-sum");

  await r.device.sync.now(SET);
  await delivered();
  expect(sizes()).toEqual([25, 25, 25, 25]);
  expect(reads).toBe(5);
  expect(count("POST zu-diff") - diffs).toBe(1);
  expect(count("GET pol-diff-sum") - sums).toBe(1);
  await town.refresh({ force: true });
  expect(count("POST zu-diff") - diffs).toBe(1);
  expect(count("GET pol-diff-sum") - sums).toBe(2);
  await town.refresh();
  expect(count("POST zu-diff") - diffs).toBe(1);
  expect(count("GET pol-diff-sum") - sums).toBe(2);
});

const writeAll = (keys: readonly string[]): Promise<Header[]> =>
  r.granted([POST], (store) => store.writeAll(keys.map((key) => ({ type: POST, key, to: CITY, body: { text: key } }))));
const keysOf = (n: number, from = 0): string[] => Array.from({ length: n }, (_, i) => `w${from + i}`);

test("records signed at once are kept here in one write and told of once, and go to the host a batch in a request, waiting for no word", async () => {
  r = await rig({ intercept: noting, sync: { deliverLimit: 10 } });
  await r.device.store.query({ type: POST, to: CITY });
  const seen = watching(r.device);
  const signed = await writeAll(keysOf(25));
  expect(seen.batches).toEqual([25]);
  expect(await r.device.store.query({ type: POST, to: CITY })).toHaveLength(25);
  expect(signed.every((h, i) => i === 0 || BigInt(h.at) > BigInt(signed[i - 1]?.at ?? 0))).toBe(true);
  await delivered();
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

test("while the link is retrying after a 502, an unconfirmed write commits at once as pending and drains when the host answers 200 again", async () => {
  let degraded = true;
  let releaseStalledPost: (() => void) | undefined;
  const stalledPost = new Promise<void>((resolve) => {
    releaseStalledPost = resolve;
  });
  const prevDownAfter = LINK.downAfterMs;
  const prevDeadline = LINK.deadlineMs;
  LINK.downAfterMs = 5_000;
  LINK.deadlineMs = 2_500;
  try {
    r = await rig({
      intercept: async (call, _url, _answer, request) => {
        if (!degraded) {
          await note(call, request);
          return undefined;
        }
        if (call === "POST zu-recs") {
          await stalledPost;
          return new Response("Bad Gateway", { status: 502 });
        }
        return new Response("Bad Gateway", { status: 502 });
      },
      sync: { settleMs: 1_500 },
    });
  } finally {
    LINK.downAfterMs = prevDownAfter;
    LINK.deadlineMs = prevDeadline;
  }

  const probeRes = await r.device.link.fetch("http://host.test/.well-known/zu-svc");
  expect(probeRes.status).toBe(502);
  expect(r.device.link.state).toBe("retrying");

  const startedAt = performance.now();
  const header = await write("retrying-fast");
  const elapsedMs = performance.now() - startedAt;

  expect(elapsedMs).toBeLessThan(100);
  expect(r.device.link.state).toBe("retrying");
  const [pendingRec] = await r.device.store.query({ type: POST, to: CITY });
  expect(pendingRec?.header.key).toBe("retrying-fast");
  expect(pendingRec?.pending).toBe(true);
  expect(r.device.sync.status().pending).toBe(1);

  degraded = false;
  releaseStalledPost?.();
  await delivered();
  await vi.waitFor(() => expect(r.device.link.state).toBe("up"));
  expect(onHost([{ header }])).toBe(1);
  expect((await r.device.store.query({ type: POST, to: CITY }))[0]?.pending).toBeUndefined();
});
